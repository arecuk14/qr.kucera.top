// Čtení dílu SolidWorks (.sldprt, verze 2015+) přímo v prohlížeči – nic se nikam neposílá.
//
// Formát (zjištěno rozborem souborů, není oficiálně zdokumentovaný):
//  • soubor = řada záznamů: značka 14 00 06 00 08 00, CRC32, ?, komprimovaná velikost,
//    nekomprimovaná velikost, délka názvu, název (bajty s prohozenými půlbajty), data (raw deflate)
//  • "Contents/DisplayLists" obsahuje zobrazovací síť SolidWorksu po jednotlivých plochách
//    (uoTempFaceTessData_c): pole délek trojúhelníkových pásů, pozice (float32×3, metry), normály.
//  • "Contents/Config-0-Partition" obsahuje přesnou geometrii Parasolid. Ta se zde NEČTE –
//    k dekódování je potřeba neveřejné schéma Parasolidu. Napojení vlastního parseru: viz readExactBrep().
//
// Výsledek: síť s rozdělením na plochy → hrany a kružnice pro měření fungují stejně jako u STEP.

const MARK = [0x14, 0x00, 0x06, 0x00, 0x08, 0x00];

export class SldprtError extends Error {}

/**
 * @param {ArrayBuffer} buffer obsah .sldprt
 * @returns {Promise<{ faces: {strips: Uint32Array, positions: Float32Array, normals: Float32Array|null}[], source: 'display-mesh' }>}
 */
export async function readSldprt(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new SldprtError('Soubor je ve starém formátu SolidWorks (před verzí 2015). Uložte ho v novější verzi, nebo jako STEP.');
  }

  const streams = await readStreams(bytes, (name) => name === 'Contents/DisplayLists');
  if (!streams.length) {
    throw new SldprtError('V souboru chybí zobrazovací data. Otevřete díl v SolidWorksu, uložte ho (Ctrl+S) a zkuste to znovu.');
  }
  // u více verzí proudu vezmeme největší (aktuální konfigurace)
  streams.sort((a, b) => b.data.length - a.data.length);
  const faces = parseFaceTess(streams[0].data);
  if (!faces.length) {
    throw new SldprtError('Ze souboru se nepodařilo přečíst geometrii (neznámá verze formátu).');
  }
  return { faces, source: 'display-mesh' };
}

/** Rozhraní pro budoucí přesný parser Parasolidu (např. vlastní WASM). Zatím vrací null. */
export async function readExactBrep(/* buffer */) {
  return null;
}

// ------------------------------------------------------------------ kontejner
async function readStreams(bytes, wanted) {
  const out = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const L = bytes.length;
  let i = 0;
  while ((i = findMark(bytes, i)) >= 0) {
    if (i + 26 > L) break;
    const csize = view.getUint32(i + 14, true);
    const n = view.getUint32(i + 22, true);
    if (n === 0 || n > 1024 || i + 26 + n + csize > L) { i += 6; continue; }
    const name = decodeName(bytes.subarray(i + 26, i + 26 + n));
    const start = i + 26 + n;
    if (wanted(name)) {
      const data = await inflateRaw(bytes.subarray(start, start + csize));
      if (data) { out.push({ name, data }); i = start + csize; continue; }
    }
    i += 6;
  }
  return out;
}

function findMark(b, from) {
  const L = b.length - MARK.length;
  for (let i = from; i <= L; i++) {
    if (b[i] === 0x14 && b[i + 1] === 0 && b[i + 2] === 6 && b[i + 3] === 0 && b[i + 4] === 8 && b[i + 5] === 0) return i;
  }
  return -1;
}

function decodeName(b) {
  let s = '';
  for (const x of b) s += String.fromCharCode(((x << 4) | (x >> 4)) & 0xff);
  return s;
}

async function inflateRaw(chunk) {
  if (typeof DecompressionStream === 'undefined') {
    throw new SldprtError('Prohlížeč neumí rozbalit data. Použijte aktuální Chrome, Edge, Firefox nebo Safari.');
  }
  try {
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([chunk]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null; // poškozený nebo jiný záznam
  }
}

// --------------------------------------------------------- síť po plochách
// Typované pole: [typ, ?, 2, počet] + data. Typ 4 = int32, typ 12 = 3× float32.
function parseFaceTess(d) {
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const L = d.length;
  const u32 = (o) => view.getUint32(o, true);
  const faces = [];
  let p = 0;
  while (p + 16 <= L) {
    // hlavička pole délek pásů: 04 00 00 00 08 00 00 00 02 00 00 00 <n>
    if (u32(p) === 4 && u32(p + 4) === 8 && u32(p + 8) === 2) {
      const n = u32(p + 12);
      const q = p + 16 + 4 * n;
      if (n > 0 && n < 1e6 && q + 16 <= L) {
        let sum = 0, ok = true;
        const strips = new Uint32Array(n);
        for (let k = 0; k < n; k++) {
          const s = u32(p + 16 + 4 * k);
          if (s < 3 || s > 1e7) { ok = false; break; }
          strips[k] = s; sum += s;
        }
        if (ok && u32(q) === 12 && u32(q + 8) === 2 && u32(q + 12) === sum && q + 16 + 12 * sum <= L) {
          const positions = readFloats(d, q + 16, sum * 3);
          let r = q + 16 + 12 * sum;
          let normals = null;
          if (r + 16 <= L && u32(r) === 12 && u32(r + 12) === sum && r + 16 + 12 * sum <= L) {
            normals = readFloats(d, r + 16, sum * 3);
            r += 16 + 12 * sum;
          }
          if (isFinitePositions(positions)) faces.push({ strips, positions, normals });
          p = r;
          continue;
        }
      }
    }
    p += 1; // hlavičky nejsou zarovnané na 4 bajty
  }
  return faces;
}

function readFloats(d, offset, count) {
  // kopie kvůli zarovnání
  return new Float32Array(d.buffer.slice(d.byteOffset + offset, d.byteOffset + offset + count * 4));
}

function isFinitePositions(a) {
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i]) || Math.abs(a[i]) > 1e4) return false;
  return true;
}

/** Trojúhelníkové pásy → indexy (střídání orientace u lichých trojúhelníků). */
export function stripsToIndices(strips) {
  let count = 0;
  for (const s of strips) count += s - 2;
  const idx = new Uint32Array(count * 3);
  let o = 0, w = 0;
  for (const s of strips) {
    for (let k = 0; k < s - 2; k++) {
      const a = o + k, b = o + k + 1, c = o + k + 2;
      if (k % 2 === 0) { idx[w++] = a; idx[w++] = b; idx[w++] = c; } else { idx[w++] = b; idx[w++] = a; idx[w++] = c; }
    }
    o += s;
  }
  return idx;
}
