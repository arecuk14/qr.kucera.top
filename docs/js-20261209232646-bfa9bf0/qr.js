import QRCode from 'qrcode';

/**
 * Vykreslí QR kód (volitelně s popiskem pod ním) do <canvas>.
 * Velikost 600 px je dost ostrá pro tisk výkresu a dobře se zmenšuje.
 */
export async function renderQrCanvas(text, { label = '', size = 600 } = {}) {
  const qr = document.createElement('canvas');
  await QRCode.toCanvas(qr, text, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: size,
    color: { dark: '#000000', light: '#ffffff' },
  });
  // knihovna nastaví plátnu pevnou šířku/výšku ve stylu → v náhledu by se po zmenšení roztáhlo
  qr.style.width = '';
  qr.style.height = '';
  if (!label) return qr;

  const band = Math.round(size * 0.1);
  const out = document.createElement('canvas');
  out.width = size;
  out.height = size + band;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(qr, 0, 0);

  let fontSize = Math.round(size * 0.055);
  const setFont = () => (ctx.font = `600 ${fontSize}px "Segoe UI", system-ui, -apple-system, Arial, sans-serif`);
  setFont();
  while (ctx.measureText(label).width > size * 0.88 && fontSize > 10) {
    fontSize -= 1;
    setFont();
  }
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, size / 2, size + band * 0.35);
  return out;
}

/** Zkopíruje canvas jako PNG obrázek do schránky (pak stačí Ctrl+V do výkresu). */
export async function copyCanvasToClipboard(canvas) {
  if (!navigator.clipboard || !window.ClipboardItem) {
    throw new Error('Tento prohlížeč neumí kopírovat obrázky. Použijte Chrome nebo Edge, případně „Stáhnout PNG“.');
  }
  // Promise uvnitř ClipboardItem = funguje i v Safari (kopírování musí začít hned v kliknutí)
  const blob = new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  } catch (e) {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await blob })]);
  }
}

export function downloadCanvas(canvas, filename) {
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
