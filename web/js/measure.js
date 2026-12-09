// Chytré měření jako v SolidWorksu: vyberete 1–2 prvky a spočítá se to, co dává smysl.
//
// Prvky (entity):
//   point    – vrchol, střed hrany, bod na křivce/ploše
//   circle   – kružnice / oblouk (střed, poloměr, osa)
//   line     – přímá hrana
//   plane    – rovinná plocha
//   cyl      – válcová plocha (díra, čep)
//   surface  – jiná plocha (jen plocha a bod dotyku)
//
// Všechny souřadnice jsou ve světových metrech, výsledky v mm / stupních.
import * as THREE from 'three';

const PARALLEL = Math.cos(THREE.MathUtils.degToRad(0.2)); // |cos| nad touto mezí = rovnoběžné (do 0,2°)
const PERP = Math.sin(THREE.MathUtils.degToRad(0.2));     // |cos| pod touto mezí = kolmé (do 0,2°)
const MM = 1000;

// ------------------------------------------------------------- analýza ploch
export function createFaceAnalyzer() {
  const faceMaps = new Map(); // mesh.uuid → Map(faceId → [indexy trojúhelníků])
  const cache = new Map();

  function vertexIndex(g, t, k) { return g.index ? g.index.getX(t * 3 + k) : t * 3 + k; }

  function analyze(mesh, faceIndex) {
    const g = mesh.geometry;
    const fa = g.attributes._faceid || g.attributes.faceid;
    if (!fa) return analyzeTris(mesh, [faceIndex], 'tri:' + mesh.uuid + ':' + faceIndex, true);
    const fid = fa.getX(vertexIndex(g, faceIndex, 0));
    const key = mesh.uuid + ':' + fid;
    if (cache.has(key)) return cache.get(key);
    let map = faceMaps.get(mesh.uuid);
    if (!map) {
      map = new Map();
      const triCount = (g.index ? g.index.count : g.attributes.position.count) / 3;
      for (let t = 0; t < triCount; t++) {
        const f = fa.getX(vertexIndex(g, t, 0));
        let list = map.get(f);
        if (!list) map.set(f, (list = []));
        list.push(t);
      }
      faceMaps.set(mesh.uuid, map);
    }
    return analyzeTris(mesh, map.get(fid) || [faceIndex], key, false);
  }

  function analyzeTris(mesh, tris, key, single) {
    if (cache.has(key)) return cache.get(key);
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const nrmAttr = g.attributes.normal;
    const m = mesh.matrixWorld;
    const nm = new THREE.Matrix3().getNormalMatrix(m);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), tn = new THREE.Vector3();
    const nSum = new THREE.Vector3(), cSum = new THREE.Vector3();
    const triNormals = [];
    const verts = [];
    const vnormals = [];
    const seen = new Set();
    let area = 0;
    for (const t of tris) {
      const ia = vertexIndex(g, t, 0), ib = vertexIndex(g, t, 1), ic = vertexIndex(g, t, 2);
      a.fromBufferAttribute(pos, ia).applyMatrix4(m);
      b.fromBufferAttribute(pos, ib).applyMatrix4(m);
      c.fromBufferAttribute(pos, ic).applyMatrix4(m);
      e1.subVectors(b, a); e2.subVectors(c, a); tn.crossVectors(e1, e2);
      const ar = tn.length() / 2;
      if (ar < 1e-14) continue;
      area += ar;
      tn.normalize();
      triNormals.push(tn.clone());
      nSum.addScaledVector(tn, ar);
      cSum.addScaledVector(a.clone().add(b).add(c).divideScalar(3), ar);
      for (const i of [ia, ib, ic]) {
        if (seen.has(i)) continue;
        seen.add(i);
        verts.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m));
        if (nrmAttr) vnormals.push(new THREE.Vector3().fromBufferAttribute(nrmAttr, i).applyMatrix3(nm).normalize());
      }
    }
    const res = { key, mesh, tris, area, single };
    const centroid = area > 0 ? cSum.divideScalar(area) : verts[0]?.clone() || new THREE.Vector3();

    // rovina: všechny normály stejné
    const nAvg = nSum.clone().normalize();
    if (triNormals.length && triNormals.every((n) => n.dot(nAvg) > 0.9999)) {
      Object.assign(res, { type: 'plane', n: nAvg, p: centroid });
      cache.set(key, res);
      return res;
    }

    // válec: normály kolmé na osu, body ve stejné vzdálenosti od osy
    const normals = vnormals.length >= 6 ? vnormals : triNormals;
    if (!single && normals.length >= 4) {
      const n0 = normals[0];
      let n1 = normals[1], best = 1;
      for (const n of normals) { const d = Math.abs(n.dot(n0)); if (d < best) { best = d; n1 = n; } }
      const axis = new THREE.Vector3().crossVectors(n0, n1);
      if (axis.lengthSq() > 1e-8) {
        axis.normalize();
        if (normals.every((n) => Math.abs(n.dot(axis)) < 0.02)) {
          const fit = fitCircleAround(verts, axis);
          if (fit && fit.maxDev <= Math.max(fit.r * 0.002, 2e-6)) {
            Object.assign(res, { type: 'cyl', dir: axis, axisP: fit.center, r: fit.r, len: fit.len, p: centroid });
            cache.set(key, res);
            return res;
          }
        }
      }
    }
    Object.assign(res, { type: 'surface', p: centroid });
    cache.set(key, res);
    return res;
  }

  return { analyze };
}

