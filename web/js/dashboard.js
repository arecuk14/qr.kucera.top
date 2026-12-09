import { supabase, BUCKET } from './supabase.js';
import { esc, toast, slugify, SLUG_RE, formatBytes, formatDate, formatDims, partUrl, partPath } from './ui.js';
import { fileKind, processFile, MAX_UPLOAD_BYTES } from './convert.js';
import { renderQrCanvas, copyCanvasToClipboard, downloadCanvas } from './qr.js';

const MAX_STEP_BYTES = 200 * 1024 * 1024;
const SLDPRT_CONVERTER = 'https://www.innerscene.com/tools/sldprt-to-step';
const BASE_HOST = partUrl('').replace(/^https?:\/\//, '');

let state = {
  parts: [],
  mode: { type: 'new' },  // nebo { type: 'revision', part }
  pending: null,          // { file, kind, result }
  slugTouched: false,
  busy: false,
};
let els = {};
let user;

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

        <div id="file-info" class="file-info" hidden></div>

        <div class="form-grid" id="meta-fields">
          <label>Název dílu
            <input id="name" maxlength="200" placeholder="např. Držák motoru V2" autocomplete="off">
          </label>
          <label>Adresa QR kódu <small class="muted">(později nejde změnit)</small>
            <div class="slug-input"><span>${esc(BASE_HOST)}</span><input id="slug" maxlength="80" placeholder="drzak-motoru-v2" autocomplete="off" spellcheck="false"></div>
          </label>
        </div>

        <button id="upload-btn" class="btn primary big wide" disabled>Nahrát a vytvořit QR kód</button>
      </section>

      <section class="card">
        <div class="card-head">
          <h2>Díly <span id="count" class="count"></span></h2>
          <input type="search" id="search" placeholder="Hledat…" autocomplete="off">
        </div>
        <div id="list" class="parts"><div class="empty">Načítám…</div></div>
      </section>
    </main>

    <dialog id="qr-dialog" class="qr-dialog">
      <form method="dialog"><button class="close" aria-label="Zavřít">×</button></form>
      <h3 id="qr-name"></h3>
      <p class="muted" id="qr-meta"></p>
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
      'qr-download', 'qr-link', 'qr-copy-link'].map((id) => [id.replace(/-(\w)/g, (_, c) => c.toUpperCase()), document.getElementById(id)]),
  );

  bindEvents();
  await loadParts();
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

  els.name.addEventListener('input', () => {
    if (!state.slugTouched) els.slug.value = slugify(els.name.value);
    updateUploadButton();
  });
  els.slug.addEventListener('input', () => {
    state.slugTouched = true;
    const clean = els.slug.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-{2,}/g, '-');
    if (clean !== els.slug.value) els.slug.value = clean;
    updateUploadButton();
  });

  els.uploadBtn.onclick = doUpload;
  els.cancelRev.onclick = resetUpload;
  els.search.addEventListener('input', renderList);

  els.list.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const part = state.parts.find((p) => p.id === btn.closest('[data-id]').dataset.id);
    if (!part) return;
    if (btn.dataset.act === 'qr') openQr(part);
    if (btn.dataset.act === 'rev') startRevision(part);
    if (btn.dataset.act === 'del') deletePart(part);
  });

  els.qrLabel.onchange = () => els.qrDialog.part && drawQr(els.qrDialog.part);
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
    downloadCanvas(els.qrBox.querySelector('canvas'), `qr-${els.qrDialog.part.slug}.png`);
    flash(els.qrDownload, 'Staženo ✓');
  };
  els.qrCopyLink.onclick = async () => {
    await navigator.clipboard.writeText(partUrl(els.qrDialog.part.slug));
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

// --------------------------------------------------------------- seznam
async function loadParts() {
  const { data, error } = await supabase.from('parts').select('*').order('updated_at', { ascending: false });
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
  renderList();
}

function renderList() {
  const q = slugify(els.search.value);
  const list = state.parts.filter((p) => !q || p.slug.includes(q) || slugify(p.name).includes(q));
  els.count.textContent = state.parts.length ? `(${state.parts.length})` : '';
  if (!list.length) {
    els.list.innerHTML = `<div class="empty">${state.parts.length ? 'Nic nenalezeno.' : 'Zatím žádné díly. Nahrajte první soubor výše.'}</div>`;
    return;
  }
  els.list.innerHTML = list.map((p) => `
    <div class="part" data-id="${p.id}">
      <div class="part-main">
        <div class="part-name">${esc(p.name)} <span class="badge">rev. ${p.revision}</span></div>
        <div class="part-sub">
          <span class="mono">/v/${esc(p.slug)}</span>
          ${p.dims_mm ? `<span>${esc(p.dims_mm)}</span>` : ''}
          ${p.size_bytes ? `<span>${formatBytes(p.size_bytes)}</span>` : ''}
          <span>${formatDate(p.updated_at)}</span>
        </div>
      </div>
      <div class="part-actions">
        <button class="btn small primary-soft" data-act="qr">QR kód</button>
        <a class="btn small ghost" href="${partPath(p.slug)}" target="_blank" rel="noopener">Otevřít 3D</a>
        <button class="btn small ghost" data-act="rev">Nová revize</button>
        <button class="btn small danger-ghost" data-act="del" aria-label="Smazat">Smazat</button>
      </div>
    </div>`).join('');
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
    if (!state.slugTouched) els.slug.value = slugify(els.name.value);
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
  els.cancelRev.hidden = false;
  els.uploadBtn.textContent = 'Nahrát novou revizi';
  els.uploadCard.classList.add('revision');
  els.uploadCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  showInfo('note', 'Přetáhněte nový soubor. QR kód i adresa zůstanou stejné, jen se vymění model.');
}

function resetUpload() {
  state.mode = { type: 'new' };
  state.pending = null;
  state.slugTouched = false;
  els.uploadTitle.textContent = 'Nahrát nový díl';
  els.metaFields.hidden = false;
  els.cancelRev.hidden = true;
  els.uploadBtn.textContent = 'Nahrát a vytvořit QR kód';
  els.uploadCard.classList.remove('revision');
  els.name.value = '';
  els.slug.value = '';
  els.fileInfo.hidden = true;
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
      if (!SLUG_RE.test(slug)) throw new Error('Adresa smí obsahovat jen malá písmena bez diakritiky, čísla a pomlčky.');
      const { data, error } = await supabase.from('parts').insert({ name, slug }).select().single();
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

async function uploadRevision(part, p) {
  // Každá revize = nový soubor (žádná stará verze z cache), řádek v DB se jen přepne.
  const rev = (part.revision || 0) + 1;
  const path = `${part.id}/r${rev}-${Date.now()}.glb`;
  const blob = new Blob([p.result.glb], { type: 'model/gltf-binary' });

  const { error: upErr } = await supabase.storage.from(BUCKET)
    .upload(path, blob, { contentType: 'model/gltf-binary', upsert: false, cacheControl: '3600' });
  if (upErr) throw new Error(`Nahrání souboru selhalo: ${upErr.message}`);

  const { data, error } = await supabase.from('parts').update({
    file_path: path,
    revision: rev,
    source_filename: p.file.name,
    size_bytes: p.result.glb.byteLength,
    dims_mm: p.result.dims ? formatDims(p.result.dims) : null,
  }).eq('id', part.id).select().single();
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]);
    throw error;
  }
  if (part.file_path && part.file_path !== path) await supabase.storage.from(BUCKET).remove([part.file_path]);
  return data;
}

