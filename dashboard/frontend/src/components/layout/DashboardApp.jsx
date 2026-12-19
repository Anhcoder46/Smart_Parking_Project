import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Cctv,
  ChevronDown,
  CircleUserRound,
  Clock,
  Clock3,
  DoorOpen,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import ActivityLogsPage from '../../pages/ActivityLogsPage.jsx';
import ControlStationPage from '../../pages/ControlStationPage.jsx';
import OverviewPage from '../../pages/OverviewPage.jsx';
import SettingsPage from '../../pages/SettingsPage.jsx';
import ProfileModal from '../ProfileModal.jsx';
import { supabase } from '../../services/supabase.js';
import ToastNotification from '../ToastNotification.jsx';

const navigation = [
  { id: 'overview', label: 'Tổng quan bãi đỗ', short: 'Tổng quan', tab: 'Tổng quan', icon: LayoutDashboard },
  { id: 'control', label: 'Trạm kiểm soát', short: 'Trạm kiểm soát', tab: 'Trạm', icon: Cctv },
  { id: 'activity', label: 'Nhật ký hoạt động', short: 'Nhật ký', tab: 'Nhật ký', icon: History },
  { id: 'settings', label: 'Cài đặt hệ thống', short: 'Cài đặt', tab: 'Cài đặt', icon: Settings },
];

const VALID_PAGES = new Set(navigation.map((item) => item.id));
const ACTIVITY_QUERY_KEYS = ['plate', 'from', 'to', 'direction', 'status', 'page', 'limit', 'preset'];

function resolvePageFromUrl() {
  if (typeof window === 'undefined') return 'overview';
  const view = new URLSearchParams(window.location.search).get('view');
  return VALID_PAGES.has(view) ? view : 'overview';
}

const dateTimeFormat = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' });

function getNotificationMeta(notification) {
  const type = (notification.action_type || '').toUpperCase();
  const desc = (notification.description || '').toLowerCase();

  if (type.startsWith('MANUAL_BARRIER_')) {
    return {
      title: 'Điều khiển Barie',
      icon: DoorOpen,
      colorClass: 'notif-warning',
      badgeText: 'Thao tác',
    };
  }
  if (type.includes('MISMATCH') || desc.includes('lệch') || desc.includes('sai') || desc.includes('cảnh báo')) {
    return {
      title: 'Cảnh báo Face ID',
      icon: ShieldAlert,
      colorClass: 'notif-danger',
      badgeText: 'Cảnh báo',
    };
  }
  if (type.includes('ALARM') || desc.includes('báo động') || desc.includes('còi')) {
    return {
      title: 'Báo động an ninh',
      icon: AlertTriangle,
      colorClass: 'notif-danger',
      badgeText: 'Báo động',
    };
  }
  if (type.includes('BARRIER') || type.includes('OVERRIDE') || desc.includes('barie') || desc.includes('mở cổng')) {
    return {
      title: 'Điều khiển Barie',
      icon: DoorOpen,
      colorClass: 'notif-warning',
      badgeText: 'Thao tác',
    };
  }
  return {
    title: notification.action_type || 'Thông báo hệ thống',
    icon: Bell,
    colorClass: 'notif-default',
    badgeText: 'Hệ thống',
  };
}

