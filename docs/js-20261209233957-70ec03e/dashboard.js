import { supabase, BUCKET, PUBLIC_BUCKET } from './supabase.js';
import { esc, toast, slugify, SLUG_RE, formatBytes, formatDate, formatDims, partUrl, partPath, randomSlug, randomHex } from './ui.js';
import { fileKind, processFile, MAX_UPLOAD_BYTES } from './convert.js';
import { renderQrCanvas, copyCanvasToClipboard, downloadCanvas } from './qr.js';

const MAX_STEP_BYTES = 200 * 1024 * 1024;
const SLDPRT_CONVERTER = 'https://www.innerscene.com/tools/sldprt-to-step';
const BASE_HOST = partUrl('').replace(/^https?:\/\//, '');

let state = {
  parts: [],
  mode: { type: 'new' },  // nebo { type: 'revision', part }
  pending: null,          // { file, kind, result }
  busy: false,
  folders: [],
  folder: null,          // otevřená složka (null = nejvyšší úroveň)
  foldersReady: false,
  selected: new Set(),   // 'p:<id>' / 'f:<id>'
};
let els = {};
let user;
// díl otevřený v QR okně / v úpravách (pozor: dialog.part je vestavěná vlastnost DOM, nepoužívat)
let qrPart = null;
let editPart = null;
let dropAliases = false;

export async function renderDashboard(app, session) {
  user = session.user;
  document.body.className = 'page-dashboard';
  app.innerHTML = `
    <header class="topbar">
      <div class="brand"><span class="logo"></span>QR modely</div>
      <div class="who"><span class="muted hide-sm">${esc(user.email)}</span>
        <button id="logout" class="btn ghost small">Odhlásit</button></div>
    </header>

    <main class="container">
      <section class="card" id="upload-card">
        <div class="card-head">
          <h2 id="upload-title">Nahrát nový díl</h2>
          <button id="cancel-rev" class="btn ghost small" hidden>Zrušit</button>
        </div>

        <label id="drop" class="drop">
          <input type="file" id="file" accept=".step,.stp,.glb,.sldprt" hidden>
          <div class="drop-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>
          </div>
          <div class="drop-main">Přetáhněte sem soubor nebo <u>vyberte z počítače</u></div>
          <div class="drop-sub">Díl SolidWorks (.sldprt), STEP (.step / .stp) nebo GLB · max. 50 MB</div>
        </label>

        <div class="upload-target" id="upload-target" hidden></div>
        <div id="file-info" class="file-info" hidden></div>

        <div class="form-grid" id="meta-fields">
          <label>Název dílu
            <input id="name" maxlength="200" placeholder="např. Držák motoru V2" autocomplete="off">
          </label>
          <label>Odkaz QR kódu <small class="muted">(náhodný – nedá se uhodnout; jde změnit)</small>
            <div class="slug-input"><span>${esc(BASE_HOST)}</span><input id="slug" maxlength="80" autocomplete="off" spellcheck="false">
              <button type="button" class="slug-btn" id="slug-new" title="Vygenerovat nový náhodný odkaz" aria-label="Nový náhodný odkaz">↻</button></div>
          </label>
        </div>
        <label class="check left" id="public-field"><input type="checkbox" id="is-public">
          <span><b>Veřejný model</b> – kdo naskenuje QR kód, uvidí 3D model i bez přihlášení</span></label>

        <button id="upload-btn" class="btn primary big wide" disabled>Nahrát a vytvořit QR kód</button>
      </section>

      <section class="card" id="list-card">
        <div class="card-head list-head">
          <nav class="crumbs" id="crumbs" aria-label="Složky"></nav>
          <div class="head-actions">
            <input type="search" id="search" placeholder="Hledat díl…" title="Hledá ve všech složkách" autocomplete="off">
            <button id="new-folder" class="btn small">＋ Nová složka</button>
          </div>
        </div>
        <div class="count-line"><span id="count" class="count"></span></div>
        <div class="bulk" id="bulk" hidden>
          <span>Vybráno: <b id="bulk-n"></b></span>
          <button class="btn small" data-bulk="move">Přesunout…</button>
          <button class="btn small" data-bulk="public">Zveřejnit</button>
          <button class="btn small" data-bulk="private">Skrýt</button>
          <button class="btn small danger-ghost" data-bulk="delete">Smazat</button>
          <button class="btn small ghost" data-bulk="clear">Zrušit výběr</button>
        </div>
        <div id="list" class="parts"><div class="empty">Načítám…</div></div>
      </section>
    </main>

    <div class="menu" id="menu" hidden role="menu"></div>

    <dialog id="prompt-dialog" class="qr-dialog edit-dialog">
      <h3 id="prompt-title"></h3>
      <div class="edit-form"><input id="prompt-input" maxlength="120" autocomplete="off"></div>
      <div class="qr-actions">
        <button id="prompt-ok" class="btn primary big">Uložit</button>
        <button id="prompt-cancel" class="btn big" type="button">Zrušit</button>
      </div>
    </dialog>

    <dialog id="move-dialog" class="qr-dialog edit-dialog">
      <h3 id="move-title">Přesunout do…</h3>
      <div class="move-tree" id="move-tree"></div>
      <button class="btn ghost small" id="move-new" type="button">＋ Nová složka zde</button>
      <div class="qr-actions">
        <button id="move-ok" class="btn primary big" disabled>Přesunout</button>
        <button id="move-cancel" class="btn big" type="button">Zrušit</button>
      </div>
    </dialog>

    <dialog id="edit-dialog" class="qr-dialog edit-dialog">
      <form method="dialog"><button class="close" aria-label="Zavřít">×</button></form>
      <h3>Upravit díl</h3>
      <div class="edit-form">
        <label>Název dílu <input id="edit-name" maxlength="200" autocomplete="off"></label>
        <label>Odkaz QR kódu
          <div class="slug-input"><span>${esc(BASE_HOST)}</span><input id="edit-slug" maxlength="80" autocomplete="off" spellcheck="false">
            <button type="button" class="slug-btn" id="edit-slug-new" title="Nový náhodný odkaz" aria-label="Nový náhodný odkaz">↻</button></div>
        </label>
        <div class="edit-note" id="edit-slug-note" hidden></div>
        <label class="check left" id="edit-keep-field" hidden><input type="checkbox" id="edit-keep" checked>
          <span>Ponechat funkční i starý odkaz <b class="mono" id="edit-old"></b> (už vytištěné QR kódy)</span></label>
        <div class="edit-aliases" id="edit-aliases" hidden></div>
      </div>
      <div class="qr-actions">
        <button id="edit-save" class="btn primary big">Uložit</button>
        <button id="edit-cancel" class="btn big" type="button">Zrušit</button>
      </div>
    </dialog>

    <dialog id="qr-dialog" class="qr-dialog">
      <form method="dialog"><button class="close" aria-label="Zavřít">×</button></form>
      <h3 id="qr-name"></h3>
      <p class="muted" id="qr-meta"></p>
      <p class="qr-access" id="qr-access"></p>
      <div class="qr-box" id="qr-box"></div>
      <label class="check"><input type="checkbox" id="qr-label" checked> Popisek s názvem pod kódem</label>
      <div class="qr-actions">
        <button id="qr-copy" class="btn primary big">Kopírovat obrázek</button>
        <button id="qr-download" class="btn big">Stáhnout PNG</button>
      </div>
      <div class="qr-url">
        <a id="qr-link" target="_blank" rel="noopener"></a>
        <button id="qr-copy-link" class="btn ghost small">Kopírovat odkaz</button>
      </div>
    </dialog>`;

  els = Object.fromEntries(
    ['logout', 'upload-card', 'upload-title', 'cancel-rev', 'drop', 'file', 'file-info', 'meta-fields', 'name', 'slug',
      'upload-btn', 'count', 'search', 'list', 'qr-dialog', 'qr-name', 'qr-meta', 'qr-box', 'qr-label', 'qr-copy',
      'qr-download', 'qr-link', 'qr-copy-link', 'qr-access', 'slug-new', 'is-public', 'edit-dialog', 'edit-name', 'edit-slug',
      'edit-slug-new', 'edit-slug-note', 'edit-keep-field', 'edit-keep', 'edit-old', 'edit-aliases', 'edit-save', 'edit-cancel',
      'crumbs', 'new-folder', 'bulk', 'bulk-n', 'menu', 'prompt-dialog', 'prompt-title', 'prompt-input', 'prompt-ok', 'prompt-cancel',
      'move-dialog', 'move-title', 'move-tree', 'move-new', 'move-ok', 'move-cancel', 'upload-target'].map((id) => [id.replace(/-(\w)/g, (_, c) => c.toUpperCase()), document.getElementById(id)]),
  );

  state.folder = null;
  bindEvents();
  bindExplorer();
  resetUpload();
  await loadParts();
  state.folder = currentFolderFromHash();
  renderList();
  syncUploadTarget();
}

// ------------------------------------------------------------- události
function bindEvents() {
  els.logout.onclick = () => supabase.auth.signOut();

  // drag & drop – zabránit, aby prohlížeč soubor místo nahrání otevřel
  ['dragover', 'drop'].forEach((ev) => window.addEventListener(ev, (e) => e.preventDefault()));
  els.drop.addEventListener('dragenter', () => els.drop.classList.add('over'));
  els.drop.addEventListener('dragover', () => els.drop.classList.add('over'));
  els.drop.addEventListener('dragleave', (e) => { if (!els.drop.contains(e.relatedTarget)) els.drop.classList.remove('over'); });
  els.drop.addEventListener('drop', (e) => {
    els.drop.classList.remove('over');
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  });
  els.file.addEventListener('change', () => {
    const file = els.file.files?.[0];
    els.file.value = '';
    if (file) handleFile(file);
  });

  els.name.addEventListener('input', updateUploadButton);
  els.slug.addEventListener('input', () => { cleanSlugInput(els.slug); updateUploadButton(); });
  els.slugNew.onclick = () => { els.slug.value = randomSlug(); updateUploadButton(); };

  // úpravy dílu
  els.editSlug.addEventListener('input', () => { cleanSlugInput(els.editSlug); updateEditNotes(); });
  els.editSlugNew.onclick = () => { els.editSlug.value = randomSlug(); updateEditNotes(); };
  els.editSave.onclick = saveEdit;
  els.editCancel.onclick = () => els.editDialog.close();

  els.uploadBtn.onclick = doUpload;
  els.cancelRev.onclick = resetUpload;
  els.search.addEventListener('input', renderList);

  els.qrLabel.onchange = () => qrPart && drawQr(qrPart);
  els.qrCopy.onclick = async () => {
    try {
      await copyCanvasToClipboard(els.qrBox.querySelector('canvas'));
      flash(els.qrCopy, 'Zkopírováno ✓');
      toast('QR kód je ve schránce – ve výkresu stiskněte Ctrl+V.');
    } catch (e) {
      toast(e.message || 'Kopírování se nepovedlo.', 'error');
    }
  };
  els.qrDownload.onclick = () => {
    downloadCanvas(els.qrBox.querySelector('canvas'), `qr-${qrPart.slug}.png`);
    flash(els.qrDownload, 'Staženo ✓');
  };
  els.qrCopyLink.onclick = async () => {
    await navigator.clipboard.writeText(partUrl(qrPart.slug));
    flash(els.qrCopyLink, 'Zkopírováno ✓');
  };
}

function flash(btn, text) {
  const orig = btn.dataset.label || btn.textContent;
  btn.dataset.label = orig;
  btn.textContent = text;
  btn.classList.add('done');
  setTimeout(() => { btn.textContent = orig; btn.classList.remove('done'); }, 1600);
}

// ===================================================== složky (průzkumník)
const ICON_FOLDER = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.38a1.5 1.5 0 0 1 1.06.44L11.5 7h8A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="#fbbf24" stroke="#d97706" stroke-width="1.2"/></svg>';
const ICON_PART = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="#64748b" stroke-width="1.6" stroke-linejoin="round"><path d="M12 2.5l8.5 4.75v9.5L12 21.5l-8.5-4.75v-9.5z"/><path d="M12 12l8.5-4.75M12 12v9.5M12 12L3.5 7.25"/></svg>';
const DND_TYPE = 'application/x-qr-items';

const folderById = (id) => state.folders.find((f) => f.id === id) || null;
const childFolders = (id) => state.folders.filter((f) => (f.parent_id || null) === (id || null)).sort((a, b) => a.name.localeCompare(b.name, 'cs'));
const partsIn = (id) => state.parts.filter((p) => (p.folder_id || null) === (id || null));
function descendantIds(id) {
  const out = [id];
  for (let i = 0; i < out.length; i++) state.folders.forEach((f) => { if (f.parent_id === out[i]) out.push(f.id); });
  return out;
}
const partsDeep = (id) => { const ids = new Set(descendantIds(id)); return state.parts.filter((p) => ids.has(p.folder_id)); };
function pathOf(id) {
  const path = [];
  for (let f = folderById(id), guard = 0; f && guard < 100; f = folderById(f.parent_id), guard++) path.unshift(f);
  return path;
}
const pathText = (id) => pathOf(id).map((f) => f.name).join(' / ');
const plural = (n, one, few, many) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;

function currentFolderFromHash() {
  const m = location.hash.match(/f=([0-9a-f-]{36})/);
  return m && folderById(m[1]) ? m[1] : null;
}
function openFolder(id) {
  state.selected.clear();
  els.search.value = '';
  const hash = id ? `#f=${id}` : '';
  if (location.hash !== hash) history.pushState(null, '', hash || location.pathname);
  state.folder = id;
  renderList();
  syncUploadTarget();
}
function syncUploadTarget() {
  const f = folderById(state.folder);
  els.uploadTarget.innerHTML = f ? `Ukládá se do: ${ICON_FOLDER}<b>${esc(pathText(f.id))}</b>` : '';
  els.uploadTarget.hidden = !f;
  if (state.mode.type === 'new' && !state.pending) els.isPublic.checked = Boolean(f?.is_public);
}

// --------------------------------------------------------------- načtení
async function loadParts() {
  const [{ data, error }, fres] = await Promise.all([
    supabase.from('parts').select('*').order('updated_at', { ascending: false }),
    supabase.from('folders').select('*').order('name'),
  ]);
  if (error) {
    const setupProblem = { PGRST205: 'V databázi chybí tabulka „parts“.', '42P01': 'V databázi chybí tabulka „parts“.',
      42501: 'Databáze nemá nastavená oprávnění k tabulce „parts“.' }[error.code];
    els.list.innerHTML = setupProblem
      ? `<div class="empty error"><b>${setupProblem}</b><br>
         V Supabase otevři <b>SQL Editor → New query</b>, vlož celý obsah souboru <code>supabase/schema.sql</code> a klikni <b>Run</b>. Pak obnov stránku.</div>`
      : `<div class="empty error">Nepodařilo se načíst díly: ${esc(error.message)}</div>`;
    return;
  }
  state.parts = data;
  state.foldersReady = !fres.error;
  state.folders = fres.error ? [] : fres.data;
  if (state.folder && !folderById(state.folder)) state.folder = null;
  for (const key of [...state.selected]) {
    const [t, id] = key.split(':');
    if (t === 'f' ? !folderById(id) : !state.parts.some((p) => p.id === id)) state.selected.delete(key);
  }
  renderList();
  syncUploadTarget();
}

// --------------------------------------------------------------- vykreslení
function renderList() {
  const q = slugify(els.search.value);
  els.newFolder.hidden = !state.foldersReady || Boolean(q);
  els.count.textContent = state.parts.length ? `${plural(state.parts.length, 'díl', 'díly', 'dílů')} celkem` : '';

  // drobečková navigace
  if (q) {
    els.crumbs.innerHTML = '<span class="crumb current">Výsledky hledání</span>';
  } else {
    const crumbs = [{ id: '', name: 'Všechny díly' }, ...pathOf(state.folder).map((f) => ({ id: f.id, name: f.name }))];
    els.crumbs.innerHTML = crumbs.map((c, i) => i === crumbs.length - 1
      ? `<span class="crumb current" data-drop="${c.id}">${i === 0 ? '' : ICON_FOLDER}${esc(c.name)}</span>`
      : `<button class="crumb" data-open="${c.id}" data-drop="${c.id}">${esc(c.name)}</button><span class="crumb-sep">›</span>`).join('');
  }

  let folders, parts;
  if (q) {
    folders = state.folders.filter((f) => slugify(f.name).includes(q));
    parts = state.parts.filter((p) => p.slug.includes(q) || slugify(p.name).includes(q) || (p.old_slugs || []).some((o) => o.includes(q)));
  } else {
    folders = state.foldersReady ? childFolders(state.folder) : [];
    parts = state.foldersReady ? partsIn(state.folder) : state.parts;
  }

  if (!folders.length && !parts.length) {
    els.list.innerHTML = `<div class="empty">${q ? 'Nic nenalezeno.' : state.parts.length || state.folders.length
      ? 'Složka je prázdná. Nahrajte sem díl, nebo sem přetáhněte existující.' : 'Zatím žádné díly. Nahrajte první soubor výše.'}</div>`;
  } else {
    els.list.innerHTML = folders.map((f) => folderRow(f, q)).join('') + parts.map((p) => partRow(p, q)).join('');
    // přepínač složky: zapnuto = všechny díly veřejné, napůl = smíšené
    els.list.querySelectorAll('[data-fpub]').forEach((input) => {
      const deep = partsDeep(input.closest('[data-fid]').dataset.fid);
      const pub = deep.filter((p) => p.is_public).length;
      input.indeterminate = pub > 0 && pub < deep.length;
    });
  }
  if (!state.foldersReady && state.parts.length) {
    els.list.insertAdjacentHTML('afterbegin', '<div class="empty note">Pro složky je potřeba v Supabase znovu spustit <code>supabase/schema.sql</code>.</div>');
  }
  renderBulk();
}

function folderRow(f, q) {
  const deep = partsDeep(f.id);
  const nFolders = childFolders(f.id).length, nParts = partsIn(f.id).length;
  const pub = deep.filter((p) => p.is_public).length;
  const allPublic = deep.length ? pub === deep.length : f.is_public;
  const key = `f:${f.id}`;
  return `
    <div class="part row-folder" data-fid="${f.id}" data-drop="${f.id}" draggable="true">
      <input type="checkbox" class="pick" data-key="${key}" ${state.selected.has(key) ? 'checked' : ''} aria-label="Vybrat">
      <button class="row-open" data-open="${f.id}">
        <span class="row-icon">${ICON_FOLDER}</span>
        <span class="part-main">
          <span class="part-name">${esc(f.name)}</span>
          <span class="part-sub">${q && f.parent_id ? `<span>📁 ${esc(pathText(f.parent_id))}</span>` : ''}
            <span>${[nFolders ? plural(nFolders, 'složka', 'složky', 'složek') : '', plural(nParts, 'díl', 'díly', 'dílů')].filter(Boolean).join(' · ')}</span>
            ${deep.length ? `<span>${pub === deep.length ? 'vše veřejné' : pub ? `${pub} z ${deep.length} veřejných` : 'vše soukromé'}</span>` : ''}</span>
        </span>
      </button>
      <div class="part-actions">
        <label class="switch" title="Veřejnost všech dílů ve složce (včetně podsložek)">
          <input type="checkbox" data-fpub ${allPublic ? 'checked' : ''}><i></i><span>Veřejné</span></label>
        <button class="btn small ghost icon-btn" data-menu="folder" aria-label="Další akce">⋯</button>
      </div>
    </div>`;
}

function partRow(p, q) {
  const key = `p:${p.id}`;
  return `
    <div class="part" data-id="${p.id}" draggable="true">
      <input type="checkbox" class="pick" data-key="${key}" ${state.selected.has(key) ? 'checked' : ''} aria-label="Vybrat">
      <span class="row-icon">${ICON_PART}</span>
      <div class="part-main">
        <div class="part-name">${esc(p.name)} <span class="badge">rev. ${p.revision}</span>
          ${p.is_public ? '<span class="badge public">Veřejný</span>' : ''}</div>
        <div class="part-sub">
          ${q && p.folder_id ? `<span>📁 ${esc(pathText(p.folder_id))}</span>` : ''}
          <span class="mono">/v/${esc(p.slug)}</span>
          ${p.dims_mm ? `<span>${esc(p.dims_mm)}</span>` : ''}
          <span>${formatDate(p.updated_at)}</span>
        </div>
      </div>
      <div class="part-actions">
        <label class="switch" title="Veřejný: model uvidí každý s QR kódem, bez přihlášení">
          <input type="checkbox" data-pub ${p.is_public ? 'checked' : ''}><i></i><span>Veřejný</span></label>
        <button class="btn small primary-soft" data-act="qr">QR kód</button>
        <a class="btn small ghost" href="${partPath(p.slug)}" target="_blank" rel="noopener">Otevřít 3D</a>
        <button class="btn small ghost icon-btn" data-menu="part" aria-label="Další akce">⋯</button>
      </div>
    </div>`;
}

function renderBulk() {
  const n = state.selected.size;
  els.bulk.hidden = !n;
  els.bulkN.textContent = n ? plural(n, 'položka', 'položky', 'položek') : '';
}

// ------------------------------------------------------------------ události
function bindExplorer() {
  els.newFolder.onclick = createFolder;
  window.addEventListener('popstate', () => { state.folder = currentFolderFromHash(); state.selected.clear(); renderList(); syncUploadTarget(); });

  els.crumbs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]');
    if (b) openFolder(b.dataset.open || null);
  });

  els.list.addEventListener('click', (e) => {
    const open = e.target.closest('[data-open]');
    if (open) return openFolder(open.dataset.open || null);
    const menuBtn = e.target.closest('[data-menu]');
    if (menuBtn) return openMenu(menuBtn);
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const part = state.parts.find((p) => p.id === btn.closest('[data-id]').dataset.id);
    if (part && btn.dataset.act === 'qr') openQr(part);
  });

  els.list.addEventListener('change', (e) => {
    const pick = e.target.closest('.pick');
    if (pick) { pick.checked ? state.selected.add(pick.dataset.key) : state.selected.delete(pick.dataset.key); renderBulk(); return; }
    const sw = e.target.closest('[data-pub]');
    if (sw) {
      const part = state.parts.find((p) => p.id === sw.closest('[data-id]').dataset.id);
      if (part) togglePublic(part, sw.checked, sw);
      return;
    }
    const fsw = e.target.closest('[data-fpub]');
    if (fsw) setFolderPublic(folderById(fsw.closest('[data-fid]').dataset.fid), fsw.checked, fsw);
  });

  // hromadné akce
  els.bulk.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-bulk]')?.dataset.bulk;
    if (!act) return;
    const keys = [...state.selected];
    if (act === 'clear') { state.selected.clear(); renderList(); }
    if (act === 'move') openMoveDialog(keys);
    if (act === 'public' || act === 'private') await setPublicMany(keys, act === 'public');
    if (act === 'delete') await deleteMany(keys);
  });

  // přetahování myší (PC): díly a složky na složku nebo na drobečkovou navigaci
  const dragKeys = (row) => {
    const key = row.dataset.fid ? `f:${row.dataset.fid}` : `p:${row.dataset.id}`;
    return state.selected.has(key) ? [...state.selected] : [key];
  };
  els.list.addEventListener('dragstart', (e) => {
    const row = e.target.closest('[draggable="true"]');
    if (!row) return;
    e.dataTransfer.setData(DND_TYPE, JSON.stringify(dragKeys(row)));
    e.dataTransfer.effectAllowed = 'move';
    row.classList.add('dragging');
  });
  els.list.addEventListener('dragend', (e) => e.target.closest?.('.dragging')?.classList.remove('dragging'));
  for (const zone of [els.list, els.crumbs]) {
    zone.addEventListener('dragover', (e) => {
      const t = e.target.closest('[data-drop]');
      if (!t || !e.dataTransfer.types.includes(DND_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      zone.querySelectorAll('.drop-over').forEach((x) => x !== t && x.classList.remove('drop-over'));
      t.classList.add('drop-over');
    });
    zone.addEventListener('dragleave', (e) => { const t = e.target.closest('[data-drop]'); if (t && !t.contains(e.relatedTarget)) t.classList.remove('drop-over'); });
    zone.addEventListener('drop', (e) => {
      const t = e.target.closest('[data-drop]');
      if (!t || !e.dataTransfer.types.includes(DND_TYPE)) return;
      e.preventDefault();
      t.classList.remove('drop-over');
      moveItems(JSON.parse(e.dataTransfer.getData(DND_TYPE)), t.dataset.drop || null);
    });
  }

  // kontextové menu
  document.addEventListener('click', (e) => { if (!els.menu.hidden && !e.target.closest('#menu, [data-menu]')) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  window.addEventListener('scroll', closeMenu, { passive: true });
  els.menu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mact]');
    if (!b) return;
    const { kind, id } = els.menu.dataset;
    closeMenu();
    const part = kind === 'part' ? state.parts.find((p) => p.id === id) : null;
    const folder = kind === 'folder' ? folderById(id) : null;
    switch (b.dataset.mact) {
      case 'edit': return openEdit(part);
      case 'rev': return startRevision(part);
      case 'move': return openMoveDialog([`${kind === 'part' ? 'p' : 'f'}:${id}`]);
      case 'del': return part ? deletePart(part) : deleteFolder(folder);
      case 'rename': return renameFolder(folder);
      case 'open': return openFolder(id);
    }
  });

  // dialog přesunu
  els.moveTree.addEventListener('click', (e) => {
    const b = e.target.closest('[data-target]');
    if (!b || b.disabled) return;
    els.moveTree.querySelectorAll('.on').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    moveState.target = b.dataset.target || null;
    els.moveOk.disabled = false;
  });
  els.moveOk.onclick = async () => { els.moveDialog.close(); await moveItems(moveState.keys, moveState.target); };
  els.moveCancel.onclick = () => els.moveDialog.close();
  els.moveNew.onclick = async () => {
    const name = await askText('Nová složka', '', 'Vytvořit');
    if (!name) return;
    const parent = moveState.target ?? null;
    const { data, error } = await supabase.from('folders').insert({ name, parent_id: parent, is_public: Boolean(folderById(parent)?.is_public) }).select().single();
    if (error) return toast(`Složku nejde vytvořit: ${error.message}`, 'error');
    state.folders.push(data);
    moveState.target = data.id;
    renderMoveTree();
  };

  // dialog pro název
  els.promptOk.onclick = () => { els.promptDialog.close('ok'); };
  els.promptCancel.onclick = () => els.promptDialog.close('cancel');
  els.promptInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); els.promptDialog.close('ok'); } });
}

