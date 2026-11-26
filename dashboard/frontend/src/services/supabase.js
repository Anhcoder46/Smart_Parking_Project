import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isSecretKeyInFrontend = Boolean(supabaseAnonKey && supabaseAnonKey.startsWith('sb_secret_'));

if (isSecretKeyInFrontend) {
  console.error('[CRITICAL] VITE_SUPABASE_ANON_KEY đang chứa Secret Key (sb_secret_...). Trình duyệt sẽ bị Supabase từ chối (Forbidden use of secret API key in browser). Vui lòng đổi sang Publishable Key (sb_publishable_...) trong dashboard/frontend/.env và khởi động lại Vite dev server!');
}

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey && !isSecretKeyInFrontend);

export const supabase = (supabaseUrl && supabaseAnonKey)
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    })
  : null;
