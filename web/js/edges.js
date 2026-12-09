// Detekce hran, vrcholů a kružnic z trojúhelníkové sítě (pro přichytávání při měření).
//
// • Modely převedené ze STEP nesou číslo B-rep plochy (atribut _faceid) → hrana je
//   všude, kde se potkávají dvě různé plochy = stejné hrany jako v SolidWorksu (i tečné).
// • U ostatních GLB se hrana pozná podle úhlu mezi trojúhelníky (> 25°).
// • Hrany se spojí do řetězců; řetězec se klasifikuje jako úsečka, kružnice/oblouk, nebo křivka.
import * as THREE from 'three';

const CREASE_DEG = 25;      // bez čísel ploch: ostřejší úhel = hrana
const SPLIT_DEG = 60;       // ostrý zlom v řetězci = roh (konec hrany)

/**
 * @param {THREE.Object3D} root
 * @returns {{
 *   segments: Float32Array,           // 6 čísel na úsečku (světové souřadnice, metry)
 *   chains: {type:'line'|'circle'|'arc'|'curve', start:number, count:number, r?:number, center?:THREE.Vector3, length:number}[],
 *   segChain: Int32Array,             // index řetězce pro každou úsečku
 *   points: {p:THREE.Vector3, type:'vertex'|'mid'|'center', chain:number}[]
 * }}
 */
