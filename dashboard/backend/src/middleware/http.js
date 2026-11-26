export function corsMiddleware(origins) {
  const allowedOrigins = Array.isArray(origins) ? origins : [origins];

  return (req, res, next) => {
    const origin = req.get('origin');
    if (origin && !allowedOrigins.includes(origin)) {
      return res.status(403).json({ error: 'Origin không được phép truy cập API.' });
    }
    if (origin) res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
    res.header('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  };
}

export function requestLogger(req, _res, next) {
  if (!req.path.startsWith('/api')) return next();
  next();
}