// ------------------------------------------------------------------- menu
function openMenu(btn) {
  const row = btn.closest('[data-id], [data-fid]');
  const kind = btn.dataset.menu;
  const id = kind === 'part' ? row.dataset.id : row.dataset.fid;
  if (!els.menu.hidden && els.menu.dataset.id === id) return closeMenu();
  els.menu.dataset.kind = kind;
  els.menu.dataset.id = id;
  els.menu.innerHTML = kind === 'part' ? `
      <button data-mact="edit">Upravit název / odkaz</button>
      <button data-mact="rev">Nahrát novou revizi</button>
      <button data-mact="move">Přesunout do složky…</button>
      <hr><button data-mact="del" class="danger">Smazat díl</button>` : `
      <button data-mact="open">Otevřít</button>
      <button data-mact="rename">Přejmenovat</button>
      <button data-mact="move">Přesunout do složky…</button>
      <hr><button data-mact="del" class="danger">Smazat složku</button>`;
  els.menu.hidden = false;
  const r = btn.getBoundingClientRect();
  const mw = els.menu.offsetWidth, mh = els.menu.offsetHeight;
  const left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8));
  const top = r.bottom + mh + 8 > window.innerHeight ? r.top - mh - 4 : r.bottom + 4;
  els.menu.style.left = `${left}px`;
  els.menu.style.top = `${Math.max(8, top)}px`;
}
function closeMenu() { els.menu.hidden = true; els.menu.dataset.id = ''; }

