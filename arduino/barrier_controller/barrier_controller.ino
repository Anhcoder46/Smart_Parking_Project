/*
 * ============================================================================
 * SMART PARKING - ARDUINO UNO R3 BARRIER & BUZZER CONTROLLER (UART)
 * ============================================================================
 * Nhận lệnh từ máy tính (Python / dual_camera.py) qua UART để điều khiển
 * barie (servo) và còi cảnh báo. TOÀN BỘ dùng millis(), KHÔNG dùng delay(),
 * nên Arduino luôn nhận được lệnh UART mới ngay lập tức, kể cả khi đang
 * mở barie hoặc đang kêu còi.
 *
 * ----------------------------------------------------------------------------
 * SƠ ĐỒ CHÂN (PINOUT)
 * ----------------------------------------------------------------------------
 *  Servo (barie, ví dụ SG90 / MG90S)
 *    - Dây tín hiệu (Cam / Vàng) -> D9
 *    - Dây nguồn  (Đỏ)           -> 5V   (nếu servo giật / Arduino reset khi servo quay:
 *                                          cấp 5V riêng cho servo, 1A trở lên)
 *    - Dây đất    (Nâu / Đen)    -> GND  (BẮT BUỘC nối chung GND với Arduino)
 *
 *  Còi buzzer 2 chân 5V (loại buzzer chủ động - active, có mạch dao động bên trong)
 *    - Chân (+) (chân dài)       -> D8
 *    - Chân (-) (chân ngắn)      -> GND
 *    (Nếu còi ăn dòng > 20 mA: điều khiển qua transistor NPN, ví dụ 2N2222/S8050:
 *     D8 -> điện trở 1k -> chân B; E -> GND; C -> chân (-) của còi; chân (+) còi -> 5V.)
 *
 *  UART (USB Type-B của Arduino Uno R3): 115200 baud, kết thúc mỗi lệnh bằng '\n'.
 *  Phải trùng với ARDUINO_BAUD_RATE trong config.py / .env.
 *
 * ----------------------------------------------------------------------------
 * BỘ LỆNH UART (mỗi lệnh kết thúc bằng '\n'; không phân biệt hoa/thường)
 * ----------------------------------------------------------------------------
 *  OPEN_BARRIER   Mở barie (servo 90 độ), tự đóng sau OPEN_DURATION_MS (5 giây).
 *                 Gửi lại lệnh khi đang mở -> tính lại thời gian đóng từ đầu.
 *  CLOSE_BARRIER  Đóng barie ngay lập tức (servo 0 độ).
 *  ALERT_BEEP     Giữ/đóng barie và cho còi kêu LIÊN TỤC đúng 5 giây (ALERT_DURATION_MS)
 *                 rồi tự tắt. Gửi lại khi đang kêu -> tính lại 5 giây từ đầu.
 *  STOP_BEEP      Tắt còi ngay (không ảnh hưởng barie).
 *  STATUS         In trạng thái hiện tại để kiểm tra.
 *
 *  Lệnh tương thích ngược với phiên bản Python cũ (dual_camera.py / dashboard):
 *    OPEN, MANUAL_OPEN -> OPEN_BARRIER      CLOSE -> CLOSE_BARRIER
 *    ALARM, ALARM_ON   -> ALERT_BEEP        RESET_ALARM -> STOP_BEEP
 *
 * PHẢN HỒI (Arduino -> máy tính, mỗi dòng kết thúc '\n'):
 *    READY                      sau khi khởi động
 *    OK:<LỆNH>                  đã nhận & thực thi lệnh
 *    EVT:BARRIER_CLOSED         barie vừa tự đóng xong (hết thời gian mở)
 *    EVT:BEEP_END               còi vừa hết 5 giây
 *    ERR:UNKNOWN:<nội dung>     lệnh không hợp lệ
 *    ERR:TOO_LONG               lệnh dài quá giới hạn (bị bỏ qua)
 *
 * ----------------------------------------------------------------------------
 * CÁCH TEST NHANH QUA SERIAL MONITOR (Arduino IDE)
 * ----------------------------------------------------------------------------
 *  1. Chọn Board: Arduino Uno, chọn đúng Port, bấm Upload.
 *  2. Mở Tools -> Serial Monitor (Ctrl+Shift+M).
 *  3. Góc dưới bên phải: chọn "Newline" (hoặc "Both NL & CR") và tốc độ "115200 baud".
 *  4. Phải thấy dòng "READY". Lần lượt gõ lệnh rồi nhấn Enter:
 *       OPEN_BARRIER   -> servo quay 90 độ, tự về 0 độ sau 5 giây ("EVT:BARRIER_CLOSED")
 *       CLOSE_BARRIER  -> servo về 0 độ ngay
 *       ALERT_BEEP     -> còi kêu liên tục 5 giây rồi tự tắt ("EVT:BEEP_END")
 *       Trong lúc còi đang kêu gõ OPEN_BARRIER -> barie vẫn mở ngay (Arduino không bị treo)
 *       STATUS         -> in trạng thái barie / còi
 *  5. Nếu không thấy gì: kiểm tra baud 115200, chế độ Newline và dây GND chung.
 * ============================================================================
 */

