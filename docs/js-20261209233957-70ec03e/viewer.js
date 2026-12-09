// 3D prohlížeč: Three.js (otáčení, hrany, měření s přichytáváním jako v SolidWorksu)
// + skrytý <model-viewer> jen pro AR (Android WebXR/Scene Viewer, iPhone Quick Look).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { supabase, BUCKET, publicFileUrl } from './supabase.js';
import { esc, formatMm, formatDims } from './ui.js';
import { extractFeatures } from './edges.js';
import { createFaceAnalyzer, toEntity, entityLabel, measure, volumeAndArea } from './measure.js';
import { createSectionComputer } from './section.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const MODEL_VIEWER_URL = '/vendor/model-viewer/model-viewer.min.js';
const SIGNED_URL_TTL = 60 * 60; // dočasný odkaz na soukromý soubor platí 1 hodinu (model se načte hned)

const SNAP_NAMES = {
  center: 'Střed kružnice',
  vertex: 'Vrchol',
  mid: 'Střed hrany',
  edge: 'Hrana',
  face: 'Plocha',
};

const ICONS = {
  measure: '<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>',
  dims: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 22V12M21 7l-9 5-9-5"/>',
  reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  section: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M3 12h18" stroke-dasharray="2.5 2"/>',
  ar: '<path d="M12 2l8 4.5v9L12 20l-8-4.5v-9z"/><path d="M12 11l8-4.5M12 11v9M12 11L4 6.5"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

// Najde díl podle odkazu (i podle starých, ponechaných odkazů) a vrátí adresu modelu.
//  • přihlášený: tabulka parts (RLS), soukromý soubor přes dočasný podepsaný odkaz
//  • nepřihlášený: funkce get_public_part – vrátí jen VEŘEJNÝ díl, nic jiného z databáze neuvidí
async function loadPart(slug, session) {
  if (session) {
    let res = await supabase.from('parts').select('*').or(`slug.eq.${slug},old_slugs.cs.{${slug}}`).limit(1).maybeSingle();
    if (res.error) res = await supabase.from('parts').select('*').eq('slug', slug).maybeSingle(); // starší schéma bez old_slugs
    if (res.error) throw res.error;
    const part = res.data;
    if (!part) return { part: null };
    if (part.public_path) return { part, url: publicFileUrl(part.public_path) };
    if (!part.file_path) return { part, url: null };
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(part.file_path, SIGNED_URL_TTL);
    if (error) throw new Error(`Model nejde stáhnout: ${error.message}`);
    return { part, url: data.signedUrl };
  }
  const { data, error } = await supabase.rpc('get_public_part', { p_slug: slug });
  const part = !error && Array.isArray(data) ? data[0] : null;
  return part ? { part, url: publicFileUrl(part.public_path) } : null;
}

export async function renderViewer(app, slug, session) {
  let loaded;
  try {
    loaded = await loadPart(slug, session);
  } catch (e) {
    loaded = { error: e.message || String(e) };
  }
  if (!session && !loaded?.part) return 'login'; // soukromý nebo neexistující → přihlásit (bez prozrazení, který z nich)

  document.body.className = 'page-viewer';
  app.innerHTML = `
    <div class="viewer">
      <header class="v-top">
        <a href="/" class="v-back" aria-label="${session ? 'Zpět na přehled dílů' : 'Na úvodní stránku'}" title="${session ? 'Přehled dílů' : 'Úvodní stránka'}">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>
        </a>
        <div class="v-title"><div class="v-name">Načítám…</div><div class="v-sub"></div></div>
        ${session ? '' : '<a href="/" class="btn small v-login">Přihlásit se</a>'}
      </header>

      <div class="v-stage" id="stage">
        <canvas id="c3d"></canvas>
        <div class="v-overlay" id="overlay">
          <svg class="v-triad" id="triad" viewBox="-30 -30 60 60" aria-hidden="true">
            <line id="ax-x" class="ax x"/><line id="ax-y" class="ax y"/><line id="ax-z" class="ax z"/>
            <text id="tx-x" class="x">X</text><text id="tx-y" class="y">Y</text><text id="tx-z" class="z">Z</text>
          </svg>
          <div class="reticle" id="reticle" hidden><i></i></div>
          <div class="snap" id="snap" hidden><i></i><span></span></div>
          <div class="m-pt" id="mp1" hidden>1</div>
          <div class="m-pt" id="mp2" hidden>2</div>
          <div class="m-label" id="mlabel" hidden></div>
        </div>
        <div class="v-section" id="v-section" hidden>
          <div class="sec-row">
            <div class="sec-axes"><button data-ax="x">X</button><button data-ax="y">Y</button><button data-ax="z" class="on">Z</button>
              <button data-flip title="Otočit stranu řezu" aria-label="Otočit stranu řezu">⇄</button>
              <button data-rot title="Natočit rovinu řezu" aria-label="Natočit rovinu řezu" class="sec-rot-btn">⟲</button></div>
            <input type="range" id="sec-range" min="0" max="1000" value="500" step="1" aria-label="Poloha řezu">
          </div>
          <div class="sec-rot" id="sec-rot" hidden>
            <label><span id="sec-ru-l">Kolem X</span><input type="range" id="sec-ru" min="-90" max="90" value="0" step="0.5"><b id="sec-ru-v">0°</b></label>
            <label><span id="sec-rv-l">Kolem Y</span><input type="range" id="sec-rv" min="-90" max="90" value="0" step="0.5"><b id="sec-rv-v">0°</b></label>
            <button class="btn ghost small" id="sec-rot-reset" type="button">Zrušit natočení</button>
          </div>
          <span class="sec-val mono" id="sec-val"></span>
        </div>
        <div class="v-progress" id="progress"><div></div></div>
        <div class="v-chip" id="chip" hidden></div>
      </div>

      <div class="v-msg" id="v-msg" hidden></div>
      <div class="v-views" id="v-views" hidden>
        <button data-view="iso">Izometrie</button><button data-view="front">Zepředu</button>
        <button data-view="top">Shora</button><button data-view="right">Zprava</button><button data-view="back">Zezadu</button>
      </div>
      <div class="v-panel" id="v-panel" hidden></div>

      <footer class="v-bar">
        <button class="vbtn" id="btn-measure">${icon('measure')}<span>Měřit</span></button>
        <button class="vbtn" id="btn-section">${icon('section')}<span>Řez</span></button>
        <button class="vbtn" id="btn-dims">${icon('dims')}<span>Rozměry</span></button>
        <button class="vbtn" id="btn-reset">${icon('reset')}<span>Pohledy</span></button>
        <button class="vbtn vbtn-ar" id="btn-ar" hidden>${icon('ar')}<span>AR</span></button>
      </footer>
    </div>`;

  const $ = (id) => document.getElementById(id);
  const msg = (html) => { $('v-msg').innerHTML = html; $('v-msg').hidden = !html; $('progress').hidden = Boolean(html); };
  const chip = (text) => { $('chip').textContent = text || ''; $('chip').hidden = !text; };

  // --------------------------------------------------------------- data dílu
  if (loaded.error) return msg(`Chyba načítání: ${esc(loaded.error)}`);
  const part = loaded.part;
  if (!part) { app.querySelector('.v-name').textContent = 'Díl nenalezen'; return msg(`Díl <b>${esc(slug)}</b> neexistuje nebo byl smazán.`); }
  app.querySelector('.v-name').textContent = part.name;
  app.querySelector('.v-sub').textContent = `rev. ${part.revision}${part.dims_mm ? ` · ${part.dims_mm}` : ''}`;
  document.title = `${part.name} – QR modely`;
  if (!loaded.url) return msg('K dílu zatím není nahraný model.');
  const modelUrl = loaded.url;

  // ------------------------------------------------------------------ scéna
  const stage = $('stage');
  const canvas = $('c3d');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, stencil: true }); // stencil = vyplnění řezu
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 0.6));
  const camera = new THREE.PerspectiveCamera(35, 1, 0.001, 1000);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.screenSpacePanning = true;

  let dirty = true;
  let cameraMoved = false;
  const requestRender = () => { dirty = true; };
  controls.addEventListener('change', () => { requestRender(); cameraMoved = true; });

  const resize = () => {
    const { clientWidth: w, clientHeight: h } = stage;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
    fatMats.forEach((m) => m.resolution.set(w, h));
    requestRender();
  };
  const fatMats = [];
  new ResizeObserver(resize).observe(stage);

  // ------------------------------------------------------------- načtení GLB
  const loader = new GLTFLoader();
  loader.setDRACOLoader(new DRACOLoader().setDecoderPath('/vendor/three/examples/jsm/libs/draco/gltf/'));
  let gltf;
  try {
    gltf = await loader.loadAsync(modelUrl);
  } catch (e) {
    console.error(e);
    return msg('Model se nepodařilo načíst.');
  }
  const model = gltf.scene;
  const meshes = [];
  model.traverse((o) => {
    if (!o.isMesh) return;
    meshes.push(o);
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => { m.polygonOffset = true; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 1; m.side = THREE.DoubleSide; });
  });
  scene.add(model);
  model.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const diag = size.length() || 1;
  camera.near = diag / 500;
  camera.far = diag * 100;
  controls.minDistance = diag * 0.02;
  controls.maxDistance = diag * 20;

  // standardní pohledy (osa Y nahoru jako v SolidWorksu)
  const VIEWS = {
    iso: new THREE.Vector3(1, 0.8, 1.15),
    front: new THREE.Vector3(0, 0, 1),
    top: new THREE.Vector3(0, 1, 0.0001),
    right: new THREE.Vector3(1, 0, 0),
    back: new THREE.Vector3(0, 0, -1),
  };
  let camAnim = null;
  const homeView = (name = 'iso', animate = false) => {
    const vfov = THREE.MathUtils.degToRad(camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
    const dist = (diag / 2) / Math.sin(Math.min(vfov, hfov) / 2) * 0.9; // celý díl se vejde i na výšku telefonu
    const to = center.clone().addScaledVector(VIEWS[name].clone().normalize(), dist);
    if (animate) {
      camAnim = { p0: camera.position.clone(), p1: to, t0: controls.target.clone(), t1: center.clone(), start: performance.now(), dur: 380 };
    } else {
      camera.position.copy(to);
      controls.target.copy(center);
      controls.update();
    }
    camera.updateProjectionMatrix();
    requestRender();
  };
  resize();
  homeView();
  $('progress').hidden = true;

  // -------------------------------------------------------------------- řez
  // Rovina řezu (X/Y/Z, posuvník) – odhalí vnitřek: tloušťky stěn, hloubky a průměry děr.
  const clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  let clipOn = false;
  renderer.localClippingEnabled = true;
  const clipMats = new Set();
  const clippable = (m) => { clipMats.add(m); m.clippingPlanes = clipOn ? [clip] : null; return m; };
  meshes.forEach((o) => (Array.isArray(o.material) ? o.material : [o.material]).forEach(clippable));
  const setClip = (on) => {
    clipOn = on;
    clipMats.forEach((m) => { m.clippingPlanes = on ? [clip] : null; m.needsUpdate = true; });
    requestRender();
  };
  const visibleSide = (p) => !clipOn || clip.distanceToPoint(p) >= -diag * 1e-4;

  // ---------------------------------------------- hrany + data pro přichytávání
  let features = null;      // co se aktuálně přichytává (hrany modelu + případně obrys řezu)
  let baseFeatures = null;  // hrany modelu
  const analyzer = createFaceAnalyzer();
  const edgeMat = clippable(new THREE.LineBasicMaterial({ color: 0x1e293b, transparent: true, opacity: 0.55 }));
  const hiMat = clippable(new THREE.LineBasicMaterial({ color: 0xf97316, depthTest: false, transparent: true }));
  let hiLines = null;

  const prepareFeatures = () => {
    chip('Připravuji hrany pro měření…');
    setTimeout(() => {
      try {
        meshes.forEach((m) => m.geometry.computeBoundsTree());
        baseFeatures = features = extractFeatures(model);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(features.segments, 3));
        scene.add(new THREE.LineSegments(g, edgeMat));
        hiLines = new THREE.LineSegments(new THREE.BufferGeometry(), hiMat);
        hiLines.renderOrder = 998;
        hiLines.visible = false;
        scene.add(hiLines);
        setHiSource(features.segments);
        if (clipOn) scheduleSection();
        requestRender();
      } catch (e) {
        console.error(e);
        baseFeatures = features = { segments: new Float32Array(0), segChain: new Int32Array(0), chains: [], points: [] };
      }
      chip('');
      if (measuring && !sel.length) { renderResult(); cameraMoved = true; }
    }, 30);
  };
  // zvýraznění hrany pod kurzorem čerpá ze všech hran (model + obrys řezu)
  function setHiSource(segments) {
    if (!hiLines) return;
    hiLines.geometry.dispose();
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(segments, 3));
    hiLines.geometry = hg;
    hiLines.visible = false;
    hiChain = -1;
  }
  prepareFeatures();

  // --------------------------------------------------------------- výběr bodu
  const raycaster = new THREE.Raycaster();
  const visRay = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const tmpV = new THREE.Vector3();
  const segA = new THREE.Vector3(), segB = new THREE.Vector3(), onSeg = new THREE.Vector3(), onRay = new THREE.Vector3();

  const toScreen = (p, out = {}) => {
    tmpV.copy(p).project(camera);
    out.x = (tmpV.x + 1) / 2 * stage.clientWidth;
    out.y = (1 - tmpV.y) / 2 * stage.clientHeight;
    out.behind = tmpV.z > 1;
    return out;
  };
  // první zásah, který není odříznutý řezem
  const firstHit = (ray) => {
    ray.firstHitOnly = !clipOn;
    return ray.intersectObjects(meshes, false).find((h) => visibleSide(h.point)) || null;
  };
  const capPoint = new THREE.Vector3();
  const isVisible = (p) => {
    if (!visibleSide(p)) return false;
    const dir = tmpV.copy(p).sub(camera.position);
    const dist = dir.length();
    const tol = diag * 0.002 + dist * 0.002;
    visRay.set(camera.position, dir.normalize());
    visRay.near = 0; visRay.far = dist;
    const hit = firstHit(visRay);
    if (hit && hit.distance < dist - tol) return false;
    // zakrývá ho vyplněná plocha řezu? (paprsek projde rovinou řezu dovnitř materiálu dřív než k bodu)
    if (clipOn && visRay.ray.intersectPlane(clip, capPoint)) {
      const tCap = capPoint.distanceTo(camera.position);
      if (tCap < dist - tol) {
        visRay.far = Infinity;
        const inside = firstHit(visRay);
        if (inside && inside.face && inside.distance > tCap
          && inside.face.normal.clone().transformDirection(inside.object.matrixWorld).dot(visRay.ray.direction) > 0) return false;
      }
    }
    return true;
  };

  const RADII = { mouse: [14, 9], touch: [30, 20], reticle: [26, 16] };
  function pick(clientX, clientY, mode = 'mouse') {
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left, sy = clientY - rect.top;
    ndc.set(sx / rect.width * 2 - 1, -(sy / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = firstHit(raycaster);
    const faceSnap = () => (hit ? { type: 'face', p: hit.point.clone(), mesh: hit.object, faceIndex: hit.faceIndex } : null);
    if (!features) return faceSnap();

    const [R_PT, R_EDGE] = RADII[mode] || RADII.mouse;
    const scr = {};

    // 1) body: střed kružnice, vrchol, střed hrany
    const cands = [];
    for (const pt of features.points) {
      if (!visibleSide(pt.p)) continue;
      toScreen(pt.p, scr);
      if (scr.behind) continue;
      const d = Math.hypot(scr.x - sx, scr.y - sy);
      if (d < R_PT) cands.push({ pt, score: d - (pt.type === 'mid' ? 0 : 4) });
    }
    cands.sort((a, b) => a.score - b.score);
    for (const c of cands.slice(0, 8)) {
      if (isVisible(c.pt.p)) return { type: c.pt.type, p: c.pt.p.clone(), chain: c.pt.chain };
    }

    // 2) hrana (nejbližší místo hrany k paprsku)
    const ray = raycaster.ray;
    const pxWorld = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / rect.height;
    const segs = features.segments;
    const edgeC = [];
    for (let i = 0, n = segs.length / 6; i < n; i++) {
      segA.fromArray(segs, i * 6); segB.fromArray(segs, i * 6 + 3);
      const d2 = ray.distanceSqToSegment(segA, segB, onRay, onSeg);
      const depth = onRay.distanceTo(ray.origin);
      const lim = R_EDGE * pxWorld * depth;
      if (d2 < lim * lim) edgeC.push({ i, p: onSeg.clone(), px: Math.sqrt(d2) / (pxWorld * depth) });
    }
    edgeC.sort((a, b) => a.px - b.px);
    for (const c of edgeC.slice(0, 6)) {
      if (isVisible(c.p)) return { type: 'edge', p: c.p, chain: features.segChain[c.i] };
    }

    // 3) plocha řezu (paprsek prošel rovinou řezu a dál narazil na vnitřek materiálu)
    if (clipOn) {
      const P = ray.intersectPlane(clip, new THREE.Vector3());
      if (P && hit && hit.face && hit.distance > P.distanceTo(ray.origin)) {
        const nW = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
        if (nW.dot(ray.direction) > 0) return { type: 'face', p: P, cap: true, plane: clip.clone() };
      }
    }
    // 4) plocha (rovina / válec / jiná)
    return faceSnap();
  }

  // formátování výsledků
  const F = {
    mm: formatMm,
    deg: (v) => `${v.toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}°`,
    area: (m2) => `${(m2 * 1e6).toLocaleString('cs-CZ', { maximumFractionDigits: 1 })} mm²`,
    num: (v) => v.toLocaleString('cs-CZ', { maximumFractionDigits: 3 }),
  };
  const describe = (s) => {
    if (!s) return '';
    if (s.type === 'face') {
      if (s.cap) return 'Plocha řezu';
      if (!s.mesh) return 'Plocha';
      const f = analyzer.analyze(s.mesh, s.faceIndex);
      return f.type === 'plane' ? 'Rovina' : f.type === 'cyl' ? `Válec · Ø ${formatMm(f.r * 2000)}` : 'Plocha';
    }
    if (s.type === 'vertex') return SNAP_NAMES.vertex; // vrchol patří více hranám
    const inSection = s.chain !== undefined && features?.chains[s.chain]?.section ? ' (řez)' : '';
    return features ? entityLabel(toEntity(s, { features, analyzer }), F).replace(/^(Kružnice|Oblouk)/, s.type === 'center' ? 'Střed · $1' : '$1') + inSection : SNAP_NAMES[s.type];
  };

  // ----------------------------------------------------------------- měření
  let measuring = false;
  let sel = [];          // vybrané prvky (max. 2)
  let result = null;
  let hover = null;
  const selGroup = new THREE.Group();
  const resultGroup = new THREE.Group();
  scene.add(selGroup, resultGroup);
  const SEL_COLORS = [0xf97316, 0x8b5cf6];

  const panel = $('v-panel');
  let panelMode = null;
  const setPanel = (html, mode = 'measure') => { panelMode = html ? mode : null; panel.innerHTML = html; panel.hidden = !html; };
  const coarse = matchMedia('(pointer: coarse)').matches; // telefon / tablet
  const hintFirst = () => (coarse
    ? 'Najeďte křížkem na <b>střed díry, hranu, rovinu nebo válec</b> a přidejte ho (nebo klepněte přímo).'
    : 'Klikněte na <b>střed díry, hranu, rovinu nebo válec</b>.')
    + '<br><span class="muted small">Dva prvky = vzdálenost, tloušťka, rozteč nebo úhel.</span>';
  const measurePanel = (body) => {
    setPanel(`${body}${coarse ? `<div class="p-actions">
      <button class="btn primary" id="p-add"><b>＋</b> Přidat prvek pod křížkem</button></div>` : ''}`);
    const add = $('p-add');
    if (add) add.onclick = () => { if (!hover) { flashPanelHint(); return; } addSelection(hover); };
    const clr = $('p-clear');
    if (clr) clr.onclick = () => { clearSel(); renderResult(); };
  };
  const flashPanelHint = () => {
    const el = panel.querySelector('.p-hint');
    if (el) { el.innerHTML = 'Pod křížkem není model – posuňte ho dvěma prsty'; el.classList.add('warn'); }
  };

  function startMeasuring() {
    measuring = true;
    $('btn-measure').classList.add('active');
    $('btn-dims').classList.remove('active');
    clearSel();
    renderResult();
    $('reticle').hidden = !coarse;
    cameraMoved = true;
    requestRender();
  }
  function stopMeasuring() {
    measuring = false;
    $('btn-measure').classList.remove('active');
    clearSel();
    showHover(null);
    $('reticle').hidden = true;
    if (panelMode === 'measure') setPanel('');
  }
  const disposeGroup = (g) => {
    g.children.forEach((o) => {
      o.geometry?.dispose();
      const m = o.material;
      if (m) { const i = fatMats.indexOf(m); if (i >= 0) fatMats.splice(i, 1); clipMats.delete(m); m.dispose(); }
    });
    g.clear();
  };
  function clearSel() {
    sel = []; result = null;
    disposeGroup(selGroup); disposeGroup(resultGroup);
    ['mp1', 'mp2', 'mlabel'].forEach((id) => ($(id).hidden = true));
    requestRender();
  }

  // tlusté čáry (px), vždy navrchu
  const lineObj = (a, b, color, dashed, width) => {
    const g = new LineGeometry().setPositions([a.x, a.y, a.z, b.x, b.y, b.z]);
    return fatLine(g, color, dashed, width);
  };
  const fatLine = (g, color, dashed, width) => {
    const mat = new LineMaterial({
      color, linewidth: width || (dashed ? 2.5 : 3.5), dashed, dashSize: diag / 70, gapSize: diag / 110,
      depthTest: false, transparent: true, opacity: dashed ? 0.95 : 1,
    });
    mat.resolution.set(stage.clientWidth, stage.clientHeight);
    fatMats.push(mat);
    const l = new Line2(g, mat);
    if (dashed) l.computeLineDistances();
    l.renderOrder = 999;
    return l;
  };

  // zvýraznění vybrané plochy / hrany
  function highlight(e, i) {
    const color = SEL_COLORS[i];
    if (e.face && e.face.tris?.length && !e.face.single) {
      const { mesh, tris } = e.face;
      const g = mesh.geometry, pos = g.attributes.position, idx = g.index;
      const arr = new Float32Array(tris.length * 9);
      const v = new THREE.Vector3();
      tris.forEach((t, k) => {
        for (let j = 0; j < 3; j++) {
          v.fromBufferAttribute(pos, idx ? idx.getX(t * 3 + j) : t * 3 + j).applyMatrix4(mesh.matrixWorld);
          arr.set([v.x, v.y, v.z], k * 9 + j * 3);
        }
      });
      const fg = new THREE.BufferGeometry();
      fg.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      const fm = clippable(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      selGroup.add(new THREE.Mesh(fg, fm));
    }
    if (e.chain !== undefined && features?.chains[e.chain]) {
      const ch = features.chains[e.chain], s = features.segments;
      const pts = [s[ch.start * 6], s[ch.start * 6 + 1], s[ch.start * 6 + 2]];
      for (let k = 0; k < ch.count; k++) { const o = (ch.start + k) * 6 + 3; pts.push(s[o], s[o + 1], s[o + 2]); }
      selGroup.add(fatLine(new LineGeometry().setPositions(pts), color, false, 4.5));
    }
  }
  const anchor = (e) => (e.kind === 'circle' ? e.c : e.kind === 'point' ? e.p : e.tap);
  const sameEntity = (a, b) => (a.face && b.face && a.face.key === b.face.key)
    || (a.chain !== undefined && a.chain === b.chain && a.kind === b.kind)
    || (a.kind === 'point' && b.kind === 'point' && a.p.distanceTo(b.p) < diag * 1e-6);

  function addSelection(snap) {
    if (!snap) return;
    const e = toEntity(snap, { features, analyzer });
    if (sel.length === 1 && sameEntity(sel[0], e)) return;
    if (sel.length === 2) clearSel();
    sel.push(e);
    highlight(e, sel.length - 1);
    renderResult();
  }

  function renderResult() {
    disposeGroup(resultGroup);
    $('mlabel').hidden = true;
    if (!sel.length) {
      result = null;
      measurePanel(`<div class="p-label p-hint">${features ? hintFirst() : 'Připravuji hrany…'}</div>`);
      return;
    }
    result = measure(sel, F);
    for (const l of result.lines) resultGroup.add(lineObj(l.a, l.b, 0xef4444, false));
    if (result.xyz) {
      const { a, b } = result.xyz;
      const px = new THREE.Vector3(b.x, a.y, a.z), py = new THREE.Vector3(b.x, b.y, a.z);
      if (result.xyz.dx > 1e-3) resultGroup.add(lineObj(a, px, 0xdc2626, true));
      if (result.xyz.dy > 1e-3) resultGroup.add(lineObj(px, py, 0x16a34a, true));
      if (result.xyz.dz > 1e-3) resultGroup.add(lineObj(py, b, 0x2563eb, true));
    }
    if (result.label && result.value) $('mlabel').textContent = result.value;
    const chipsHtml = sel.map((e, i) => `<span class="p-chip c${i + 1}">${i + 1} · ${esc(entityLabel(e, F))}</span>`).join('');
    const xyz = result.xyz ? `<div class="p-xyz">
        <span class="x"><i>ΔX</i>${formatMm(result.xyz.dx)}</span>
        <span class="y"><i>ΔY</i>${formatMm(result.xyz.dy)}</span>
        <span class="z"><i>ΔZ</i>${formatMm(result.xyz.dz)}</span></div>` : '';
    const rows = result.rows.length ? `<div class="p-rows">${result.rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>` : '';
    measurePanel(`
      <div class="p-sel">${chipsHtml}<button class="p-close" id="p-clear" aria-label="Zrušit výběr">×</button></div>
      <div class="p-title">${esc(result.title)}</div>
      ${result.value ? `<div class="p-value">${esc(result.value)}</div>` : ''}
      ${xyz}${rows}
      ${sel.length === 1 ? `<div class="p-label p-hint">${coarse ? 'Přidejte' : 'Vyberte'} <b>druhý prvek</b> pro vzdálenost / úhel</div>` : ''}`);
    showHover(hover);
    requestRender();
  }

  const snapEl = $('snap');
  let hiChain = -1;
  function showHover(s) {
    hover = s;
    const chainIdx = s && s.chain !== undefined ? s.chain : -1;
    if (hiLines && chainIdx !== hiChain) {
      hiChain = chainIdx;
      const ch = chainIdx >= 0 ? features.chains[chainIdx] : null;
      hiLines.visible = Boolean(ch);
      if (ch) hiLines.geometry.setDrawRange(ch.start * 2, ch.count * 2);
      requestRender();
    }
    snapEl.className = `snap ${s ? s.type : ''}${sel.length === 2 ? ' quiet' : ''}`;
    snapEl.querySelector('span').textContent = describe(s);
    if (s) place(snapEl, s.p); else snapEl.hidden = true;
    $('reticle').classList.toggle('locked', Boolean(s));
  }
  // zaměřovací kříž: přichycení pod středem obrazovky po každém pohybu kamery
  let lastReticle = 0;
  const updateReticle = () => {
    if (!measuring || !coarse || !features) return;
    const rect = canvas.getBoundingClientRect();
    showHover(pick(rect.left + rect.width / 2, rect.top + rect.height / 2, 'reticle'));
  };

  // klepnutí vs. otáčení
  let down = null;
  canvas.addEventListener('pointerdown', (e) => {
    down = e.isPrimary ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!measuring || !down || !e.isPrimary) return;
    const tap = Math.hypot(e.clientX - down.x, e.clientY - down.y) < 8 && performance.now() - down.t < 600;
    down = null;
    if (!tap) return;
    const s = pick(e.clientX, e.clientY, e.pointerType === 'mouse' ? 'mouse' : 'touch');
    if (!s) { flashPanelHint(); return; }
    addSelection(s);
    if (coarse) cameraMoved = true; // kříž znovu ukáže, co je pod ním
  });
  // myš: náhled přichycení při pohybu
  let moveRaf = 0;
  canvas.addEventListener('pointermove', (e) => {
    if (!measuring || e.pointerType !== 'mouse' || e.buttons) return;
    cancelAnimationFrame(moveRaf);
    moveRaf = requestAnimationFrame(() => showHover(pick(e.clientX, e.clientY, 'mouse')));
  });
  canvas.addEventListener('pointerleave', (e) => measuring && e.pointerType === 'mouse' && showHover(null));

  $('btn-measure').onclick = () => (measuring ? stopMeasuring() : startMeasuring());

  // ------------------------------------------------------------- řez – ovládání
  const secBar = $('v-section');
  const secRange = $('sec-range');
  const ruIn = $('sec-ru'), rvIn = $('sec-rv');
  let secAxis = 'z', secFlip = false;
  const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
  const ROT_AXES = { x: ['y', 'z'], y: ['x', 'z'], z: ['x', 'y'] }; // natáčí se kolem dvou zbylých os
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => new THREE.Vector3(
    k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z));
  const fmtDeg = (v) => `${(+v).toLocaleString('cs-CZ', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}°`;

  // vyplnění řezu (víčko) – stencil: počítá, kde paprsek „vězí“ uvnitř materiálu
  const stencilBase = { depthWrite: false, depthTest: false, colorWrite: false, stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc };
  const backStencil = new THREE.MeshBasicMaterial({ ...stencilBase, side: THREE.BackSide, clippingPlanes: [clip],
    stencilFail: THREE.IncrementWrapStencilOp, stencilZFail: THREE.IncrementWrapStencilOp, stencilZPass: THREE.IncrementWrapStencilOp });
  const frontStencil = new THREE.MeshBasicMaterial({ ...stencilBase, side: THREE.FrontSide, clippingPlanes: [clip],
    stencilFail: THREE.DecrementWrapStencilOp, stencilZFail: THREE.DecrementWrapStencilOp, stencilZPass: THREE.DecrementWrapStencilOp });
  const stencilMeshes = [];
  meshes.forEach((m) => {
    for (const mat of [backStencil, frontStencil]) {
      const sm = new THREE.Mesh(m.geometry, mat);
      sm.renderOrder = 1; sm.visible = false; sm.raycast = () => {};
      m.add(sm); stencilMeshes.push(sm);
    }
  });
  const cap = new THREE.Mesh(new THREE.PlaneGeometry(diag * 4, diag * 4), new THREE.MeshStandardMaterial({
    color: 0xd47a72, metalness: 0.05, roughness: 0.8, side: THREE.DoubleSide,
    stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  }));
  cap.renderOrder = 2; cap.visible = false; cap.raycast = () => {};
  cap.onAfterRender = (r) => r.clearStencil();
  scene.add(cap);

  // obrys řezu (čáry + prvky pro měření)
  const computeSection = createSectionComputer(meshes, analyzer, diag);
  const secLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x5b1a14 }));
  secLines.renderOrder = 3; secLines.visible = false;
  scene.add(secLines);
  let secRaf = 0;
  function scheduleSection() {
    cancelAnimationFrame(secRaf);
    secRaf = requestAnimationFrame(() => {
      if (!clipOn || !baseFeatures) return;
      const sec = computeSection(clip);
      secLines.geometry.dispose();
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(sec.segments, 3));
      secLines.geometry = g;
      features = mergeFeatures(baseFeatures, sec);
      setHiSource(features.segments);
      cameraMoved = true;
      requestRender();
    });
  }
  function mergeFeatures(a, b) {
    const off = a.chains.length, segOff = a.segments.length / 6;
    const segments = new Float32Array(a.segments.length + b.segments.length);
    segments.set(a.segments); segments.set(b.segments, a.segments.length);
    return {
      segments,
      segChain: Int32Array.from([...a.segChain, ...Array.from(b.segChain, (c) => c + off)]),
      chains: [...a.chains, ...b.chains.map((ch) => ({ ...ch, start: ch.start + segOff }))],
      points: [...a.points, ...b.points.map((p) => ({ ...p, chain: p.chain + off }))],
    };
  }

  function sectionNormal() {
    const n = AXES[secAxis].clone();
    const [u, v] = ROT_AXES[secAxis];
    n.applyAxisAngle(AXES[u], THREE.MathUtils.degToRad(+ruIn.value));
    n.applyAxisAngle(AXES[v], THREE.MathUtils.degToRad(+rvIn.value));
    return n.normalize();
  }
  const updateClip = () => {
    const n = sectionNormal();
    const proj = corners.map((c) => c.dot(n));
    const lo = Math.min(...proj), hi = Math.max(...proj);
    const pos = lo + (hi - lo) * (secRange.value / 1000);
    clip.setFromNormalAndCoplanarPoint(secFlip ? n.clone() : n.clone().negate(), n.clone().multiplyScalar(pos));
    // víčko leží v rovině řezu u středu modelu
    clip.projectPoint(center, cap.position);
    cap.lookAt(cap.position.clone().add(clip.normal));
    const rotated = +ruIn.value !== 0 || +rvIn.value !== 0;
    $('sec-val').textContent = rotated
      ? `Posun ${formatMm((pos - center.dot(n)) * 1000)} mm · natočení ${fmtDeg(ruIn.value)} / ${fmtDeg(rvIn.value)}`
      : `${secAxis.toUpperCase()} = ${formatMm(pos * 1000)} mm`;
    $('sec-ru-v').textContent = fmtDeg(ruIn.value);
    $('sec-rv-v').textContent = fmtDeg(rvIn.value);
    const [u, v] = ROT_AXES[secAxis];
    $('sec-ru-l').textContent = `Kolem ${u.toUpperCase()}`;
    $('sec-rv-l').textContent = `Kolem ${v.toUpperCase()}`;
    scheduleSection();
    requestRender();
    cameraMoved = true;
  };
  const setSection = (on) => {
    setClip(on);
    cap.visible = secLines.visible = on;
    stencilMeshes.forEach((m) => (m.visible = on));
    if (on) updateClip();
    else { features = baseFeatures; if (baseFeatures) setHiSource(baseFeatures.segments); cameraMoved = true; }
  };
  $('btn-section').onclick = () => {
    const on = secBar.hidden;
    secBar.hidden = !on;
    $('btn-section').classList.toggle('active', on);
    setSection(on);
  };
  secBar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.ax) { secAxis = b.dataset.ax; secBar.querySelectorAll('[data-ax]').forEach((x) => x.classList.toggle('on', x === b)); }
    if (b.hasAttribute('data-flip')) secFlip = !secFlip;
    if (b.hasAttribute('data-rot')) { $('sec-rot').hidden = !$('sec-rot').hidden; b.classList.toggle('on', !$('sec-rot').hidden); }
    if (b.id === 'sec-rot-reset') { ruIn.value = 0; rvIn.value = 0; }
    updateClip();
  });
  for (const el of [secRange, ruIn, rvIn]) el.addEventListener('input', updateClip);

  // ---------------------------------------------------------------- rozměry
  let va = null; // objem a povrch – spočítá se až při prvním otevření
  $('btn-dims').onclick = () => {
    if (panelMode === 'dims') { setPanel(''); $('btn-dims').classList.remove('active'); return; }
    stopMeasuring();
    $('btn-dims').classList.add('active');
    va = va || volumeAndArea(meshes);
    const cm3 = va.volume * 1e6;
    const mass = (rho) => { const g = cm3 * rho; return g >= 1000 ? `${(g / 1000).toLocaleString('cs-CZ', { maximumFractionDigits: 3 })} kg` : `${g.toLocaleString('cs-CZ', { maximumFractionDigits: 1 })} g`; };
    setPanel(`<div class="p-title">Obalové rozměry (mm)</div>
      <div class="p-xyz big">
        <span class="x"><i>X</i>${formatMm(size.x * 1000)}</span>
        <span class="y"><i>Y</i>${formatMm(size.y * 1000)}</span>
        <span class="z"><i>Z</i>${formatMm(size.z * 1000)}</span>
      </div>
      <div class="p-rows">
        <div><span>Objem</span><b>${cm3.toLocaleString('cs-CZ', { maximumFractionDigits: 2 })} cm³</b></div>
        <div><span>Povrch</span><b>${(va.area * 1e4).toLocaleString('cs-CZ', { maximumFractionDigits: 2 })} cm²</b></div>
        <div><span>Hmotnost – ocel (7,85 g/cm³)</span><b>${mass(7.85)}</b></div>
        <div><span>Hmotnost – hliník (2,70 g/cm³)</span><b>${mass(2.7)}</b></div>
        <div><span>Hmotnost – mosaz (8,50 g/cm³)</span><b>${mass(8.5)}</b></div>
      </div>
      <div class="p-label small">Objem a hmotnost jsou orientační (z 3D sítě).</div>`, 'dims');
  };
  const viewsBar = $('v-views');
  $('btn-reset').onclick = () => {
    viewsBar.hidden = !viewsBar.hidden;
    $('btn-reset').classList.toggle('active', !viewsBar.hidden);
  };
  viewsBar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (!b) return;
    homeView(b.dataset.view, true);
    viewsBar.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  });

  // ------------------------------------------------------------- vykreslování
  const scr = {};
  function place(el, p) {
    toScreen(p, scr);
    el.style.transform = `translate(${scr.x}px, ${scr.y}px)`;
    el.hidden = scr.behind;
  }
  const triadAxes = [
    ['x', new THREE.Vector3(1, 0, 0)], ['y', new THREE.Vector3(0, 1, 0)], ['z', new THREE.Vector3(0, 0, 1)],
  ];
  const updateOverlay = () => {
    if (sel[0]) place($('mp1'), anchor(sel[0]));
    if (sel[1]) place($('mp2'), anchor(sel[1]));
    if (result?.label && result.value) place($('mlabel'), result.label);
    if (hover) place(snapEl, hover.p);
    // osový kříž
    for (const [k, v] of triadAxes) {
      const d = v.clone().transformDirection(camera.matrixWorldInverse);
      const x = d.x * 20, y = -d.y * 20;
      const line = $(`ax-${k}`);
      line.setAttribute('x1', 0); line.setAttribute('y1', 0); line.setAttribute('x2', x); line.setAttribute('y2', y);
      const t = $(`tx-${k}`);
      t.setAttribute('x', x * 1.32); t.setAttribute('y', y * 1.32 + 3.5);
    }
  };
  const tmpMid = new THREE.Vector3();

  renderer.setAnimationLoop(() => {
    if (camAnim) {
      const k = Math.min(1, (performance.now() - camAnim.start) / camAnim.dur);
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      camera.position.lerpVectors(camAnim.p0, camAnim.p1, e);
      controls.target.lerpVectors(camAnim.t0, camAnim.t1, e);
      if (k === 1) camAnim = null;
      dirty = true;
    }
    if (controls.update()) { dirty = true; cameraMoved = true; }
    if (!dirty) {
      // kříž vyhodnotit až po doběhnutí pohybu (šetří baterii)
      if (cameraMoved) { cameraMoved = false; updateReticle(); }
      return;
    }
    dirty = false;
    if (cameraMoved && performance.now() - lastReticle > 120) { lastReticle = performance.now(); cameraMoved = false; updateReticle(); }
    renderer.render(scene, camera);
    updateOverlay();
  });

  if (location.search.includes('debug')) {
    window.__viewer = { get features() { return features; }, pick, toScreen, camera, controls, startMeasuring, addSelection, homeView,
      get sel() { return sel; }, get result() { return result; }, get hover() { return hover; }, meshes, analyzer, clip,
      get arProxy() { return document.querySelector('.ar-proxy'); } };
  }

  // ---------------------------------------------------------------------- AR
  setupAR(modelUrl, part.name, $('btn-ar'), app.querySelector('.viewer'), coarse, (html) => {
    stopMeasuring();
    setPanel(`<button class="p-close" onclick="this.parentElement.hidden=true" aria-label="Zavřít">×</button>${html}`, 'ar');
  });
}

