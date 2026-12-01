#include <Arduino.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include "esp_camera.h"
#include "esp_idf_version.h"
#include "esp_task_wdt.h"
#include "esp_wifi.h"

#include "board_config.h"
#include "wifi_credentials.h"

void startCameraServer();
void setupLedFlash();

// ============================================================================
// THONG SO WATCHDOG & TU PHUC HOI WI-FI
// ============================================================================
constexpr uint32_t WDT_TIMEOUT_SECONDS = 15;
constexpr uint32_t WIFI_CONNECT_TIMEOUT_MS = 25000;
constexpr uint32_t WIFI_STATIC_TIMEOUT_MS = 12000;  // Qua thoi gian nay ma IP tinh chua len -> ve DHCP
constexpr uint32_t WIFI_CHECK_INTERVAL_MS = 5000;
constexpr uint32_t WIFI_REBOOT_TIMEOUT_MS = 60000;

static unsigned long last_wifi_check_ms = 0;
static unsigned long wifi_disconnected_since_ms = 0;

static bool wdt_enabled = false;
static bool mdns_started = false;

static void initWatchdog() {
#if ESP_IDF_VERSION_MAJOR >= 5
  esp_task_wdt_config_t wdt_config = {
      .timeout_ms = WDT_TIMEOUT_SECONDS * 1000,
      .idle_core_mask = 0,
      .trigger_panic = true,
  };
  esp_err_t err = esp_task_wdt_init(&wdt_config);
  if (err == ESP_ERR_INVALID_STATE) {
    // Watchdog da duoc Arduino-ESP32 Core 3.x khoi tao san -> chi can cau hinh lai timeout
    err = esp_task_wdt_reconfigure(&wdt_config);
  }
#else
  esp_err_t err = esp_task_wdt_init(WDT_TIMEOUT_SECONDS, true);
#endif
  if (err == ESP_OK || err == ESP_ERR_INVALID_STATE) {
    esp_err_t add_err = esp_task_wdt_add(nullptr);
    wdt_enabled = (add_err == ESP_OK || add_err == ESP_ERR_INVALID_STATE);
    Serial.printf("[WDT] Da bat Hardware Watchdog (%u giay).\n", WDT_TIMEOUT_SECONDS);
  } else {
    Serial.printf("[WDT WARN] Khong khoi tao duoc Watchdog (0x%x).\n", err);
  }
}

static inline void feedWatchdog() {
  if (wdt_enabled) {
    esp_task_wdt_reset();
  }
}

static bool waitForWiFi(uint32_t timeoutMs) {
  const uint32_t startedAt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startedAt < timeoutMs) {
    feedWatchdog();
    delay(300);
    Serial.print(".");
  }
  Serial.println();
  return WiFi.status() == WL_CONNECTED;
}

// Ket noi bang DHCP (xoa moi cau hinh IP tinh con sot lai).
static bool connectDhcp(uint32_t timeoutMs) {
  WiFi.config(INADDR_NONE, INADDR_NONE, INADDR_NONE);
  WiFi.setHostname(CAMERA_MDNS_HOSTNAME);  // Router hien thi ten de doc thay vi "espressif"
  Serial.printf("[WIFI] Dang ket noi '%s' bang DHCP (%s)", CAMERA_WIFI_SSID, CAMERA_ROLE_NAME);
  WiFi.begin(CAMERA_WIFI_SSID, CAMERA_WIFI_PASSWORD);
  return waitForWiFi(timeoutMs);
}

static bool sameSubnet(const IPAddress &a, const IPAddress &b, const IPAddress &mask) {
  for (int i = 0; i < 4; i++) {
    if ((a[i] & mask[i]) != (b[i] & mask[i])) {
      return false;
    }
  }
  return true;
}