// --------------------------------------------------------------- dialog s textem
function askText(title, value = '', okText = 'Uložit') {
  els.promptTitle.textContent = title;
  els.promptInput.value = value;
  els.promptOk.textContent = okText;
  els.promptDialog.returnValue = '';
  els.promptDialog.showModal();
  setTimeout(() => { els.promptInput.focus(); els.promptInput.select(); }, 30);
  return new Promise((resolve) => {
    els.promptDialog.addEventListener('close', () => {
      const v = els.promptInput.value.trim();
      resolve(els.promptDialog.returnValue === 'ok' && v ? v.slice(0, 120) : null);
    }, { once: true });
  });
}

// ------------------------------------------------------------------ složky
async function createFolder() {
  const name = await askText('Nová složka', '', 'Vytvořit');
  if (!name) return;
  const parent = folderById(state.folder);
  const { error } = await supabase.from('folders').insert({ name, parent_id: state.folder, is_public: Boolean(parent?.is_public) });
  if (error) return toast(`Složku nejde vytvořit: ${error.message}`, 'error');
  toast(`Složka „${name}“ vytvořena.`);
  await loadParts();
}

async function renameFolder(f) {
  const name = await askText('Přejmenovat složku', f.name);
  if (!name || name === f.name) return;
  const { error } = await supabase.from('folders').update({ name }).eq('id', f.id);
  if (error) return toast(`Přejmenování selhalo: ${error.message}`, 'error');
  await loadParts();
}

