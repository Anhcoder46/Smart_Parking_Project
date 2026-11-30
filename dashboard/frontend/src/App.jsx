import { useCallback, useEffect, useRef, useState } from 'react';
import { CarFront, CheckCircle2, ShieldCheck, Video } from 'lucide-react';
import { fetchDashboard } from './services/api.js';
import { isSecretKeyInFrontend, isSupabaseConfigured, supabase } from './services/supabase.js';
import DashboardApp from './components/layout/DashboardApp.jsx';

function errorMessage(error) {
  if (error?.isAxiosError && !error.response) {
    return 'Không kết nối được máy chủ API. Nếu backend Render đang ngủ, hãy đợi 30–50 giây rồi thử lại.';
  }
  if (error?.response?.status >= 500) return 'Máy chủ hoặc cơ sở dữ liệu đang gặp sự cố.';
  return error?.response?.data?.error || error?.message || 'Không thể tải dữ liệu dashboard.';
}

function retryDelay(attempt) {
  return Math.min(15000 * (2 ** Math.min(attempt - 1, 2)), 60000);
}

function Login({ onLogin, error, busy }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  return (
    <main className="login-shell">
      <section className="login-art">
        <div className="login-art-top">
          <span className="login-badge"><CarFront size={16} /> SMART PARKING SYSTEM</span>
          <h2>Quản trị bãi đỗ trong một không gian gọn, rõ và hiện đại.</h2>
          <p>
            Ghép camera khuôn mặt và camera biển số tại một cổng, rồi xác thực ra/vào theo phiên gửi xe.
          </p>
          <div className="login-feature-list">
            <div className="login-feature-item">
              <span className="login-feature-icon"><Video size={16} /></span>
              <span>2 luồng trực tiếp (Camera khuôn mặt & Camera biển số)</span>
            </div>
            <div className="login-feature-item">
              <span className="login-feature-icon"><CheckCircle2 size={16} /></span>
              <span>Bóc tách biển số & Đối soát khuôn mặt Face ID</span>
            </div>
            <div className="login-feature-item">
              <span className="login-feature-icon"><ShieldCheck size={16} /></span>
              <span>Đồng bộ tức thời Supabase & Điều khiển Barie UART</span>
            </div>
          </div>
        </div>
      </section>
      <section className="login-panel">
        <form
          className="login-card"
          onSubmit={(event) => {
            event.preventDefault();
            onLogin(email, password);
          }}
        >
          <h1>PARK-AI</h1>
          <p className="login-sub">Đăng nhập tài khoản quản trị</p>
          <label>
            Email quản trị
            <input
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="admin@smartparking.io"
            />
          </label>
          <label>
            Mật khẩu
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="••••••••"
            />
          </label>
          {error && <p role="alert" className="login-alert">{error}</p>}
          <button type="submit" disabled={busy} className="login-submit">
            {busy ? 'Đang xác thực đăng nhập…' : 'Đăng nhập'}
          </button>
        </form>
      </section>
    </main>
  );
}

