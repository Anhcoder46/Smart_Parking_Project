import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Inbox,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { formatVnTime } from '../../utils/dateTime.js';
import { formatLicensePlate } from '../../utils/licensePlate.js';

function FeedStatusPill({ item }) {
  if (item.is_authorized) {
    return (
      <span className="feed-status-pill is-valid">
        <ShieldCheck size={12} />
        <span>Hợp lệ</span>
      </span>
    );
  }
  if (item.control_status === 'face_mismatch' || item.face_match === false) {
    return (
      <span className="feed-status-pill is-alert">
        <ShieldAlert size={12} />
        <span>Sai mặt</span>
      </span>
    );
  }
  return (
    <span className="feed-status-pill is-warning">
      <AlertTriangle size={12} />
      <span>Cảnh báo</span>
    </span>
  );
}

export default function LiveEventFeed({ items = [], loading, onSelectItem, onViewAll }) {
  return (
    <section className="gate-card live-feed-card" aria-label="Dòng sự kiện trực tiếp">
      <div className="gate-card-head">
        <div>
          <span className="gate-card-eyebrow">5 LƯỢT MỚI NHẤT</span>
          <h2>Dòng sự kiện trực tiếp</h2>
        </div>
        <button type="button" className="feed-view-all-btn" onClick={onViewAll}>
          <span>Xem tất cả</span>
          <ArrowRight size={13} />
        </button>
      </div>

      {loading && !items.length ? (
        <div className="feed-skeleton-list" aria-hidden="true">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={`feed-skel-${index}`} className="feed-skeleton-row">
              <span className="skeleton-bar skeleton-w-56" />
              <span className="skeleton-bar skeleton-w-100" />
              <span className="skeleton-bar skeleton-w-64 skeleton-pill" />
            </div>
          ))}
        </div>
      ) : !items.length ? (
        <div className="feed-empty">
          <Inbox size={20} />
          <span>Chưa có sự kiện nào được ghi nhận.</span>
        </div>
      ) : (
        <ul className="live-feed-list">
          {items.map((item) => {
            const isSystemAlert = item.feed_type === 'system_alert';
            const isEntry = item.direction === 'entry';
            const plateLabel = item.license_plate
              ? formatLicensePlate(item.license_plate)
              : 'CHƯA RÕ';

            return (
              <li key={item.feed_key || item.id}>
                <button
                  type="button"
                  className={`live-feed-row ${isSystemAlert ? 'is-system-alert' : ''}`}
                  onClick={() => {
                    if (!isSystemAlert) {
                      onSelectItem?.(item);
                    }
                  }}
                >
                  <span className="feed-time tabular-nums">{formatVnTime(item.created_at)}</span>

                  <div className="feed-main">
                    {isSystemAlert ? (
                      <strong className="feed-alert-title">
                        {item.action_type || 'Cảnh báo hệ thống'}
                      </strong>
                    ) : (
                      <strong className="feed-plate-mono tabular-nums">{plateLabel}</strong>
                    )}

                    {!isSystemAlert ? (
                      <span className={`feed-dir-tag ${isEntry ? 'is-entry' : 'is-exit'}`}>
                        {isEntry ? <ArrowDownLeft size={11} /> : <ArrowUpRight size={11} />}
                        <span>{isEntry ? 'Vào' : 'Ra'}</span>
                      </span>
                    ) : (
                      <span className="feed-alert-desc">{item.description}</span>
                    )}
                  </div>

                  <FeedStatusPill item={item} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
