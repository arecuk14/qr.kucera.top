// =====================================================================
//  NASTAVENÍ – vyplňte hodnoty ze Supabase (Project Settings → API)
//  Klíč "anon / publishable" je určen pro prohlížeč, není tajný.
//  Data chrání přihlášení + pravidla RLS v databázi.
// =====================================================================
window.APP_CONFIG = {
  SUPABASE_URL: 'https://yinbidpnoqbzuyormcyt.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_BxW9M8Qil4rZsckR1gb9rw_xdqUlGjB',

  // Adresa, na kterou budou mířit QR kódy (i když web zkoušíte lokálně)
  PUBLIC_BASE_URL: 'https://www.qr.kucera.top',

  BUCKET: 'models',
};
