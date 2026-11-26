import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  FlipHorizontal2,
  Globe,
  Maximize2,
  Minimize2,
  Pause,
  RefreshCw,
  ScanFace,
  ScanLine,
  Settings2,
  Video,
  VideoOff,
  WifiOff,
} from 'lucide-react';
import { useWebcamStream } from '../../hooks/useWebcamStream.js';

const SOURCE_OPTIONS = [
  { id: 'network', label: 'Luồng mạng (ESP32-S3 CAM)', icon: Globe },
  { id: 'webcam', label: 'Webcam trình duyệt', icon: Video },
  { id: 'standby', label: 'Chế độ chờ (Standby)', icon: Pause },
];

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

function readStoredConfig(storageKey, defaultNetworkUrl) {
  const defaultMode =
    defaultNetworkUrl && !isMixedContentUrl(defaultNetworkUrl) ? 'network' : 'standby';
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      return { mode: defaultMode, customUrl: defaultNetworkUrl || '' };
    }
    const parsed = JSON.parse(raw);
    const validMode = ['network', 'webcam', 'standby'].includes(parsed?.mode)
      ? parsed.mode
      : defaultMode;
    return {
      mode: validMode,
      customUrl: typeof parsed?.customUrl === 'string' ? parsed.customUrl : defaultNetworkUrl || '',
    };
  } catch {
    return { mode: defaultMode, customUrl: defaultNetworkUrl || '' };
  }
}

