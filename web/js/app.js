import { supabase } from './supabase.js';
import { esc } from './ui.js';

const app = document.getElementById('app');
const VIEW_RE = /^\/v\/([a-z0-9][a-z0-9-]{0,79})\/?$/;

// Je přihlášený účet členem (smí k neveřejným modelům)? null = nelze zjistit (starší databáze) → nechat projít.
let memberCache = { uid: null, value: null };
async function isMember(session) {
  if (!session) return false;
  if (memberCache.uid === session.user.id) return memberCache.value;
  const { data, error } = await supabase.rpc('is_member');
  memberCache = { uid: session.user.id, value: error ? null : Boolean(data) };
  return memberCache.value;
}

function renderNoAccess(session) {
  document.body.className = 'page-auth';
  app.innerHTML = `
    <main class="auth"><div class="card auth-card">
      <div class="brand"><span class="logo"></span>QR modely</div>
      <h1>Účet nemá přístup</h1>
      <p class="muted">Jste přihlášeni jako <b>${esc(session.user.email)}</b>, ale tento účet zatím nemá povolený přístup
        k dílům. Požádejte správce, aby vás přidal.</p>
      <button class="btn big" id="logout">Odhlásit se</button>
    </div></main>`;
  document.getElementById('logout').onclick = () => supabase.auth.signOut();
}

async function route() {
  let { data: { session } } = await supabase.auth.getSession();
  const realSession = session;
  const match = location.pathname.match(VIEW_RE);
  if (session && (await isMember(session)) === false) {
    // přihlášený, ale ne člen: veřejné modely uvidí jako nepřihlášený, přehled ne
    if (!match) return renderNoAccess(session);
    session = null;
  }

  if (match) {
    // veřejný model se zobrazí i bez přihlášení; soukromý (nebo neexistující) → přihlášení
    const { renderViewer } = await import('./viewer.js');
    const result = await renderViewer(app, match[1], session);
    if (result === 'login') return realSession ? renderNoAccess(realSession) : renderLogin(true);
    return;
  }
  if (!session) return renderLogin(false);
  if (location.pathname !== '/') history.replaceState(null, '', '/');
  const { renderDashboard } = await import('./dashboard.js');
  return renderDashboard(app, session);
}

function renderLogin(isViewer) {
  document.body.className = 'page-auth';
  app.innerHTML = `
    <main class="auth">
      <form class="card auth-card" novalidate>
        <div class="brand"><span class="logo"></span>QR modely</div>
        <h1>Přihlášení</h1>
        <p class="muted">${isViewer
          ? 'Tento 3D model je dostupný jen pro přihlášené. Přihlášení vydrží, příště už se zobrazí rovnou.'
          : 'Přihlaste se pro správu dílů a QR kódů.'}</p>
        <label>E-mail
          <input name="email" type="email" autocomplete="username" inputmode="email" required>
        </label>
        <label>Heslo
          <input name="password" type="password" autocomplete="current-password" required>
        </label>
        <button class="btn primary big" type="submit">Přihlásit se</button>
        <p class="form-error" hidden></p>
      </form>
    </main>`;

  const form = app.querySelector('form');
  const err = form.querySelector('.form-error');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Přihlašuji…';
    err.hidden = true;
    const credentials = { email: form.email.value.trim(), password: form.password.value };
    let { error } = await supabase.auth.signInWithPassword(credentials);
    if (error && isNetworkError(error)) {
      // probouzející se projekt Supabase / krátký výpadek → jednou zkusit znovu
      btn.textContent = 'Spojuji se se serverem…';
      await new Promise((r) => setTimeout(r, 2500));
      ({ error } = await supabase.auth.signInWithPassword(credentials));
    }
    if (error) {
      err.textContent = error.message === 'Invalid login credentials'
        ? 'Špatný e-mail nebo heslo.'
        : isNetworkError(error)
          ? 'Nepodařilo se spojit se serverem Supabase. Zkontroluj internet, vypni blokátor obsahu/reklam pro tuto stránku '
            + 'a v dashboardu Supabase ověř, že projekt není pozastavený (Paused → Restore). Pak to zkus znovu.'
          : `Přihlášení se nepovedlo: ${error.message}`;
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Přihlásit se';
      return;
    }
    route();
  });
}

function isNetworkError(error) {
  // Safari: "Load failed", Chrome: "Failed to fetch", Firefox: "NetworkError…"
  return error?.name === 'AuthRetryableFetchError' || error?.status === 0
    || /load failed|failed to fetch|networkerror|network request failed/i.test(error?.message || '');
}

supabase.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') { memberCache = { uid: null, value: null }; route(); }
});

if (!window.__appBlocked) route().catch((e) => {
  console.error(e);
  window.__appErrors?.push(String(e?.stack || e?.message || e));
  if (window.__appFail) window.__appFail('Aplikaci se nepodařilo spustit', `<p>${esc(e.message)}</p>${window.__appDetails ? window.__appDetails() : ''}`);
  else app.innerHTML = `<div class="splash"><p>Aplikaci se nepodařilo spustit.<br><small>${esc(e.message)}</small></p></div>`;
});
