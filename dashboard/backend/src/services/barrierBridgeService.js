import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '../../../..');
const BRIDGE_SCRIPT_PATH = path.join(PROJECT_ROOT, 'barrier_bridge.py');

const LOCAL_STATUS_TIMEOUT_MS = 800;
const REMOTE_STATUS_TIMEOUT_MS = 4500;
const COMMAND_TIMEOUT_MS = 8000;
const SPAWN_READY_TIMEOUT_MS = 6500;
const SPAWN_POLL_INTERVAL_MS = 250;

let pendingStandaloneLaunch = null;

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

function parseLocalBridgeTarget() {
  try {
    const parsed = new URL(config.barrierBridgeUrl);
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

function getStatusTimeoutMs() {
  return parseLocalBridgeTarget().isLocal ? LOCAL_STATUS_TIMEOUT_MS : REMOTE_STATUS_TIMEOUT_MS;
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

async function fetchBridgeJson(pathname, { method = 'GET', body, timeoutMs = LOCAL_STATUS_TIMEOUT_MS } = {}) {
  const headers = {};
  if (body) {
    headers['Content-Type'] = 'application/json';
  }
  if (config.barrierBridgeToken) {
    headers['X-Bridge-Token'] = config.barrierBridgeToken;
  }

  const response = await fetch(`${config.barrierBridgeUrl}${pathname}`, {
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
  if (!config.barrierBridgeUrl) {
    return unconfiguredBridgePayload();
  }

  try {
    const { response, data } = await fetchBridgeJson('/status', {
      method: 'GET',
      timeoutMs: getStatusTimeoutMs(),
    });
    if (response.status === 401 || response.status === 403) {
      return unauthorizedBridgePayload();
    }
    if (response.ok && data) {
      return formatHardwarePayload(data);
    }
    return standbyHardwarePayload(data?.detail);
  } catch {
    return standbyHardwarePayload();
  }
}

export async function ensureStandaloneBridge() {
  if (pendingStandaloneLaunch) {
    return pendingStandaloneLaunch;
  }

  pendingStandaloneLaunch = (async () => {
    const target = parseLocalBridgeTarget();
    if (!config.barrierBridgeUrl || !target.isLocal || !existsSync(BRIDGE_SCRIPT_PATH)) {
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
        const { response } = await fetchBridgeJson('/status', {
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
  if (!config.barrierBridgeUrl) {
    return {
      ok: false,
      action,
      hardware: unconfiguredBridgePayload(),
    };
  }

  const attemptCommand = async (timeoutMs) => {
    const { response, data } = await fetchBridgeJson('/command', {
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
    return await attemptCommand(COMMAND_TIMEOUT_MS);
  } catch (error) {
    const target = parseLocalBridgeTarget();
    if (
      isConnectionRefusedError(error) &&
      target.isLocal &&
      existsSync(BRIDGE_SCRIPT_PATH)
    ) {
      const launched = await ensureStandaloneBridge();
      if (launched) {
        try {
          return await attemptCommand(SPAWN_READY_TIMEOUT_MS);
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