// kružnice v rovině kolmé na osu (Kåsa) + rozsah podél osy
function fitCircleAround(pts, axis) {
  const o = pts[0];
  const u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(u.dot(axis)) > 0.9) u.set(0, 1, 0);
  u.sub(axis.clone().multiplyScalar(u.dot(axis))).normalize();
  const w = new THREE.Vector3().crossVectors(axis, u);
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sxz = 0, syz = 0, sz = 0, tMin = Infinity, tMax = -Infinity;
  const d = new THREE.Vector3();
  const xy = pts.map((p) => {
    d.subVectors(p, o);
    const t = d.dot(axis); tMin = Math.min(tMin, t); tMax = Math.max(tMax, t);
    const x = d.dot(u), y = d.dot(w), z = x * x + y * y;
    sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sxz += x * z; syz += y * z; sz += z;
    return [x, y];
  });
  const n = pts.length;
  const M = new THREE.Matrix3().set(sxx, sxy, sx, sxy, syy, sy, sx, sy, n);
  if (Math.abs(M.determinant()) < 1e-40) return null;
  const s = new THREE.Vector3(-sxz, -syz, -sz).applyMatrix3(M.invert());
  const cx = -s.x / 2, cy = -s.y / 2, r2 = cx * cx + cy * cy - s.z;
  if (!(r2 > 0)) return null;
  const r = Math.sqrt(r2);
  let maxDev = 0;
  for (const [x, y] of xy) maxDev = Math.max(maxDev, Math.abs(Math.hypot(x - cx, y - cy) - r));
  const center = o.clone().addScaledVector(u, cx).addScaledVector(w, cy).addScaledVector(axis, (tMin + tMax) / 2);
  return { center, r, maxDev, len: tMax - tMin };
}

// ---------------------------------------------------------- přichycení → prvek
/**
 * @param snap  výsledek pick(): {type, p, chain?, mesh?, faceIndex?}
 * @param ctx   {features, analyzer}
 */
