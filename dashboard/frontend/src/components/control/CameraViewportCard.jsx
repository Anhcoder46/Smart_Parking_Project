import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  FlipHorizontal2,
  Maximize2,
  Minimize2,
  RefreshCw,
  WifiOff,
} from 'lucide-react';

const MJPEG_CONNECT_FALLBACK_MS = 4500;
const SNAPSHOT_POLL_INTERVAL_MS = 250;
const SNAPSHOT_RETRY_DELAY_MS = 600;
const SNAPSHOT_MAX_CONSECUTIVE_ERRORS = 3;
const BRIDGE_HEALTH_POLL_MS = 6000;
const BRIDGE_HEALTH_TIMEOUT_MS = 7000;

function isMixedContentUrl(url) {
  if (typeof window === 'undefined' || !url) return false;
  if (window.location.protocol !== 'https:') return false;
  try {
    const parsed = new URL(url, window.location.href);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    return parsed.protocol === 'http:' && !isLocal;
  } catch {
    return false;
  }
}

function deriveSnapshotUrl(streamUrl, snapshotUrl) {
  const explicit = String(snapshotUrl || '').trim();
  if (explicit) return explicit;
  const trimmed = String(streamUrl || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/stream\/(face|plate)(\?.*)?$/i, '/snapshot/$1$2');
}