async function deletePart(part) {
  if (!confirm(`Opravdu smazat „${part.name}“?\n\nQR kód /v/${part.slug} na výkresech přestane fungovat.`)) return;
  const { data: files } = await supabase.storage.from(BUCKET).list(part.id);
  if (files?.length) await supabase.storage.from(BUCKET).remove(files.map((f) => `${part.id}/${f.name}`));
  const { error } = await supabase.from('parts').delete().eq('id', part.id);
  if (error) return toast(`Smazání selhalo: ${error.message}`, 'error');
  toast('Díl smazán.');
  await loadParts();
}

// -------------------------------------------------------------- QR okno
async function openQr(part) {
  els.qrDialog.part = part;
  els.qrName.textContent = part.name;
  els.qrMeta.textContent = `rev. ${part.revision}${part.dims_mm ? ` · ${part.dims_mm}` : ''}`;
  els.qrLink.href = partPath(part.slug);
  els.qrLink.textContent = partUrl(part.slug);
  await drawQr(part);
  if (!els.qrDialog.open) els.qrDialog.showModal();
}

async function drawQr(part) {
  const canvas = await renderQrCanvas(partUrl(part.slug), { label: els.qrLabel.checked ? part.name : '' });
  els.qrBox.replaceChildren(canvas);
}
