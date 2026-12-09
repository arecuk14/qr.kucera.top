// Převod STEP → GLB a kontrola GLB, vše přímo v prohlížeči (bez serveru).
// STEP čte OpenCascade (occt-import-js, WebAssembly) ve Web Workeru,
// výsledek se uloží jako GLB v metrech (standard glTF) = AR v měřítku 1:1.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { readSldprt, stripsToIndices } from './sldprt.js';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // limit Supabase Free

const STEP_PARAMS = {
  linearUnit: 'millimeter',            // OpenCascade přepočítá jednotky ze souboru na mm
  linearDeflectionType: 'bounding_box_ratio',
  linearDeflection: 0.0008,            // jemnost sítě (menší = jemnější, větší soubor)
  angularDeflection: 0.25,             // rad – díry a rádiusy budou hladké
};

const DEFAULT_RGB = [0.72, 0.75, 0.79];

export function fileKind(name) {
  const ext = String(name).toLowerCase().split('.').pop();
  if (ext === 'step' || ext === 'stp') return 'step';
  if (ext === 'glb') return 'glb';
  if (ext === 'gltf') return 'gltf';
  if (ext === 'sldprt') return 'sldprt';
  if (['sldasm', 'slddrw'].includes(ext)) return 'solidworks';
  return 'unknown';
}

/**
 * @param {File} file
 * @param {'auto'|'m'|'mm'} glbUnit jednotky GLB souboru (STEP si je nese sám)
 * @returns {Promise<{glb: ArrayBuffer, dims: {x,y,z}|null, note: string}>}
 */
export async function processFile(file, glbUnit = 'auto') {
  const kind = fileKind(file.name);
  const buffer = await file.arrayBuffer();
  if (kind === 'step') return processStep(buffer);
  if (kind === 'glb') return processGlb(buffer, glbUnit);
  if (kind === 'sldprt') return processSldprt(buffer);
  throw new Error('Nepodporovaný formát.');
}

// ---------------------------------------------------------------- STEP
async function processStep(buffer) {
  const result = await readStepInWorker(new Uint8Array(buffer));
  if (!result || !result.success || !result.meshes?.length) {
    throw new Error('STEP se nepodařilo přečíst. Zkuste v SolidWorksu uložit jako STEP AP214 nebo AP242.');
  }
  const group = occtToObject(result);
  const dims = sizeMm(group);
  const glb = await exportGlb(group);
  disposeObject(group);
  return { glb, dims, note: 'STEP převeden na GLB (1:1).' };
}

function readStepInWorker(bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/vendor/occt/occt-import-js-worker.js');
    worker.onmessage = (e) => { worker.terminate(); resolve(e.data); };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(`Převod STEP selhal${e.message ? `: ${e.message}` : ''}. Soubor může být příliš velký.`));
    };
    worker.postMessage({ format: 'step', buffer: bytes, params: STEP_PARAMS }, [bytes.buffer]);
  });
}

function occtToObject(result) {
  const root = new THREE.Group();
  root.name = result.root?.name || 'model';
  const materials = new Map();
  let faceCounter = 0; // globální číslo B-rep plochy → prohlížeč z něj pozná skutečné hrany

  const materialFor = (rgb) => {
    let c = rgb || DEFAULT_RGB;
    if (c[0] < 0.05 && c[1] < 0.05 && c[2] < 0.05) c = [0.2, 0.2, 0.22]; // úplně černá by v prohlížeči splynula
    const key = c.map((v) => v.toFixed(3)).join(',');
    if (!materials.has(key)) {
      materials.set(key, new THREE.MeshStandardMaterial({
        color: new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace),
        metalness: 0.15,
        roughness: 0.55,
        side: THREE.DoubleSide,
      }));
    }
    return materials.get(key);
  };

  for (const m of result.meshes) {
    const geometry = new THREE.BufferGeometry();
    const pos = new Float32Array(m.attributes.position.array);
    for (let i = 0; i < pos.length; i++) pos[i] *= 0.001; // mm → m
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (m.attributes.normal) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(m.attributes.normal.array), 3));
    }
    const idx = m.index.array;
    geometry.setIndex(new THREE.BufferAttribute(pos.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
    if (!m.attributes.normal) geometry.computeVertexNormals();

    // číslo plochy pro každý vrchol (uloží se do GLB jako _FACEID, model-viewer ho ignoruje)
    if (m.brep_faces?.length) {
      const faceIds = new Float32Array(pos.length / 3);
      for (const f of m.brep_faces) {
        const id = ++faceCounter;
        for (let t = f.first; t <= f.last; t++) {
          faceIds[idx[t * 3]] = id; faceIds[idx[t * 3 + 1]] = id; faceIds[idx[t * 3 + 2]] = id;
        }
      }
      geometry.setAttribute('faceid', new THREE.BufferAttribute(faceIds, 1));
    }

    let material = materialFor(m.color);
    const faces = (m.brep_faces || []).slice().sort((a, b) => a.first - b.first);
    if (faces.some((f) => f.color)) {
      // barevné plochy → skupiny; sousední plochy stejné barvy se sloučí
      const list = [];
      let cur = null;
      for (const f of faces) {
        const mat = materialFor(f.color || m.color);
        let mi = list.indexOf(mat);
        if (mi < 0) { mi = list.length; list.push(mat); }
        if (cur && cur.mi === mi && cur.last + 1 === f.first) cur.last = f.last;
        else { if (cur) geometry.addGroup(cur.first * 3, (cur.last - cur.first + 1) * 3, cur.mi); cur = { first: f.first, last: f.last, mi }; }
      }
      if (cur) geometry.addGroup(cur.first * 3, (cur.last - cur.first + 1) * 3, cur.mi);
      if (list.length === 1) { geometry.clearGroups(); material = list[0]; } else material = list;
    }

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = m.name || 'part';
    root.add(mesh);
  }
  return root;
}

