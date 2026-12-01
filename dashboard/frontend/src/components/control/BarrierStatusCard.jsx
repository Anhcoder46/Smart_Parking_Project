import { Loader2, Play, ShieldAlert, Square } from 'lucide-react';

const STATUS_CONFIG = {
  idle: {
    badge: 'ĐANG GIỮ',
    toneClass: 'is-idle',
    lampColor: '#f59e0b',
    description: 'Thanh chắn đang đóng an toàn, sẵn sàng tiếp nhận lượt xe.',
  },
  open: {
    badge: 'ĐANG MỞ',
    toneClass: 'is-open',
    lampColor: '#10b981',
    description: 'Đang mở lối cho phương tiện đi qua và tự động hạ cần sau 5 giây.',
  },
  alert: {
    badge: 'CẢNH BÁO',
    toneClass: 'is-alert',
    lampColor: '#ef4444',
    description: 'Giữ thanh chắn đóng do phát hiện cảnh báo xác thực khuôn mặt.',
  },
};

function resolveHardwarePill(hardwareStatus) {
  if (hardwareStatus?.connected) {
    return {
      tone: 'is-online',
      label: `Arduino ${hardwareStatus.port || 'COM'}`,
    };
  }
  if (hardwareStatus?.mode === 'standby' || hardwareStatus?.mode === 'checking') {
    return {
      tone: 'is-standby',
      label: hardwareStatus.mode === 'checking' ? 'Đang kiểm tra COM' : 'Sẵn sàng nối COM',
    };
  }
  return {
    tone: 'is-offline',
    label: 'Arduino ngoại tuyến',
  };
}

