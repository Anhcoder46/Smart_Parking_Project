import axios from 'axios';
import { supabase } from './supabase.js';

const API_BASE_URL = (import.meta.env.VITE_API_URL || 'http://localhost:5000')
  .replace(/\/+$/, '')
  .replace(/\/api$/, '');

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 45000,
});

api.interceptors.request.use(async (config) => {
  if (!supabase) {
    throw new Error('Thiếu cấu hình Supabase trên frontend.');
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;

  const accessToken = data.session?.access_token;
  if (!accessToken) {
    throw new Error('Vui lòng đăng nhập bằng tài khoản quản trị.');
  }

  config.headers.Authorization = `Bearer ${accessToken}`;
  return config;
});

export function extractApiError(error) {
  if (axios.isCancel(error) || error?.code === 'ERR_CANCELED' || error?.name === 'CanceledError') {
    return null;
  }

  if (!error?.response) {
    return {
      code: 'NETWORK_ERROR',
      message: 'Không thể kết nối máy chủ API. Nếu backend đang khởi động lại trên Render, vui lòng đợi 30–50 giây rồi thử lại.',
    };
  }

  const payloadError = error.response.data?.error;
  if (payloadError && typeof payloadError === 'object') {
    return {
      code: payloadError.code || `HTTP_${error.response.status}`,
      message: payloadError.message || 'Yêu cầu đến máy chủ thất bại.',
    };
  }

  if (typeof payloadError === 'string' && payloadError.trim()) {
    return {
      code: error.response.data?.code || `HTTP_${error.response.status}`,
      message: payloadError,
    };
  }

  if (error.response.status >= 500) {
    return {
      code: 'SERVER_ERROR',
      message: 'Máy chủ hoặc cơ sở dữ liệu đang gặp sự cố. Vui lòng thử lại sau.',
    };
  }

  return {
    code: `HTTP_${error.response.status}`,
    message: error.message || 'Không thể tải dữ liệu từ máy chủ API.',
  };
}

export async function fetchDashboard() {
  const { data } = await api.get('/api/dashboard');
  return data;
}

export async function fetchGateLiveState({ signal } = {}) {
  const { data } = await api.get('/api/gate/live-state', { signal });
  return data;
}

export async function fetchBarrierStatus({ signal } = {}) {
  const { data } = await api.get('/api/gate/barrier-status', { signal });
  return data;
}

export async function sendBarrierCommand(action) {
  const { data } = await api.post('/api/gate/barrier-command', { action });
  return data;
}

export async function fetchActivityLogs(params = {}, { signal } = {}) {
  const { data } = await api.get('/api/activity-logs', {
    params,
    signal,
  });
  return data;
}

export async function checkApiHealth({ signal } = {}) {
  const { data } = await axios.get(`${API_BASE_URL}/health`, {
    timeout: 15000,
    signal,
  });
  return data;
}