function writeStoredConfig(storageKey, config) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(config));
  } catch {
    // Ignore storage restriction errors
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
  defaultNetworkUrl,
  storageKey,
  onNotify,
}) {
  const initialConfig = useMemo(
    () => readStoredConfig(storageKey, defaultNetworkUrl),
    [storageKey, defaultNetworkUrl],
  );

  const [mode, setMode] = useState(initialConfig.mode);
  const [networkUrl, setNetworkUrl] = useState(initialConfig.customUrl);
  const [draftUrl, setDraftUrl] = useState(initialConfig.customUrl);
  const [networkState, setNetworkState] = useState('idle'); // 'idle' | 'connecting' | 'live' | 'error'
  const [reloadNonce, setReloadNonce] = useState(0);
  const [showViewfinder, setShowViewfinder] = useState(true);
  const [mirrored, setMirrored] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const cardRef = useRef(null);
  const menuRef = useRef(null);
  const videoRef = useRef(null);
  const imgRef = useRef(null);

  const {
    stream: webcamStream,
    status: webcamStatus,
    errorMessage: webcamError,
    restart: restartWebcam,
  } = useWebcamStream({ active: mode === 'webcam' });

  const trimmedNetworkUrl = networkUrl.trim();
  const mixedContentBlocked = mode === 'network' && isMixedContentUrl(trimmedNetworkUrl);

  // Persist user camera source preferences
  useEffect(() => {
    writeStoredConfig(storageKey, { mode, customUrl: networkUrl });
  }, [storageKey, mode, networkUrl]);

  // Bind MediaStream to <video> cleanly
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return undefined;

    if (mode === 'webcam' && webcamStream) {
      videoEl.srcObject = webcamStream;
      videoEl.play().catch(() => {});
    } else {
      videoEl.srcObject = null;
    }

    return () => {
      if (videoEl) {
        videoEl.srcObject = null;
      }
    };
  }, [mode, webcamStream]);

  // Network stream connection state tracking
  useEffect(() => {
    if (mode !== 'network') {
      setNetworkState('idle');
      return;
    }
    if (!trimmedNetworkUrl || mixedContentBlocked) {
      setNetworkState('error');
      return;
    }
    setNetworkState('connecting');
  }, [mode, trimmedNetworkUrl, mixedContentBlocked, reloadNonce]);

  // Close source selector popover on outside click / ESC
  useEffect(() => {
    if (!menuOpen) return undefined;
    const handleOutside = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    const handleEscape = (event) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [menuOpen]);

  // Fullscreen listener
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(document.fullscreenElement === cardRef.current);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const networkImageSrc = useMemo(() => {
    if (mode !== 'network' || !trimmedNetworkUrl || mixedContentBlocked) return '';
    if (!reloadNonce) return trimmedNetworkUrl;
    const sep = trimmedNetworkUrl.includes('?') ? '&' : '?';
    return `${trimmedNetworkUrl}${sep}_r=${reloadNonce}`;
  }, [mode, trimmedNetworkUrl, mixedContentBlocked, reloadNonce]);

  const effectiveStatus = useMemo(() => {
    if (mode === 'standby') return 'standby';
    if (mode === 'webcam') return webcamStatus;
    return networkState;
  }, [mode, webcamStatus, networkState]);

  const statusMeta = useMemo(() => {
    if (effectiveStatus === 'live') {
      return { label: 'LIVE', tone: 'is-live' };
    }
    if (effectiveStatus === 'connecting') {
      return { label: 'ĐANG KẾT NỐI', tone: 'is-connecting' };
    }
    if (effectiveStatus === 'error') {
      return { label: 'MẤT TÍN HIỆU', tone: 'is-error' };
    }
    return { label: 'STANDBY', tone: 'is-standby' };
  }, [effectiveStatus]);

  const laneLabel = lane === 'entry' ? 'LỐI VÀO' : 'LỐI RA';
  const footerBadge =
    role === 'face' ? `KHUÔN MẶT · ${laneLabel}` : `BIỂN SỐ · ${laneLabel}`;
  const standbyGuidance =
    role === 'face'
      ? 'Đặt camera ngang mặt người lái'
      : 'Hướng camera vào biển số xe';

  const activeSourceLabel =
    mode === 'network' ? 'ESP32-S3 CAM' : mode === 'webcam' ? 'Webcam' : 'Chế độ chờ';

  const handleModeChange = (nextMode) => {
    setMode(nextMode);
    if (nextMode !== 'network') {
      setMenuOpen(false);
    }
  };

  const handleApplyNetworkUrl = (event) => {
    event.preventDefault();
    setNetworkUrl(draftUrl.trim());
    setReloadNonce((n) => n + 1);
    setMode('network');
    setMenuOpen(false);
  };

  const handleReconnect = () => {
    if (mode === 'webcam') {
      restartWebcam();
    } else if (mode === 'network') {
      setReloadNonce((n) => n + 1);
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
    if (effectiveStatus !== 'live') {
      onNotify?.({
        type: 'error',
        message: 'Camera chưa phát hình trực tiếp để chụp ảnh.',
      });
      return;
    }

    const canvas = document.createElement('canvas');
    let sourceEl = null;
    let width = 0;
    let height = 0;

    if (mode === 'webcam' && videoRef.current && videoRef.current.videoWidth > 0) {
      sourceEl = videoRef.current;
      width = videoRef.current.videoWidth;
      height = videoRef.current.videoHeight;
    } else if (mode === 'network' && imgRef.current && imgRef.current.naturalWidth > 0) {
      sourceEl = imgRef.current;
      width = imgRef.current.naturalWidth;
      height = imgRef.current.naturalHeight;
    }

    if (!sourceEl || !width || !height) {
      onNotify?.({
        type: 'error',
        message: 'Không thể đọc khung hình hiện tại để lưu ảnh.',
      });
      return;
    }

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
        message:
          'Luồng camera mạng không cấp quyền CORS để chụp từ trình duyệt. Hãy chuyển sang nguồn Webcam trình duyệt nếu cần tải ảnh trực tiếp.',
      });
    }
  };

  const GuideIcon = role === 'face' ? ScanFace : ScanLine;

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
          <div ref={menuRef} className="cam-source-wrap">
            <button
              type="button"
              className="cam-source-trigger has-tooltip"
              data-tooltip="Chọn nguồn camera"
              aria-label={`Chọn nguồn cho ${title}`}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              <Settings2 size={14} />
              <span>{activeSourceLabel}</span>
            </button>

            {menuOpen && (
              <div className="cam-source-popover" role="dialog" aria-label={`Cấu hình nguồn ${title}`}>
                <div className="cam-popover-title">Nguồn hiển thị Camera {indexLabel}</div>
                <div className="cam-source-list">
                  {SOURCE_OPTIONS.map((option) => {
                    const OptionIcon = option.icon;
                    const active = mode === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        className={`cam-source-option ${active ? 'is-selected' : ''}`}
                        onClick={() => handleModeChange(option.id)}
                      >
                        <OptionIcon size={14} />
                        <span>{option.label}</span>
                      </button>
                    );
                  })}
                </div>

                {mode === 'network' && (
                  <form className="cam-url-form" onSubmit={handleApplyNetworkUrl}>
                    <label htmlFor={`cam-url-${indexLabel}`}>URL luồng MJPEG (ESP32-S3 CAM)</label>
                    <input
                      id={`cam-url-${indexLabel}`}
                      type="url"
                      value={draftUrl}
                      onChange={(event) => setDraftUrl(event.target.value)}
                      placeholder="http://10.27.64.62:81/stream"
                      spellCheck={false}
                    />
                    <div className="cam-url-actions">
                      <button
                        type="button"
                        className="cam-url-reset"
                        onClick={() => {
                          setDraftUrl(defaultNetworkUrl || '');
                          setNetworkUrl(defaultNetworkUrl || '');
                          setReloadNonce((n) => n + 1);
                        }}
                      >
                        Mặc định
                      </button>
                      <button type="submit" className="cam-url-apply">
                        Áp dụng
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>

          {mode !== 'standby' && (
            <button
              type="button"
              className="cam-tool-btn has-tooltip"
              data-tooltip="Kết nối lại luồng"
              aria-label={`Kết nối lại ${title}`}
              onClick={handleReconnect}
            >
              <RefreshCw size={14} className={effectiveStatus === 'connecting' ? 'animate-spin' : ''} />
            </button>
          )}

          <button
            type="button"
            className={`cam-tool-btn has-tooltip ${showViewfinder ? 'is-active' : ''}`}
            data-tooltip={showViewfinder ? 'Ẩn khung ngắm căn chỉnh' : 'Hiện khung ngắm căn chỉnh'}
            aria-label={showViewfinder ? 'Ẩn khung ngắm căn chỉnh' : 'Hiện khung ngắm căn chỉnh'}
            aria-pressed={showViewfinder}
            onClick={() => setShowViewfinder((prev) => !prev)}
          >
            <GuideIcon size={14} />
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
        {mode === 'webcam' && (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className={`cam-media ${mirrored ? 'is-mirrored' : ''} ${
              webcamStatus === 'live' ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}

        {mode === 'network' && networkImageSrc && networkState !== 'error' && (
          <img
            ref={imgRef}
            key={networkImageSrc}
            src={networkImageSrc}
            alt={`${title} trực tiếp`}
            className={`cam-media ${mirrored ? 'is-mirrored' : ''} ${
              networkState === 'live' ? 'opacity-100' : 'opacity-0'
            }`}
            onLoad={() => setNetworkState('live')}
            onError={() => setNetworkState('error')}
          />
        )}

        {showViewfinder && (
          <div className="cam-viewfinder" aria-hidden="true">
            {role === 'face' ? (
              <div className="cam-guide-face">
                <span className="cam-corner tl" />
                <span className="cam-corner tr" />
                <span className="cam-corner bl" />
                <span className="cam-corner br" />
                <div className="cam-face-oval" />
              </div>
            ) : (
              <div className="cam-guide-plate">
                <span className="cam-corner tl" />
                <span className="cam-corner tr" />
                <span className="cam-corner bl" />
                <span className="cam-corner br" />
                <span className="cam-guide-tag">VÙNG BIỂN SỐ</span>
              </div>
            )}
          </div>
        )}

        {mode === 'standby' && (
          <div className="cam-overlay cam-overlay-standby">
            <div className="cam-overlay-icon">
              <GuideIcon size={24} />
            </div>
            <strong>Camera đang ở chế độ chờ</strong>
            <p>{standbyGuidance}</p>
            <div className="cam-overlay-actions">
              <button
                type="button"
                className="cam-overlay-btn cam-overlay-btn-primary"
                onClick={() => handleModeChange('webcam')}
              >
                <Video size={14} />
                <span>Bật Webcam demo</span>
              </button>
              {defaultNetworkUrl && (
                <button
                  type="button"
                  className="cam-overlay-btn"
                  onClick={() => handleModeChange('network')}
                >
                  <Globe size={14} />
                  <span>Kết nối ESP32</span>
                </button>
              )}
            </div>
          </div>
        )}

        {effectiveStatus === 'connecting' && (
          <div className="cam-overlay cam-overlay-connecting">
            <RefreshCw size={22} className="animate-spin" />
            <span>
              {mode === 'webcam'
                ? 'Đang mở webcam trình duyệt…'
                : 'Đang kết nối luồng ESP32-S3 CAM…'}
            </span>
          </div>
        )}

        {effectiveStatus === 'error' && (
          <div className="cam-overlay cam-overlay-error" role="status">
            <div className="cam-overlay-icon is-danger">
              {mode === 'webcam' ? <VideoOff size={22} /> : <WifiOff size={22} />}
            </div>
            <strong>
              {mixedContentBlocked
                ? 'Trình duyệt chặn luồng HTTP trên HTTPS'
                : mode === 'webcam'
                  ? 'Không thể mở Webcam'
                  : 'Mất tín hiệu luồng mạng'}
            </strong>
            <p>
              {mixedContentBlocked
                ? 'Trang web đang chạy HTTPS nên trình duyệt chặn luồng camera nội bộ HTTP (Mixed Content). Hãy chuyển sang Webcam trình duyệt để demo.'
                : mode === 'webcam'
                  ? webcamError
                  : !trimmedNetworkUrl
                    ? 'Chưa cấu hình URL camera. Hãy bấm biểu tượng bánh răng góc phải để nhập địa chỉ luồng hoặc dùng Webcam.'
                    : `Không nhận được khung hình từ ${trimmedNetworkUrl}. Kiểm tra nguồn ESP32-S3 hoặc cùng mạng LAN.`}
            </p>
            <div className="cam-overlay-actions">
              <button type="button" className="cam-overlay-btn" onClick={handleReconnect}>
                <RefreshCw size={14} />
                <span>Thử lại</span>
              </button>
              {mode !== 'webcam' && (
                <button
                  type="button"
                  className="cam-overlay-btn cam-overlay-btn-primary"
                  onClick={() => handleModeChange('webcam')}
                >
                  <Video size={14} />
                  <span>Dùng Webcam trình duyệt</span>
                </button>
              )}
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
