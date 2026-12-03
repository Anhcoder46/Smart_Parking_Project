import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Copy,
  ShieldAlert,
  ShieldCheck,
  UserRound,
  X,
  ZoomIn,
} from 'lucide-react';
import { formatDuration, formatVnDateTimeFull } from '../../utils/dateTime.js';
import { formatLicensePlate } from '../../utils/licensePlate.js';

function EvidencePhoto({
  src,
  label,
  onZoom,
  isAlert = false,
  emptyMessage = 'Không có ảnh khả dụng',
}) {
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  return (
    <div className={`drawer-evidence-card${isAlert ? ' is-alert' : ''}`}>
      <div className="drawer-evidence-head">
        <span>{label}</span>
        {src && !broken && (
          <button
            type="button"
            className="drawer-zoom-btn"
            aria-label={`Phóng to ${label}`}
            onClick={() => onZoom({ src, label })}
          >
            <ZoomIn size={14} />
            <span>Phóng to</span>
          </button>
        )}
      </div>

      {src && !broken ? (
        <button
          type="button"
          className="drawer-photo-trigger"
          onClick={() => onZoom({ src, label })}
          aria-label={`Mở ảnh lớn: ${label}`}
        >
          <img src={src} alt={label} onError={() => setBroken(true)} />
        </button>
      ) : (
        <div className="drawer-photo-empty">
          <UserRound size={28} />
          <span>{emptyMessage}</span>
        </div>
      )}
    </div>
  );
}