export default function DashboardApp({
  session,
  dashboard,
  loading,
  error,
  realtime,
  onRefresh,
  onLogout,
}) {
  const [activePage, setActivePage] = useState(() => resolvePageFromUrl());
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState('');
  const [notifications, setNotifications] = useState([]);
  const [selectedEvent, setSelectedEvent] = useState(null);
  const [toast, setToast] = useState(null);
  const [currentTime, setCurrentTime] = useState(new Date());

  const toastTimerRef = useRef(null);
  const notificationErrorShown = useRef(false);
  const headerMenuRef = useRef(null);

  // Khóa cuộn nền khi drawer menu đang mở (mobile)
  useEffect(() => {
    if (!mobileNavOpen) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [mobileNavOpen]);

  useEffect(() => {
    const clockTimer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(clockTimer);
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setActivePage(resolvePageFromUrl());
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const activeNavigation = navigation.find((item) => item.id === activePage);
  const alertCount = notifications.length;

  const notify = (nextToast) => {
    setToast(nextToast);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 5000);
  };

  useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

  const loadNotifications = useCallback(async () => {
    if (!supabase) return;
    const { data, error: queryError } = await supabase
      .from('system_logs')
      .select('id, action_type, description, created_at')
      .neq('action_type', 'EDGE_TUNNEL_SYNC')
      .order('created_at', { ascending: false })
      .limit(10);
    if (queryError) throw queryError;
    setNotifications(data || []);
    notificationErrorShown.current = false;
  }, []);

  useEffect(() => {
    if (!supabase) return undefined;
    let active = true;
    const showNotificationError = (loadError, action) => {
      if (!active || notificationErrorShown.current) return;
      notificationErrorShown.current = true;
      notify({ type: 'error', message: `${action}: ${loadError.message}` });
    };
    loadNotifications().catch((loadError) => {
      showNotificationError(loadError, 'Không thể tải thông báo từ Supabase');
    });
    const channel = supabase
      .channel('system-notifications')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'system_logs' },
        (payload) => {
          if (payload?.new?.action_type === 'EDGE_TUNNEL_SYNC') return;
          loadNotifications().catch((loadError) => {
            showNotificationError(loadError, 'Không thể làm mới thông báo Supabase');
          });
        },
      )
      .subscribe();
    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [loadNotifications]);

  useEffect(() => {
    if (!openMenu) return undefined;
    const handleClickOutside = (event) => {
      if (headerMenuRef.current && !headerMenuRef.current.contains(event.target)) {
        setOpenMenu('');
      }
    };
    const handleEscape = (event) => {
      if (event.key === 'Escape') setOpenMenu('');
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [openMenu]);

  const navigate = (page) => {
    setActivePage(page);
    setMobileNavOpen(false);
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (page === 'overview') {
        params.delete('view');
      } else {
        params.set('view', page);
      }
      if (page !== 'activity') {
        ACTIVITY_QUERY_KEYS.forEach((key) => params.delete(key));
      }
      const nextQuery = params.toString();
      const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
      window.history.replaceState(null, '', nextUrl);
    }
  };

  const formattedTime = currentTime.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const formattedDate = currentTime.toLocaleDateString('vi-VN', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });

  return (
    <div className="saas-shell">
      {mobileNavOpen && (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Đóng menu điều hướng"
          onClick={() => setMobileNavOpen(false)}
        />
      )}
      <aside className={`saas-sidebar${mobileNavOpen ? ' saas-sidebar-open' : ''}`}>
        <div className="brand-lockup">
          <span className="brand-icon"><img src="/brand-logo.png" alt="PARKAI Logo" className="brand-logo-img" /></span>
          <span className="brand-copy">
            <strong>SMART PARKING</strong>
            <small>HỆ THỐNG BÃI ĐỖ THÔNG MINH</small>
          </span>
        </div>

        <div className="sidebar-section-label">BẢNG ĐIỀU KHIỂN</div>
        <nav className="side-navigation" aria-label="Điều hướng chính">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={`side-link${activePage === id ? ' side-link-active' : ''}`}
              aria-current={activePage === id ? 'page' : undefined}
              onClick={() => navigate(id)}
            >
              <Icon size={18} strokeWidth={2} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="workspace-status">
            <div className="workspace-status-icon"><ShieldCheck size={18} /></div>
            <div>
              <strong>{realtime ? 'Hệ thống trực tuyến' : 'Đang đồng bộ...'}</strong>
              <span><i className={realtime ? 'status-dot status-dot-live' : 'status-dot'} /> Supabase Realtime</span>
            </div>
          </div>
          <div className="sidebar-user">
            <div className="user-avatar">{(session?.user?.email || 'AD').slice(0, 2).toUpperCase()}</div>
            <div className="sidebar-user-copy">
              <strong>Quản trị viên</strong>
              <span>{session?.user?.email || 'Admin'}</span>
            </div>
          </div>
        </div>
      </aside>

      <div className="saas-main">
        <header className="saas-header">
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="icon-button mobile-menu-button"
              aria-label="Mở menu điều hướng"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu size={20} />
            </button>
            <div className="breadcrumb">
              <span>Hệ thống</span>
              <span className="breadcrumb-separator">/</span>
              <strong>
                <span className="label-full">{activeNavigation?.label}</span>
                <span className="label-short">{activeNavigation?.short}</span>
              </strong>
            </div>
          </div>

          <div className="header-actions">
            <div className="header-clock tabular-nums">
              <Clock size={14} className="text-blue-600" />
              <span>{formattedTime} • {formattedDate}</span>
            </div>

            <div ref={headerMenuRef} className="flex items-center gap-2">
              <div className="header-menu-wrap">
                <button
                  type="button"
                  className="icon-button notification-button"
                  aria-label={`Thông báo${alertCount ? `, ${alertCount} cảnh báo` : ''}`}
                  aria-expanded={openMenu === 'notifications'}
                  onClick={() => setOpenMenu(openMenu === 'notifications' ? '' : 'notifications')}
                >
                  <Bell size={18} />
                  {alertCount > 0 && <span className="notification-dot" />}
                </button>
                {openMenu === 'notifications' && (
                  <div className="header-popover notification-popover" role="dialog" aria-label="Bảng thông báo">
                    <div className="notif-header">
                      <div className="notif-header-title">
                        <div className="flex items-center gap-2">
                          <h3>Thông báo</h3>
                          {notifications.length > 0 && (
                            <span className="notif-pill">{notifications.length} mới</span>
                          )}
                        </div>
                        <span className="notif-sub">Cập nhật sự kiện hệ thống thời gian thực</span>
                      </div>
                      <button
                        type="button"
                        className="notif-close-btn"
                        aria-label="Đóng bảng thông báo"
                        onClick={() => setOpenMenu('')}
                      >
                        <X size={15} />
                      </button>
                    </div>

                    <div className="notif-list-scroll">
                      {notifications.map((notification) => {
                        const meta = getNotificationMeta(notification);
                        const IconComponent = meta.icon;

                        return (
                          <div className="notif-item" key={notification.id}>
                            <div className={`notif-icon ${meta.colorClass}`}>
                              <IconComponent size={16} />
                            </div>
                            <div className="notif-content">
                              <div className="notif-row-top">
                                <span className="notif-action-title">{meta.title}</span>
                                <span className={`notif-type-tag ${meta.colorClass}`}>
                                  {meta.badgeText}
                                </span>
                              </div>
                              <p className="notif-desc">{notification.description}</p>
                              <span className="notif-time tabular-nums">
                                <Clock3 size={11} />
                                {dateTimeFormat.format(new Date(notification.created_at))}
                              </span>
                            </div>
                          </div>
                        );
                      })}

                      {!notifications.length && (
                        <div className="notif-empty">
                          <div className="notif-empty-icon">
                            <BellOff size={24} />
                          </div>
                          <strong>Không có thông báo mới</strong>
                          <p>Các cảnh báo Face ID, điều khiển barie và sự kiện hệ thống sẽ hiển thị ở đây.</p>
                        </div>
                      )}
                    </div>

                    <div className="notif-footer">
                      <span className="notif-sync-status">
                        <i className={realtime ? 'status-dot status-dot-live' : 'status-dot'} />
                        {realtime ? 'Đồng bộ Supabase Realtime' : 'Chưa kết nối realtime'}
                      </span>
                      <span className="notif-hint">Tự động làm mới</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="header-menu-wrap">
                <button
                  type="button"
                  className="profile-trigger"
                  aria-expanded={openMenu === 'profile'}
                  onClick={() => setOpenMenu(openMenu === 'profile' ? '' : 'profile')}
                >
                  <span className="user-avatar">{(session?.user?.email || 'AD').slice(0, 2).toUpperCase()}</span>
                  <span className="profile-name">Quản trị viên</span>
                  <ChevronDown size={15} />
                </button>
                {openMenu === 'profile' && (
                  <div className="header-popover profile-popover">
                    <div className="profile-popover-email">{session?.user?.email}</div>
                    <button type="button" className="account-button" onClick={() => { navigate('settings'); setOpenMenu(''); }}>
                      <CircleUserRound size={16} /> Cài đặt tài khoản
                    </button>
                    <button type="button" className="signout-button" onClick={onLogout}>
                      <LogOut size={16} /> Đăng xuất
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        <main className="saas-content">
          {activePage === 'overview' && (
            <OverviewPage
              dashboard={dashboard}
              loading={loading}
              error={error}
              onRefresh={onRefresh}
              onSelect={setSelectedEvent}
            />
          )}
          {activePage === 'control' && (
            <ControlStationPage
              realtime={realtime}
              onNavigate={navigate}
              onNotify={notify}
            />
          )}
          {activePage === 'activity' && <ActivityLogsPage realtime={realtime} />}
          {activePage === 'settings' && <SettingsPage email={session?.user?.email} />}
        </main>

        <footer className="saas-footer">
          <span>SMART PARKING · Quản lý bãi đỗ xe thông minh tích hợp AI</span>
          <span><i className={realtime ? 'status-dot status-dot-live' : 'status-dot'} /> {realtime ? 'Đồng bộ cơ sở dữ liệu Supabase' : 'Chưa kết nối realtime'}</span>
        </footer>
      </div>

      <nav className="mobile-tabbar" aria-label="Điều hướng nhanh">
        {navigation.map(({ id, tab, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`mobile-tab${activePage === id ? ' is-active' : ''}`}
            aria-current={activePage === id ? 'page' : undefined}
            onClick={() => navigate(id)}
          >
            <span className="mobile-tab-icon"><Icon size={20} strokeWidth={activePage === id ? 2.4 : 2} /></span>
            <span className="mobile-tab-label">{tab}</span>
          </button>
        ))}
      </nav>

      {selectedEvent && <ProfileModal event={selectedEvent} onClose={() => setSelectedEvent(null)} />}
      <ToastNotification toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