#include <Servo.h>

// ----------------------------- CẤU HÌNH -------------------------------------
const uint8_t SERVO_PIN = 9;    // D9: tín hiệu servo
const uint8_t BUZZER_PIN = 8;   // D8: còi buzzer 5V (HIGH = kêu)

const int CLOSED_ANGLE = 0;     // góc barie đóng (chỉnh nếu lắp ngược)
const int OPEN_ANGLE = 90;      // góc barie mở

const unsigned long OPEN_DURATION_MS = 5000;   // barie tự đóng sau 5 giây
const unsigned long ALERT_DURATION_MS = 5000;  // còi ALERT_BEEP kêu đúng 5 giây
const unsigned long OPEN_BEEP_MS = 150;        // bíp ngắn xác nhận khi mở barie (đặt 0 để tắt)

const unsigned long SERIAL_BAUD = 115200;
const uint8_t COMMAND_BUFFER_SIZE = 24;

// ----------------------------- TRẠNG THÁI -----------------------------------
Servo barrierServo;

char commandBuffer[COMMAND_BUFFER_SIZE];
uint8_t commandLength = 0;
bool commandOverflow = false;

bool barrierIsOpen = false;
unsigned long barrierOpenedAt = 0;

bool alertActive = false;      // true khi còi đang kêu liên tục 5 giây
unsigned long alertStartedAt = 0;

bool confirmBeepActive = false;  // bíp ngắn xác nhận khi mở barie
unsigned long confirmBeepStartedAt = 0;

// ----------------------------- ĐIỀU KHIỂN -----------------------------------
void setBuzzer(bool on) {
  digitalWrite(BUZZER_PIN, on ? HIGH : LOW);
}

void closeBarrier() {
  barrierServo.write(CLOSED_ANGLE);
  barrierIsOpen = false;
}

void openBarrier() {
  // Lượt nhận diện hợp lệ tiếp theo phải tắt còi cảnh báo đang hoạt động.
  alertActive = false;
  confirmBeepActive = false;
  setBuzzer(false);
  barrierServo.write(OPEN_ANGLE);
  barrierIsOpen = true;
  barrierOpenedAt = millis();
  if (OPEN_BEEP_MS > 0 && !alertActive) {
    confirmBeepActive = true;
    confirmBeepStartedAt = millis();
    setBuzzer(true);
  }
}

void startAlertBeep() {
  closeBarrier();                 // giữ nguyên trạng thái ĐÓNG barie
  confirmBeepActive = false;
  alertActive = true;
  alertStartedAt = millis();
  setBuzzer(true);
}

void stopBeep() {
  alertActive = false;
  confirmBeepActive = false;
  setBuzzer(false);
}

void printStatus() {
  Serial.print(F("STATUS:BARRIER="));
  Serial.print(barrierIsOpen ? F("OPEN") : F("CLOSED"));
  Serial.print(F(",BEEP="));
  Serial.println(alertActive ? F("ON") : F("OFF"));
}