function appendQueryParam(url, key, value) {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}${key}=${encodeURIComponent(String(value))}`;
}

function buildSnapshotFilename(indexLabel) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `smart-parking-cam${indexLabel}-${stamp}.png`;
}

export default function CameraViewportCard({
  indexLabel,
  title,
  role,
  lane,
  streamUrl = '',
  snapshotUrl = '',
  onNotify,
  onRefreshSource,
}) {
  const [networkState, setNetworkState] = useState('connecting'); // 'connecting' | 'live' | 'error'
  const [transportMode, setTransportMode] = useState('mjpeg'); // 'mjpeg' | 'snapshot'
  const [snapshotSrc, setSnapshotSrc] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [mirrored, setMirrored] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // Chẩn đoán 2 tầng: Bridge/Tunnel (máy trạm :5055) và ESP32-S3 CAM (mạch camera trong LAN)
  const [bridgeHealth, setBridgeHealth] = useState({ state: 'unknown', camera: null }); // 'unknown' | 'ok' | 'down'

  const cardRef = useRef(null);
  const imgRef = useRef(null);

  const trimmedUrl = streamUrl.trim();
  const resolvedSnapshotUrl = useMemo(
    () => deriveSnapshotUrl(trimmedUrl, snapshotUrl),
    [trimmedUrl, snapshotUrl],
  );
  const mixedContentBlocked = isMixedContentUrl(trimmedUrl);
  const bridgeBaseUrl = useMemo(
    () => trimmedUrl.replace(/\/stream\/(face|plate)(\?.*)?$/i, ''),
    [trimmedUrl],
  );
  const canUseSnapshotFallback = Boolean(
    resolvedSnapshotUrl && !isMixedContentUrl(resolvedSnapshotUrl),
  );

  useEffect(() => {
    setTransportMode('mjpeg');
    setSnapshotSrc('');
    if (!trimmedUrl || mixedContentBlocked) {
      setNetworkState('error');
      return;
    }
    setNetworkState('connecting');
  }, [trimmedUrl, resolvedSnapshotUrl, mixedContentBlocked, reloadNonce]);

  // Mobile browsers (especially iOS Safari) often stall on infinite MJPEG over HTTP/2 tunnels.
  // Fall back to snapshot polling if MJPEG does not deliver its first frame in time.
  useEffect(() => {
    if (
      transportMode !== 'mjpeg' ||
      networkState !== 'connecting' ||
      !trimmedUrl ||
      mixedContentBlocked ||
      !canUseSnapshotFallback
    ) {
      return undefined;
    }

    const timer = window.setTimeout(() => {
      setTransportMode('snapshot');
    }, MJPEG_CONNECT_FALLBACK_MS);

    return () => window.clearTimeout(timer);
  }, [transportMode, networkState, trimmedUrl, mixedContentBlocked, canUseSnapshotFallback]);

  // Snapshot fallback polling loop (offscreen preload to avoid flicker)
  useEffect(() => {
    if (
      transportMode !== 'snapshot' ||
      !canUseSnapshotFallback ||
      networkState === 'error'
    ) {
      return undefined;
    }

    let cancelled = false;
    let timerId = null;
    let activeImg = null;
    let consecutiveErrors = 0;

    const scheduleNext = (delayMs) => {
      if (cancelled) return;
      window.clearTimeout(timerId);
      timerId = window.setTimeout(loadNextFrame, delayMs);
    };

    const loadNextFrame = () => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        scheduleNext(500);
        return;
      }

      const nextUrl = appendQueryParam(resolvedSnapshotUrl, '_t', Date.now());
      const loader = new Image();
      loader.crossOrigin = 'anonymous';
      activeImg = loader;

      loader.onload = () => {
        if (cancelled || activeImg !== loader) return;
        consecutiveErrors = 0;
        setSnapshotSrc(nextUrl);
        setNetworkState('live');
        scheduleNext(SNAPSHOT_POLL_INTERVAL_MS);
      };

      loader.onerror = () => {
        if (cancelled || activeImg !== loader) return;
        consecutiveErrors += 1;
        if (consecutiveErrors >= SNAPSHOT_MAX_CONSECUTIVE_ERRORS) {
          setNetworkState('error');
          return;
        }
        scheduleNext(SNAPSHOT_RETRY_DELAY_MS);
      };

      loader.src = nextUrl;
    };

    const handleVisibility = () => {
      if (!cancelled && document.visibilityState === 'visible') {
        window.clearTimeout(timerId);
        loadNextFrame();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    loadNextFrame();

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (activeImg) {
        activeImg.onload = null;
        activeImg.onerror = null;
        activeImg = null;
      }
    };
  }, [transportMode, canUseSnapshotFallback, resolvedSnapshotUrl, networkState, reloadNonce]);

  // Thăm dò sức khỏe Bridge: bất kỳ phản hồi HTTP nào (kể cả 401/503) nghĩa là Bridge + Tunnel còn sống.
  // Lỗi mạng/CORS (Tunnel chết, URL trycloudflare cũ, máy trạm tắt) -> 'down'.
  useEffect(() => {
    if (!bridgeBaseUrl || !trimmedUrl || mixedContentBlocked) {
      setBridgeHealth({ state: 'unknown', camera: null });
      return undefined;
    }

    let cancelled = false;
    let timerId = null;

    const check = async () => {
      const controller = new AbortController();
      const abortTimer = window.setTimeout(() => controller.abort(), BRIDGE_HEALTH_TIMEOUT_MS);
      try {
        const response = await fetch(`${bridgeBaseUrl}/health/cameras`, {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (cancelled) return;
        let camera = null;
        if (response.ok) {
          const body = await response.json().catch(() => null);
          camera = body?.cameras?.[role] || null;
        }
        setBridgeHealth({ state: 'ok', camera });
      } catch {
        if (!cancelled) setBridgeHealth({ state: 'down', camera: null });
      } finally {
        window.clearTimeout(abortTimer);
        if (!cancelled) timerId = window.setTimeout(check, BRIDGE_HEALTH_POLL_MS);
      }
    };

    check();
    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [bridgeBaseUrl, trimmedUrl, mixedContentBlocked, role, reloadNonce]);

  useEffect(() => {
    if (
      bridgeHealth.state === 'ok' &&
      networkState === 'error' &&
      trimmedUrl &&
      !mixedContentBlocked
    ) {
      setTransportMode(canUseSnapshotFallback ? 'snapshot' : 'mjpeg');
      setNetworkState('connecting');
    }
  }, [bridgeHealth.state, networkState, trimmedUrl, mixedContentBlocked, canUseSnapshotFallback]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(document.fullscreenElement === cardRef.current);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const streamImageSrc = useMemo(() => {
    if (!trimmedUrl || mixedContentBlocked) return '';
    if (transportMode === 'snapshot') return snapshotSrc;
    if (!reloadNonce) return trimmedUrl;
    return appendQueryParam(trimmedUrl, '_r', reloadNonce);
  }, [trimmedUrl, mixedContentBlocked, transportMode, snapshotSrc, reloadNonce]);

  const cameraOffline = bridgeHealth.state === 'ok' && bridgeHealth.camera?.connected === false;

  const diagnostic = useMemo(() => {
    if (!trimmedUrl || mixedContentBlocked) return null;
    if (bridgeHealth.state === 'down') {
      return {
        tone: 'is-bridge',
        title: 'Mất kết nối Python Bridge / Tunnel',
        text: `Không gọi được máy trạm qua ${bridgeBaseUrl}. Đảm bảo 2 cửa sổ "python main.py --headless" và ".\\start_edge_tunnel.ps1" đều đang mở song song.`,
      };
    }
    if (cameraOffline) {
      return {
        tone: 'is-camera',
        title: 'ESP32-S3 CAM mất kết nối',
        text: bridgeHealth.camera?.auto_discovery
          ? 'Bridge vẫn hoạt động nhưng mạch camera không phát hình. Máy trạm đang tự dò lại IP (mDNS / quét LAN), thường mất vài chục giây.'
          : 'Bridge vẫn hoạt động nhưng mạch camera không phát hình. Kiểm tra nguồn và Wi-Fi của ESP32-S3 CAM.',
      };
    }
    return null;
  }, [trimmedUrl, mixedContentBlocked, bridgeHealth, cameraOffline]);

  const statusMeta = useMemo(() => {
    if (networkState === 'live' && cameraOffline) {
      return { label: 'CAM OFFLINE', tone: 'is-error' };
    }
    if (networkState === 'live') {
      return { label: 'LIVE', tone: 'is-live' };
    }
    if (networkState === 'connecting') {
      return { label: 'ĐANG KẾT NỐI', tone: 'is-connecting' };
    }
    return { label: 'MẤT TÍN HIỆU', tone: 'is-error' };
  }, [networkState, cameraOffline]);

  const laneLabel = lane === 'entry' ? 'LỐI VÀO' : 'LỐI RA';
  const footerBadge =
    role === 'face' ? `KHUÔN MẶT · ${laneLabel}` : `BIỂN SỐ · ${laneLabel}`;
  const standbyGuidance =
    role === 'face'
      ? 'Đặt camera ngang mặt người lái'
      : 'Hướng camera vào biển số xe';

  const handleReconnect = () => {
    // Nạp lại URL tunnel mới nhất (EDGE_TUNNEL_SYNC) rồi mới kết nối lại luồng
    onRefreshSource?.();
    setReloadNonce((n) => n + 1);
  };

  const handleImageLoad = () => {
    if (transportMode === 'mjpeg') {
      setNetworkState('live');
    }
  };

  const handleImageError = () => {
    if (transportMode === 'mjpeg') {
      if (canUseSnapshotFallback) {
        setTransportMode('snapshot');
      } else {
        setNetworkState('error');
      }
    }
  };

  const handleToggleFullscreen = async () => {
    if (!cardRef.current) return;
    try {
      if (document.fullscreenElement === cardRef.current) {
        await document.exitFullscreen();
      } else if (cardRef.current.requestFullscreen) {
        await cardRef.current.requestFullscreen();
      }
    } catch {
      onNotify?.({
        type: 'error',
        message: 'Trình duyệt không cho phép phóng to toàn màn hình khung camera này.',
      });
    }
  };

  const handleSnapshot = () => {
    if (networkState !== 'live') {
      onNotify?.({
        type: 'error',
        message: 'Camera chưa phát hình trực tiếp để chụp ảnh.',
      });
      return;
    }

    const sourceEl = imgRef.current;
    const width = sourceEl?.naturalWidth || 0;
    const height = sourceEl?.naturalHeight || 0;
    if (!sourceEl || !width || !height) {
      onNotify?.({
        type: 'error',
        message: 'Không thể đọc khung hình hiện tại để lưu ảnh.',
      });
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (mirrored) {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }

    try {
      ctx.drawImage(sourceEl, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = buildSnapshotFilename(indexLabel);
      link.click();
      onNotify?.({
        type: 'success',
        message: `Đã lưu ảnh chụp nhanh từ Camera ${indexLabel}.`,
      });
    } catch {
      onNotify?.({
        type: 'error',
        message: 'Không thể lưu ảnh chụp nhanh do hạn chế CORS từ luồng camera.',
      });
    }
  };

  return (
    <article ref={cardRef} className={`cam-card ${isFullscreen ? 'is-fullscreen' : ''}`}>
      <header className="cam-card-header">
        <div className="cam-card-title-wrap">
          <span className="cam-index-chip tabular-nums">{indexLabel}</span>
          <div className="cam-card-heading">
            <h2>{title}</h2>
            <span className={`cam-status-badge ${statusMeta.tone}`}>
              <i aria-hidden="true" />
              {statusMeta.label}
            </span>
          </div>
        </div>

        <div className="cam-card-tools">
          <button
            type="button"
            className="cam-tool-btn has-tooltip"
            data-tooltip="Kết nối lại luồng"
            aria-label={`Kết nối lại ${title}`}
            onClick={handleReconnect}
          >
            <RefreshCw size={14} className={networkState === 'connecting' ? 'animate-spin' : ''} />
          </button>

          <button
            type="button"
            className={`cam-tool-btn has-tooltip ${mirrored ? 'is-active' : ''}`}
            data-tooltip="Lật ngang hình ảnh"
            aria-label="Lật ngang hình ảnh"
            aria-pressed={mirrored}
            onClick={() => setMirrored((prev) => !prev)}
          >
            <FlipHorizontal2 size={14} />
          </button>

          <button
            type="button"
            className="cam-tool-btn has-tooltip"
            data-tooltip="Chụp ảnh lưu về máy"
            aria-label={`Chụp ảnh nhanh từ ${title}`}
            onClick={handleSnapshot}
          >
            <Camera size={14} />
          </button>

          <button
            type="button"
            className="cam-tool-btn has-tooltip"
            data-tooltip={isFullscreen ? 'Thoát toàn màn hình' : 'Phóng to toàn màn hình'}
            aria-label={isFullscreen ? 'Thoát toàn màn hình' : 'Phóng to toàn màn hình'}
            onClick={handleToggleFullscreen}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </header>

      <div className="cam-stage">
        {streamImageSrc && networkState !== 'error' && (
          <img
            ref={imgRef}
            key={transportMode === 'mjpeg' ? streamImageSrc : 'snapshot-live'}
            src={streamImageSrc}
            crossOrigin="anonymous"
            alt={`${title} trực tiếp`}
            className={`cam-media ${mirrored ? 'is-mirrored' : ''} ${
              networkState === 'live' ? 'opacity-100' : 'opacity-0'
            }`}
            onLoad={handleImageLoad}
            onError={handleImageError}
          />
        )}

        {diagnostic && networkState !== 'error' && (
          <div className={`cam-diagnostic ${diagnostic.tone}`} role="status">
            <WifiOff size={14} aria-hidden="true" />
            <span>
              <strong>{diagnostic.title}</strong>
              {diagnostic.text}
            </span>
          </div>
        )}

        {networkState === 'connecting' && (
          <div className="cam-overlay cam-overlay-connecting">
            <RefreshCw size={22} className="animate-spin" />
            <span>Đang kết nối luồng AI (python main.py)…</span>
          </div>
        )}

        {networkState === 'error' && (
          <div className="cam-overlay cam-overlay-error" role="status">
            <div className="cam-overlay-icon is-danger">
              <WifiOff size={22} />
            </div>
            <strong>
              {mixedContentBlocked
                ? 'Trình duyệt chặn luồng HTTP trên HTTPS'
                : diagnostic?.title || 'Chưa kết nối được luồng AI Python'}
            </strong>
            <p>
              {!mixedContentBlocked && diagnostic
                ? diagnostic.text
                : mixedContentBlocked
                ? 'Trang web đang chạy HTTPS nên trình duyệt chặn luồng nội bộ HTTP. Hãy chạy .\\start_edge_tunnel.ps1 trên máy trạm để tự đồng bộ URL HTTPS lên hệ thống.'
                : !trimmedUrl
                  ? 'Chưa cấu hình URL luồng AI.'
                  : `Chưa nhận được luồng AI từ ${trimmedUrl}. Hãy đảm bảo trên máy trạm đang chạy cả "python main.py --headless" và ".\\start_edge_tunnel.ps1".`}
            </p>
            <div className="cam-overlay-actions">
              <button type="button" className="cam-overlay-btn" onClick={handleReconnect}>
                <RefreshCw size={14} />
                <span>Thử lại</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <footer className="cam-card-footer">
        <span className={`cam-role-badge ${lane === 'entry' ? 'is-entry' : 'is-exit'}`}>
          {footerBadge}
        </span>
        <span className="cam-guidance-text">{standbyGuidance}</span>
      </footer>
    </article>
  );
}