async function deleteFolder(f) {
  const deepParts = partsDeep(f.id).length, sub = descendantIds(f.id).length - 1;
  const parentName = folderById(f.parent_id)?.name || 'Všechny díly';
  const directParts = partsIn(f.id).length, directFolders = childFolders(f.id).length;
  const msg = directParts || directFolders
    ? `Smazat složku „${f.name}“?\n\nObsah (${plural(deepParts, 'díl', 'díly', 'dílů')}${sub ? `, ${plural(sub, 'podsložka', 'podsložky', 'podsložek')}` : ''}) se NESMAŽE – přesune se do „${parentName}“.`
    : `Smazat prázdnou složku „${f.name}“?`;
  if (!confirm(msg)) return;
  const parent = f.parent_id || null;
  const r1 = await supabase.from('parts').update({ folder_id: parent }).eq('folder_id', f.id);
  const r2 = await supabase.from('folders').update({ parent_id: parent }).eq('parent_id', f.id);
  const r3 = await supabase.from('folders').delete().eq('id', f.id);
  const err = r1.error || r2.error || r3.error;
  if (err) toast(`Smazání složky selhalo: ${err.message}`, 'error');
  else toast(`Složka „${f.name}“ smazána.`);
  if (state.folder === f.id) openFolder(parent);
  await loadParts();
}

