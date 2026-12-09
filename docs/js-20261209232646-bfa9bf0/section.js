// Obrys řezu: průnik sítě modelu s rovinou řezu → hrany a kružnice pro přichytávání při měření.
//
// Obrys se počítá po plochách modelu (B-rep plochy z atributu _faceid):
//  • rovinná plocha  → přímá hrana (body průniku leží přesně na přímce)
//  • válcová plocha kolmá k řezu → PŘESNÁ kružnice: střed = průsečík osy s rovinou, r z válce
//    (samotný obrys sítě leží částečně uvnitř kružnice, proto se z něj průměr nepočítá)
//  • ostatní plochy  → obecná křivka
// Výstup má stejný tvar jako extractFeatures() v edges.js.
import * as THREE from 'three';

const ALIGN = Math.cos(THREE.MathUtils.degToRad(1)); // válec bereme jako kolmý k řezu do 1°

export function createSectionComputer(meshes, analyzer, diag) {
  // světové souřadnice vrcholů (spočítají se jen jednou)
  const worldPos = new Map();
  for (const mesh of meshes) {
    const pos = mesh.geometry.attributes.position;
    const arr = new Float32Array(pos.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld); arr.set([v.x, v.y, v.z], i * 3); }
    worldPos.set(mesh, arr);
  }
  const eps = diag * 1e-7;

  return function compute(plane) {
    const n = plane.normal, c = plane.constant;
    const groups = new Map(); // klíč plochy → {mesh, faceIndex, segs: []}

    for (const mesh of meshes) {
      const P = worldPos.get(mesh);
      const g = mesh.geometry;
      const idx = g.index ? g.index.array : null;
      const fa = g.attributes._faceid || g.attributes.faceid;
      const triCount = (idx ? idx.length : P.length / 3) / 3;
      const d = [0, 0, 0], vi = [0, 0, 0];
      for (let t = 0; t < triCount; t++) {
        let pos = 0, neg = 0;
        for (let k = 0; k < 3; k++) {
          const i = idx ? idx[t * 3 + k] : t * 3 + k;
          vi[k] = i;
          const dist = n.x * P[i * 3] + n.y * P[i * 3 + 1] + n.z * P[i * 3 + 2] + c;
          d[k] = Math.abs(dist) < eps ? eps : dist; // vrchol přesně v rovině posuneme, ať nevznikají duplicity
          if (d[k] > 0) pos++; else neg++;
        }
        if (!pos || !neg) continue;
        const pts = [];
        for (let k = 0; k < 3; k++) {
          const k2 = (k + 1) % 3;
          if ((d[k] > 0) === (d[k2] > 0)) continue;
          const s = d[k] / (d[k] - d[k2]);
          const a = vi[k] * 3, b = vi[k2] * 3;
          pts.push(new THREE.Vector3(P[a] + (P[b] - P[a]) * s, P[a + 1] + (P[b + 1] - P[a + 1]) * s, P[a + 2] + (P[b + 2] - P[a + 2]) * s));
        }
        if (pts.length !== 2) continue;
        const key = fa ? `${mesh.uuid}:${fa.getX(vi[0])}` : mesh.uuid;
        let grp = groups.get(key);
        if (!grp) groups.set(key, (grp = { mesh, faceIndex: t, hasFaces: Boolean(fa), segs: [] }));
        grp.segs.push(pts[0], pts[1]);
      }
    }

    const segs = [], segChain = [], chains = [], points = [];
    const seen = new Set();
    const cell = diag * 1e-5;
    const addPoint = (p, type, chain) => {
      const k = `${type}:${Math.round(p.x / cell)},${Math.round(p.y / cell)},${Math.round(p.z / cell)}`;
      if (seen.has(k)) return;
      seen.add(k);
      points.push({ p: p.clone(), type, chain });
    };

    for (const grp of groups.values()) {
      const face = grp.hasFaces ? analyzer.analyze(grp.mesh, grp.faceIndex) : null;
      for (const { pts, closed } of chainUp(grp.segs, eps * 50)) {
        if (pts.length < 2) continue;
        const ci = chains.length;
        const info = { start: segs.length / 6, section: true };
        let length = 0;
        const m = closed ? pts.length : pts.length - 1;
        for (let i = 0; i < m; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          segs.push(a.x, a.y, a.z, b.x, b.y, b.z);
          segChain.push(ci);
          length += a.distanceTo(b);
        }
        info.count = m;
        info.length = length;

        if (face?.type === 'cyl' && Math.abs(face.dir.dot(n)) > ALIGN) {
          // přesná kružnice z válcové plochy
          const t = -(face.axisP.dot(n) + c) / face.dir.dot(n);
          const center = face.axisP.clone().addScaledVector(face.dir, t);
          Object.assign(info, { type: closed ? 'circle' : 'arc', center, r: face.r, normal: n.clone() });
          addPoint(center, 'center', ci);
        } else if (face?.type === 'plane' || (!face && isStraight(pts, diag))) {
          info.type = 'line';
          addPoint(pts[0].clone().lerp(pts[pts.length - 1], 0.5), 'mid', ci);
        } else {
          info.type = 'curve';
        }
        if (!closed) { addPoint(pts[0], 'vertex', ci); addPoint(pts[pts.length - 1], 'vertex', ci); }
        chains.push(info);
      }
    }
    mergeHalfCircles(chains);
    return { segments: new Float32Array(segs), segChain: new Int32Array(segChain), chains, points };
  };
}

