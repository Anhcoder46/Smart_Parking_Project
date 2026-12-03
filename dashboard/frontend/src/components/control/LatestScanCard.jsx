import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Camera,
  ShieldAlert,
  ShieldCheck,
  UserRound,
  ZoomIn,
} from 'lucide-react';
import { formatVnTime } from '../../utils/dateTime.js';
import { formatLicensePlate } from '../../utils/licensePlate.js';

export default function LatestScanCard({
  tab = 'entry',
  onTabChange,
  entryScan,
  exitScan,
  loading,
  onOpenLightbox,
  onRefreshSignedUrls,
}) {
  const activeScan = tab === 'entry' ? entryScan : exitScan;
  const isEntry = tab === 'entry';
  const imageSrc = activeScan?.face_image_url || activeScan?.image_url || '';
  const entryUrl = activeScan?.entry_face_image_url || '';
  const isMismatch =
    activeScan?.control_status === 'face_mismatch' || activeScan?.face_match === false;
  const isLegacyReused = Boolean(
    activeScan?.is_legacy_reused_image ??
      (!isEntry &&
        activeScan?.image_path &&
        activeScan?.entry_image_path &&
        activeScan.image_path === activeScan.entry_image_path),
  );
  const exitUrl = isLegacyReused ? '' : imageSrc;

  const [imgBroken, setImgBroken] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [entryBroken, setEntryBroken] = useState(false);
  const [exitBroken, setExitBroken] = useState(false);
  const retriedSrcRef = useRef('');

  useEffect(() => {
    setImgBroken(false);
    setImgLoaded(false);
    setEntryBroken(false);
    setExitBroken(false);
  }, [imageSrc, entryUrl, tab, activeScan?.id]);

  const titleText = isEntry ? 'Ảnh quét lối vào' : 'Ảnh quét lối ra';
  const emptyHighlightClass = isEntry ? 'is-entry-empty' : 'is-exit-empty';
  const emptyText = isEntry
    ? 'Chưa có ảnh lối vào — Ảnh hiện tại ô này sau khi lượt xe được cho phép.'
    : 'Chưa có ảnh lối ra — Ảnh hiện tại ô này sau khi lượt xe được xác thực tại cổng ra.';

  const plateLabel = activeScan?.license_plate
    ? formatLicensePlate(activeScan.license_plate)
    : 'CHƯA RÕ';
  const hasEntryOrExitCompare = !isEntry && Boolean(activeScan) && Boolean(entryUrl || exitUrl);
  const hasComparison = !isEntry && Boolean(entryUrl) && Boolean(exitUrl);

  const handleImageError = (failedSrc, setter) => {
    if (failedSrc && retriedSrcRef.current !== failedSrc) {
      retriedSrcRef.current = failedSrc;
      onRefreshSignedUrls?.();
    }
    setter(true);
  };

  return (
    <section className="gate-card latest-scan-card" aria-label={titleText}>
      <div className="gate-card-head">
        <div className="latest-scan-title-group">
          <h2>{titleText}</h2>
          <span className="gate-pill-muted">Lượt gần nhất</span>
        </div>

        <div className="latest-scan-tabs" role="tablist" aria-label="Chọn làn xem ảnh quét">
          <button
            type="button"
            role="tab"
            aria-selected={isEntry}
            className={`latest-scan-tab ${isEntry ? 'is-active is-entry' : ''}`}
            onClick={() => onTabChange('entry')}
          >
            <ArrowDownLeft size={13} aria-hidden="true" />
            <span>Lối vào</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!isEntry}
            className={`latest-scan-tab ${!isEntry ? 'is-active is-exit' : ''}`}
            onClick={() => onTabChange('exit')}
          >
            <ArrowUpRight size={13} aria-hidden="true" />
            <span>Lối ra</span>
          </button>
        </div>
      </div>

      {loading && !activeScan ? (
        <div className="latest-scan-skeleton" aria-hidden="true" />
      ) : hasEntryOrExitCompare ? (
        <div
          className={`latest-scan-frame is-compare${isMismatch ? ' is-mismatch' : ''}`}
          role="button"
          tabIndex={0}
          aria-label={`Phóng to ${titleText} của xe ${plateLabel}`}
          onClick={() => onOpenLightbox(activeScan)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onOpenLightbox(activeScan);
            }
          }}
        >
          <div className="latest-scan-compare-grid">
            <div className="latest-scan-compare-pane">
              <span className="latest-scan-pane-tag">Lúc vào</span>
              {entryUrl && !entryBroken ? (
                <img
                  src={entryUrl}
                  alt={`Ảnh lúc vào - ${plateLabel}`}
                  loading="lazy"
                  onError={() => handleImageError(entryUrl, setEntryBroken)}
                />
              ) : (
                <div className="latest-scan-pane-empty">
                  <UserRound size={20} />
                  <span>Chưa có ảnh vào</span>
                </div>
              )}
            </div>

            <div className={`latest-scan-compare-pane${isMismatch ? ' is-alert' : ''}`}>
              <span className={`latest-scan-pane-tag${isMismatch ? ' is-alert' : ''}`}>
                {isMismatch ? 'Lúc ra · Người lạ' : 'Lúc ra'}
              </span>
              {exitUrl && !exitBroken ? (
                <img
                  src={exitUrl}
                  alt={`Ảnh lúc ra - ${plateLabel}`}
                  loading="lazy"
                  onError={() => handleImageError(exitUrl, setExitBroken)}
                />
              ) : (
                <div className="latest-scan-pane-empty">
                  <UserRound size={20} />
                  <span>{isLegacyReused ? 'Bản ghi cũ' : 'Chưa có ảnh ra'}</span>
                </div>
              )}
            </div>
          </div>

          <div className="latest-scan-top-actions">
            {hasComparison && (
              <span className="scan-compare-pill">
                <ArrowLeftRight size={12} />
                <span>Đối chiếu vào ↔ ra</span>
              </span>
            )}
            <span className="scan-zoom-pill">
              <ZoomIn size={13} />
              <span>Phóng to</span>
            </span>
          </div>

          <div className="latest-scan-overlay">
            <div className="latest-scan-meta-left">
              <strong className="scan-plate-mono tabular-nums">{plateLabel}</strong>
              <span className="scan-meta-sub tabular-nums">
                {formatVnTime(activeScan.created_at)}
                {activeScan.plate_confidence != null
                  ? ` · OCR ${Number(activeScan.plate_confidence).toFixed(0)}%`
                  : ''}
              </span>
            </div>

            <span
              className={`scan-verdict-badge ${
                activeScan.is_authorized ? 'is-valid' : 'is-mismatch'
              }`}
            >
              {activeScan.is_authorized ? <ShieldCheck size={12} /> : <ShieldAlert size={12} />}
              <span>
                {activeScan.is_authorized
                  ? 'Hợp lệ'
                  : activeScan.face_match === false
                    ? 'Sai mặt'
                    : 'Cảnh báo'}
              </span>
            </span>
          </div>
        </div>
      ) : activeScan && imageSrc && !imgBroken ? (
        <div
          className="latest-scan-frame"
          role="button"
          tabIndex={0}
          aria-label={`Phóng to ${titleText} của xe ${plateLabel}`}
          onClick={() => onOpenLightbox(activeScan)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onOpenLightbox(activeScan);
            }
          }}
        >
          {!imgLoaded && <div className="latest-scan-skeleton is-overlay" aria-hidden="true" />}

          <img
            src={imageSrc}
            alt={`${titleText} - ${plateLabel}`}
            loading="lazy"
            onLoad={() => setImgLoaded(true)}
            onError={() => handleImageError(imageSrc, setImgBroken)}
          />

          <div className="latest-scan-top-actions">
            <span className="scan-zoom-pill">
              <ZoomIn size={13} />
              <span>Phóng to</span>
            </span>
          </div>

          <div className="latest-scan-overlay">
            <div className="latest-scan-meta-left">
              <strong className="scan-plate-mono tabular-nums">{plateLabel}</strong>
              <span className="scan-meta-sub tabular-nums">
                {formatVnTime(activeScan.created_at)}
                {activeScan.plate_confidence != null
                  ? ` · OCR ${Number(activeScan.plate_confidence).toFixed(0)}%`
                  : ''}
              </span>
            </div>

            <span
              className={`scan-verdict-badge ${
                activeScan.is_authorized ? 'is-valid' : 'is-mismatch'
              }`}
            >
              {activeScan.is_authorized ? <ShieldCheck size={12} /> : <ShieldAlert size={12} />}
              <span>
                {activeScan.is_authorized
                  ? 'Hợp lệ'
                  : activeScan.face_match === false
                    ? 'Sai mặt'
                    : 'Cảnh báo'}
              </span>
            </span>
          </div>
        </div>
      ) : (
        <div className={`latest-scan-empty ${emptyHighlightClass}`}>
          <div className="latest-scan-empty-icon">
            <Camera size={22} />
          </div>
          <p>{emptyText}</p>
        </div>
      )}
    </section>
  );
}