// přesun dílů i složek (kontrola, aby se složka nepřesunula sama do sebe)
async function moveItems(keys, target) {
  target = target || null;
  const folderIds = keys.filter((k) => k.startsWith('f:')).map((k) => k.slice(2));
  const partIds = keys.filter((k) => k.startsWith('p:')).map((k) => k.slice(2));
  const forbidden = new Set(folderIds.flatMap(descendantIds));
  if (target && forbidden.has(target)) return toast('Složku nejde přesunout do sebe sama ani do své podsložky.', 'error');
  const movingFolders = folderIds.filter((id) => (folderById(id)?.parent_id || null) !== target);
  const movingParts = partIds.filter((id) => (state.parts.find((p) => p.id === id)?.folder_id || null) !== target);
  if (!movingFolders.length && !movingParts.length) return;
  const errs = [];
  if (movingFolders.length) { const { error } = await supabase.from('folders').update({ parent_id: target }).in('id', movingFolders); if (error) errs.push(error); }
  if (movingParts.length) { const { error } = await supabase.from('parts').update({ folder_id: target }).in('id', movingParts); if (error) errs.push(error); }
  if (errs.length) toast(`Přesun selhal: ${errs[0].message}`, 'error');
  else toast(`Přesunuto do „${folderById(target)?.name || 'Všechny díly'}“: ${plural(movingFolders.length + movingParts.length, 'položka', 'položky', 'položek')}.`);
  state.selected.clear();
  await loadParts();
}

const moveState = { keys: [], target: null };
function openMoveDialog(keys) {
  moveState.keys = keys;
  moveState.target = undefined;
  els.moveTitle.textContent = `Přesunout ${plural(keys.length, 'položku', 'položky', 'položek')} do…`;
  els.moveOk.disabled = true;
  renderMoveTree();
  els.moveDialog.showModal();
}
function renderMoveTree() {
  const forbidden = new Set(moveState.keys.filter((k) => k.startsWith('f:')).flatMap((k) => descendantIds(k.slice(2))));
  const rows = [`<button data-target="" class="${moveState.target === null ? 'on' : ''}">🗂️ Všechny díly (nejvyšší úroveň)</button>`];
  const walk = (parent, depth) => childFolders(parent).forEach((f) => {
    const dis = forbidden.has(f.id);
    rows.push(`<button data-target="${f.id}" style="padding-left:${0.7 + depth * 1.1}rem" ${dis ? 'disabled' : ''} class="${moveState.target === f.id ? 'on' : ''}">${ICON_FOLDER}<span>${esc(f.name)}</span></button>`);
    walk(f.id, depth + 1);
  });
  walk(null, 1);
  els.moveTree.innerHTML = rows.join('');
  els.moveOk.disabled = moveState.target === undefined;
}