// úsečky (dvojice bodů) → lomené čáry
function chainUp(flat, eps) {
  const q = 1 / eps;
  const key = (p) => `${Math.round(p.x * q)},${Math.round(p.y * q)},${Math.round(p.z * q)}`;
  const ids = new Map(), pts = [], edges = [];
  const id = (p) => { const k = key(p); let i = ids.get(k); if (i === undefined) { i = pts.length; ids.set(k, i); pts.push(p); } return i; };
  for (let i = 0; i < flat.length; i += 2) {
    const a = id(flat[i]), b = id(flat[i + 1]);
    if (a !== b) edges.push([a, b]);
  }
  const adj = new Map();
  edges.forEach(([a, b], e) => { (adj.get(a) || adj.set(a, []).get(a)).push(e); (adj.get(b) || adj.set(b, []).get(b)).push(e); });
  const used = new Uint8Array(edges.length);
  const walk = (start, e0) => {
    const out = [start];
    let cur = start, e = e0;
    while (e !== undefined && !used[e]) {
      used[e] = 1;
      const [a, b] = edges[e];
      cur = a === cur ? b : a;
      out.push(cur);
      const list = adj.get(cur);
      if (list.length !== 2) break;
      e = list[0] === e ? list[1] : list[0];
    }
    return out;
  };
  const res = [];
  for (const [v, list] of adj) if (list.length !== 2) for (const e of list) if (!used[e]) res.push({ ids: walk(v, e), closed: false });
  for (let e = 0; e < edges.length; e++) {
    if (used[e]) continue;
    const w = walk(edges[e][0], e);
    const closed = w.length > 2 && w[0] === w[w.length - 1];
    if (closed) w.pop();
    res.push({ ids: w, closed });
  }
  return res.map((r) => ({ pts: r.ids.map((i) => pts[i]), closed: r.closed }));
}

function isStraight(pts, diag) {
  const a = pts[0], b = pts[pts.length - 1];
  const line = new THREE.Line3(a, b), tmp = new THREE.Vector3();
  const tol = Math.max(diag * 1e-6, a.distanceTo(b) * 1e-4);
  return a.distanceTo(b) > 0 && pts.every((p) => line.closestPointToPoint(p, true, tmp).distanceTo(p) <= tol);
}

// díra rozdělená na dva půlválce → dva oblouky se stejným středem = kružnice
function mergeHalfCircles(chains) {
  const groups = new Map();
  for (const ch of chains) {
    if (ch.type !== 'arc') continue;
    const k = [ch.center.x, ch.center.y, ch.center.z, ch.r].map((v) => Math.round(v * 1e6)).join(',');
    (groups.get(k) || groups.set(k, []).get(k)).push(ch);
  }
  for (const list of groups.values()) {
    const len = list.reduce((s, ch) => s + ch.length, 0);
    if (len >= 2 * Math.PI * list[0].r * 0.97) list.forEach((ch) => (ch.type = 'circle'));
  }
}