export function extractFeatures(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const diag = box.getSize(new THREE.Vector3()).length() || 1;
  const eps = diag * 1e-6;

  const chainsPts = []; // [{pts: Vector3[], closed}]
  root.traverse((o) => {
    if (o.isMesh && o.geometry?.attributes?.position) chainsPts.push(...meshChains(o, eps));
  });

  // rozdělit řetězce v ostrých zlomech
  const pieces = [];
  for (const c of chainsPts) pieces.push(...splitAtCorners(c));

  const chains = [];
  const segs = [];
  const segChain = [];
  const points = [];
  const tol = diag * 2e-5;

  const seen = new Set();
  const cell = tol * 4;
  const addPoint = (p, type, chain) => {
    const key = `${type}:${Math.round(p.x / cell)},${Math.round(p.y / cell)},${Math.round(p.z / cell)}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push({ p: p.clone(), type, chain });
  };

  for (const piece of pieces) {
    const { pts, closed } = piece;
    if (pts.length < 2) continue;
    const ci = chains.length;
    const info = classify(pts, closed, tol);
    info.start = segs.length / 6;
    const n = closed ? pts.length : pts.length - 1;
    let length = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      segs.push(a.x, a.y, a.z, b.x, b.y, b.z);
      segChain.push(ci);
      length += a.distanceTo(b);
    }
    info.count = n;
    info.length = length;
    info._pts = pts;
    chains.push(info);

    if (!closed) {
      addPoint(pts[0], 'vertex', ci);
      addPoint(pts[pts.length - 1], 'vertex', ci);
    }
    if (info.type === 'line') addPoint(pts[0].clone().lerp(pts[pts.length - 1], 0.5), 'mid', ci);
    if (info.type === 'circle' || info.type === 'arc') addPoint(info.center, 'center', ci);
  }

  mergeArcsIntoCircles(chains, tol);
  chains.forEach((ch) => delete ch._pts);
  return { segments: new Float32Array(segs), segChain: new Int32Array(segChain), chains, points };
}

// STEP ze SolidWorksu dělí díry na dva půloblouky → pokud oblouky se stejným středem
// a poloměrem dají dohromady 360°, jde o kružnici (zobrazí se Ø místo R).
function mergeArcsIntoCircles(chains, tol) {
  const groups = new Map();
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
  chains.forEach((ch) => {
    if (ch.type !== 'arc') return;
    const pts = ch._pts;
    let span = 0;
    for (let k = 0; k < pts.length - 1; k++) {
      v1.subVectors(pts[k], ch.center).normalize();
      v2.subVectors(pts[k + 1], ch.center).normalize();
      span += Math.acos(THREE.MathUtils.clamp(v1.dot(v2), -1, 1));
    }
    const cell = Math.max(tol * 10, ch.r * 0.01);
    const key = [ch.center.x, ch.center.y, ch.center.z, ch.r].map((x) => Math.round(x / cell)).join(',');
    if (!groups.has(key)) groups.set(key, { span: 0, members: [] });
    const g = groups.get(key);
    g.span += span;
    g.members.push(ch);
  });
  for (const g of groups.values()) {
    if (g.span >= Math.PI * 2 * 0.98) g.members.forEach((ch) => (ch.type = 'circle'));
  }
}

// ------------------------------------------------------------------ síť → řetězce hran
function meshChains(mesh, eps) {
  const g = mesh.geometry;
  const pos = g.attributes.position;
  const fid = g.attributes._faceid || g.attributes.faceid || null;
  const idx = g.index ? g.index.array : null;
  const triCount = idx ? idx.length / 3 : pos.count / 3;
  if (!triCount) return [];

  // 1) svět. souřadnice + svaření shodných vrcholů
  const v = new THREE.Vector3();
  const q = 1 / eps;
  const weld = new Int32Array(pos.count);
  const keyMap = new Map();
  const wp = [];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    const key = `${Math.round(v.x * q)},${Math.round(v.y * q)},${Math.round(v.z * q)}`;
    let id = keyMap.get(key);
    if (id === undefined) { id = wp.length / 3; keyMap.set(key, id); wp.push(v.x, v.y, v.z); }
    weld[i] = id;
  }
  const W = wp.length / 3;

  // 2) normály trojúhelníků
  const tn = new Float32Array(triCount * 3);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const vi = (t, k) => (idx ? idx[t * 3 + k] : t * 3 + k);
  for (let t = 0; t < triCount; t++) {
    const i0 = weld[vi(t, 0)], i1 = weld[vi(t, 1)], i2 = weld[vi(t, 2)];
    a.fromArray(wp, i0 * 3); b.fromArray(wp, i1 * 3); c.fromArray(wp, i2 * 3);
    b.sub(a); c.sub(a); b.cross(c);
    const len = b.length() || 1;
    tn[t * 3] = b.x / len; tn[t * 3 + 1] = b.y / len; tn[t * 3 + 2] = b.z / len;
  }

  // 3) hrany sítě → hrany modelu
  const cosCrease = Math.cos(THREE.MathUtils.degToRad(CREASE_DEG));
  const open = new Map(); // klíč hrany → trojúhelník
  const feat = [];        // dvojice svařených vrcholů
  const faceOf = (t) => fid.getX(vi(t, 0));
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const p = weld[vi(t, k)], r = weld[vi(t, (k + 1) % 3)];
      if (p === r) continue;
      const key = p < r ? p * W + r : r * W + p;
      const other = open.get(key);
      if (other === undefined) { open.set(key, t); continue; }
      open.delete(key);
      let isFeature;
      if (fid) isFeature = faceOf(t) !== faceOf(other);
      else {
        const dot = tn[t * 3] * tn[other * 3] + tn[t * 3 + 1] * tn[other * 3 + 1] + tn[t * 3 + 2] * tn[other * 3 + 2];
        isFeature = dot < cosCrease;
      }
      if (isFeature) feat.push(p, r);
    }
  }
  // okrajové hrany (jen jeden trojúhelník) – otevřené plochy
  for (const key of open.keys()) feat.push(Math.floor(key / W), key % W);
  if (!feat.length) return [];

  // 4) spojit do řetězců
  const adj = new Map();
  const E = feat.length / 2;
  for (let e = 0; e < E; e++) {
    const p = feat[e * 2], r = feat[e * 2 + 1];
    if (!adj.has(p)) adj.set(p, []);
    if (!adj.has(r)) adj.set(r, []);
    adj.get(p).push(e); adj.get(r).push(e);
  }
  const used = new Uint8Array(E);
  const toVec = (id) => new THREE.Vector3(wp[id * 3], wp[id * 3 + 1], wp[id * 3 + 2]);
  const chains = [];

  const walk = (start, firstEdge) => {
    const ids = [start];
    let cur = start, e = firstEdge;
    while (e !== undefined && !used[e]) {
      used[e] = 1;
      const nxt = feat[e * 2] === cur ? feat[e * 2 + 1] : feat[e * 2];
      ids.push(nxt);
      cur = nxt;
      const list = adj.get(cur);
      if (list.length !== 2) break; // roh / konec
      e = list[0] === e ? list[1] : list[0];
    }
    return ids;
  };

  for (const [id, list] of adj) {
    if (list.length === 2) continue;
    for (const e of list) if (!used[e]) chains.push({ pts: walk(id, e).map(toVec), closed: false });
  }
  for (let e = 0; e < E; e++) {
    if (used[e]) continue;
    const ids = walk(feat[e * 2], e);
    const closed = ids.length > 2 && ids[0] === ids[ids.length - 1];
    if (closed) ids.pop();
    chains.push({ pts: ids.map(toVec), closed });
  }
  return chains;
}

// --------------------------------------------------------- rozdělení v ostrých zlomech
function splitAtCorners({ pts, closed }) {
  const n = pts.length;
  if (n < 3) return [{ pts, closed: false }];
  const cosSplit = Math.cos(THREE.MathUtils.degToRad(SPLIT_DEG));
  const d1 = new THREE.Vector3(), d2 = new THREE.Vector3();
  const isCorner = (i) => {
    const prev = pts[(i - 1 + n) % n], cur = pts[i], next = pts[(i + 1) % n];
    d1.subVectors(cur, prev).normalize();
    d2.subVectors(next, cur).normalize();
    return d1.dot(d2) < cosSplit;
  };
  const corners = [];
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) if (isCorner(i)) corners.push(i);
  if (!corners.length) return [{ pts, closed }];

  const out = [];
  if (closed) {
    for (let k = 0; k < corners.length; k++) {
      const s = corners[k], e = corners[(k + 1) % corners.length];
      const piece = [];
      for (let i = s; ; i = (i + 1) % n) { piece.push(pts[i]); if (i === e && piece.length > 1) break; }
      out.push({ pts: piece, closed: false });
    }
  } else {
    let s = 0;
    for (const c of [...corners, n - 1]) { out.push({ pts: pts.slice(s, c + 1), closed: false }); s = c; }
  }
  return out;
}

// ---------------------------------------------------------- úsečka / kružnice / křivka
function classify(pts, closed, tol) {
  const first = pts[0], last = pts[pts.length - 1];

  // úsečka
  if (!closed) {
    const line = new THREE.Line3(first, last);
    const tmp = new THREE.Vector3();
    const lineTol = Math.max(tol, first.distanceTo(last) * 1e-3);
    if (pts.every((p) => line.closestPointToPoint(p, true, tmp).distanceTo(p) <= lineTol)) return { type: 'line' };
  }

  // kružnice / oblouk (potřeba aspoň 4 body)
  if (pts.length >= 4) {
    const fit = fitCircle(pts);
    if (fit) {
      const { center, r, normal, maxDev, planeDev } = fit;
      // body sítě leží přímo na skutečné křivce → kružnice sedí téměř přesně (odliší i hyperboly na sraženích)
      if (maxDev <= Math.max(r * 0.0002, 2e-6) && planeDev <= Math.max(r * 0.0002, 2e-6)) {
        if (closed) return { type: 'circle', center, r, normal };
        // úhlový rozsah oblouku
        const u = first.clone().sub(center).normalize();
        const w = last.clone().sub(center).normalize();
        const span = Math.acos(THREE.MathUtils.clamp(u.dot(w), -1, 1));
        if (span > THREE.MathUtils.degToRad(15) || pts.length > 6) return { type: 'arc', center, r, normal };
      }
    }
  }
  return { type: 'curve' };
}

function fitCircle(pts) {
  const n = pts.length;
  const c = new THREE.Vector3();
  pts.forEach((p) => c.add(p));
  c.divideScalar(n);

  // normála roviny (Newell)
  const normal = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    normal.x += (p.y - q.y) * (p.z + q.z);
    normal.y += (p.z - q.z) * (p.x + q.x);
    normal.z += (p.x - q.x) * (p.y + q.y);
  }
  if (normal.lengthSq() < 1e-30) return null;
  normal.normalize();

  const u = new THREE.Vector3().subVectors(pts[0], c);
  u.sub(normal.clone().multiplyScalar(u.dot(normal)));
  if (u.lengthSq() < 1e-30) return null;
  u.normalize();
  const w = new THREE.Vector3().crossVectors(normal, u);

  // Kåsa: x² + y² + D x + E y + F = 0 (nejmenší čtverce)
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sxz = 0, syz = 0, sz = 0, planeDev = 0;
  const xy = pts.map((p) => {
    const d = new THREE.Vector3().subVectors(p, c);
    planeDev = Math.max(planeDev, Math.abs(d.dot(normal)));
    const x = d.dot(u), y = d.dot(w), z = x * x + y * y;
    sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sxz += x * z; syz += y * z; sz += z;
    return [x, y];
  });
  const m = new THREE.Matrix3().set(sxx, sxy, sx, sxy, syy, sy, sx, sy, n);
  if (Math.abs(m.determinant()) < 1e-40) return null;
  const sol = new THREE.Vector3(-sxz, -syz, -sz).applyMatrix3(m.invert());
  const cx = -sol.x / 2, cy = -sol.y / 2;
  const r2 = cx * cx + cy * cy - sol.z;
  if (!(r2 > 0)) return null;
  const r = Math.sqrt(r2);
  let maxDev = 0;
  for (const [x, y] of xy) maxDev = Math.max(maxDev, Math.abs(Math.hypot(x - cx, y - cy) - r));
  const center = c.clone().addScaledVector(u, cx).addScaledVector(w, cy);
  return { center, r, normal, maxDev, planeDev };
}