// veřejnost celé složky (včetně podsložek) + výchozí stav pro nově nahrané díly
async function setFolderPublic(f, on, input) {
  const deep = partsDeep(f.id);
  const change = deep.filter((p) => Boolean(p.is_public) !== on);
  if (change.length && !confirm(`${on ? 'Zveřejnit' : 'Skrýt'} ${plural(change.length, 'díl', 'díly', 'dílů')} ve složce „${f.name}“ (včetně podsložek)?\n\n${on
    ? 'Kdo naskenuje jejich QR kód, uvidí model bez přihlášení.' : 'Jejich QR kódy budou zase vyžadovat přihlášení.'}`)) {
    input.checked = !on;
    return;
  }
  input.disabled = true;
  await supabase.from('folders').update({ is_public: on }).in('id', descendantIds(f.id));
  await setPublicParts(change, on);
  await loadParts();
}

async function setPublicMany(keys, on) {
  const ids = new Set(keys.filter((k) => k.startsWith('p:')).map((k) => k.slice(2)));
  const folders = keys.filter((k) => k.startsWith('f:')).map((k) => k.slice(2));
  folders.forEach((fid) => partsDeep(fid).forEach((p) => ids.add(p.id)));
  const change = state.parts.filter((p) => ids.has(p.id) && Boolean(p.is_public) !== on);
  if (folders.length) await supabase.from('folders').update({ is_public: on }).in('id', folders.flatMap(descendantIds));
  await setPublicParts(change, on);
  state.selected.clear();
  await loadParts();
}

async function setPublicParts(parts, on) {
  let ok = 0;
  for (const [i, p] of parts.entries()) {
    toast(`${on ? 'Zveřejňuji' : 'Skrývám'} ${i + 1} / ${parts.length}: ${p.name}`);
    try { await setPartPublic(p, on); ok++; } catch (e) { console.error(e); toast(`${p.name}: ${e.message}`, 'error'); }
  }
  if (parts.length) toast(`${on ? 'Zveřejněno' : 'Skryto'}: ${plural(ok, 'díl', 'díly', 'dílů')}${ok < parts.length ? ` (chyby: ${parts.length - ok})` : ''}.`);
}

async function deleteMany(keys) {
  const partIds = keys.filter((k) => k.startsWith('p:')).map((k) => k.slice(2));
  const folderIds = keys.filter((k) => k.startsWith('f:')).map((k) => k.slice(2));
  if (folderIds.length) return toast('Složky mažte jednotlivě přes ⋯ (jejich obsah se přesune o úroveň výš).', 'error');
  if (!confirm(`Opravdu smazat ${plural(partIds.length, 'díl', 'díly', 'dílů')}?\n\nJejich QR kódy přestanou fungovat.`)) return;
  for (const id of partIds) { const p = state.parts.find((x) => x.id === id); if (p) await deletePart(p, true); }
  state.selected.clear();
  toast(`Smazáno: ${plural(partIds.length, 'díl', 'díly', 'dílů')}.`);
  await loadParts();
}

// ------------------------------------------------------------ nahrávání
async function handleFile(file) {
  if (state.busy) return;
  const kind = fileKind(file.name);

  if (kind === 'solidworks') {
    const ext = file.name.split('.').pop().toLowerCase();
    return showInfo('warn', `
      <strong>.${esc(ext)} není díl.</strong> Nahrát jde díl SolidWorks (.sldprt), STEP nebo GLB.
      Sestavu uložte v SolidWorksu jako <b>STEP</b> (Soubor → Uložit jako).`);
  }
  if (kind === 'gltf') {
    return showInfo('warn', '<strong>Textový .gltf není podporován.</strong> Uložte prosím model jako binární <b>.glb</b> (jeden soubor).');
  }
  if (kind === 'unknown') {
    return showInfo('error', `<strong>Nepodporovaný soubor „${esc(file.name)}“.</strong> Nahrajte díl .sldprt, STEP (.step, .stp) nebo GLB.`);
  }
  if ((kind === 'step' || kind === 'sldprt') && file.size > MAX_STEP_BYTES) {
    return showInfo('error', '<strong>STEP je příliš velký (nad 200 MB).</strong> Zkuste exportovat jen potřebný díl.');
  }

  state.pending = { file, kind, unit: 'auto', result: null };
  if (state.mode.type === 'new' && !els.name.value.trim()) {
    els.name.value = file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
  }
  await runProcessing();
}

async function runProcessing() {
  const p = state.pending;
  p.result = null;
  setBusy(true);
  showInfo('busy', `<div class="spinner small"></div><div><strong>${esc(p.file.name)}</strong><br>
    ${{ step: 'Převádím STEP na 3D model… (u velkých sestav to může trvat i minutu)', sldprt: 'Čtu díl SolidWorks…' }[p.kind] || 'Kontroluji model…'}</div>`);
  try {
    p.result = await processFile(p.file, p.unit);
    if (p.result.glb.byteLength > MAX_UPLOAD_BYTES) {
      throw new Error(`Výsledný model má ${formatBytes(p.result.glb.byteLength)}, limit je 50 MB. Zkuste díl zjednodušit nebo exportovat hrubší síť.`);
    }
    renderFileInfo();
  } catch (e) {
    console.error(e);
    state.pending = null;
    if (p.kind === 'sldprt') showSldprtFallback(p.file, e.message || String(e));
    else showInfo('error', `<strong>${esc(p.file.name)}</strong><br>${esc(e.message || e)}`);
  } finally {
    setBusy(false);
  }
}

// záloha: když se .sldprt nepodaří přečíst, nabídnout převod přes externí převodník
function showSldprtFallback(file, reason) {
  const base = file.name.replace(/\.[^.]+$/, '');
  showInfo('convert', `
    <div class="cv-head"><strong>${esc(file.name)}</strong> – ${esc(reason)}</div>
    <div class="muted small" style="margin-top:.3rem">Náhradní postup – převod na STEP:</div>
    <ol class="cv-steps">
      <li><a class="btn primary small" href="${SLDPRT_CONVERTER}" target="_blank" rel="noopener">Otevřít převodník SLDPRT → STEP ↗</a>
        <span class="muted small">zdarma, převádí v prohlížeči</span></li>
      <li>Přetáhněte tam <b>${esc(file.name)}</b> a stáhněte <b>STEP</b>.</li>
      <li>Stažený soubor <b>${esc(base)}.step</b> přetáhněte sem.</li>
    </ol>`);
}

function renderFileInfo() {
  const p = state.pending;
  const r = p.result;
  showInfo('ok', `
    <div class="fi-main">
      <strong>${esc(p.file.name)}</strong>
      <div class="fi-rows">
        <span>Rozměry: <b>${r.dims ? formatDims(r.dims) : 'neznámé'}</b></span>
        <span>Model: ${formatBytes(r.glb.byteLength)}</span>
      </div>
      <div class="muted small">${esc(r.note)} Sedí rozměry s výkresem?</div>
    </div>
    ${p.kind === 'glb' ? `
      <label class="fi-unit">Jednotky GLB
        <select id="glb-unit">
          <option value="auto" ${p.unit === 'auto' ? 'selected' : ''}>Automaticky</option>
          <option value="m" ${p.unit === 'm' ? 'selected' : ''}>Metry (standard)</option>
          <option value="mm" ${p.unit === 'mm' ? 'selected' : ''}>Milimetry</option>
        </select>
      </label>` : ''}`);
  const sel = document.getElementById('glb-unit');
  if (sel) sel.onchange = () => { p.unit = sel.value; runProcessing(); };
}

