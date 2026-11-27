import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  FlipHorizontal2,
  Maximize2,
  Minimize2,
  RefreshCw,
  WifiOff,
} from 'lucide-react';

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
  onNotify,
}) {
  const [networkState, setNetworkState] = useState('connecting'); // 'connecting' | 'live' | 'error'
  const [reloadNonce, setReloadNonce] = useState(0);
  const [mirrored, setMirrored] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const cardRef = useRef(null);
  const imgRef = useRef(null);

  const trimmedUrl = streamUrl.trim();
  const mixedContentBlocked = isMixedContentUrl(trimmedUrl);

  useEffect(() => {
    if (!trimmedUrl || mixedContentBlocked) {
      setNetworkState('error');
      return;
    }
    setNetworkState('connecting');
  }, [trimmedUrl, mixedContentBlocked, reloadNonce]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(document.fullscreenElement === cardRef.current);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const streamImageSrc = useMemo(() => {
    if (!trimmedUrl || mixedContentBlocked) return '';
    if (!reloadNonce) return trimmedUrl;
    const sep = trimmedUrl.includes('?') ? '&' : '?';
    return `${trimmedUrl}${sep}_r=${reloadNonce}`;
  }, [trimmedUrl, mixedContentBlocked, reloadNonce]);

  const statusMeta = useMemo(() => {
    if (networkState === 'live') {
      return { label: 'LIVE', tone: 'is-live' };
    }
    if (networkState === 'connecting') {
      return { label: 'ĐANG KẾT NỐI', tone: 'is-connecting' };
    }
    return { label: 'MẤT TÍN HIỆU', tone: 'is-error' };
  }, [networkState]);

  const laneLabel = lane === 'entry' ? 'LỐI VÀO' : 'LỐI RA';
  const footerBadge =
    role === 'face' ? `KHUÔN MẶT · ${laneLabel}` : `BIỂN SỐ · ${laneLabel}`;
  const standbyGuidance =
    role === 'face'
      ? 'Đặt camera ngang mặt người lái'
      : 'Hướng camera vào biển số xe';

  const handleReconnect = () => {
    setReloadNonce((n) => n + 1);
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
            key={streamImageSrc}
            src={streamImageSrc}
            crossOrigin="anonymous"
            alt={`${title} trực tiếp`}
            className={`cam-media ${mirrored ? 'is-mirrored' : ''} ${
              networkState === 'live' ? 'opacity-100' : 'opacity-0'
            }`}
            onLoad={() => setNetworkState('live')}
            onError={() => setNetworkState('error')}
          />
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
                : 'Chưa kết nối được luồng AI Python'}
            </strong>
            <p>
              {mixedContentBlocked
                ? 'Trang web đang chạy HTTPS nên trình duyệt chặn luồng nội bộ HTTP. Hãy cấu hình VITE_AI_STREAM_URL bằng URL HTTPS (Cloudflare Tunnel).'
                : !trimmedUrl
                  ? 'Chưa cấu hình URL luồng AI.'
                  : `Chưa nhận được luồng AI từ ${trimmedUrl}. Hãy đảm bảo đang chạy python main.py (hoặc python main.py --headless).`}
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