static bool connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);           // Tat che do tiet kiem dien Wi-Fi (chong giat lag & timeout)
  WiFi.setAutoReconnect(true);
  WiFi.setTxPower(WIFI_POWER_15dBm);  // Muc 15 dBm: du manh trong nha, giam sut ap (brownout) so voi 19.5 dBm
  esp_wifi_set_ps(WIFI_PS_NONE);  // Tat Power Save o tang ESP-IDF

  // Buoc 1: luon vao mang bang DHCP de biet gateway/dai mang that su.
  if (!connectDhcp(WIFI_CONNECT_TIMEOUT_MS)) {
    Serial.println("[WIFI ERROR] Het thoi gian ket noi Wi-Fi!");
    return false;
  }

  // Buoc 2 (tuy chon): chuyen sang IP tinh neu dung dai mang da cau hinh.
  if (CAMERA_USE_STATIC_IP) {
    const IPAddress dhcpIp = WiFi.localIP();
    const bool sameNetwork =
        (WiFi.gatewayIP() == CAMERA_GATEWAY) && sameSubnet(dhcpIp, CAMERA_STATIC_IP, CAMERA_SUBNET);

    if (!sameNetwork) {
      Serial.printf("[WIFI] Mang hien tai (IP %s, gateway %s) khac dai IP tinh cau hinh -> giu DHCP.\n",
                    dhcpIp.toString().c_str(), WiFi.gatewayIP().toString().c_str());
    } else if (dhcpIp != CAMERA_STATIC_IP) {
      Serial.printf("[WIFI] Ap dung IP tinh %s (toi da %u giay)", CAMERA_STATIC_IP.toString().c_str(),
                    (unsigned)(WIFI_STATIC_TIMEOUT_MS / 1000));
      WiFi.disconnect(false, false);
      delay(200);
      bool staticOk = WiFi.config(CAMERA_STATIC_IP, CAMERA_GATEWAY, CAMERA_SUBNET, CAMERA_PRIMARY_DNS);
      if (staticOk) {
        WiFi.setHostname(CAMERA_MDNS_HOSTNAME);
        WiFi.begin(CAMERA_WIFI_SSID, CAMERA_WIFI_PASSWORD);
        staticOk = waitForWiFi(WIFI_STATIC_TIMEOUT_MS) && WiFi.localIP() == CAMERA_STATIC_IP;
      }
      if (!staticOk) {
        Serial.println("[WIFI WARN] IP tinh that bai -> quay ve DHCP de khong bi khoa mang.");
        WiFi.disconnect(false, false);
        delay(200);
        if (!connectDhcp(WIFI_CONNECT_TIMEOUT_MS)) {
          Serial.println("[WIFI ERROR] Khong ket noi lai duoc bang DHCP!");
          return false;
        }
      }
    }
  }

  Serial.printf("[WIFI] Da ket noi! IP: %s | GW: %s | RSSI: %d dBm | MAC: %s\n",
                WiFi.localIP().toString().c_str(), WiFi.gatewayIP().toString().c_str(), WiFi.RSSI(),
                WiFi.macAddress().c_str());
  wifi_disconnected_since_ms = 0;
  return true;
}

// Quang ba ten mien noi bo co dinh theo vai tro (parking-cam-entry.local / parking-cam-exit.local).
static void startMdns() {
#if CAMERA_USE_MDNS
  if (mdns_started) {
    MDNS.end();
    mdns_started = false;
  }
  if (!MDNS.begin(CAMERA_MDNS_HOSTNAME)) {
    Serial.println("[mDNS WARN] Khong khoi dong duoc mDNS.");
    return;
  }
  const String mac = WiFi.macAddress();
  MDNS.addService("http", "tcp", 80);
  MDNS.addService("mjpeg", "tcp", 81);
  MDNS.addServiceTxt("http", "tcp", "role", CAMERA_ROLE_ID);
  MDNS.addServiceTxt("http", "tcp", "mac", mac.c_str());
  mdns_started = true;
  Serial.printf("[mDNS] Da quang ba: http://%s.local (role=%s)\n", CAMERA_MDNS_HOSTNAME, CAMERA_ROLE_ID);
#endif
}

static void maintainWiFi() {
  const unsigned long now = millis();
  if (now - last_wifi_check_ms < WIFI_CHECK_INTERVAL_MS) {
    return;
  }
  last_wifi_check_ms = now;

  if (WiFi.status() == WL_CONNECTED) {
    if (wifi_disconnected_since_ms != 0) {
      Serial.printf("[WIFI] Da co lai mang! IP: %s\n", WiFi.localIP().toString().c_str());
      startMdns();  // IP co the da doi -> quang ba lai ten .local
    }
    wifi_disconnected_since_ms = 0;
    return;
  }

  if (wifi_disconnected_since_ms == 0) {
    wifi_disconnected_since_ms = now;
    Serial.println("[WIFI WARN] Mat ket noi Wi-Fi! Dang tu dong ket noi lai...");
  }

  WiFi.disconnect(false);
  WiFi.reconnect();

  if (now - wifi_disconnected_since_ms >= WIFI_REBOOT_TIMEOUT_MS) {
    Serial.println("[WIFI ERROR] Mat Wi-Fi qua 60 giay -> Tu dong khoi dong lai mach!");
    ESP.restart();
  }
}