function showInfo(type, html) {
  els.fileInfo.className = `file-info ${type}`;
  els.fileInfo.innerHTML = html;
  els.fileInfo.hidden = false;
  updateUploadButton();
}

function setBusy(b) {
  state.busy = b;
  els.drop.classList.toggle('disabled', b);
  updateUploadButton();
}

function updateUploadButton() {
  const ready = state.pending?.result && !state.busy;
  const metaOk = state.mode.type === 'revision' || (els.name.value.trim() && SLUG_RE.test(els.slug.value));
  els.uploadBtn.disabled = !(ready && metaOk);
}

function startRevision(part) {
  resetUpload();
  state.mode = { type: 'revision', part };
  els.uploadTitle.innerHTML = `Nová revize: <span class="accent">${esc(part.name)}</span> <span class="badge">rev. ${part.revision} → ${part.revision + 1}</span>`;
  els.metaFields.hidden = true;
  els.isPublic.closest('label').hidden = true;
  els.cancelRev.hidden = false;
  els.uploadBtn.textContent = 'Nahrát novou revizi';
  els.uploadCard.classList.add('revision');
  els.uploadCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  showInfo('note', 'Přetáhněte nový soubor. QR kód i adresa zůstanou stejné, jen se vymění model.');
}

function resetUpload() {
  state.mode = { type: 'new' };
  state.pending = null;
  els.uploadTitle.textContent = 'Nahrát nový díl';
  els.metaFields.hidden = false;
  els.isPublic.closest('label').hidden = false;
  els.cancelRev.hidden = true;
  els.uploadBtn.textContent = 'Nahrát a vytvořit QR kód';
  els.uploadCard.classList.remove('revision');
  els.name.value = '';
  els.slug.value = randomSlug();
  els.isPublic.checked = false;
  els.fileInfo.hidden = true;
  if (els.uploadTarget) syncUploadTarget(); // výchozí veřejnost podle otevřené složky
  updateUploadButton();
}

async function doUpload() {
  const p = state.pending;
  if (!p?.result) return;
  setBusy(true);
  els.uploadBtn.textContent = 'Nahrávám…';
  try {
    let part;
    if (state.mode.type === 'new') {
      const name = els.name.value.trim();
      const slug = els.slug.value.replace(/-+$/g, '');
      if (!SLUG_RE.test(slug)) throw new Error('Odkaz smí obsahovat jen malá písmena bez diakritiky, čísla a pomlčky.');
      if (await slugTaken(slug)) throw new Error(`Odkaz „${slug}“ už používá jiný díl. Zvolte jiný.`);
      const { data, error } = await supabase.from('parts').insert({ name, slug, is_public: els.isPublic.checked, ...(state.foldersReady ? { folder_id: state.folder } : {}) }).select().single();
      if (error) {
        if (error.code === '23505') throw new Error(`Adresa „${slug}“ už existuje. Zvolte jinou, nebo nahrajte novou revizi existujícího dílu.`);
        if (error.code === '42501') throw new Error('Databáze nemá nastavená oprávnění. V Supabase znovu spusť celý soubor supabase/schema.sql (SQL Editor → Run).');
        throw error;
      }
      try {
        part = await uploadRevision(data, p);
      } catch (e) {
        await supabase.from('parts').delete().eq('id', data.id);
        throw e;
      }
      resetUpload();
      await loadParts();
      openQr(part);
      toast('Díl nahrán, QR kód je připravený.');
    } else {
      part = await uploadRevision(state.mode.part, p);
      resetUpload();
      await loadParts();
      toast(`Revize ${part.revision} nahrána. QR kód „${part.slug}“ teď ukazuje nový model.`);
    }
  } catch (e) {
    console.error(e);
    toast(e.message || 'Nahrání se nepovedlo.', 'error');
    els.uploadBtn.textContent = state.mode.type === 'new' ? 'Nahrát a vytvořit QR kód' : 'Nahrát novou revizi';
  } finally {
    setBusy(false);
  }
}

// Soukromý model → bucket "models" (jen přihlášení, dočasné podepsané odkazy).
// Veřejný model → bucket "public-models" pod náhodným názvem (128 bitů) – bez seznamu souborů ho nikdo nenajde.
function storageTarget(part, rev) {
  return part.is_public
    ? { bucket: PUBLIC_BUCKET, path: `${randomHex(16)}.glb`, isPublic: true }
    : { bucket: BUCKET, path: `${part.id}/r${rev}-${Date.now()}.glb`, isPublic: false };
}

async function putFile(target, blob) {
  const { error } = await supabase.storage.from(target.bucket)
    .upload(target.path, blob, { contentType: 'model/gltf-binary', upsert: false, cacheControl: '3600' });
  if (error) {
    if (/bucket not found/i.test(error.message)) throw new Error('V Supabase chybí úložiště pro veřejné modely – spusťte znovu celý supabase/schema.sql.');
    throw new Error(`Nahrání souboru selhalo: ${error.message}`);
  }
}

async function removeOldFiles(part, keep) {
  if (part.file_path && part.file_path !== keep) await supabase.storage.from(BUCKET).remove([part.file_path]);
  if (part.public_path && part.public_path !== keep) await supabase.storage.from(PUBLIC_BUCKET).remove([part.public_path]);
}

async function uploadRevision(part, p) {
  // Každá revize = nový soubor (žádná stará verze z cache), řádek v DB se jen přepne.
  const rev = (part.revision || 0) + 1;
  const target = storageTarget(part, rev);
  await putFile(target, new Blob([p.result.glb], { type: 'model/gltf-binary' }));

  const { data, error } = await supabase.from('parts').update({
    file_path: target.isPublic ? null : target.path,
    public_path: target.isPublic ? target.path : null,
    revision: rev,
    source_filename: p.file.name,
    size_bytes: p.result.glb.byteLength,
    dims_mm: p.result.dims ? formatDims(p.result.dims) : null,
  }).eq('id', part.id).select().single();
  if (error) {
    await supabase.storage.from(target.bucket).remove([target.path]);
    throw error;
  }
  await removeOldFiles(part, target.path);
  return data;
}