export function toEntity(snap, { features, analyzer }) {
  const tap = snap.p.clone();
  const ch = snap.chain !== undefined ? features?.chains[snap.chain] : null;
  switch (snap.type) {
    case 'vertex': return { kind: 'point', p: tap, tap, what: 'Vrchol' };
    case 'mid': return { kind: 'point', p: tap, tap, what: 'Střed hrany' };
    case 'center':
      if (ch && ch.center) return circleEntity(ch, ch.center.clone());
      return { kind: 'point', p: tap, tap, what: 'Střed' };
    case 'edge':
      if (ch?.type === 'line') {
        const s = features.segments, i0 = ch.start * 6, i1 = (ch.start + ch.count - 1) * 6;
        const a = new THREE.Vector3(s[i0], s[i0 + 1], s[i0 + 2]);
        const b = new THREE.Vector3(s[i1 + 3], s[i1 + 4], s[i1 + 5]);
        return { kind: 'line', a, b, dir: b.clone().sub(a).normalize(), len: a.distanceTo(b), tap, chain: snap.chain };
      }
      if (ch && ch.center) return { ...circleEntity(ch, tap), chain: snap.chain };
      return { kind: 'point', p: tap, tap, what: 'Bod na hraně', len: ch?.length, chain: snap.chain };
    case 'face': {
      if (snap.cap) { // vyplněná plocha řezu = rovina řezu
        const n = snap.plane.normal.clone().normalize();
        return { kind: 'plane', n, p: tap.clone(), area: null, tap, what: 'Plocha řezu' };
      }
      if (!snap.mesh || !analyzer) return { kind: 'point', p: tap, tap, what: 'Bod na ploše' };
      const f = analyzer.analyze(snap.mesh, snap.faceIndex);
      if (f.type === 'plane') return { kind: 'plane', n: f.n.clone(), p: f.p.clone(), area: f.single ? null : f.area, tap, face: f };
      if (f.type === 'cyl') return { kind: 'cyl', dir: f.dir.clone(), axisP: f.axisP.clone(), r: f.r, len: f.len, area: f.area, tap, face: f };
      return { kind: 'surface', p: tap, area: f.area, tap, face: f };
    }
    default: return { kind: 'point', p: tap, tap, what: 'Bod' };
  }
}

function circleEntity(ch, tap) {
  return { kind: 'circle', c: ch.center.clone(), r: ch.r, n: ch.normal.clone().normalize(), arc: ch.type === 'arc', arcLen: ch.length, tap };
}

// ------------------------------------------------------------------- popisky
export function entityLabel(e, f) {
  switch (e.kind) {
    case 'point': return e.what || 'Bod';
    case 'circle': return e.arc ? `Oblouk R ${f.mm(e.r * MM)}` : `Kružnice Ø ${f.mm(e.r * 2 * MM)}`;
    case 'line': return `Hrana ${f.mm(e.len * MM)}`;
    case 'plane': return e.what || 'Rovina';
    case 'cyl': return `Válec Ø ${f.mm(e.r * 2 * MM)}`;
    default: return 'Plocha';
  }
}

// ---------------------------------------------------------------- výpočet
const pointOf = (e) => (e.kind === 'circle' ? e.c : e.kind === 'point' || e.kind === 'surface' ? e.p : null);
const RANK = { point: 0, circle: 0, surface: 0, line: 1, plane: 2, cyl: 3 };
const group = (e) => (RANK[e.kind] === 0 ? 'P' : e.kind === 'line' ? 'L' : e.kind === 'plane' ? 'F' : 'C');

function footOnLine(p, a, dir) {
  const t = p.clone().sub(a).dot(dir);
  return a.clone().addScaledVector(dir, t);
}
function footOnPlane(p, p0, n) {
  return p.clone().addScaledVector(n, -p.clone().sub(p0).dot(n));
}
function angleDeg(cos) { return THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(cos, -1, 1))); }
const axisName = (v) => {
  const a = [Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)];
  const i = a.indexOf(Math.max(...a));
  return a[i] > PARALLEL ? 'XYZ'[i] : null;
};

/**
 * @param sel  1–2 prvky
 * @param f    formátovače {mm(v), deg(v), area(v)}
 * @returns {{title, value, rows: [label, value][], xyz: {dx,dy,dz}|null, lines: {a,b,color?,dashed?}[], label: Vector3|null}}
 */
