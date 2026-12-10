// Utilidades comunes. Todo el texto de usuario se mete con textContent (nunca innerHTML).

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function icon(paths) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

export function uuid() {
  if (globalThis.crypto?.randomUUID) {
    try { return crypto.randomUUID(); } catch { /* contexto no seguro */ }
  }
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const nf2 = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmtHa = (ha) => `${nf2.format(ha || 0)} ha`;

const df = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
const mf = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric' });
export function fmtFecha(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return df.format(new Date(y, m - 1, d));
}
export function fmtMes(iso) {
  const [y, m] = iso.split('-').map(Number);
  const s = mf.format(new Date(y, m - 1, 1));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function initials(name) {
  const parts = (name || '?').trim().split(/\s+/);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

// Un color por cuenta de usuario (contrastan sobre la foto aérea y no usan el
// amarillo, que es el de los recintos SIGPAC).
const PALETTE = ['#ff6d00', '#00b0ff', '#ff1744', '#d500f9', '#00e676', '#f50057', '#76ff03', '#2962ff'];
export function colorDueno(ownerId) {
  return PALETTE[((Number(ownerId) || 1) - 1) % PALETTE.length];
}

// ---- Cultivos y campañas (septiembre a agosto) ----
export const SIN_CULTIVO = '#9e9e9e';
export function campanaActual(hoy = new Date()) {
  const y = hoy.getMonth() >= 8 ? hoy.getFullYear() : hoy.getFullYear() - 1;
  return `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
}
// Las campañas que se ofrecen: tres anteriores, la actual y la siguiente.
export function listaCampanas(actual = campanaActual()) {
  const y = Number(actual.slice(0, 4));
  return [y + 1, y, y - 1, y - 2, y - 3].map((a) => `${a}/${String((a + 1) % 100).padStart(2, '0')}`);
}
// Colores que puede elegir cada usuario para sus tierras.
export const COLORES_ELEGIBLES = ['#e53935', '#fb8c00', '#c0ca33', '#43a047', '#00acc1', '#1e88e5',
  '#5e35b1', '#d81b60', '#6d4c41', '#ffffff', '#212121'];

export function toast(message, { error = false, action = null, timeout = 3500 } = {}) {
  const box = document.getElementById('toasts');
  // Un aviso cada vez (el nuevo sustituye al anterior), para no tapar la pantalla.
  [...box.children].filter((c) => !c.dataset.fijo).forEach((c) => c.remove());
  const t = el('div', { class: `toast${error ? ' error' : ''}`, role: error ? 'alert' : 'status' }, el('span', { text: message }));
  if (action) {
    t.append(el('button', { type: 'button', text: action.label, onclick: () => { action.run(); t.remove(); } }));
  }
  if (!timeout) t.dataset.fijo = '1';
  box.append(t);
  if (timeout) setTimeout(() => t.remove(), timeout);
  return t;
}

export function debounce(fn, ms) {
  let id;
  return (...args) => { clearTimeout(id); id = setTimeout(() => fn(...args), ms); };
}

export function refLabel(p) {
  return `Pol. ${p.poligono} · Parc. ${p.parcela}`;
}

export function parcelaRef(p) {
  return [p.provincia, p.municipio, p.agregado, p.zona, p.poligono, p.parcela].join('-');
}
