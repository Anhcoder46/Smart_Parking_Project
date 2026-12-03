import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CarFront,
  Clock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import BarrierStatusCard from '../components/control/BarrierStatusCard.jsx';
import CameraViewportCard from '../components/control/CameraViewportCard.jsx';
import LatestScanCard from '../components/control/LatestScanCard.jsx';
import LiveEventFeed from '../components/control/LiveEventFeed.jsx';
import ScanLightboxModal from '../components/control/ScanLightboxModal.jsx';
import { useAlertSound } from '../hooks/useAlertSound.js';
import { useLiveGateState } from '../hooks/useLiveGateState.js';
import { extractApiError, fetchBarrierStatus, sendBarrierCommand } from '../services/api.js';
import { formatVnTime } from '../utils/dateTime.js';
import { formatLicensePlate } from '../utils/licensePlate.js';

const BARRIER_OPEN_DURATION_MS = 5000;
const BARRIER_ALERT_HOLD_MS = 5000;

// Dọn các khóa cache URL luồng/tunnel cũ (nếu có từ bản build trước) để không giữ link chết.
const STALE_URL_KEY_PATTERN = /(camera|stream|tunnel|bridge).*(url|base|host)/i;

function purgeStaleStreamCache() {
  if (typeof window === 'undefined') return;
  for (const store of [window.localStorage, window.sessionStorage]) {
    try {
      Object.keys(store)
        .filter((key) => STALE_URL_KEY_PATTERN.test(key))
        .forEach((key) => store.removeItem(key));
    } catch {
      /* Trình duyệt chặn storage: bỏ qua */
    }
  }
}

const FALLBACK_AI_STREAM_BASE_URL = (
  import.meta.env.VITE_AI_STREAM_URL || 'http://127.0.0.1:5055'
).replace(/\/+$/, '');

function resolveFaceVerdict(scan) {
  if (!scan) {
    return {
      label: 'Đang chờ phương tiện',
      tone: 'is-waiting',
      icon: Clock,
    };
  }
  if (scan.face_match === false || scan.control_status === 'face_mismatch') {
    return {
      label: 'Cảnh báo sai mặt',
      tone: 'is-mismatch',
      icon: ShieldAlert,
    };
  }
  if (scan.is_authorized || scan.face_match === true) {
    return {
      label: 'Khớp khuôn mặt',
      tone: 'is-matched',
      icon: ShieldCheck,
    };
  }
  return {
    label: 'Chưa xác thực',
    tone: 'is-waiting',
    icon: ShieldAlert,
  };
}