async function setupAR(url, name, button, container, isPhone, info) {
  try {
    await import(MODEL_VIEWER_URL);
  } catch (e) {
    console.warn('AR není k dispozici', e);
    return;
  }
  const mv = document.createElement('model-viewer');
  mv.className = 'ar-proxy';
  mv.setAttribute('ar', '');
  mv.setAttribute('ar-modes', 'webxr scene-viewer quick-look');
  mv.setAttribute('ar-scale', 'fixed');           // měřítko 1:1, nejde zvětšit/zmenšit
  mv.setAttribute('ar-placement', 'floor');
  mv.setAttribute('loading', 'eager');
  mv.setAttribute('shadow-intensity', '0.7');
  mv.setAttribute('environment-image', 'neutral');
  mv.setAttribute('alt', name);
  mv.innerHTML = '<span slot="ar-button" hidden></span>';
  mv.src = url;
  container.appendChild(mv);

  // na telefonu je tlačítko vidět vždy (když AR nejde, vysvětlí proč), na PC jen když AR umí
  mv.addEventListener('load', () => { if (mv.canActivateAR || isPhone) button.hidden = false; });
  mv.addEventListener('ar-status', (e) => {
    const s = e.detail.status;
    mv.classList.toggle('ar-active', s === 'session-started' || s === 'object-placed');
    if (s === 'failed') info('<div class="p-label">AR se nepodařilo spustit. Na Androidu nainstalujte/aktualizujte <b>Google Play Services for AR</b> z Obchodu Play.</div>');
  });
  button.onclick = () => {
    if (mv.canActivateAR) { mv.activateAR(); return; }
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const inApp = /FBAN|FBAV|Instagram|Line\/|; wv\)|GSA\//.test(navigator.userAgent);
    info(`<div class="p-label" style="text-align:left">${
      inApp ? 'Odkaz je otevřený ve vestavěném prohlížeči aplikace. Otevřete ho v <b>Safari</b> (iPhone) nebo <b>Chrome</b> (Android).'
      : ios ? 'AR na iPhonu funguje v <b>Safari</b> (iOS 12+). Otevřete odkaz v Safari.'
      : 'Tento telefon/prohlížeč AR nepodporuje. Na Androidu je potřeba <b>Chrome</b> a <b>Google Play Services for AR</b> (ARCore) – telefon musí být na <a href="https://developers.google.com/ar/devices" target="_blank" rel="noopener">seznamu podporovaných</a>.'
    }</div>`);
  };
}