export default function App() {
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [dashboard, setDashboard] = useState(null);
  const [error, setError] = useState('');
  const [realtime, setRealtime] = useState(false);
  const refreshTimer = useRef(null);
  const pollTimer = useRef(null);
  const refreshInProgress = useRef(false);
  const pollFailures = useRef(0);
  const pollBackoffUntil = useRef(0);

  useEffect(() => {
    if (!supabase) {
      setAuthReady(true);
      return;
    }
    let mounted = true;
    supabase.auth.getSession()
      .then(({ data, error: sessionError }) => {
        if (!mounted) return;
        if (sessionError) setError(sessionError.message);
        setSession(data.session);
        setAuthReady(true);
      })
      .catch((sessionError) => {
        if (!mounted) return;
        setError(sessionError.message);
        setAuthReady(true);
      });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setError('');
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const loadDashboard = useCallback(async () => {
    if (refreshInProgress.current) return null;
    refreshInProgress.current = true;
    setLoading(true);
    try {
      const data = await fetchDashboard();
      setDashboard(data);
      setError('');
      pollFailures.current = 0;
      pollBackoffUntil.current = 0;
      return true;
    } catch (loadError) {
      setError(errorMessage(loadError));
      pollFailures.current += 1;
      pollBackoffUntil.current = Date.now() + retryDelay(pollFailures.current);
      return false;
    } finally {
      refreshInProgress.current = false;
      setLoading(false);
    }
  }, []);

  const scheduleDashboardRefresh = useCallback(() => {
    if (Date.now() < pollBackoffUntil.current) return;
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(loadDashboard, 250);
  }, [loadDashboard]);

  useEffect(() => {
    if (!session || !supabase) {
      setDashboard(null);
      setRealtime(false);
      return undefined;
    }

    let mounted = true;
    const scheduleNextPoll = async () => {
      const success = await loadDashboard();
      if (!mounted) return;
      const nextDelay = success === null || success
        ? 15000
        : Math.max(0, pollBackoffUntil.current - Date.now());
      pollTimer.current = window.setTimeout(scheduleNextPoll, nextDelay);
    };

    scheduleNextPoll();

    const channel = supabase
      .channel('parking-live-dashboard')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'parking_sessions' },
        scheduleDashboardRefresh,
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'parking_logs' },
        scheduleDashboardRefresh,
      )
      .subscribe((status) => setRealtime(status === 'SUBSCRIBED'));

    return () => {
      mounted = false;
      setRealtime(false);
      window.clearTimeout(refreshTimer.current);
      window.clearTimeout(pollTimer.current);
      supabase.removeChannel(channel);
    };
  }, [session, loadDashboard, scheduleDashboardRefresh]);

  const handleLogin = async (email, password) => {
    if (!supabase) return;
    setLoginBusy(true);
    setError('');
    try {
      const loginPromise = supabase.auth.signInWithPassword({ email, password });
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Quá thời gian chờ phản hồi từ Supabase. Vui lòng kiểm tra kết nối mạng và thử lại.')), 15000)
      );
      const { data, error: loginError } = await Promise.race([loginPromise, timeoutPromise]);
      if (loginError) {
        if (loginError.message === 'Invalid login credentials') {
          setError('Email hoặc mật khẩu không chính xác.');
        } else if (
          loginError.message?.toLowerCase().includes('secret api key') ||
          loginError.message?.toLowerCase().includes('forbidden')
        ) {
          setError('Lỗi cấu hình Supabase: Frontend đang dùng Secret Key (sb_secret_...). Vui lòng kiểm tra file dashboard/frontend/.env, đảm bảo VITE_SUPABASE_ANON_KEY là khóa Publishable (sb_publishable_...) và khởi động lại Vite (Ctrl + C rồi npm run dev).');
        } else {
          setError(loginError.message);
        }
      } else if (data?.session) {
        setSession(data.session);
      }
    } catch (loginError) {
      console.error('[AUTH ERROR]', loginError);
      const msg = loginError?.message || '';
      if (msg.toLowerCase().includes('secret api key') || msg.toLowerCase().includes('forbidden')) {
        setError('Lỗi cấu hình Supabase: Frontend đang dùng Secret Key (sb_secret_...). Vui lòng kiểm tra file dashboard/frontend/.env, đảm bảo VITE_SUPABASE_ANON_KEY là khóa Publishable (sb_publishable_...) và khởi động lại Vite (Ctrl + C rồi npm run dev).');
      } else {
        setError(errorMessage(loginError));
      }
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      const { error: logoutError } = await supabase.auth.signOut();
      if (logoutError) setError(logoutError.message);
    } catch (logoutError) {
      setError(errorMessage(logoutError));
    }
  };

  if (!authReady) {
    return <main className="boot-screen">Đang kiểm tra phiên đăng nhập…</main>;
  }

  if (!isSupabaseConfigured) {
    return (
      <main className="login-panel" style={{ minHeight: '100vh' }}>
        <section className="login-card">
          <h1>Chưa cấu hình Supabase</h1>
          <p className="login-sub">
            {isSecretKeyInFrontend ? (
              <span style={{ color: 'var(--rose)' }}>
                <strong>Lỗi bảo mật:</strong> File <code>dashboard/frontend/.env</code> đang dùng Secret Key (<code>sb_secret_...</code>). Supabase nghiêm cấm dùng Secret Key trên trình duyệt. Hãy đổi sang Publishable Key (<code>sb_publishable_...</code>) rồi khởi động lại Vite dev server (Ctrl + C rồi npm run dev).
              </span>
            ) : (
              'Tạo file frontend/.env từ frontend/.env.example, điền URL và anon key của dự án, sau đó khởi động lại Vite.'
            )}
          </p>
        </section>
      </main>
    );
  }

  if (!session) {
    return <Login onLogin={handleLogin} error={error} busy={loginBusy} />;
  }

  return (
    <DashboardApp
      session={session}
      dashboard={dashboard}
      loading={loading}
      error={error}
      realtime={realtime}
      onRefresh={loadDashboard}
      onLogout={handleLogout}
    />
  );
}
