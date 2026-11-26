import { supabaseAuth } from '../config/supabase.js';

export async function requireAdmin(req, res, next) {
  const authorization = req.get('authorization') || '';
  const [scheme, token] = authorization.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Cần đăng nhập để truy cập API.' });
  }

  try {
    const { data, error } = await supabaseAuth.auth.getUser(token);
    if (error || !data.user) {
      return res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
    }

    if (data.user.app_metadata?.role !== 'admin') {
      return res.status(403).json({ error: 'Tài khoản không có quyền quản trị bãi đỗ.' });
    }

    req.user = data.user;
    return next();
  } catch (error) {
    return next(error);
  }
}