// ----------------------------- XỬ LÝ LỆNH -----------------------------------
void processCommand(char *command) {
  // Cắt khoảng trắng đầu/cuối và đổi sang chữ HOA
  while (*command == ' ' || *command == '\t') command++;
  size_t len = strlen(command);
  while (len > 0 && (command[len - 1] == ' ' || command[len - 1] == '\t')) {
    command[--len] = '\0';
  }
  for (size_t i = 0; i < len; i++) {
    if (command[i] >= 'a' && command[i] <= 'z') command[i] -= 32;
  }
  if (len == 0) return;

  if (strcmp(command, "OPEN_BARRIER") == 0 || strcmp(command, "OPEN") == 0 ||
      strcmp(command, "MANUAL_OPEN") == 0) {
    openBarrier();
    Serial.println(F("OK:OPEN_BARRIER"));
  } else if (strcmp(command, "CLOSE_BARRIER") == 0 || strcmp(command, "CLOSE") == 0) {
    closeBarrier();
    Serial.println(F("OK:CLOSE_BARRIER"));
  } else if (strcmp(command, "ALERT_BEEP") == 0 || strcmp(command, "ALARM") == 0 ||
             strcmp(command, "ALARM_ON") == 0) {
    startAlertBeep();
    Serial.println(F("OK:ALERT_BEEP"));
  } else if (strcmp(command, "STOP_BEEP") == 0 || strcmp(command, "RESET_ALARM") == 0) {
    stopBeep();
    Serial.println(F("OK:STOP_BEEP"));
  } else if (strcmp(command, "STATUS") == 0) {
    printStatus();
  } else {
    Serial.print(F("ERR:UNKNOWN:"));
    Serial.println(command);
  }
}

// Đọc UART không chặn: ghép từng ký tự, gặp '\n' (hoặc '\r') thì xử lý lệnh
void readSerialCommands() {
  while (Serial.available() > 0) {
    char incoming = static_cast<char>(Serial.read());
    if (incoming == '\n' || incoming == '\r') {
      if (commandOverflow) {
        Serial.println(F("ERR:TOO_LONG"));
      } else if (commandLength > 0) {
        commandBuffer[commandLength] = '\0';
        processCommand(commandBuffer);
      }
      commandLength = 0;
      commandOverflow = false;
    } else if (commandLength < COMMAND_BUFFER_SIZE - 1) {
      commandBuffer[commandLength++] = incoming;
    } else {
      commandOverflow = true;  // lệnh quá dài: bỏ qua đến hết dòng
    }
  }
}

// ----------------------------- BỘ ĐẾM millis() ------------------------------
// (unsigned long trừ nhau => đúng kể cả khi millis() tràn sau ~49 ngày)
void updateTimers() {
  const unsigned long now = millis();

  // Barie tự đóng sau OPEN_DURATION_MS
  if (barrierIsOpen && (now - barrierOpenedAt >= OPEN_DURATION_MS)) {
    closeBarrier();
    Serial.println(F("EVT:BARRIER_CLOSED"));
  }

  // Còi ALERT_BEEP kêu liên tục đúng ALERT_DURATION_MS (5 giây)
  if (alertActive && (now - alertStartedAt >= ALERT_DURATION_MS)) {
    alertActive = false;
    setBuzzer(false);
    Serial.println(F("EVT:BEEP_END"));
  }

  // Bíp ngắn xác nhận mở barie
  if (confirmBeepActive && (now - confirmBeepStartedAt >= OPEN_BEEP_MS)) {
    confirmBeepActive = false;
    if (!alertActive) setBuzzer(false);
  }
}

// ----------------------------- SETUP / LOOP ---------------------------------
void setup() {
  pinMode(BUZZER_PIN, OUTPUT);
  setBuzzer(false);

  Serial.begin(SERIAL_BAUD);
  barrierServo.attach(SERVO_PIN);
  closeBarrier();

  Serial.println(F("READY"));
}

void loop() {
  readSerialCommands();  // luôn nhận lệnh mới ngay lập tức
  updateTimers();        // barie & còi chạy hoàn toàn bằng millis(), không có delay()
}