export default function ControlStationPage({ realtime, onNavigate, onNotify }) {
  const [lane, setLane] = useState('entry'); // 'entry' | 'exit'
  const [scanTab, setScanTab] = useState('entry');
  const [lightboxScan, setLightboxScan] = useState(null);
  const [now, setNow] = useState(() => new Date());

  const [barrier, setBarrier] = useState({
    state: 'idle', // 'idle' | 'open' | 'alert'
    source: 'realtime', // 'realtime' | 'hardware' | 'simulation'
    remainingMs: 0,
    note: '',
  });
  const [hardwareStatus, setHardwareStatus] = useState({
    bridgeRunning: false,
    connected: false,
    port: null,
    mode: 'checking',
    detail: 'Đang kiểm tra cầu nối Arduino…',
  });
  const [pendingBarrierAction, setPendingBarrierAction] = useState(null);

  const barrierTimerRef = useRef(null);
  const barrierTickRef = useRef(null);

  const { soundEnabled, toggleSound, playAlertBeep } = useAlertSound();

  const clearBarrierTimers = useCallback(() => {
    window.clearTimeout(barrierTimerRef.current);
    window.clearInterval(barrierTickRef.current);
  }, []);

  const triggerBarrierOpen = useCallback(
    (source, note) => {
      clearBarrierTimers();
      const startedAt = Date.now();
      const deadline = startedAt + BARRIER_OPEN_DURATION_MS;

      setBarrier({
        state: 'open',
        source,
        remainingMs: BARRIER_OPEN_DURATION_MS,
        note,
      });

      barrierTickRef.current = window.setInterval(() => {
        const left = Math.max(0, deadline - Date.now());
        setBarrier((prev) => (prev.state === 'open' ? { ...prev, remainingMs: left } : prev));
        if (left <= 0) {
          window.clearInterval(barrierTickRef.current);
        }
      }, 100);

      barrierTimerRef.current = window.setTimeout(() => {
        clearBarrierTimers();
        setBarrier({
          state: 'idle',
          source: 'realtime',
          remainingMs: 0,
          note: '',
        });
      }, BARRIER_OPEN_DURATION_MS);
    },
    [clearBarrierTimers],
  );

  const triggerBarrierAlert = useCallback(
    (source, note) => {
      clearBarrierTimers();
      setBarrier({
        state: 'alert',
        source,
        remainingMs: 0,
        note,
      });
      barrierTimerRef.current = window.setTimeout(() => {
        setBarrier({
          state: 'idle',
          source: 'realtime',
          remainingMs: 0,
          note: '',
        });
      }, BARRIER_ALERT_HOLD_MS);
    },
    [clearBarrierTimers],
  );

  const handleCloseBarrier = useCallback(() => {
    clearBarrierTimers();
    setBarrier({
      state: 'idle',
      source: 'simulation',
      remainingMs: 0,
      note: 'Thanh chắn đang đóng (điều khiển mô phỏng trên giao diện).',
    });
  }, [clearBarrierTimers]);

  const loadBarrierHardwareStatus = useCallback(async ({ signal } = {}) => {
    try {
      const data = await fetchBarrierStatus({ signal });
      if (signal?.aborted) return;
      setHardwareStatus(data);
    } catch (hwErr) {
      if (signal?.aborted) return;
      const parsed = extractApiError(hwErr);
      if (!parsed) return;
      setHardwareStatus({
        bridgeRunning: false,
        connected: false,
        port: null,
        mode: 'offline',
        detail: parsed.message,
      });
    }
  }, []);

  const handleManualBarrierAction = useCallback(
    async (action) => {
      if (pendingBarrierAction) return;
      setPendingBarrierAction(action);

      try {
        const data = await sendBarrierCommand(action);
        const hw = data?.hardware || null;
        if (hw) {
          setHardwareStatus(hw);
        }

        if (data?.ok && hw?.connected) {
          const portLabel = hw.port || 'COM';
          if (action === 'open') {
            triggerBarrierOpen(
              'hardware',
              `Đã mở barie thật trên Arduino (${portLabel}) — tự đóng sau 5 giây.`,
            );
            onNotify?.({
              type: 'success',
              message: `Đã gửi lệnh MỞ barie 5s tới Arduino (${portLabel}).`,
            });
          } else if (action === 'close') {
            clearBarrierTimers();
            setBarrier({
              state: 'idle',
              source: 'hardware',
              remainingMs: 0,
              note: `Đã đóng barie và tắt còi trên Arduino (${portLabel}).`,
            });
            onNotify?.({
              type: 'success',
              message: `Đã gửi lệnh ĐÓNG barie & tắt còi tới Arduino (${portLabel}).`,
            });
          } else if (action === 'alert') {
            playAlertBeep();
            triggerBarrierAlert(
              'hardware',
              `Đã kích hoạt còi cảnh báo 5 giây trên Arduino (${portLabel}) — giữ barie đóng.`,
            );
            onNotify?.({
              type: 'error',
              message: `Đã kích hoạt còi CẢNH BÁO 5s trên Arduino (${portLabel}).`,
            });
          }
          return;
        }

        const reason = hw?.detail || 'Không kết nối được Arduino qua cổng COM.';
        if (action === 'open') {
          triggerBarrierOpen(
            'simulation',
            'Đang mô phỏng mở thanh chắn trên trình duyệt trong 5 giây.',
          );
        } else if (action === 'close') {
          handleCloseBarrier();
        } else if (action === 'alert') {
          playAlertBeep();
          triggerBarrierAlert(
            'simulation',
            'Đang mô phỏng cảnh báo FACE_MISMATCH — thanh chắn giữ đóng.',
          );
        }
        onNotify?.({
          type: 'error',
          message: `${reason} Đang hiển thị mô phỏng trên giao diện.`,
        });
      } catch (err) {
        const parsed = extractApiError(err);
        if (action === 'open') {
          triggerBarrierOpen(
            'simulation',
            'Đang mô phỏng mở thanh chắn trên trình duyệt trong 5 giây.',
          );
        } else if (action === 'close') {
          handleCloseBarrier();
        } else if (action === 'alert') {
          playAlertBeep();
          triggerBarrierAlert(
            'simulation',
            'Đang mô phỏng cảnh báo FACE_MISMATCH — thanh chắn giữ đóng.',
          );
        }
        onNotify?.({
          type: 'error',
          message: `${parsed?.message || 'Lỗi gửi lệnh điều khiển barie.'} Đang hiển thị mô phỏng trên giao diện.`,
        });
      } finally {
        setPendingBarrierAction(null);
      }
    },
    [
      clearBarrierTimers,
      handleCloseBarrier,
      onNotify,
      pendingBarrierAction,
      playAlertBeep,
      triggerBarrierAlert,
      triggerBarrierOpen,
    ],
  );

  const handleParkingEvent = useCallback(
    (row) => {
      const plate = row.license_plate ? formatLicensePlate(row.license_plate) : 'Không rõ biển số';
      const dirLabel = row.direction === 'exit' ? 'Lối ra' : 'Lối vào';

      if (row.direction === 'entry' || row.direction === 'exit') {
        setScanTab(row.direction);
      }

      if (row.is_authorized) {
        triggerBarrierOpen(
          'realtime',
          `Đã xác thực ${plate} tại ${dirLabel} — mở barie mô phỏng trong 5 giây.`,
        );
        onNotify?.({
          type: 'success',
          message: `${dirLabel}: Xe ${plate} hợp lệ, đồng bộ mở thanh chắn.`,
        });
      } else {
        const isMismatch = row.face_match === false;
        if (isMismatch) {
          playAlertBeep();
        }
        triggerBarrierAlert(
          'realtime',
          isMismatch
            ? `Cảnh báo FACE_MISMATCH tại ${dirLabel} (${plate}) — giữ thanh chắn đóng.`
            : `Từ chối mở barie cho ${plate} tại ${dirLabel}.`,
        );
        onNotify?.({
          type: 'error',
          message: isMismatch
            ? `Cảnh báo sai khuôn mặt (FACE_MISMATCH): ${plate} tại ${dirLabel}.`
            : `Từ chối lượt xe ${plate} tại ${dirLabel}.`,
        });
      }
    },
    [onNotify, playAlertBeep, triggerBarrierAlert, triggerBarrierOpen],
  );

  const handleSecurityAlert = useCallback(
    (sysRow) => {
      playAlertBeep();
      triggerBarrierAlert(
        'realtime',
        sysRow?.description || 'Phát hiện cảnh báo an ninh FACE_MISMATCH từ hệ thống.',
      );
    },
    [playAlertBeep, triggerBarrierAlert],
  );

  const {
    gateState,
    loading,
    isRefreshing,
    error,
    apiStatus,
    apiStatusDetail,
    realtimeSubscribed,
    refresh,
    refreshSignedUrls,
  } = useLiveGateState({
    onParkingEvent: handleParkingEvent,
    onSecurityAlert: handleSecurityAlert,
  });

  useEffect(() => {
    const hwController = new AbortController();
    loadBarrierHardwareStatus({ signal: hwController.signal });
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => {
      hwController.abort();
      window.clearInterval(timer);
      clearBarrierTimers();
    };
  }, [clearBarrierTimers, loadBarrierHardwareStatus]);

  useEffect(() => {
    if (!gateState.aiStreamUrl) return undefined;
    const controller = new AbortController();
    loadBarrierHardwareStatus({ signal: controller.signal });
    return () => controller.abort();
  }, [gateState.aiStreamUrl, loadBarrierHardwareStatus]);

  const handleRefreshAll = useCallback(() => {
    refresh();
    loadBarrierHardwareStatus();
  }, [loadBarrierHardwareStatus, refresh]);

  const handleLaneSwitch = (nextLane) => {
    setLane(nextLane);
    setScanTab(nextLane);
  };

  const isRealtimeOnline = apiStatus === 'connected' && (realtime || realtimeSubscribed);
  const statusPillClass =
    apiStatus === 'connected'
      ? 'is-online'
      : apiStatus === 'checking'
        ? 'is-checking'
        : 'is-offline';

  const statusLabel =
    apiStatus === 'connected'
      ? isRealtimeOnline
        ? 'Realtime & API trực tuyến'
        : 'API trực tuyến'
      : apiStatus === 'checking'
        ? 'Đang kiểm tra API…'
        : 'Mất kết nối API';

  const latestScan =
    gateState.latestByDirection?.[lane] || gateState.latestOverall || null;
  const verdict = resolveFaceVerdict(latestScan);
  const VerdictIcon = verdict.icon;

  const latestPlateText = latestScan?.license_plate
    ? formatLicensePlate(latestScan.license_plate)
    : 'CHỜ QUÉT';

  const activeStreamBaseUrl = (
    gateState.aiStreamUrl || FALLBACK_AI_STREAM_BASE_URL
  ).replace(/\/+$/, '');
  const faceAiStreamUrl = `${activeStreamBaseUrl}/stream/face`;
  const plateAiStreamUrl = `${activeStreamBaseUrl}/stream/plate`;
  const faceSnapshotUrl = `${activeStreamBaseUrl}/snapshot/face`;
  const plateSnapshotUrl = `${activeStreamBaseUrl}/snapshot/plate`;

  return (
    <div className="page-stack control-station-page">
      <header className="control-header">
        <div className="activity-header-left">
          <div className="activity-breadcrumb">
            <span>Vận hành</span>
            <span>/</span>
            <span>Trực tiếp</span>
          </div>
          <h1>Trạm kiểm soát</h1>
          <p>
            Giám sát luồng camera trực tiếp, trạng thái thanh chắn và ảnh xác thực mới nhất.
          </p>
        </div>

        <div className="control-header-actions">
          <div className="lane-segmented" role="group" aria-label="Chọn làn giám sát">
            <button
              type="button"
              className={`lane-seg-btn ${lane === 'entry' ? 'is-active is-entry' : ''}`}
              aria-pressed={lane === 'entry'}
              onClick={() => handleLaneSwitch('entry')}
            >
              <ArrowDownLeft size={14} />
              <span>Lối vào</span>
            </button>
            <button
              type="button"
              className={`lane-seg-btn ${lane === 'exit' ? 'is-active is-exit' : ''}`}
              aria-pressed={lane === 'exit'}
              onClick={() => handleLaneSwitch('exit')}
            >
              <ArrowUpRight size={14} />
              <span>Lối ra</span>
            </button>
          </div>

          <div
            className={`activity-status-pill has-tooltip tabular-nums ${statusPillClass}`}
            data-tooltip={apiStatusDetail}
            aria-label={`${statusLabel} - ${formatVnTime(now)}`}
          >
            <span className="activity-status-dot" aria-hidden="true" />
            <span>{statusLabel}</span>
            <span className="control-pill-sep" aria-hidden="true">·</span>
            <strong className="control-pill-clock">{formatVnTime(now)}</strong>
          </div>

          <button
            type="button"
            className={`activity-icon-btn has-tooltip ${soundEnabled ? 'is-sound-on' : ''}`}
            data-tooltip={
              soundEnabled
                ? 'Đang bật âm thanh cảnh báo FACE_MISMATCH'
                : 'Đang tắt âm thanh cảnh báo'
            }
            aria-label={soundEnabled ? 'Tắt âm thanh cảnh báo' : 'Bật âm thanh cảnh báo'}
            aria-pressed={soundEnabled}
            onClick={toggleSound}
          >
            {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>

          <button
            type="button"
            className="activity-icon-btn has-tooltip"
            data-tooltip="Làm mới dữ liệu trạm kiểm soát"
            aria-label="Làm mới dữ liệu trạm kiểm soát"
            disabled={isRefreshing}
            onClick={handleRefreshAll}
          >
            <RefreshCw size={16} className={isRefreshing ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      {error && (
        <div className="control-inline-error" role="alert">
          <WifiOff size={16} />
          <span>{error.message}</span>
          <button type="button" onClick={handleRefreshAll}>
            Thử lại
          </button>
        </div>
      )}

      <div className="control-bento-grid">
        <div className="control-primary-area">
          <div className="control-cameras-grid">
            <CameraViewportCard
              indexLabel="01"
              title="Camera khuôn mặt"
              role="face"
              lane={lane}
              streamUrl={faceAiStreamUrl}
              snapshotUrl={faceSnapshotUrl}
              onNotify={onNotify}
              onRefreshSource={refresh}
            />
            <CameraViewportCard
              indexLabel="02"
              title="Camera biển số"
              role="plate"
              lane={lane}
              streamUrl={plateAiStreamUrl}
              snapshotUrl={plateSnapshotUrl}
              onNotify={onNotify}
              onRefreshSource={refresh}
            />
          </div>

          <section className="detection-strip" aria-label="Kết quả quét tức thì">
            <div className="detection-strip-item is-plate">
              <span className="detection-label">
                Biển số ({lane === 'entry' ? 'Lối vào' : 'Lối ra'})
              </span>
              <div className="detection-plate-row">
                <strong className="detection-plate-badge tabular-nums">{latestPlateText}</strong>
                {latestScan?.plate_confidence != null && (
                  <span className="detection-ocr-pill tabular-nums">
                    OCR {Number(latestScan.plate_confidence).toFixed(1)}%
                  </span>
                )}
              </div>
            </div>

            <div className="detection-strip-item">
              <span className="detection-label">Đối chiếu khuôn mặt</span>
              <span className={`detection-verdict-pill ${verdict.tone}`}>
                <VerdictIcon size={14} />
                <span>{verdict.label}</span>
              </span>
            </div>

            <div className="detection-strip-item">
              <span className="detection-label">Thời điểm quét</span>
              <strong className="detection-value tabular-nums">
                {latestScan?.created_at ? formatVnTime(latestScan.created_at) : '—'}
              </strong>
            </div>

            <div className="detection-strip-item is-parked">
              <span className="detection-label">Xe đang gửi trong bãi</span>
              <strong className="detection-parked-value tabular-nums">
                <CarFront size={15} />
                <span>
                  {gateState.parkedCount} / {gateState.maxCapacity} xe
                </span>
              </strong>
            </div>
          </section>
        </div>

        <div className="control-barrier-area">
          <BarrierStatusCard
            state={barrier.state}
            source={barrier.source}
            remainingMs={barrier.remainingMs}
            totalMs={BARRIER_OPEN_DURATION_MS}
            statusNote={barrier.note}
            hardwareStatus={hardwareStatus}
            pendingAction={pendingBarrierAction}
            onSimulateOpen={() => handleManualBarrierAction('open')}
            onSimulateClose={() => handleManualBarrierAction('close')}
            onSimulateAlert={() => handleManualBarrierAction('alert')}
          />
        </div>

        <div className="control-feed-area">
          <LiveEventFeed
            items={gateState.recentFeed}
            loading={loading}
            onSelectItem={setLightboxScan}
            onViewAll={() => onNavigate?.('activity')}
          />
        </div>

        <div className="control-scan-area">
          <LatestScanCard
            tab={scanTab}
            onTabChange={setScanTab}
            entryScan={gateState.latestByDirection?.entry}
            exitScan={gateState.latestByDirection?.exit}
            loading={loading}
            onOpenLightbox={setLightboxScan}
            onRefreshSignedUrls={refreshSignedUrls}
          />
        </div>
      </div>

      <ScanLightboxModal scan={lightboxScan} onClose={() => setLightboxScan(null)} />
    </div>
  );
}
