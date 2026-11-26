import express from 'express';
import { config } from './config/index.js';
import { corsMiddleware, requestLogger } from './middleware/http.js';
import { apiRouter } from './routes/api.js';

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(corsMiddleware(config.origins));
  app.use(requestLogger);
  app.get('/health', (_req, res) => res.json({
    ok: true,
    service: 'park-ai-api',
    serverTime: new Date().toISOString(),
  }));
  app.use('/api', apiRouter);
  app.use((_req, res) => res.status(404).json({ error: 'Không tìm thấy API endpoint.' }));
  app.use((error, req, res, _next) => {
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500
      ? error.status
      : 500;
    console.error('[API ERROR]', JSON.stringify({
      method: req.method,
      path: req.originalUrl,
      status,
      message: error.message,
      code: error.code,
      query: error.queryName,
      details: error.details,
      hint: error.hint,
      stack: process.env.NODE_ENV === 'production' ? undefined : error.stack,
    }));
    return res.status(status).json({
      error: status === 500 ? 'Lỗi máy chủ khi xử lý yêu cầu.' : error.message,
      code: error.code || 'INTERNAL_SERVER_ERROR',
      path: req.originalUrl,
    });
  });
  return app;
}
