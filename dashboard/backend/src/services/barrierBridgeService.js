import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config/index.js';
import { supabaseAdmin } from '../config/supabase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '../../../..');
const BRIDGE_SCRIPT_PATH = path.join(PROJECT_ROOT, 'barrier_bridge.py');

export const EDGE_TUNNEL_SYNC_ACTION = 'EDGE_TUNNEL_SYNC';

const LOCAL_STATUS_TIMEOUT_MS = 800;
const REMOTE_STATUS_TIMEOUT_MS = 4500;
const COMMAND_TIMEOUT_MS = 8000;
const SPAWN_READY_TIMEOUT_MS = 6500;
const SPAWN_POLL_INTERVAL_MS = 250;
const SYNC_CACHE_TTL_MS = 10000;
const SYNC_NEGATIVE_CACHE_TTL_MS = 5000;

let pendingStandaloneLaunch = null;
let cachedSyncedUrl = '';
let cachedSyncedAt = null;
let cacheExpiresAt = 0;

function resolvePythonExecutable() {
  const candidates = process.platform === 'win32'
    ? [
        path.join(PROJECT_ROOT, '.venv', 'Scripts', 'python.exe'),
        path.join(PROJECT_ROOT, 'venv', 'Scripts', 'python.exe'),
      ]
    : [
        path.join(PROJECT_ROOT, '.venv', 'bin', 'python'),
        path.join(PROJECT_ROOT, 'venv', 'bin', 'python'),
      ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'python';
}

function sanitizeHttpsUrl(raw) {
  const match = String(raw || '').match(/https:\/\/[^\s"'<>]+/i);
  if (!match) return '';
  try {
    const parsed = new URL(match[0]);
    if (parsed.protocol !== 'https:') return '';
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function parseLocalBridgeTarget(bridgeUrl = config.barrierBridgeUrl) {
  try {
    const parsed = new URL(bridgeUrl);
    const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    return {
      isLocal,
      host: parsed.hostname,
      port: Number.isInteger(port) && port > 0 ? port : 5055,
    };
  } catch {
    return { isLocal: false, host: '127.0.0.1', port: 5055 };
  }
}

export async function resolveActiveBridgeUrl({ forceRefresh = false } = {}) {
  const autoSync =
    process.env.BARRIER_BRIDGE_AUTO_SYNC !== 'false' &&
    (process.env.NODE_ENV === 'production' ||
      process.env.BARRIER_BRIDGE_AUTO_SYNC === 'true' ||
      !parseLocalBridgeTarget(config.barrierBridgeUrl).isLocal);

  if (!autoSync) {
    return {
      url: config.barrierBridgeUrl,
      source: config.barrierBridgeUrl ? 'env-local' : 'unconfigured',
      updatedAt: null,
    };
  }

  const now = Date.now();
  if (!forceRefresh && now < cacheExpiresAt) {
    if (cachedSyncedUrl) {
      return {
        url: cachedSyncedUrl,
        source: 'supabase-sync',
        updatedAt: cachedSyncedAt,
      };
    }
    return {
      url: config.barrierBridgeUrl,
      source: config.barrierBridgeUrl ? 'env' : 'unconfigured',
      updatedAt: null,
    };
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('system_logs')
      .select('description, created_at')
      .eq('action_type', EDGE_TUNNEL_SYNC_ACTION)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!error && data?.description) {
      const syncedUrl = sanitizeHttpsUrl(data.description);
      if (syncedUrl) {
        cachedSyncedUrl = syncedUrl;
        cachedSyncedAt = data.created_at || null;
        cacheExpiresAt = Date.now() + SYNC_CACHE_TTL_MS;
        return {
          url: syncedUrl,
          source: 'supabase-sync',
          updatedAt: cachedSyncedAt,
        };
      }
    }
  } catch (err) {
    console.warn('[TUNNEL SYNC WARNING] Failed to resolve synced bridge URL:', err?.message || err);
  }

  cachedSyncedUrl = '';
  cachedSyncedAt = null;
  cacheExpiresAt = Date.now() + SYNC_NEGATIVE_CACHE_TTL_MS;
  return {
    url: config.barrierBridgeUrl,
    source: config.barrierBridgeUrl ? 'env' : 'unconfigured',
    updatedAt: null,
  };
}

function formatHardwarePayload(data, fallbackMode = 'unknown') {
  return {
    bridgeRunning: true,
    connected: Boolean(data?.connected),
    port: data?.port || null,
    mode: data?.mode || fallbackMode,
    barrier: data?.barrier || 'UNKNOWN',
    beep: data?.beep || 'UNKNOWN',
    detail: data?.detail || '',
  };
}

function standbyHardwarePayload(detail) {
  return {
    bridgeRunning: false,
    connected: false,
    port: null,
    mode: 'standby',
    barrier: 'UNKNOWN',
    beep: 'UNKNOWN',
    detail:
      detail ||
      'Chưa chạy python main.py; hệ thống sẽ tự kết nối cổng COM Arduino khi bấm lệnh.',
  };
}

function isConnectionRefusedError(error) {
  if (!error) return false;
  const code = error?.code || error?.cause?.code || '';
  const message = String(error?.message || '').toLowerCase();
  return code === 'ECONNREFUSED' || message.includes('fetch failed') || message.includes('econnrefused');
}

function getStatusTimeoutMs(bridgeUrl) {
  return parseLocalBridgeTarget(bridgeUrl).isLocal ? LOCAL_STATUS_TIMEOUT_MS : REMOTE_STATUS_TIMEOUT_MS;
}

function unconfiguredBridgePayload() {
  return standbyHardwarePayload(
    'Chưa cấu hình BARRIER_BRIDGE_URL (Cloudflare Tunnel) tới máy trạm Arduino.',
  );
}

function unauthorizedBridgePayload() {
  return {
    bridgeRunning: true,
    connected: false,
    port: null,
    mode: 'unauthorized',
    barrier: 'UNKNOWN',
    beep: 'UNKNOWN',
    detail: 'Xác thực BARRIER_BRIDGE_TOKEN giữa Backend và máy trạm không khớp.',
  };
}

async function fetchBridgeJson(baseUrl, pathname, { method = 'GET', body, timeoutMs = LOCAL_STATUS_TIMEOUT_MS } = {}) {
  const headers = {};
  if (body) {
    headers['Content-Type'] = 'application/json';
  }
  if (config.barrierBridgeToken) {
    headers['X-Bridge-Token'] = config.barrierBridgeToken;
  }

  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data };
}

export async function getBarrierBridgeStatus() {
  const resolved = await resolveActiveBridgeUrl();
  if (!resolved.url) {
    return unconfiguredBridgePayload();
  }

  const fetchStatusFromUrl = async (targetUrl) => {
    const { response, data } = await fetchBridgeJson(targetUrl, '/status', {
      method: 'GET',
      timeoutMs: getStatusTimeoutMs(targetUrl),
    });
    if (response.status === 401 || response.status === 403) {
      return unauthorizedBridgePayload();
    }
    if (response.ok && data) {
      return formatHardwarePayload(data);
    }
    return standbyHardwarePayload(data?.detail);
  };

  try {
    return await fetchStatusFromUrl(resolved.url);
  } catch {
    const refreshed = await resolveActiveBridgeUrl({ forceRefresh: true });
    if (refreshed.url && refreshed.url !== resolved.url) {
      try {
        return await fetchStatusFromUrl(refreshed.url);
      } catch {
        return standbyHardwarePayload();
      }
    }
    return standbyHardwarePayload();
  }
}

export async function ensureStandaloneBridge(bridgeUrl = config.barrierBridgeUrl) {
  if (pendingStandaloneLaunch) {
    return pendingStandaloneLaunch;
  }

  pendingStandaloneLaunch = (async () => {
    const target = parseLocalBridgeTarget(bridgeUrl);
    if (!bridgeUrl || !target.isLocal || !existsSync(BRIDGE_SCRIPT_PATH)) {
      return false;
    }

    const pythonBin = resolvePythonExecutable();
    try {
      const child = spawn(
        pythonBin,
        [
          BRIDGE_SCRIPT_PATH,
          '--standalone',
          '--host',
          target.host,
          '--port',
          String(target.port),
          '--idle-timeout',
          '20',
        ],
        {
          cwd: PROJECT_ROOT,
          stdio: 'ignore',
          windowsHide: true,
          detached: true,
        },
      );
      child.unref();
    } catch {
      return false;
    }

    const deadline = Date.now() + SPAWN_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      try {
        const { response } = await fetchBridgeJson(bridgeUrl, '/status', {
          method: 'GET',
          timeoutMs: LOCAL_STATUS_TIMEOUT_MS,
        });
        if (response.ok) {
          return true;
        }
      } catch {
        // Keep polling while standalone bridge initializes COM port
      }
      await new Promise((resolve) => setTimeout(resolve, SPAWN_POLL_INTERVAL_MS));
    }

    return false;
  })().finally(() => {
    pendingStandaloneLaunch = null;
  });

  return pendingStandaloneLaunch;
}

export async function sendBarrierBridgeCommand(action) {
  const resolved = await resolveActiveBridgeUrl();
  if (!resolved.url) {
    return {
      ok: false,
      action,
      hardware: unconfiguredBridgePayload(),
    };
  }

  const attemptCommand = async (targetUrl, timeoutMs) => {
    const { response, data } = await fetchBridgeJson(targetUrl, '/command', {
      method: 'POST',
      body: { action },
      timeoutMs,
    });
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        action,
        hardware: unauthorizedBridgePayload(),
      };
    }
    return {
      ok: Boolean(response.ok && data?.ok),
      action,
      hardware: formatHardwarePayload(data, 'standalone'),
    };
  };

  try {
    return await attemptCommand(resolved.url, COMMAND_TIMEOUT_MS);
  } catch (error) {
    const target = parseLocalBridgeTarget(resolved.url);
    if (
      isConnectionRefusedError(error) &&
      target.isLocal &&
      existsSync(BRIDGE_SCRIPT_PATH)
    ) {
      const launched = await ensureStandaloneBridge(resolved.url);
      if (launched) {
        try {
          return await attemptCommand(resolved.url, SPAWN_READY_TIMEOUT_MS);
        } catch (retryError) {
          return {
            ok: false,
            action,
            hardware: {
              bridgeRunning: false,
              connected: false,
              port: null,
              mode: 'offline',
              barrier: 'UNKNOWN',
              beep: 'UNKNOWN',
              detail: `Không thể gửi lệnh tới cầu nối Arduino: ${retryError?.message || 'Lỗi kết nối'}`,
            },
          };
        }
      }

      return {
        ok: false,
        action,
        hardware: {
          bridgeRunning: false,
          connected: false,
          port: null,
          mode: 'offline',
          barrier: 'UNKNOWN',
          beep: 'UNKNOWN',
          detail: 'Không khởi động được cầu nối Arduino hoặc chưa cắm cổng COM Arduino.',
        },
      };
    }

    const refreshed = await resolveActiveBridgeUrl({ forceRefresh: true });
    if (refreshed.url && refreshed.url !== resolved.url) {
      try {
        return await attemptCommand(refreshed.url, COMMAND_TIMEOUT_MS);
      } catch (retryError) {
        return {
          ok: false,
          action,
          hardware: {
            bridgeRunning: false,
            connected: false,
            port: null,
            mode: 'offline',
            barrier: 'UNKNOWN',
            beep: 'UNKNOWN',
            detail: `Cầu nối Arduino không phản hồi (${retryError?.message || 'timeout'}).`,
          },
        };
      }
    }

    return {
      ok: false,
      action,
      hardware: {
        bridgeRunning: false,
        connected: false,
        port: null,
        mode: 'offline',
        barrier: 'UNKNOWN',
        beep: 'UNKNOWN',
        detail: `Cầu nối Arduino không phản hồi (${error?.message || 'timeout'}).`,
      },
    };
  }
}