export function measure(sel, f) {
  if (sel.length === 1) return single(sel[0], f);
  let [A, B] = sel;
  if (RANK[A.kind] > RANK[B.kind]) [A, B] = [B, A];
  const key = group(A) + group(B);
  const R = { title: '', value: '', rows: [], xyz: null, lines: [], label: null };
  const dist = (v) => `${f.mm(v * MM)} mm`;

  if (key === 'PP') {
    const a = pointOf(A), b = pointOf(B);
    const d = b.clone().sub(a);
    R.title = A.kind === 'circle' && B.kind === 'circle' ? 'Vzdálenost středů' : 'Vzdálenost';
    R.value = dist(d.length());
    R.xyz = { dx: Math.abs(d.x) * MM, dy: Math.abs(d.y) * MM, dz: Math.abs(d.z) * MM, a, b };
    R.lines.push({ a, b });
    R.label = a.clone().lerp(b, 0.5);
    if (A.kind === 'circle' && B.kind === 'circle' && Math.abs(A.n.dot(B.n)) > PARALLEL) {
      const axial = Math.abs(d.dot(A.n));
      const radial = d.clone().addScaledVector(A.n, -d.dot(A.n)).length();
      if (radial < 1e-5) { R.title = 'Osová vzdálenost (hloubka)'; R.value = dist(axial); R.xyz = null; }
      else { R.rows.push(['Rozteč os', dist(radial)], ['Osová vzdálenost', dist(axial)]); }
    }
    if (A.kind === 'circle') R.rows.push([A.arc ? 'R 1' : 'Ø 1', f.mm((A.arc ? A.r : A.r * 2) * MM)]);
    if (B.kind === 'circle') R.rows.push([B.arc ? 'R 2' : 'Ø 2', f.mm((B.arc ? B.r : B.r * 2) * MM)]);
    return R;
  }
  if (key === 'PL') {
    const p = pointOf(A), foot = footOnLine(p, B.a, B.dir);
    R.title = 'Kolmá vzdálenost k hraně'; R.value = dist(p.distanceTo(foot));
    R.lines.push({ a: p, b: foot }); R.label = p.clone().lerp(foot, 0.5);
    return R;
  }
  if (key === 'PF') {
    const p = pointOf(A), foot = footOnPlane(p, B.p, B.n);
    R.title = 'Kolmá vzdálenost k rovině'; R.value = dist(p.distanceTo(foot));
    R.lines.push({ a: p, b: foot }); R.label = p.clone().lerp(foot, 0.5);
    if (A.kind === 'circle') R.rows.push([A.arc ? 'R' : 'Ø', f.mm((A.arc ? A.r : A.r * 2) * MM)]);
    return R;
  }
  if (key === 'PC') {
    const p = pointOf(A), foot = footOnLine(p, B.axisP, B.dir), d = p.distanceTo(foot);
    R.title = 'Vzdálenost od osy válce'; R.value = dist(d);
    R.rows.push(['Od povrchu válce', dist(Math.abs(d - B.r))], ['Ø válce', f.mm(B.r * 2 * MM)]);
    R.lines.push({ a: p, b: foot }); R.label = p.clone().lerp(foot, 0.5);
    return R;
  }
  if (key === 'LL') {
    const c = Math.abs(A.dir.dot(B.dir));
    if (c > PARALLEL) {
      const foot = footOnLine(B.tap, A.a, A.dir);
      R.title = 'Vzdálenost rovnoběžných hran'; R.value = dist(B.tap.distanceTo(foot));
      R.lines.push({ a: B.tap, b: foot }); R.label = B.tap.clone().lerp(foot, 0.5);
    } else {
      const ang = angleDeg(c);
      R.title = 'Úhel hran'; R.value = f.deg(ang);
      if (Math.abs(ang - 90) > 0.01) R.rows.push(['Doplňkový úhel', f.deg(180 - ang)]);
    }
    R.rows.push(['Hrana 1', dist(A.len)], ['Hrana 2', dist(B.len)]);
    return R;
  }
  if (key === 'LF') {
    const s = Math.abs(A.dir.dot(B.n));
    if (s < PERP) {
      const foot = footOnPlane(A.tap, B.p, B.n);
      R.title = 'Vzdálenost hrany od roviny'; R.value = dist(A.tap.distanceTo(foot));
      R.lines.push({ a: A.tap, b: foot }); R.label = A.tap.clone().lerp(foot, 0.5);
    } else {
      R.title = 'Úhel hrany a roviny'; R.value = f.deg(THREE.MathUtils.radToDeg(Math.asin(Math.min(1, s))));
    }
    return R;
  }
  if (key === 'LC') {
    const c = Math.abs(A.dir.dot(B.dir));
    if (c > PARALLEL) {
      const foot = footOnLine(A.tap, B.axisP, B.dir), d = A.tap.distanceTo(foot);
      R.title = 'Vzdálenost hrany od osy'; R.value = dist(d);
      R.rows.push(['Ø válce', f.mm(B.r * 2 * MM)]);
      R.lines.push({ a: A.tap, b: foot }); R.label = A.tap.clone().lerp(foot, 0.5);
    } else {
      R.title = 'Úhel hrany a osy'; R.value = f.deg(angleDeg(c));
    }
    return R;
  }
  if (key === 'FF') {
    const c = Math.abs(A.n.dot(B.n));
    if (c > PARALLEL) {
      const foot = footOnPlane(A.tap, B.p, B.n);
      R.title = 'Vzdálenost rovin (tloušťka)'; R.value = dist(A.tap.distanceTo(foot));
      R.lines.push({ a: A.tap, b: foot }); R.label = A.tap.clone().lerp(foot, 0.5);
    } else {
      const ang = angleDeg(c);
      R.title = 'Úhel rovin'; R.value = f.deg(ang);
      if (Math.abs(ang - 90) > 0.01) R.rows.push(['Doplňkový úhel', f.deg(180 - ang)]);
    }
    return R;
  }
  if (key === 'FC') {
    const s = Math.abs(B.dir.dot(A.n));
    if (s < PERP) {
      const onAxis = footOnLine(B.tap, B.axisP, B.dir);
      const foot = footOnPlane(onAxis, A.p, A.n), d = onAxis.distanceTo(foot);
      R.title = 'Vzdálenost osy od roviny'; R.value = dist(d);
      R.rows.push(['Povrch – nejblíž', dist(Math.max(0, d - B.r))], ['Povrch – nejdál', dist(d + B.r)], ['Ø válce', f.mm(B.r * 2 * MM)]);
      R.lines.push({ a: onAxis, b: foot }); R.label = onAxis.clone().lerp(foot, 0.5);
    } else if (s > PARALLEL) {
      R.title = 'Osa kolmá k rovině'; R.value = f.deg(90);
      R.rows.push(['Ø válce', f.mm(B.r * 2 * MM)], ['Délka válce', dist(B.len)]);
    } else {
      R.title = 'Úhel osy a roviny'; R.value = f.deg(THREE.MathUtils.radToDeg(Math.asin(Math.min(1, s))));
    }
    return R;
  }
  // CC
  const c = Math.abs(A.dir.dot(B.dir));
  if (c > PARALLEL) {
    const foot = footOnLine(B.axisP, A.axisP, A.dir), d = B.axisP.distanceTo(foot);
    if (d < 1e-5) {
      R.title = 'Souosé válce'; R.value = `Ø ${f.mm(A.r * 2 * MM)} / Ø ${f.mm(B.r * 2 * MM)}`;
      R.rows.push(['Rozdíl poloměrů (stěna)', dist(Math.abs(A.r - B.r))]);
    } else {
      R.title = 'Rozteč os'; R.value = dist(d);
      R.rows.push(['Ø 1', f.mm(A.r * 2 * MM)], ['Ø 2', f.mm(B.r * 2 * MM)], ['Mezera mezi povrchy', dist(Math.max(0, d - A.r - B.r))]);
      R.lines.push({ a: B.axisP, b: foot }); R.label = B.axisP.clone().lerp(foot, 0.5);
    }
  } else {
    R.title = 'Úhel os'; R.value = f.deg(angleDeg(c));
  }
  return R;
}

