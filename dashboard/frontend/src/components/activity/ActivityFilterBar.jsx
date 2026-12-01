import { useState } from 'react';
import { Calendar, RefreshCw, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';

const QUICK_FILTERS = [
  { id: 'all', label: 'Tất cả' },
  { id: 'in', label: 'Xe vào' },
  { id: 'out', label: 'Xe ra' },
  { id: 'alert', label: 'Cảnh báo' },
];

const TIME_PRESETS = [
  { id: 'today', label: 'Hôm nay' },
  { id: '24h', label: '24 giờ qua' },
  { id: '7d', label: '7 ngày' },
];

const numberFormat = new Intl.NumberFormat('vi-VN');

export default function ActivityFilterBar({
  filters,
  total,
  loading,
  isRefreshing,
  hasActiveFilters,
  dateRangeError,
  onPlateChange,
  onFromChange,
  onToChange,
  onQuickFilter,
  onTimePreset,
  onClear,
  onRefresh,
}) {
  const spinning = loading || isRefreshing;
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetCount = (filters.from ? 1 : 0) + (filters.to ? 1 : 0);

  return (
    <section className="activity-filter-card" aria-label="Bộ lọc nhật ký hoạt động">
      <div className="activity-filter-top">
        <div className="activity-filter-title">
          <strong>Bộ lọc tra cứu</strong>
          <span>Tìm theo biển số, khoảng thời gian và trạng thái kiểm soát</span>
        </div>

        <div className="activity-match-counter" aria-live="polite">
          <strong className="tabular-nums">{numberFormat.format(total ?? 0)}</strong>
          <span>lượt phù hợp</span>
        </div>
      </div>

      <div className="activity-filter-grid">
        <div className="activity-field">
          <label htmlFor="activity-plate-search">Biển số xe</label>
          <div className="activity-input-shell">
            <Search size={15} className="activity-input-icon" aria-hidden="true" />
            <input
              id="activity-plate-search"
              type="text"
              value={filters.plate}
              onChange={(event) => onPlateChange(event.target.value)}
              placeholder="Ví dụ: 43A-123.45 hoặc 43A12345"
              aria-label="Tìm kiếm theo biển số xe"
              className="tabular-nums"
              autoComplete="off"
              spellCheck={false}
            />
            {filters.plate && (
              <button
                type="button"
                className="activity-clear-input"
                aria-label="Xóa từ khóa biển số"
                onClick={() => onPlateChange('')}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          className="filter-open-btn"
          aria-label="Mở bộ lọc thời gian"
          onClick={() => setSheetOpen(true)}
        >
          <SlidersHorizontal size={18} />
          <span>Bộ lọc</span>
          {sheetCount > 0 && <span className="filter-open-badge">{sheetCount}</span>}
        </button>

        <div className={`filter-sheet${sheetOpen ? ' is-open' : ''}`}>
          <button
            type="button"
            className="filter-sheet-backdrop"
            aria-label="Đóng bộ lọc"
            onClick={() => setSheetOpen(false)}
          />
          <div className="filter-sheet-panel" role="dialog" aria-label="Bộ lọc thời gian">
            <div className="filter-sheet-handle" aria-hidden="true" />
            <div className="filter-sheet-head">
              <strong>Bộ lọc thời gian</strong>
              <button type="button" className="filter-sheet-close" aria-label="Đóng" onClick={() => setSheetOpen(false)}>
                <X size={18} />
              </button>
            </div>
        <div className="activity-field">
          <label htmlFor="activity-from-time">Từ thời gian</label>
          <div className={`activity-input-shell ${dateRangeError ? 'activity-input-invalid' : ''}`}>
            <Calendar size={15} className="activity-input-icon" aria-hidden="true" />
            <input
              id="activity-from-time"
              type="datetime-local"
              value={filters.from}
              onChange={(event) => onFromChange(event.target.value)}
              aria-label="Từ thời gian"
              className="activity-date-input tabular-nums"
            />
          </div>
        </div>

        <div className="activity-field">
          <label htmlFor="activity-to-time">Đến thời gian</label>
          <div className={`activity-input-shell ${dateRangeError ? 'activity-input-invalid' : ''}`}>
            <Calendar size={15} className="activity-input-icon" aria-hidden="true" />
            <input
              id="activity-to-time"
              type="datetime-local"
              value={filters.to}
              onChange={(event) => onToChange(event.target.value)}
              aria-label="Đến thời gian"
              className="activity-date-input tabular-nums"
            />
          </div>
        </div>

        <div className="activity-action-icons">
          <button
            type="button"
            className="activity-icon-btn activity-icon-btn-danger has-tooltip"
            aria-label="Xóa toàn bộ bộ lọc"
            data-tooltip="Xóa toàn bộ bộ lọc"
            disabled={!hasActiveFilters}
            onClick={onClear}
          >
            <Trash2 size={16} />
          </button>

          <button
            type="button"
            className="activity-icon-btn has-tooltip"
            aria-label="Làm mới dữ liệu"
            data-tooltip="Làm mới dữ liệu"
            disabled={spinning}
            onClick={onRefresh}
          >
            <RefreshCw size={16} className={spinning ? 'animate-spin' : ''} />
          </button>
        </div>
            <button
              type="button"
              className="button button-primary filter-sheet-apply"
              onClick={() => setSheetOpen(false)}
            >
              Xem {numberFormat.format(total ?? 0)} kết quả
            </button>
          </div>
        </div>
      </div>

      {dateRangeError && (
        <p className="activity-inline-warning" role="alert">
          {dateRangeError}
        </p>
      )}

      <div className="activity-quick-row">
        <div className="activity-quick-pills" role="group" aria-label="Lọc nhanh theo cổng và trạng thái">
          {QUICK_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`activity-pill ${filters.activeQuickFilter === item.id ? 'is-active' : ''}`}
              aria-pressed={filters.activeQuickFilter === item.id}
              onClick={() => onQuickFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="activity-quick-pills" role="group" aria-label="Lọc nhanh theo khoảng thời gian">
          {TIME_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`activity-pill activity-pill-subtle ${filters.activePreset === preset.id ? 'is-active' : ''}`}
              aria-pressed={filters.activePreset === preset.id}
              onClick={() => onTimePreset(preset.id)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