// zapnutí / vypnutí veřejného zobrazení = přesun souboru mezi úložišti
async function setPartPublic(part, on) {
  const source = part.public_path ? { bucket: PUBLIC_BUCKET, path: part.public_path }
    : part.file_path ? { bucket: BUCKET, path: part.file_path } : null;
  let update = { is_public: on };
  let target = null;
  if (source && (on ? !part.public_path : !part.file_path)) {
    const { data: blob, error } = await supabase.storage.from(source.bucket).download(source.path);
    if (error) throw new Error(`Soubor modelu nejde načíst: ${error.message}`);
    target = storageTarget({ ...part, is_public: on }, part.revision);
    await putFile(target, blob);
    update = { ...update, file_path: on ? null : target.path, public_path: on ? target.path : null };
  }
  const { error } = await supabase.from('parts').update(update).eq('id', part.id);
  if (error) {
    if (target) await supabase.storage.from(target.bucket).remove([target.path]);
    if (/is_public|public_path/.test(error.message)) throw new Error('Databáze nemá sloupce pro veřejné modely – spusťte znovu celý supabase/schema.sql.');
    throw error;
  }
  if (target) await supabase.storage.from(source.bucket).remove([source.path]);
}

async function togglePublic(part, on, input) {
  input.disabled = true;
  try {
    await setPartPublic(part, on);
    toast(on ? `„${part.name}“ je veřejný – QR kód funguje i bez přihlášení.` : `„${part.name}“ je zase jen pro přihlášené.`);
    await loadParts();
  } catch (e) {
    console.error(e);
    input.checked = !on;
    toast(e.message || 'Změna se nepovedla.', 'error');
  } finally {
    input.disabled = false;
  }
}

async function deletePart(part, silent = false) {
  if (!silent && !confirm(`Opravdu smazat „${part.name}“?\n\nQR kód /v/${part.slug} na výkresech přestane fungovat.`)) return;
  const { data: files } = await supabase.storage.from(BUCKET).list(part.id);
  if (files?.length) await supabase.storage.from(BUCKET).remove(files.map((f) => `${part.id}/${f.name}`));
  if (part.public_path) await supabase.storage.from(PUBLIC_BUCKET).remove([part.public_path]);
  const { error } = await supabase.from('parts').delete().eq('id', part.id);
  if (error) return toast(`Smazání selhalo: ${error.message}`, 'error');
  if (silent) return;
  toast('Díl smazán.');
  await loadParts();
}

// ---------------------------------------------------------- odkaz (slug)
function cleanSlugInput(input) {
  const clean = input.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-{2,}/g, '-').replace(/^-+/, '');
  if (clean !== input.value) input.value = clean;
}

// odkaz nesmí kolidovat s jiným dílem ani s jeho starými (ponechanými) odkazy
async function slugTaken(slug, exceptId = null) {
  let q = supabase.from('parts').select('id').or(`slug.eq.${slug},old_slugs.cs.{${slug}}`).limit(1);
  if (exceptId) q = q.neq('id', exceptId);
  const { data } = await q;
  return Boolean(data?.length);
}

// --------------------------------------------------------- úprava dílu
function openEdit(part) {
  editPart = part;
  els.editName.value = part.name;
  els.editSlug.value = part.slug;
  els.editKeep.checked = true;
  els.editOld.textContent = `/v/${part.slug}`;
  const aliases = part.old_slugs || [];
  els.editAliases.hidden = !aliases.length;
  els.editAliases.innerHTML = aliases.length ? `Funkční jsou i starší odkazy: ${aliases.map((a) => `<span class="mono">/v/${esc(a)}</span>`).join(', ')}
    <button type="button" class="btn ghost small" id="edit-drop-aliases">Zrušit staré odkazy</button>` : '';
  const drop = document.getElementById('edit-drop-aliases');
  if (drop) drop.onclick = () => { dropAliases = true; els.editAliases.innerHTML = 'Staré odkazy se po uložení zruší.'; };
  dropAliases = false;
  updateEditNotes();
  els.editDialog.showModal();
}

function updateEditNotes() {
  const part = editPart;
  const slug = els.editSlug.value.replace(/-+$/g, '');
  const changed = slug !== part.slug;
  els.editKeepField.hidden = !changed;
  const readable = /[a-z]{4,}-|-[a-z]{4,}/.test(slug) || /^[a-z-]+$/.test(slug); // vypadá jako slova
  const notes = [];
  if (changed) notes.push('QR kód se změní – nový stáhněte / zkopírujte do výkresu.');
  if (changed && readable && part.is_public) notes.push('Čitelný odkaz jde snáz uhodnout. U veřejného modelu doporučujeme náhodný (↻).');
  els.editSlugNote.hidden = !notes.length;
  els.editSlugNote.innerHTML = notes.map(esc).join('<br>');
}

async function saveEdit() {
  const part = editPart;
  const name = els.editName.value.trim();
  const slug = els.editSlug.value.replace(/-+$/g, '');
  if (!name) return toast('Zadejte název dílu.', 'error');
  if (!SLUG_RE.test(slug)) return toast('Odkaz smí obsahovat jen malá písmena bez diakritiky, čísla a pomlčky.', 'error');
  els.editSave.disabled = true;
  try {
    const changed = slug !== part.slug;
    if (changed && await slugTaken(slug, part.id)) throw new Error(`Odkaz „${slug}“ už používá jiný díl.`);
    let old = dropAliases ? [] : (part.old_slugs || []);
    old = old.filter((o) => o !== slug);
    if (changed && els.editKeep.checked) old = [...new Set([...old, part.slug])];
    const { data, error } = await supabase.from('parts').update({ name, slug, old_slugs: old }).eq('id', part.id).select().single();
    if (error) {
      if (error.code === '23505') throw new Error(`Odkaz „${slug}“ už existuje.`);
      if (/old_slugs/.test(error.message)) throw new Error('Databáze nemá sloupec pro staré odkazy – spusťte znovu celý supabase/schema.sql.');
      throw error;
    }
    els.editDialog.close();
    await loadParts();
    toast(changed ? 'Uloženo. Odkaz se změnil – použijte nový QR kód.' : 'Uloženo.');
    if (changed) openQr(data);
  } catch (e) {
    toast(e.message || 'Uložení se nepovedlo.', 'error');
  } finally {
    els.editSave.disabled = false;
  }
}

// -------------------------------------------------------------- QR okno
async function openQr(part) {
  qrPart = part;
  els.qrName.textContent = part.name;
  els.qrMeta.textContent = `rev. ${part.revision}${part.dims_mm ? ` · ${part.dims_mm}` : ''}`;
  els.qrAccess.className = `qr-access ${part.is_public ? 'public' : ''}`;
  els.qrAccess.textContent = part.is_public
    ? 'Veřejný – po naskenování se model zobrazí bez přihlášení'
    : 'Jen pro přihlášené – po naskenování bude potřeba se přihlásit';
  els.qrLink.href = partPath(part.slug);
  els.qrLink.textContent = partUrl(part.slug);
  await drawQr(part);
  if (!els.qrDialog.open) els.qrDialog.showModal();
}

async function drawQr(part) {
  const canvas = await renderQrCanvas(partUrl(part.slug), { label: els.qrLabel.checked ? part.name : '' });
  els.qrBox.replaceChildren(canvas);
}
