import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ShieldAlert,
  ShieldCheck,
  UserRound,
  X,
} from 'lucide-react';
import { formatVnDateTimeFull } from '../../utils/dateTime.js';
import { formatLicensePlate } from '../../utils/licensePlate.js';

function PhotoPanel({
  src,
  label,
  timestamp,
  isAlert = false,
  emptyMessage = 'Không có ảnh khả dụng',
}) {
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  return (
    <div className={`scan-lightbox-panel${isAlert ? ' is-alert' : ''}`}>
      <div className="scan-lightbox-panel-head">
        <span>{label}</span>
        {timestamp && <small className="tabular-nums">{formatVnDateTimeFull(timestamp)}</small>}
      </div>
      {src && !broken ? (
        <img src={src} alt={label} onError={() => setBroken(true)} />
      ) : (
        <div className="scan-lightbox-empty">
          <UserRound size={32} />
          <span>{emptyMessage}</span>
        </div>
      )}
    </div>
  );
}

export default function ScanLightboxModal({ scan, onClose }) {
  useEffect(() => {
    if (!scan) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [scan, onClose]);

  if (!scan) return null;

  const isEntry = scan.direction === 'entry';
  const plateLabel = scan.license_plate ? formatLicensePlate(scan.license_plate) : 'CHƯA RÕ';
  const isMismatch = scan.control_status === 'face_mismatch' || scan.face_match === false;
  const isLegacyReused = Boolean(
    scan.is_legacy_reused_image ??
      (!isEntry &&
        scan.image_path &&
        scan.entry_image_path &&
        scan.image_path === scan.entry_image_path),
  );
  const scanUrl = scan.face_image_url || scan.image_url || '';
  const exitScanUrl = isLegacyReused ? '' : scanUrl;
  const entryUrl = scan.entry_face_image_url || '';
  const showSideBySide = !isEntry;

  return (
    <div
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-lightbox-title"
      onMouseDown={onClose}
    >
      <div className="scan-lightbox-card" onMouseDown={(event) => event.stopPropagation()}>
        <header className="scan-lightbox-header">
          <div className="scan-lightbox-title-wrap">
            <span className={`direction-badge ${isEntry ? 'direction-entry' : 'direction-exit'}`}>
              {isEntry ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
              {isEntry ? 'Lối vào' : 'Lối ra'}
            </span>
            <h2 id="scan-lightbox-title" className="scan-plate-mono tabular-nums">
              {plateLabel}
            </h2>
            {scan.is_authorized ? (
              <span className="table-status table-status-good">
                <ShieldCheck size={13} />
                Hợp lệ
              </span>
            ) : (
              <span className="table-status table-status-alert">
                <ShieldAlert size={13} />
                {scan.face_match === false ? 'Sai khuôn mặt' : 'Cảnh báo'}
              </span>
            )}
          </div>

          <button
            type="button"
            className="modal-close"
            aria-label="Đóng xem ảnh phóng to"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>

        <div className={`scan-lightbox-grid ${showSideBySide ? 'is-compare' : ''}`}>
          {showSideBySide ? (
            <>
              <PhotoPanel
                src={entryUrl}
                label="Ảnh lúc vào (Chủ xe)"
                timestamp={scan.session?.time_in}
                emptyMessage="Chưa có ảnh lúc vào"
              />
              <PhotoPanel
                src={exitScanUrl}
                label={isMismatch ? 'Ảnh lúc ra (Cảnh báo người lạ)' : 'Ảnh lúc ra (Thực tế)'}
                timestamp={scan.created_at}
                isAlert={isMismatch}
                emptyMessage={
                  isLegacyReused
                    ? 'Bản ghi cũ — chưa tách ảnh cổng ra'
                    : 'Không lưu được ảnh lúc ra'
                }
              />
            </>
          ) : (
            <PhotoPanel
              src={scanUrl}
              label="Ảnh xác thực lối vào"
              timestamp={scan.created_at}
            />
          )}
        </div>

        <footer className="scan-lightbox-meta tabular-nums">
          <div>
            <span>Thời gian quét</span>
            <strong>{formatVnDateTimeFull(scan.created_at)}</strong>
          </div>
          <div>
            <span>Độ tin cậy OCR</span>
            <strong>
              {scan.plate_confidence != null ? `${Number(scan.plate_confidence).toFixed(1)}%` : '—'}
            </strong>
          </div>
          <div>
            <span>Độ tin cậy Face ID</span>
            <strong>
              {scan.face_confidence != null ? `${Number(scan.face_confidence).toFixed(1)}%` : '—'}
            </strong>
          </div>
          <div>
            <span>Thanh chắn</span>
            <strong>{scan.is_authorized ? 'Mở (OPEN)' : 'Giữ đóng (CLOSED)'}</strong>
          </div>
        </footer>

        {!scan.is_authorized && scan.alert_note && (
          <div className="scan-lightbox-alert" role="status">
            <AlertTriangle size={15} />
            <span>{scan.alert_note}</span>
          </div>
        )}
      </div>
    </div>
  );
}
