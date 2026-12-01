import { ArrowDownLeft, ArrowUpRight, ChevronRight, ShieldAlert, ShieldCheck, AlertTriangle, UserRound } from 'lucide-react';

const STATUS_ICON = { good: ShieldCheck, alert: ShieldAlert, warning: AlertTriangle };

/**
 * Thẻ sự kiện dạng mobile thay cho hàng của bảng (chỉ hiển thị < 768px).
 * status: { tone: 'good' | 'alert' | 'warning', label }
 * face:   { tone: 'good' | 'alert', label } | null
 */
export default function MobileLogCard({
  plate,
  isEntry,
  timeLabel,
  ocrLabel,
  ocrTone = 'mid',
  status,
  face,
  onClick,
}) {
  const StatusIcon = STATUS_ICON[status.tone] || ShieldCheck;

  return (
    <button
      type="button"
      className={`m-log-card${status.tone === 'good' ? '' : ' is-flagged'}`}
      onClick={onClick}
      aria-label={`Xem chi tiết lượt ${plate}`}
    >
      <span className="m-log-row">
        <strong className="m-plate tabular-nums">{plate}</strong>
        <span className={`m-dir ${isEntry ? 'is-entry' : 'is-exit'}`}>
          {isEntry ? <ArrowDownLeft size={13} /> : <ArrowUpRight size={13} />}
          {isEntry ? 'Xe vào' : 'Xe ra'}
        </span>
      </span>

      <span className="m-log-row m-log-meta">
        <span className="m-chips">
          <span className="m-time tabular-nums">{timeLabel}</span>
          {ocrLabel && <span className={`m-chip m-chip-ocr-${ocrTone} tabular-nums`}>{ocrLabel}</span>}
          <span className={`m-chip m-chip-${status.tone}`}>
            <StatusIcon size={12} />
            {status.label}
          </span>
          {face && (
            <span className={`m-chip m-chip-${face.tone}`}>
              <UserRound size={12} />
              {face.label}
            </span>
          )}
        </span>
        <ChevronRight size={18} className="m-chevron" aria-hidden="true" />
      </span>
    </button>
  );
}

export function MobileLogSkeleton({ count = 5 }) {
  return (
    <div className="m-log-list" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div className="m-log-card m-log-skeleton" key={i}>
          <span className="skeleton-bar skeleton-w-110 skeleton-lg" />
          <span className="skeleton-bar skeleton-w-80 skeleton-sm" />
        </div>
      ))}
    </div>
  );
}