// -------------------------------------------------------------- SLDPRT
// Díl SolidWorks: zobrazovací síť po plochách (viz sldprt.js) → GLB. Souřadnice jsou v metrech.
async function processSldprt(buffer) {
  const { faces } = await readSldprt(buffer);
  let vCount = 0, iCount = 0;
  for (const f of faces) { vCount += f.positions.length / 3; iCount += (f.strips.reduce((a, b) => a + b, 0) - 2 * f.strips.length) * 3; }

  const pos = new Float32Array(vCount * 3);
  const nrm = new Float32Array(vCount * 3);
  const fid = new Float32Array(vCount);
  const idx = new Uint32Array(iCount);
  let vo = 0, io = 0, hasNormals = true;
  faces.forEach((f, k) => {
    const n = f.positions.length / 3;
    pos.set(f.positions, vo * 3);
    if (f.normals) nrm.set(f.normals, vo * 3); else hasNormals = false;
    fid.fill(k + 1, vo, vo + n);
    const local = stripsToIndices(f.strips);
    for (let i = 0; i < local.length; i++) idx[io + i] = local[i] + vo;
    vo += n; io += local.length;
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (hasNormals) geometry.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geometry.setAttribute('faceid', new THREE.BufferAttribute(fid, 1));
  geometry.setIndex(new THREE.BufferAttribute(vCount > 65535 ? idx : new Uint16Array(idx), 1));
  if (!hasNormals) geometry.computeVertexNormals();

  const c = DEFAULT_RGB;
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace), metalness: 0.15, roughness: 0.55, side: THREE.DoubleSide,
  }));
  mesh.name = 'sldprt';
  const root = new THREE.Group();
  root.add(mesh);
  const dims = sizeMm(root);
  const glb = await exportGlb(root);
  disposeObject(root);
  return { glb, dims, note: `Díl SolidWorks převeden v prohlížeči (${faces.length} ploch, 1:1).` };
}

// ----------------------------------------------------------------- GLB
async function processGlb(buffer, unit) {
  const loader = new GLTFLoader();
  loader.setDRACOLoader(new DRACOLoader().setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/'));
  let gltf;
  try {
    gltf = await loader.parseAsync(buffer, '');
  } catch (e) {
    console.warn(e);
    return { glb: buffer, dims: null, note: 'GLB nešlo zkontrolovat, nahraje se beze změny.' };
  }

  const sizeM = sizeMm(gltf.scene); // glTF je v metrech → tohle jsou "mm", pokud soubor dodržuje standard
  const maxM = Math.max(sizeM.x, sizeM.y, sizeM.z) / 1000;
  let factor = 1;
  if (unit === 'mm') factor = 0.001;
  else if (unit === 'auto' && maxM > 10) factor = 0.001; // díl větší než 10 m = soubor je skoro jistě v mm

  if (factor === 1) {
    return {
      glb: buffer,
      dims: sizeM,
      note: unit === 'auto' ? 'GLB v metrech (standard glTF).' : 'GLB beru jako metry.',
    };
  }

  const wrap = new THREE.Group();
  wrap.scale.setScalar(factor);
  wrap.add(gltf.scene);
  const glb = await exportGlb(wrap);
  return {
    glb,
    dims: { x: sizeM.x * factor, y: sizeM.y * factor, z: sizeM.z * factor },
    note: 'GLB byl v milimetrech → přepočítán na metry, aby AR sedělo 1:1.',
  };
}

// ------------------------------------------------------------- pomocné
function sizeMm(object) {
  const s = new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3());
  return { x: s.x * 1000, y: s.y * 1000, z: s.z * 1000 };
}

function exportGlb(object) {
  return new GLTFExporter().parseAsync(object, { binary: true });
}

function disposeObject(object) {
  object.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    mats.forEach((m) => m.dispose());
  });
}
