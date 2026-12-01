import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  CarFront,
  Clock3,
  Eye,
  RefreshCw,
  Search,
  ServerOff,
  ShieldAlert,
  ShieldCheck,
  UserRound,
  X,
} from 'lucide-react';
import PaginationTable from '../components/PaginationTable.jsx';
import MobileLogCard from '../components/MobileLogCard.jsx';
import { formatLicensePlate } from '../utils/licensePlate.js';

const numberFormat = new Intl.NumberFormat('vi-VN');
const dateFormat = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' });

function mobileTime(value) {
  const d = new Date(value);
  const time = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const date = d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: '2-digit' });
  return `${time} · ${date}`;
}

function MetricCard({ title, value, detail, icon: Icon, color, progress, pills, wide }) {
  let progressColor = 'bg-blue-600';
  if (color === 'green') progressColor = 'bg-emerald-500';
  if (color === 'violet') progressColor = 'bg-indigo-500';
  if (color === 'amber') progressColor = 'bg-amber-500';

  return (
    <article className={`metric-card${wide ? ' metric-card-wide' : ''}`}>
      <div className="metric-card-header">
        <p>{title}</p>
        <div className={`metric-icon metric-icon-${color}`}>
          <Icon size={20} strokeWidth={2.2} />
        </div>
      </div>
      <strong>{value == null ? '—' : (typeof value === 'number' ? numberFormat.format(value) : value)}</strong>
      <span className="metric-detail">{detail}</span>
      {pills && (
        <div className="metric-pills">
          <span className="metric-pill is-entry"><ArrowDownLeft size={13} />{pills[0]} vào</span>
          <span className="metric-pill is-exit"><ArrowUpRight size={13} />{pills[1]} ra</span>
        </div>
      )}
      {progress != null && (
        <div className="occupancy-track" aria-hidden="true">
          <div
            className={`occupancy-fill ${progressColor}`}
            style={{ transform: `scaleX(${Math.min(100, Math.max(0, progress)) / 100})` }}
          />
        </div>
      )}
    </article>
  );
}

function EmptyState({ title, message, onRetry, icon: Icon = ServerOff }) {
  return (
    <div className="empty-state">
      <Icon size={32} />
      <strong>{title}</strong>
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="button button-secondary" onClick={onRetry}>
          Thử tải lại dữ liệu
        </button>
      )}
    </div>
  );
}

