import 'dotenv/config';

function expandLocalOrigins(rawOrigins) {
  const result = new Set(rawOrigins);
  for (const origin of rawOrigins) {
    try {
      const parsed = new URL(origin);
      if (parsed.hostname === 'localhost') {
        parsed.hostname = '127.0.0.1';
        result.add(parsed.origin);
      } else if (parsed.hostname === '127.0.0.1') {
        parsed.hostname = 'localhost';
        result.add(parsed.origin);
      }
    } catch {
      // giữ nguyên chuỗi nếu không phải là URL hợp lệ
    }
  }
  return [...result];
}

const rawOrigins = (
  process.env.FRONTEND_ORIGINS ||
  process.env.CLIENT_ORIGIN ||
  'http://localhost:5173,http://127.0.0.1:5173'
)
  .split(',')
  .map((origin) => origin.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const rawBridgeUrl = (process.env.BARRIER_BRIDGE_URL || '').trim();
const defaultBridgeUrl = process.env.NODE_ENV === 'production' ? '' : 'http://127.0.0.1:5055';

export const config = {
  port: Number(process.env.PORT || 5000),
  origins: expandLocalOrigins(rawOrigins),
  barrierBridgeUrl: (rawBridgeUrl || defaultBridgeUrl).replace(/\/+$/, ''),
  barrierBridgeToken: (process.env.BARRIER_BRIDGE_TOKEN || '').trim(),
};
