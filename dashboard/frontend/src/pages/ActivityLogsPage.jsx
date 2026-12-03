import { useEffect, useState } from 'react';
import { Clock, Sparkles } from 'lucide-react';
import ActivityDetailDrawer from '../components/activity/ActivityDetailDrawer.jsx';
import ActivityFilterBar from '../components/activity/ActivityFilterBar.jsx';
import ActivityTable from '../components/activity/ActivityTable.jsx';
import PaginationBar from '../components/activity/PaginationBar.jsx';
import { useActivityLogs } from '../hooks/useActivityLogs.js';
import { formatVnDate, formatVnTime } from '../utils/dateTime.js';

export default function ActivityLogsPage({ realtime }) {
  const {
    items,
    pagination,
    loading,
    isRefreshing,
    error,
    dateRangeError,
    pendingNewCount,
    apiStatus,
    apiStatusDetail,
    hasActiveFilters,
    filters,
    actions,
  } = useActivityLogs();

  const [selectedItem, setSelectedItem] = useState(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const isConnected = apiStatus === 'connected';
  const statusLabel = isConnected
    ? realtime
      ? 'API & Realtime trực tuyến'
      : 'API trực tuyến'
    : apiStatus === 'checking'
      ? 'Đang kiểm tra API…'
      : 'Mất kết nối API';

  const statusTooltip = isConnected
    ? `${apiStatusDetail}${realtime ? ' • Supabase Realtime đang đồng bộ' : ''}`
    : apiStatusDetail;

  return (
    <div className="page-stack">
      <header className="activity-header">
        <div className="activity-header-left">
          <div className="activity-breadcrumb">
            <span>Vận hành</span>
            <span>/</span>
            <span>Giám sát</span>
          </div>
          <h1>Nhật ký hoạt động</h1>
          <p>Tra cứu thời gian, biển số, ảnh xác thực và kết quả kiểm soát thời gian thực.</p>
        </div>

        <div className="activity-header-right">
          <div
            className={`activity-status-pill has-tooltip ${
              isConnected ? 'is-online' : apiStatus === 'checking' ? 'is-checking' : 'is-offline'
            }`}
            data-tooltip={statusTooltip}
            aria-label={statusTooltip}
          >
            <span className="activity-status-dot" aria-hidden="true" />
            <span>{statusLabel}</span>
          </div>

          <div className="activity-clock-pill tabular-nums" aria-label="Đồng hồ múi giờ Việt Nam">
            <Clock size={14} aria-hidden="true" />
            <strong>{formatVnTime(now)}</strong>
            <span>•</span>
            <span>{formatVnDate(now)}</span>
          </div>
        </div>
      </header>

      <ActivityFilterBar
        filters={filters}
        total={pagination.total}
        loading={loading}
        isRefreshing={isRefreshing}
        hasActiveFilters={hasActiveFilters}
        dateRangeError={dateRangeError}
        onPlateChange={actions.setPlate}
        onFromChange={actions.setFrom}
        onToChange={actions.setTo}
        onQuickFilter={actions.updateQuickFilter}
        onTimePreset={actions.applyTimePreset}
        onClear={actions.clearFilters}
        onRefresh={actions.refresh}
      />

      {pendingNewCount > 0 && (
        <div className="activity-realtime-bar">
          <button
            type="button"
            className="activity-realtime-pill"
            onClick={actions.refresh}
          >
            <Sparkles size={14} />
            <span>Có {pendingNewCount} lượt mới • Nhấn để cập nhật</span>
          </button>
        </div>
      )}

      <section className="surface-card activity-table-surface" aria-label="Danh sách nhật ký hoạt động">
        <ActivityTable
          items={items}
          loading={loading}
          error={error}
          hasActiveFilters={hasActiveFilters}
          onSelectItem={setSelectedItem}
          onRetry={actions.refresh}
          onClearFilters={actions.clearFilters}
        />

        <PaginationBar
          page={pagination.page}
          limit={pagination.limit}
          total={pagination.total}
          totalPages={pagination.totalPages}
          onPageChange={actions.setPage}
          onLimitChange={actions.setLimit}
        />
      </section>

      <ActivityDetailDrawer item={selectedItem} onClose={() => setSelectedItem(null)} />
    </div>
  );
}