export default function ActivityDetailDrawer({ item, onClose }) {
  const [lightbox, setLightbox] = useState(null);
  const [copiedId, setCopiedId] = useState(false);

  useEffect(() => {
    setLightbox(null);
    setCopiedId(false);
  }, [item?.id]);

  useEffect(() => {
    if (!item) return undefined;
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (lightbox) {
        setLightbox(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [item, lightbox, onClose]);

  if (!item) return null;

  const isEntry = item.direction === 'entry';
  const plateLabel = item.license_plate ? formatLicensePlate(item.license_plate) : 'CHƯA RÕ';
  const isMismatch = item.control_status === 'face_mismatch' || item.face_match === false;
  const isLegacyReused = Boolean(
    item.is_legacy_reused_image ??
      (!isEntry &&
        item.image_path &&
        item.entry_image_path &&
        item.image_path === item.entry_image_path),
  );
  const scanUrl = item.face_image_url || item.image_url || '';
  const exitScanUrl = isLegacyReused ? '' : scanUrl;
  const entryUrl = item.entry_face_image_url || '';

  const handleCopySession = async () => {
    if (!item.session_id) return;
    try {
      await navigator.clipboard.writeText(String(item.session_id));
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const controlLabel = item.is_authorized
    ? 'Hợp lệ'
    : item.control_status === 'face_mismatch' || item.face_match === false
      ? 'Sai khuôn mặt (FACE_MISMATCH)'
      : 'Từ chối / Cảnh báo';

  return (
    <>
      <div className="drawer-backdrop" role="presentation" onMouseDown={onClose}>
        <aside
          className="activity-drawer"
          role="dialog"
          aria-modal="true"
          aria-labelledby="activity-drawer-title"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <header className="activity-drawer-header">
            <div>
              <span className="drawer-eyebrow">CHI TIẾT LƯỢT QUÉT #{item.id}</span>
              <h2 id="activity-drawer-title" className="tabular-nums">
                {plateLabel}
              </h2>
            </div>

            <button
              type="button"
              className="modal-close"
              aria-label="Đóng chi tiết lượt quét"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </header>

          <div className="activity-drawer-body">
            <div className="drawer-badges-row">
              <span className={`direction-badge ${isEntry ? 'direction-entry' : 'direction-exit'}`}>
                {isEntry ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
                {isEntry ? 'Cổng vào (Entry)' : 'Cổng ra (Exit)'}
              </span>

              {item.is_authorized ? (
                <span className="table-status table-status-good">
                  <ShieldCheck size={13} />
                  Hợp lệ • Barie MỞ
                </span>
              ) : (
                <span className="table-status table-status-alert">
                  <ShieldAlert size={13} />
                  {item.face_match === false ? 'Sai khuôn mặt • Barie ĐÓNG' : 'Cảnh báo • Barie ĐÓNG'}
                </span>
              )}
            </div>

            {!item.is_authorized && item.alert_note && (
              <div className="drawer-alert-banner" role="status">
                <AlertTriangle size={16} />
                <div>
                  <strong>Cảnh báo hệ thống</strong>
                  <p>{item.alert_note}</p>
                </div>
              </div>
            )}

            <section className="drawer-section">
              <h3>Ảnh xác thực (parking-images)</h3>
              {!isEntry ? (
                <div className="drawer-compare-grid">
                  <EvidencePhoto
                    src={entryUrl}
                    label="Lúc vào (Chủ xe)"
                    emptyMessage="Chưa có ảnh lúc vào"
                    onZoom={setLightbox}
                  />
                  <EvidencePhoto
                    src={exitScanUrl}
                    label={isMismatch ? 'Lúc ra (Cảnh báo người lạ)' : 'Lúc ra (Ảnh thực tế)'}
                    isAlert={isMismatch}
                    emptyMessage={
                      isLegacyReused
                        ? 'Bản ghi cũ — chưa tách ảnh cổng ra'
                        : 'Không lưu được ảnh lúc ra'
                    }
                    onZoom={setLightbox}
                  />
                </div>
              ) : (
                <EvidencePhoto
                  src={scanUrl}
                  label="Ảnh khuôn mặt chụp lúc vào"
                  onZoom={setLightbox}
                />
              )}
            </section>

            <section className="drawer-section">
              <h3>Thông số kỹ thuật phiên &amp; thiết bị</h3>
              <dl className="drawer-kv-list tabular-nums">
                <div>
                  <dt>Biển số chuẩn hóa</dt>
                  <dd>
                    <strong className="plate-text">{plateLabel}</strong>
                  </dd>
                </div>
                <div>
                  <dt>Độ tin cậy OCR</dt>
                  <dd>{item.plate_confidence != null ? `${Number(item.plate_confidence).toFixed(2)}%` : '—'}</dd>
                </div>
                <div>
                  <dt>Kết quả Face ID</dt>
                  <dd>{controlLabel}</dd>
                </div>
                <div>
                  <dt>Độ tin cậy Face ID</dt>
                  <dd>{item.face_confidence != null ? `${Number(item.face_confidence).toFixed(2)}%` : '—'}</dd>
                </div>
                <div>
                  <dt>Thời điểm ghi nhận</dt>
                  <dd>{formatVnDateTimeFull(item.created_at)}</dd>
                </div>
                <div>
                  <dt>Cổng kiểm soát</dt>
                  <dd>{isEntry ? 'Lối vào (Check-in)' : 'Lối ra (Check-out)'}</dd>
                </div>
                <div>
                  <dt>Trạng thái Barie</dt>
                  <dd>{item.barrier_status === 'OPEN' ? 'OPEN (Đã mở barie)' : 'CLOSED (Giữ đóng)'}</dd>
                </div>
                <div>
                  <dt>Còi báo động</dt>
                  <dd>{item.alarm_triggered ? 'ALARM (Đã kích hoạt)' : 'Không kích hoạt'}</dd>
                </div>
                <div>
                  <dt>Mã phiên (session_id)</dt>
                  <dd className="drawer-session-cell">
                    <span>{item.session_id || 'Chưa gắn phiên'}</span>
                    {item.session_id && (
                      <button
                        type="button"
                        className="drawer-copy-btn"
                        aria-label="Sao chép mã phiên"
                        onClick={handleCopySession}
                      >
                        {copiedId ? <Check size={13} /> : <Copy size={13} />}
                      </button>
                    )}
                  </dd>
                </div>
                {item.session && (
                  <>
                    <div>
                      <dt>Giờ xe vào</dt>
                      <dd>{formatVnDateTimeFull(item.session.time_in)}</dd>
                    </div>
                    {item.session.time_out && (
                      <div>
                        <dt>Giờ xe ra</dt>
                        <dd>{formatVnDateTimeFull(item.session.time_out)}</dd>
                      </div>
                    )}
                    <div>
                      <dt>Thời lượng gửi xe</dt>
                      <dd>{formatDuration(item.session.duration_seconds)}</dd>
                    </div>
                  </>
                )}
              </dl>
            </section>
          </div>
        </aside>
      </div>

      {lightbox && (
        <div
          className="lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Phóng to ${lightbox.label}`}
          onMouseDown={() => setLightbox(null)}
        >
          <button
            type="button"
            className="lightbox-close"
            aria-label="Đóng xem ảnh lớn"
            onClick={() => setLightbox(null)}
          >
            <X size={20} />
          </button>
          <figure className="lightbox-figure" onMouseDown={(event) => event.stopPropagation()}>
            <img src={lightbox.src} alt={lightbox.label} />
            <figcaption>{lightbox.label} • {plateLabel}</figcaption>
          </figure>
        </div>
      )}
    </>
  );
}
