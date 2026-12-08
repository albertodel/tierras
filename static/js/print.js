// Plano de una tierra para imprimir o guardar como PDF (desde el diálogo de impresión).
import { el } from './util.js';

const TILE = 256;
const MAX_W = 1000;
const MAX_H = 700;

const px = (lon, z) => ((lon + 180) / 360) * TILE * 2 ** z;
const py = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * TILE * 2 ** z;
};

function anillos(geom) {
  return geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
}

function caja(features) {
  let w = Infinity; let s = Infinity; let e = -Infinity; let n = -Infinity;
  for (const f of features) for (const poly of anillos(f.geometry)) for (const ring of poly) for (const [x, y] of ring) {
    w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
  }
  return [w, s, e, n];
}

async function cargarTesela(z, x, y) {
  try {
    const r = await fetch(`/tiles/foto/${z}/${x}/${y}`);
    if (!r.ok) return null;
    return await createImageBitmap(await r.blob());
  } catch {
    return null;
  }
}

// Dibuja el plano y devuelve una imagen (data URL).
export async function dibujarPlano(features, etiquetas = [], { atribucion = 'Imagen: PNOA © IGN · Recintos: SIGPAC (FEGA)' } = {}) {
  const [w, s, e, n] = caja(features);
  let z = 19;
  while (z > 10 && (px(e, z) - px(w, z) > MAX_W * 0.8 || py(s, z) - py(n, z) > MAX_H * 0.8)) z--;
  const cx = (px(w, z) + px(e, z)) / 2;
  const cy = (py(n, z) + py(s, z)) / 2;
  const W = MAX_W; const H = MAX_H;
  const ox = cx - W / 2; const oy = cy - H / 2;

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#d8d8d0';
  ctx.fillRect(0, 0, W, H);

  const tareas = [];
  for (let tx = Math.floor(ox / TILE); tx <= Math.floor((ox + W) / TILE); tx++) {
    for (let ty = Math.floor(oy / TILE); ty <= Math.floor((oy + H) / TILE); ty++) {
      tareas.push(cargarTesela(z, tx, ty).then((img) => { if (img) ctx.drawImage(img, tx * TILE - ox, ty * TILE - oy); }));
    }
  }
  await Promise.all(tareas);

  // Recintos: borde oscuro + borde amarillo
  const trazar = (geom) => {
    ctx.beginPath();
    for (const poly of anillos(geom)) for (const ring of poly) {
      ring.forEach(([lon, lat], i) => {
        const X = px(lon, z) - ox; const Y = py(lat, z) - oy;
        if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
      });
      ctx.closePath();
    }
  };
  for (const f of features) {
    trazar(f.geometry);
    ctx.fillStyle = 'rgba(255, 225, 0, 0.12)';
    ctx.fill('evenodd');
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = 7; ctx.stroke();
    ctx.strokeStyle = '#ffe100'; ctx.lineWidth = 3.5; ctx.stroke();
  }
  // Etiquetas (número de recinto)
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const { lat, lng, texto } of etiquetas) {
    const X = px(lng, z) - ox; const Y = py(lat, z) - oy;
    const m = ctx.measureText(texto).width + 14;
    ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.fillRect(X - m / 2, Y - 14, m, 28);
    ctx.fillStyle = '#111'; ctx.fillText(texto, X, Y + 1);
  }

  // Escala
  const latC = (s + n) / 2;
  const mPorPx = (156543.03392 * Math.cos((latC * Math.PI) / 180)) / 2 ** z;
  const objetivo = mPorPx * 200;
  const paso = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((v) => v >= objetivo / 2) || 5000;
  const largo = paso / mPorPx;
  ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.fillRect(16, H - 56, largo + 24, 40);
  ctx.fillStyle = '#111'; ctx.fillRect(28, H - 28, largo, 6);
  ctx.textAlign = 'left'; ctx.font = 'bold 16px system-ui, sans-serif';
  ctx.fillText(paso >= 1000 ? `${paso / 1000} km` : `${paso} m`, 28, H - 42);

  // Norte
  ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.beginPath(); ctx.arc(W - 40, 44, 26, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#111'; ctx.beginPath(); ctx.moveTo(W - 40, 22); ctx.lineTo(W - 30, 52); ctx.lineTo(W - 40, 46); ctx.lineTo(W - 50, 52); ctx.closePath(); ctx.fill();
  ctx.textAlign = 'center'; ctx.font = 'bold 13px system-ui, sans-serif'; ctx.fillText('N', W - 40, 62);

  // Atribución
  ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'right';
  const atr = atribucion;
  const aw = ctx.measureText(atr).width + 12;
  ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(W - aw - 8, H - 26, aw, 20);
  ctx.fillStyle = '#222'; ctx.fillText(atr, W - 14, H - 15);

  return canvas.toDataURL('image/jpeg', 0.9);
}

// Monta la hoja y abre el diálogo de impresión.
export async function imprimir({ titulo, subtitulo, datos, imagen, notas }) {
  document.getElementById('print-area')?.remove();
  const area = el('div', { id: 'print-area' },
    el('h1', { text: titulo }),
    subtitulo ? el('p', { class: 'print-sub', text: subtitulo }) : null,
    el('img', { src: imagen, alt: `Plano de ${titulo}` }),
    el('dl', { class: 'kv' }, datos.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])),
    notas?.length ? el('div', {},
      el('h2', { text: 'Notas' }),
      el('ul', { class: 'print-notas' }, notas.map((n) => el('li', {}, el('strong', { text: `${n.fecha} · ${n.autor}: ` }), n.texto)))) : null,
    el('p', { class: 'print-pie', text: `Mis Tierras · impreso el ${new Date().toLocaleDateString('es-ES')}` }));
  document.body.append(area);
  document.body.classList.add('imprimiendo');
  await new Promise((resolve) => { const img = area.querySelector('img'); if (img.complete) resolve(); else img.onload = img.onerror = resolve; });
  const limpiar = () => {
    document.body.classList.remove('imprimiendo');
    area.remove();
    window.removeEventListener('afterprint', limpiar);
  };
  window.addEventListener('afterprint', limpiar);
  window.print();
}
