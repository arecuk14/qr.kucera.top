import { createClient } from '@supabase/supabase-js';

const cfg = window.APP_CONFIG;

// Relace se ukládá v prohlížeči (localStorage) a sama se obnovuje.
// Refresh token v Supabase ve výchozím stavu nevyprší, takže telefon zůstane
// přihlášený, dokud se uživatel sám neodhlásí (viz README – délka relace).
export const supabase = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storageKey: 'qr-modely-auth',
  },
});

export const BUCKET = cfg.BUCKET || 'models';