export default function BarrierStatusCard({
  state = 'idle',
  source = 'realtime',
  remainingMs = 0,
  totalMs = 5000,
  statusNote = '',
  hardwareStatus = null,
  pendingAction = null,
  onSimulateOpen,
  onSimulateClose,
  onSimulateAlert,
}) {
  const cfg = STATUS_CONFIG[state] || STATUS_CONFIG.idle;
  const isOpen = state === 'open';
  const isBusy = Boolean(pendingAction);
  const progressPercent = isOpen && totalMs > 0
    ? Math.max(0, Math.min(100, (remainingMs / totalMs) * 100))
    : 0;
  const remainingSec = (remainingMs / 1000).toFixed(1);

  const eyebrowLabel =
    source === 'hardware'
      ? 'THANH CHẮN · ĐIỀU KHIỂN ARDUINO'
      : source === 'simulation'
        ? 'THANH CHẮN · MÔ PHỎNG UI'
        : 'THANH CHẮN · ĐỒNG BỘ SỰ KIỆN';

  const hwPill = resolveHardwarePill(hardwareStatus);
  const honestNote = hardwareStatus?.connected
    ? `Kết nối trực tiếp Arduino (${hardwareStatus.port || 'COM'}) • Đồng bộ theo sự kiện kiểm soát`
    : hardwareStatus?.mode === 'standby'
      ? 'Điều khiển barie qua cầu nối COM cục bộ • Tự kết nối khi bấm lệnh'
      : 'Chưa phát hiện Arduino trên cổng COM • Chạy mô phỏng trên Web';

  return (
    <section className={`gate-card barrier-card ${cfg.toneClass}`} aria-label="Trạng thái thanh chắn">
      <div className="gate-card-head">
        <div>
          <span className="gate-card-eyebrow">{eyebrowLabel}</span>
          <h2>Trạng thái Barie</h2>
        </div>
        <span className={`barrier-state-badge ${cfg.toneClass}`}>
          <i aria-hidden="true" />
          {cfg.badge}
        </span>
      </div>

      <div className="barrier-visual-stage" aria-hidden="true">
        <svg viewBox="0 0 320 132" className="barrier-svg">
          <defs>
            <pattern
              id="parkai-barrier-stripes"
              width="20"
              height="12"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(28)"
            >
              <rect width="10" height="12" fill="#ef4444" />
              <rect x="10" width="10" height="12" fill="#ffffff" />
            </pattern>
            <linearGradient id="parkai-pillar-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#1e293b" />
              <stop offset="100%" stopColor="#0f172a" />
            </linearGradient>
          </defs>

          {/* Road surface & lane dash */}
          <line x1="12" y1="114" x2="308" y2="114" stroke="#cbd5e1" strokeWidth="2" strokeLinecap="round" />
          <line
            x1="96"
            y1="114"
            x2="296"
            y2="114"
            stroke="#94a3b8"
            strokeWidth="1.5"
            strokeDasharray="6 6"
          />

          {/* Stop cradle on right */}
          <rect x="272" y="84" width="10" height="30" rx="3" fill="#cbd5e1" />
          <rect x="269" y="80" width="16" height="6" rx="2" fill="#64748b" />

          {/* Animated barrier arm (rotates around pivot x=62, y=78) */}
          <g className={`barrier-arm-group ${isOpen ? 'is-raised' : ''}`}>
            <rect
              x="60"
              y="72"
              width="216"
              height="12"
              rx="6"
              fill="url(#parkai-barrier-stripes)"
              stroke="#0f172a"
              strokeWidth="1.2"
            />
            <rect x="60" y="72" width="24" height="12" rx="4" fill="#334155" />
          </g>

          {/* Barrier housing / pillar */}
          <rect x="34" y="42" width="44" height="72" rx="8" fill="url(#parkai-pillar-grad)" />
          <rect x="38" y="46" width="36" height="14" rx="4" fill="#090d16" />

          {/* Status lamp */}
          <circle cx="56" cy="53" r="4.5" fill={cfg.lampColor} />
          <circle cx="56" cy="53" r="8" fill={cfg.lampColor} opacity="0.22" />

          {/* Pivot hub */}
          <circle cx="62" cy="78" r="9" fill="#e2e8f0" stroke="#0f172a" strokeWidth="2.5" />
          <circle cx="62" cy="78" r="3.5" fill="#0f172a" />
        </svg>
      </div>

      {isOpen ? (
        <div className="barrier-countdown-box">
          <div className="barrier-countdown-top">
            <span>Tự động đóng thanh chắn</span>
            <strong className="tabular-nums">{remainingSec}s</strong>
          </div>
          <div className="barrier-progress-track" role="progressbar" aria-valuenow={Math.round(progressPercent)} aria-valuemin={0} aria-valuemax={100}>
            <div className="barrier-progress-fill" style={{ transform: `scaleX(${progressPercent / 100})` }} />
          </div>
        </div>
      ) : (
        <p className="barrier-desc">{statusNote || cfg.description}</p>
      )}

      <div className="barrier-honest-note">
        {honestNote}
      </div>

      <div className="barrier-demo-bar">
        <div className="barrier-demo-head">
          <span className="barrier-demo-label">Điều khiển &amp; Mô phỏng</span>
          <span
            className={`barrier-hw-pill ${hwPill.tone}`}
            title={hardwareStatus?.detail || hwPill.label}
          >
            <i aria-hidden="true" />
            {hwPill.label}
          </span>
        </div>
        <div className="barrier-demo-actions">
          <button
            type="button"
            className="barrier-demo-btn is-open"
            disabled={isBusy}
            onClick={onSimulateOpen}
          >
            {pendingAction === 'open' ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
            <span>Mở thử 5s</span>
          </button>
          <button
            type="button"
            className="barrier-demo-btn"
            disabled={isBusy}
            onClick={onSimulateClose}
          >
            {pendingAction === 'close' ? <Loader2 size={12} className="animate-spin" /> : <Square size={12} />}
            <span>Đóng</span>
          </button>
          <button
            type="button"
            className="barrier-demo-btn is-alert"
            disabled={isBusy}
            onClick={onSimulateAlert}
          >
            {pendingAction === 'alert' ? <Loader2 size={12} className="animate-spin" /> : <ShieldAlert size={12} />}
            <span>Thử cảnh báo</span>
          </button>
        </div>
      </div>
    </section>
  );
}