void setup() {
  Serial.begin(115200);
  Serial.setDebugOutput(false);
  delay(300);
  Serial.printf("\n=== KHOI DONG %s ===\n", CAMERA_ROLE_NAME);

  initWatchdog();

  camera_config_t config = {};
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;
  config.pin_d0 = Y2_GPIO_NUM;
  config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;
  config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;
  config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;
  config.pin_d7 = Y9_GPIO_NUM;
  config.pin_xclk = XCLK_GPIO_NUM;
  config.pin_pclk = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;
  config.xclk_freq_hz = CAMERA_XCLK_FREQ_HZ;
  config.pixel_format = PIXFORMAT_JPEG;

  if (psramFound()) {
    // Tan dung PSRAM + Double Buffering (fb_count=2) + GRAB_LATEST (khong don frame cu)
    config.frame_size = CAMERA_FRAME_SIZE;
    config.jpeg_quality = CAMERA_JPEG_QUALITY;
    config.fb_location = CAMERA_FB_IN_PSRAM;
    config.fb_count = 2;
    config.grab_mode = CAMERA_GRAB_LATEST;
    Serial.printf("[CAM] Phat hien PSRAM: %u bytes (CAMERA_FB_IN_PSRAM, fb_count=2, GRAB_LATEST).\n",
                  ESP.getPsramSize());
  } else {
    config.frame_size = FRAMESIZE_VGA;
    config.jpeg_quality = 10;
    config.fb_location = CAMERA_FB_IN_DRAM;
    config.fb_count = 1;
    config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
    Serial.println("[CAM WARN] Khong thay PSRAM! Chay bang DRAM (VGA, fb_count=1).");
  }

#if defined(CAMERA_MODEL_ESP_EYE)
  pinMode(13, INPUT_PULLUP);
  pinMode(14, INPUT_PULLUP);
#endif

  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    Serial.printf("[CAM ERROR] Khoi tao camera that bai (0x%x). Tu dong khoi dong lai sau 3s...\n", err);
    delay(3000);
    ESP.restart();
  }

  sensor_t *s = esp_camera_sensor_get();
  if (s != nullptr) {
    // 1. SVGA 800x600 (neu co PSRAM) de lay net chi tiet hon, giu ty le 4:3 nhu webcam.
    if (psramFound()) {
      s->set_framesize(s, CAMERA_FRAME_SIZE);
    } else {
      s->set_framesize(s, FRAMESIZE_VGA);
    }
    s->set_quality(s, CAMERA_JPEG_QUALITY);

    // 2. Bat day du cac che do can bang sang, phoi sang & mau tu dong
    s->set_exposure_ctrl(s, 1);  // Bat AEC (Auto Exposure Control)
    s->set_aec2(s, 1);           // Bat AEC DSP / Night Mode bu sang moi truong thieu sang
    s->set_gain_ctrl(s, 1);      // Bat AGC (Auto Gain Control)
    s->set_whitebal(s, 1);       // Bat AWB (Auto White Balance)
    s->set_awb_gain(s, 1);       // Bat AWB Gain
    s->set_wb_mode(s, 0);        // Auto WB mode (tranh xung dot voi Manual AWB)
    s->set_bpc(s, 1);            // Khu diem chet den (Black Pixel Correction)
    s->set_wpc(s, 1);            // Khu diem chet trang (White Pixel Correction)
    s->set_raw_gma(s, 1);        // Hieu chinh Gamma tang chi tiet vung toi
    s->set_lenc(s, 1);           // Chong toi 4 goc ong kinh (Lens Correction)
    s->set_dcw(s, 1);            // Downsize EN
    s->set_special_effect(s, 0); // Khong ap hieu ung mau

    // 3. Thiet lap thong so anh giong webcam theo dung dong cam bien (s->id.PID)
    if (s->id.PID == OV3660_PID || s->id.PID == OV5640_PID) {
      // OV3660 / OV5640: Brightness [-3..3], Contrast [-3..3], AE Level [-5..5],
      // Gainceiling nhan gia tri thanh ghi [0..511] (16 = 1X, 320 ~= 20X, 511 ~= 32X).
      // Luu y: Truyen enum GAINCEILING_64X (=5) se khien tran gain gan bang 0 va anh rat toi!
      if (s->id.PID == OV3660_PID) {
        s->set_vflip(s, 1);
      }
      s->set_gainceiling(s, (gainceiling_t)320);  // ~20X: keo sang trong nha giong webcam nhung khong nhieu hat
      s->set_brightness(s, 1);                    // Tang sang nhe (+1), tranh mo duc nen nhu +2/+3
      s->set_contrast(s, 1);                      // Tang tuong phan (+1) cho anh co chieu sau & ro net
      s->set_ae_level(s, 4);                      // Nang muc phoi sang tu dong (+4) khi quay trong phong
      s->set_saturation(s, 0);                    // Mau sac tu nhien trung tinh
      s->set_sharpness(s, 2);                     // Tang do sac net (+2) cho chi tiet khuon mat & chu
      if (s->set_denoise != nullptr) {
        s->set_denoise(s, 2);                     // Khu nhieu hat vung toi ma van giu do net
      }
      Serial.printf("[CAM] Da ap cau hinh anh sac net cho cam bien OV3660/OV5640 (PID=0x%x).\n",
                    s->id.PID);
    } else if (s->id.PID == OV2640_PID) {
      // OV2640: Brightness [-2..2], Contrast [-2..2], AE Level [-2..2],
      // Gainceiling dung enum GAINCEILING_2X..GAINCEILING_128X.
      s->set_gainceiling(s, GAINCEILING_32X);     // Noi tran AGC len 32X cho phong thieu sang
      s->set_brightness(s, 1);                    // Tang bu sang (+1 trong dai -2..2)
      s->set_contrast(s, 1);                      // Tang tuong phan (+1) cho anh sac net giong webcam
      s->set_ae_level(s, 2);                      // Bu phoi sang toi da (+2 trong dai -2..2)
      s->set_saturation(s, 0);
      s->set_sharpness(s, 2);
      if (s->set_denoise != nullptr) {
        s->set_denoise(s, 2);
      }
      Serial.printf("[CAM] Da ap cau hinh anh sac net cho cam bien OV2640 (PID=0x%x).\n",
                    s->id.PID);
    } else {
      // Fallback an toan cho cac cam bien khac
      s->set_gainceiling(s, GAINCEILING_16X);
      s->set_brightness(s, 1);
      s->set_contrast(s, 1);
      s->set_ae_level(s, 2);
      s->set_saturation(s, 0);
      s->set_sharpness(s, 1);
      Serial.printf("[CAM] Da ap cau hinh mac dinh cho cam bien PID=0x%x.\n", s->id.PID);
    }

#if defined(CAMERA_MODEL_M5STACK_WIDE) || defined(CAMERA_MODEL_M5STACK_ESP32CAM)
    s->set_vflip(s, 1);
    s->set_hmirror(s, 1);
#endif

#if defined(CAMERA_MODEL_ESP32S3_EYE)
    s->set_vflip(s, 1);
#endif
  }

#if defined(LED_GPIO_NUM)
  setupLedFlash();
#endif

  if (strcmp(CAMERA_WIFI_SSID, "YOUR_WIFI_NAME") == 0 || strlen(CAMERA_WIFI_SSID) == 0) {
    Serial.println("[CONFIG ERROR] Hay dien CAMERA_WIFI_SSID va CAMERA_WIFI_PASSWORD trong wifi_credentials.h!");
    return;
  }

  if (!connectWiFi()) {
    Serial.println("[WIFI ERROR] Khoi dong lai sau 3s de thu ket noi lai...");
    delay(3000);
    ESP.restart();
  }

  startCameraServer();
  startMdns();

  Serial.printf("Camera Ready! Web UI: http://%s | Stream: http://%s:81/stream\n",
                WiFi.localIP().toString().c_str(), WiFi.localIP().toString().c_str());
  Serial.printf("Ten co dinh: http://%s.local | Stream: http://%s.local:81/stream\n",
                CAMERA_MDNS_HOSTNAME, CAMERA_MDNS_HOSTNAME);
}

void loop() {
  feedWatchdog();
  maintainWiFi();
  delay(200);
}
