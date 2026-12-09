const cfg = window.APP_CONFIG;

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer;
export function toast(message, type = 'ok') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = `toast ${type}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), type === 'error' ? 6000 : 2800);
}

export function slugify(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function formatBytes(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} kB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

export function formatDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('cs-CZ', {
    day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export function formatMm(v) {
  const digits = Math.abs(v) < 1000 ? 2 : 1; // výroba: setiny mm
  return v.toLocaleString('cs-CZ', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatDims(d) {
  if (!d) return '';
  return `${formatMm(d.x)} × ${formatMm(d.y)} × ${formatMm(d.z)} mm`;
}

export function partUrl(slug) {
  const base = (cfg.PUBLIC_BASE_URL || location.origin).replace(/\/+$/, '');
  return `${base}/v/${slug}`;
}

export function partPath(slug) {
  return `/v/${slug}`;
}

// Náhodný odkaz: 12 znaků z 32 (bez zaměnitelných 0/o, 1/l) ≈ 60 bitů → nedá se uhodnout zkoušením
const SLUG_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export function randomSlug(len = 12) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => SLUG_ALPHABET[b % 32]).join('');
}

export function randomHex(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}