function single(e, f) {
  const R = { title: '', value: '', rows: [], xyz: null, lines: [], label: null };
  const xyzRows = (p) => [['X', f.mm(p.x * MM)], ['Y', f.mm(p.y * MM)], ['Z', f.mm(p.z * MM)]];
  switch (e.kind) {
    case 'point':
      R.title = `${e.what || 'Bod'} – souřadnice`; R.value = '';
      R.rows = xyzRows(e.p);
      if (e.len) R.rows.push(['Délka hrany', `${f.mm(e.len * MM)} mm`]);
      break;
    case 'circle':
      if (e.arc) { R.title = 'Poloměr oblouku'; R.value = `R ${f.mm(e.r * MM)}`; R.rows.push(['Průměr', `Ø ${f.mm(e.r * 2 * MM)}`], ['Délka oblouku', `${f.mm(e.arcLen * MM)} mm`]); }
      else { R.title = 'Průměr'; R.value = `Ø ${f.mm(e.r * 2 * MM)}`; R.rows.push(['Poloměr', `R ${f.mm(e.r * MM)}`], ['Obvod', `${f.mm(2 * Math.PI * e.r * MM)} mm`]); }
      { const ax = axisName(e.n); if (ax) R.rows.push(['Osa', `rovnoběžná s ${ax}`]); }
      break;
    case 'line': {
      const d = e.b.clone().sub(e.a);
      R.title = 'Délka hrany'; R.value = `${f.mm(e.len * MM)} mm`;
      R.xyz = { dx: Math.abs(d.x) * MM, dy: Math.abs(d.y) * MM, dz: Math.abs(d.z) * MM, a: e.a, b: e.b };
      break;
    }
    case 'plane': {
      R.title = e.what || 'Rovinná plocha'; R.value = e.area ? f.area(e.area) : '';
      const ax = axisName(e.n);
      R.rows.push(['Normála', ax ? `kolmá k ose ${ax}` : `${f.num(e.n.x)} / ${f.num(e.n.y)} / ${f.num(e.n.z)}`]);
      break;
    }
    case 'cyl': {
      R.title = 'Válcová plocha'; R.value = `Ø ${f.mm(e.r * 2 * MM)}`;
      R.rows.push(['Poloměr', `R ${f.mm(e.r * MM)}`], ['Délka (podél osy)', `${f.mm(e.len * MM)} mm`], ['Plocha', f.area(e.area)]);
      const ax = axisName(e.dir); if (ax) R.rows.push(['Osa', `rovnoběžná s ${ax}`]);
      break;
    }
    default:
      R.title = 'Plocha'; R.value = e.area ? f.area(e.area) : '';
  }
  return R;
}

// --------------------------------------------------------- objem a povrch
export function volumeAndArea(meshes) {
  let vol = 0, area = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), t = new THREE.Vector3();
  for (const mesh of meshes) {
    const g = mesh.geometry, pos = g.attributes.position, idx = g.index;
    const n = (idx ? idx.count : pos.count) / 3;
    for (let i = 0; i < n; i++) {
      const ia = idx ? idx.getX(i * 3) : i * 3, ib = idx ? idx.getX(i * 3 + 1) : i * 3 + 1, ic = idx ? idx.getX(i * 3 + 2) : i * 3 + 2;
      a.fromBufferAttribute(pos, ia).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, ib).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, ic).applyMatrix4(mesh.matrixWorld);
      vol += a.dot(t.crossVectors(b, c)) / 6;
      area += t.crossVectors(b.clone().sub(a), c.clone().sub(a)).length() / 2;
    }
  }
  return { volume: Math.abs(vol), area };
}
