import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Camera,
  ShieldAlert,
  ShieldCheck,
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
  const imageSrc = activeScan?.face_image_url || activeScan?.image_url || '';

  const [imgBroken, setImgBroken] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const retriedSrcRef = useRef('');

  useEffect(() => {
    setImgBroken(false);
    setImgLoaded(false);
  }, [imageSrc, tab]);

  const isEntry = tab === 'entry';
  const titleText = isEntry ? 'Ảnh quét lối vào' : 'Ảnh quét lối ra';
  const emptyHighlightClass = isEntry ? 'is-entry-empty' : 'is-exit-empty';
  const emptyText = isEntry
    ? 'Chưa có ảnh lối vào — Ảnh hiện tại ô này sau khi lượt xe được cho phép.'
    : 'Chưa có ảnh lối ra — Ảnh hiện tại ô này sau khi lượt xe được xác thực tại cổng ra.';

  const plateLabel = activeScan?.license_plate
    ? formatLicensePlate(activeScan.license_plate)
    : 'CHƯA RÕ';
  const hasComparison =
    !isEntry && Boolean(activeScan?.entry_face_image_url) && Boolean(imageSrc);

  const handleImageError = () => {
    if (imageSrc && retriedSrcRef.current !== imageSrc) {
      retriedSrcRef.current = imageSrc;
      onRefreshSignedUrls?.();
    }
    setImgBroken(true);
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
            Lối vào
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!isEntry}
            className={`latest-scan-tab ${!isEntry ? 'is-active is-exit' : ''}`}
            onClick={() => onTabChange('exit')}
          >
            Lối ra
          </button>
        </div>
      </div>

      {loading && !activeScan ? (
        <div className="latest-scan-skeleton" aria-hidden="true" />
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
            onError={handleImageError}
          />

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
