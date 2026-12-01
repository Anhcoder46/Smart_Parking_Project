import { useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Eye,
  Inbox,
  SearchX,
  ShieldAlert,
  ShieldCheck,
  UserRound,
  WifiOff,
} from 'lucide-react';
import { formatVnDate, formatVnTime } from '../../utils/dateTime.js';
import { formatLicensePlate } from '../../utils/licensePlate.js';
import MobileLogCard, { MobileLogSkeleton } from '../MobileLogCard.jsx';

function OcrBadge({ confidence }) {
  if (confidence === null || confidence === undefined) return null;
  const value = Number(confidence);
  if (Number.isNaN(value)) return null;

  let toneClass = 'ocr-pill-mid';
  if (value >= 85) toneClass = 'ocr-pill-high';
  else if (value < 65) toneClass = 'ocr-pill-low';

  return (
    <span className={`ocr-pill ${toneClass} tabular-nums`}>
      OCR {value.toFixed(0)}%
    </span>
  );
}

function FaceThumb({ src, alt }) {
  const [broken, setBroken] = useState(false);

  if (!src || broken) {
    return (
      <div className="activity-avatar-fallback" aria-hidden="true">
        <UserRound size={16} />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      className="activity-avatar-img"
      onError={() => setBroken(true)}
    />
  );
}

function ControlStatusBadge({ item }) {
  if (item.is_authorized) {
    return (
      <span className="table-status table-status-good">
        <ShieldCheck size={13} />
        Hợp lệ
      </span>
    );
  }
  if (item.control_status === 'face_mismatch' || item.face_match === false) {
    return (
      <span className="table-status table-status-alert">
        <ShieldAlert size={13} />
        Sai khuôn mặt
      </span>
    );
  }
  return (
    <span className="table-status table-status-warning">
      <AlertTriangle size={13} />
      Từ chối / Cảnh báo
    </span>
  );
}

function SkeletonRows() {
  return Array.from({ length: 6 }, (_, index) => (
    <tr key={`skeleton-${index}`} aria-hidden="true">
      <td>
        <div className="skeleton-stack">
          <span className="skeleton-bar skeleton-w-64" />
          <span className="skeleton-bar skeleton-w-80 skeleton-sm" />
        </div>
      </td>
      <td>
        <div className="skeleton-stack">
          <span className="skeleton-bar skeleton-w-110 skeleton-lg" />
          <span className="skeleton-bar skeleton-w-56 skeleton-sm" />
        </div>
      </td>
      <td>
        <div className="skeleton-face">
          <span className="skeleton-circle" />
          <span className="skeleton-bar skeleton-w-72 skeleton-sm" />
        </div>
      </td>
      <td>
        <span className="skeleton-bar skeleton-w-84 skeleton-pill" />
      </td>
      <td>
        <span className="skeleton-bar skeleton-w-100 skeleton-pill" />
      </td>
      <td style={{ textAlign: 'center' }}>
        <span className="skeleton-bar skeleton-w-32 skeleton-pill" />
      </td>
    </tr>
  ));
}

export default function ActivityTable({
  items,
  loading,
  error,
  hasActiveFilters,
  onSelectItem,
  onRetry,
  onClearFilters,
}) {
  if (error && !items.length) {
    return (
      <div className="activity-error-box" role="alert">
        <div className="activity-error-icon">
          <WifiOff size={24} />
        </div>
        <div className="activity-error-copy">
          <h3>Không thể kết nối máy chủ API</h3>
          <p>{error.message || 'Vui lòng kiểm tra lại dịch vụ Backend và thử kết nối lại.'}</p>
        </div>
        <button type="button" className="button button-primary" onClick={onRetry}>
          Thử kết nối lại
        </button>
      </div>
    );
  }

  const showInitialSkeleton = loading && !items.length;

  return (
    <div className="activity-table-wrap">
      {loading && items.length > 0 && (
        <div className="activity-loading-line" aria-hidden="true" />
      )}

      {error && items.length > 0 && (
        <div className="activity-inline-error" role="status">
          <WifiOff size={15} />
          <span>{error.message}</span>
          <button type="button" onClick={onRetry}>
            Thử kết nối lại
          </button>
        </div>
      )}

      <div className="table-scroll only-desktop">
        <table className="data-table activity-data-table">
          <thead>
            <tr>
              <th>Thời gian</th>
              <th>Biển số xe</th>
              <th>Ảnh quét</th>
              <th>Chiều di chuyển / Cổng</th>
              <th>Kết quả kiểm soát</th>
              <th style={{ width: '84px', textAlign: 'center' }}>Chi tiết</th>
            </tr>
          </thead>
          <tbody>
            {showInitialSkeleton && <SkeletonRows />}

            {!showInitialSkeleton &&
              items.map((item) => {
                const isEntry = item.direction === 'entry';
                const plateLabel = item.license_plate
                  ? formatLicensePlate(item.license_plate)
                  : 'CHƯA RÕ';
                const faceSrc = item.face_image_url || item.image_url || '';

                return (
                  <tr
                    key={item.id}
                    className="clickable-row"
                    tabIndex={0}
                    onClick={() => onSelectItem(item)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onSelectItem(item);
                      }
                    }}
                  >
                    <td>
                      <div className="activity-time-cell tabular-nums">
                        <strong>{formatVnTime(item.created_at)}</strong>
                        <span>{formatVnDate(item.created_at)}</span>
                      </div>
                    </td>

                    <td>
                      <div className="activity-plate-cell">
                        <strong className="plate-text tabular-nums">{plateLabel}</strong>
                        <OcrBadge confidence={item.plate_confidence} />
                      </div>
                    </td>

                    <td>
                      <div className="face-cell">
                        <FaceThumb src={faceSrc} alt={`Ảnh quét ${plateLabel}`} />
                        <span>
                          <small className="tabular-nums">
                            {item.face_confidence != null
                              ? `Face ID ${Number(item.face_confidence).toFixed(1)}%`
                              : faceSrc
                                ? 'Đã lưu ảnh'
                                : 'Chưa có ảnh'}
                          </small>
                        </span>
                      </div>
                    </td>

                    <td>
                      <span className={`direction-badge ${isEntry ? 'direction-entry' : 'direction-exit'}`}>
                        {isEntry ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
                        {isEntry ? 'Xe vào' : 'Xe ra'}
                      </span>
                    </td>

                    <td>
                      <ControlStatusBadge item={item} />
                    </td>

                    <td style={{ textAlign: 'center' }}>
                      <button
                        type="button"
                        className="activity-row-eye-btn"
                        aria-label={`Xem chi tiết lượt ${plateLabel}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onSelectItem(item);
                        }}
                      >
                        <Eye size={16} />
                      </button>
                    </td>
                  </tr>
                );
              })}

            {!showInitialSkeleton && !items.length && !error && (
              <tr>
                <td colSpan={6}>
                  <div className="empty-state">
                    {hasActiveFilters ? <SearchX size={34} /> : <Inbox size={34} />}
                    <strong>0 lượt phù hợp</strong>
                    <span>
                      {hasActiveFilters
                        ? 'Không có bản ghi nào khớp với điều kiện lọc hiện tại.'
                        : 'Chưa có dữ liệu nhật ký hoạt động được ghi nhận từ hệ thống camera.'}
                    </span>
                    {hasActiveFilters && (
                      <button
                        type="button"
                        className="button button-secondary"
                        onClick={onClearFilters}
                      >
                        Xóa toàn bộ bộ lọc
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="only-mobile">
        {showInitialSkeleton && <MobileLogSkeleton />}

        {!showInitialSkeleton && items.length > 0 && (
          <div className="m-log-list">
            {items.map((item) => {
              const plateLabel = item.license_plate ? formatLicensePlate(item.license_plate) : 'CHƯA RÕ';
              const ocr = item.plate_confidence != null ? Number(item.plate_confidence) : null;
              const mismatch = item.control_status === 'face_mismatch' || item.face_match === false;
              let status = { tone: 'warning', label: 'Cảnh báo' };
              if (item.is_authorized) status = { tone: 'good', label: 'Hợp lệ' };
              else if (mismatch) status = { tone: 'alert', label: 'Sai mặt' };

              let face = null;
              if (item.face_match === true) face = { tone: 'good', label: 'Khớp mặt' };
              else if (item.face_match === false && status.label !== 'Sai mặt') face = { tone: 'alert', label: 'Sai mặt' };

              return (
                <MobileLogCard
                  key={item.id}
                  plate={plateLabel}
                  isEntry={item.direction === 'entry'}
                  timeLabel={`${formatVnTime(item.created_at)} · ${formatVnDate(item.created_at)}`}
                  ocrLabel={ocr != null && !Number.isNaN(ocr) ? `OCR ${ocr.toFixed(0)}%` : null}
                  ocrTone={ocr >= 85 ? 'high' : ocr < 65 ? 'low' : 'mid'}
                  status={status}
                  face={face}
                  onClick={() => onSelectItem(item)}
                />
              );
            })}
          </div>
        )}

        {!showInitialSkeleton && !items.length && !error && (
          <div className="empty-state">
            {hasActiveFilters ? <SearchX size={34} /> : <Inbox size={34} />}
            <strong>0 lượt phù hợp</strong>
            <span>
              {hasActiveFilters
                ? 'Không có bản ghi nào khớp với điều kiện lọc hiện tại.'
                : 'Chưa có dữ liệu nhật ký hoạt động được ghi nhận từ hệ thống camera.'}
            </span>
            {hasActiveFilters && (
              <button type="button" className="button button-secondary" onClick={onClearFilters}>
                Xóa toàn bộ bộ lọc
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