function FaceThumb({ src }) {
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  if (!src || broken) {
    return (
      <div className="w-10 h-10 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400">
        <UserRound size={16} />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt="Ảnh khuôn mặt phiên gửi xe"
      loading="lazy"
      onError={() => setBroken(true)}
    />
  );
}

export default function OverviewPage({
  dashboard,
  loading,
  error,
  onRefresh,
  onSelect,
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [filterTab, setFilterTab] = useState('all'); // 'all' | 'entry' | 'exit' | 'warning'
  const [searchQuery, setSearchQuery] = useState('');

  const logs = dashboard?.logs || [];
  const stats = dashboard?.stats || {};

  const totalSlots = stats.totalSlots || 50;
  const occupied = stats.occupied || 0;
  const available = stats.available != null ? stats.available : Math.max(totalSlots - occupied, 0);
  const occupancyRate = totalSlots ? Math.round((occupied / totalSlots) * 100) : 0;
  const entryCount = stats.todayEntries || 0;
  const exitCount = stats.todayExits || 0;

  const filteredLogs = useMemo(() => {
    return logs.filter((log) => {
      const authorized = log.is_authorized ?? log.face_match;

      if (filterTab === 'entry' && log.direction !== 'entry') return false;
      if (filterTab === 'exit' && log.direction !== 'exit') return false;
      if (filterTab === 'warning' && authorized) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchPlate = (log.license_plate || '').toLowerCase().includes(q);
        if (!matchPlate) return false;
      }

      return true;
    });
  }, [logs, filterTab, searchQuery]);

  useEffect(() => {
    setPage(1);
  }, [filterTab, searchQuery, pageSize]);

  const entryTotal = useMemo(() => logs.filter((l) => l.direction === 'entry').length, [logs]);
  const exitTotal = useMemo(() => logs.filter((l) => l.direction === 'exit').length, [logs]);
  const warningTotal = useMemo(() => logs.filter((l) => !(l.is_authorized ?? l.face_match)).length, [logs]);

  const cards = [
    {
      title: 'Chỗ trống khả dụng',
      value: available,
      detail: `Trên tổng số ${numberFormat.format(totalSlots)} vị trí đỗ`,
      icon: CarFront,
      color: 'blue',
      progress: Math.round((available / totalSlots) * 100),
    },
    {
      title: 'Phương tiện trong bãi',
      value: occupied,
      detail: `Tỷ lệ lấp đầy: ${occupancyRate}%`,
      icon: Activity,
      color: occupancyRate > 85 ? 'amber' : 'green',
      progress: occupancyRate,
    },
    {
      title: 'Lượt xe trong ngày',
      value: entryCount + exitCount,
      detail: `${numberFormat.format(entryCount)} lượt vào • ${numberFormat.format(exitCount)} lượt ra`,
      icon: ArrowDownLeft,
      color: 'violet',
      wide: true,
      pills: [numberFormat.format(entryCount), numberFormat.format(exitCount)],
    },
  ];

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <h1>Tổng quan bãi đỗ xe</h1>
          <p>Giám sát sức chứa bãi đỗ, luồng phương tiện ra/vào và điều khiển cổng barie tự động.</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="button button-secondary refresh-btn"
            aria-label="Làm mới dữ liệu"
            onClick={onRefresh}
            disabled={loading}
          >
            <RefreshCw size={16} className={loading ? 'spin' : ''} />
            <span className="btn-label">{loading ? 'Đang cập nhật…' : 'Làm mới'}</span>
          </button>
        </div>
      </div>

      <section className="metric-grid" aria-label="Chỉ số bãi đỗ">
        {cards.map((card) => (
          <MetricCard key={card.title} {...card} />
        ))}
      </section>

      {error && (
        <div className="connection-notice" role="status">
          <ServerOff size={20} />
          <span>
            <strong>Mất kết nối máy chủ dữ liệu</strong>
            <small>Không thể đồng bộ số liệu mới nhất. Hãy kiểm tra kết nối mạng và backend.</small>
          </span>
          <button type="button" className="button button-secondary" onClick={onRefresh} disabled={loading}>
            {loading ? 'Đang kết nối…' : 'Thử lại'}
          </button>
        </div>
      )}

      <div className="overview-split">
        <section className="surface-card">
          <div className="surface-heading">
            <div>
              <h2>Nhật ký phương tiện gần đây</h2>
              <p>Dữ liệu xe ra/vào được nhận diện tự động qua camera cổng</p>
            </div>
            <span className="count-pill">{logs.length} sự kiện</span>
          </div>

          <div className="overview-table-toolbar">
            <div className="filter-tabs" role="tablist" aria-label="Lọc hướng xe">
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'all'}
                className={`filter-tab ${filterTab === 'all' ? 'active' : ''}`}
                onClick={() => setFilterTab('all')}
              >
                <span>Tất cả</span>
                <span className="filter-tab-count">{logs.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'entry'}
                className={`filter-tab ${filterTab === 'entry' ? 'active' : ''}`}
                onClick={() => setFilterTab('entry')}
              >
                <span>Xe vào</span>
                <span className="filter-tab-count">{entryTotal}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'exit'}
                className={`filter-tab ${filterTab === 'exit' ? 'active' : ''}`}
                onClick={() => setFilterTab('exit')}
              >
                <span>Xe ra</span>
                <span className="filter-tab-count">{exitTotal}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filterTab === 'warning'}
                className={`filter-tab ${filterTab === 'warning' ? 'active' : ''}`}
                onClick={() => setFilterTab('warning')}
              >
                <span>Cảnh báo</span>
                <span className="filter-tab-count">{warningTotal}</span>
              </button>
            </div>

            <label className="table-search">
              <Search size={15} />
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Tìm biển số xe..."
                aria-label="Tìm kiếm biển số trong nhật ký"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="table-search-clear"
                  aria-label="Xóa từ khóa"
                  onClick={(event) => {
                    event.preventDefault();
                    setSearchQuery('');
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </label>
          </div>

          <PaginationTable
            items={filteredLogs}
            page={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            alwaysShow={true}
          >
            {(visible) => (
              <>
              <div className="table-scroll only-desktop">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Thời gian</th>
                      <th>Biển số xe</th>
                      <th>Ảnh khuôn mặt</th>
                      <th>Hướng xe</th>
                      <th>Trạng thái</th>
                      <th style={{ width: '80px', textAlign: 'center' }}>Chi tiết</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((log) => {
                      const authorized = log.is_authorized ?? log.face_match;
                      const faceImage = log.face_image_url || log.image_url || '';

                      return (
                        <tr key={log.id} className="clickable-row" onClick={() => onSelect(log)}>
                          <td className="muted-cell">
                            <span className="inline-flex items-center gap-1.5 text-slate-500 font-medium">
                              <Clock3 size={14} />
                              {dateFormat.format(new Date(log.created_at))}
                            </span>
                          </td>
                          <td>
                            <div className="flex flex-col items-start gap-1">
                              <strong className="plate-text">
                                {log.license_plate ? formatLicensePlate(log.license_plate) : 'CHƯA RÕ'}
                              </strong>
                              {log.plate_confidence != null && (
                                <span className="plate-conf-tag">
                                  OCR: {Number(log.plate_confidence).toFixed(0)}%
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="face-cell">
                              <FaceThumb src={faceImage} />
                              <span>
                                <small>
                                  {log.face_confidence != null
                                    ? `Face ID: ${Number(log.face_confidence).toFixed(1)}%`
                                    : (faceImage ? 'Đã chụp mặt' : 'Chưa có ảnh')}
                                </small>
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className={`direction-badge ${log.direction === 'entry' ? 'direction-entry' : 'direction-exit'}`}>
                              {log.direction === 'entry' ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
                              {log.direction === 'entry' ? 'Xe vào' : 'Xe ra'}
                            </span>
                          </td>
                          <td>
                            <span className={`table-status ${authorized ? 'table-status-good' : 'table-status-alert'}`}>
                              {authorized ? <ShieldCheck size={13} /> : <ShieldAlert size={13} />}
                              {authorized ? 'Hợp lệ' : 'Cảnh báo'}
                            </span>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <button
                              type="button"
                              className="button button-ghost"
                              style={{ padding: '6px', borderRadius: '8px' }}
                              title="Xem chi tiết lượt xe"
                              onClick={(event) => {
                                event.stopPropagation();
                                onSelect(log);
                              }}
                            >
                              <Eye size={15} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}

                    {!visible.length && (
                      <tr>
                        <td colSpan="6">
                          {error ? (
                            <EmptyState
                              title="Chưa kết nối được máy chủ"
                              message="Không kết nối được máy chủ API. Nếu backend Render đang khởi động lại, hãy đợi 30–50 giây rồi thử lại."
                              onRetry={onRefresh}
                            />
                          ) : (
                            <EmptyState
                              title="Không tìm thấy sự kiện nào"
                              message={searchQuery ? 'Không có bản ghi nào khớp với biển số tìm kiếm.' : 'Khi xe tiến vào cổng camera, dữ liệu sẽ tự động xuất hiện ở đây.'}
                              icon={CarFront}
                            />
                          )}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="only-mobile">
                {visible.length > 0 ? (
                  <div className="m-log-list">
                    {visible.map((log) => {
                      const authorized = log.is_authorized ?? log.face_match;
                      const ocr = log.plate_confidence != null ? Number(log.plate_confidence) : null;
                      return (
                        <MobileLogCard
                          key={log.id}
                          plate={log.license_plate ? formatLicensePlate(log.license_plate) : 'CHƯA RÕ'}
                          isEntry={log.direction === 'entry'}
                          timeLabel={mobileTime(log.created_at)}
                          ocrLabel={ocr != null && !Number.isNaN(ocr) ? `OCR ${ocr.toFixed(0)}%` : null}
                          ocrTone={ocr >= 85 ? 'high' : ocr < 65 ? 'low' : 'mid'}
                          status={authorized ? { tone: 'good', label: 'Hợp lệ' } : { tone: 'alert', label: 'Cảnh báo' }}
                          face={
                            log.face_match === true
                              ? { tone: 'good', label: 'Khớp mặt' }
                              : log.face_match === false
                                ? { tone: 'alert', label: 'Sai mặt' }
                                : null
                          }
                          onClick={() => onSelect(log)}
                        />
                      );
                    })}
                  </div>
                ) : error ? (
                  <EmptyState
                    title="Chưa kết nối được máy chủ"
                    message="Không kết nối được máy chủ API. Nếu backend đang khởi động lại, hãy đợi 30–50 giây rồi thử lại."
                    onRetry={onRefresh}
                  />
                ) : (
                  <EmptyState
                    title="Không tìm thấy sự kiện nào"
                    message={searchQuery ? 'Không có bản ghi nào khớp với biển số tìm kiếm.' : 'Khi xe tiến vào cổng camera, dữ liệu sẽ tự động xuất hiện ở đây.'}
                    icon={CarFront}
                  />
                )}
              </div>
              </>
            )}
          </PaginationTable>
        </section>
      </div>
    </div>
  );
}
