// Utilidades geográficas: UTM, punto interior de un recinto y enlaces de navegación.

// Lat/lon (WGS84 ≈ ETRS89) a UTM. Fórmulas de Snyder.
export function utm(lat, lon) {
  const zona = Math.floor((lon + 180) / 6) + 1;
  const a = 6378137; const f = 1 / 298.257223563; const k0 = 0.9996;
  const e2 = f * (2 - f); const ep2 = e2 / (1 - e2);
  const rad = Math.PI / 180;
  const phi = lat * rad; const lam = lon * rad; const lam0 = ((zona - 1) * 6 - 180 + 3) * rad;
  const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const T = Math.tan(phi) ** 2; const C = ep2 * Math.cos(phi) ** 2; const A = Math.cos(phi) * (lam - lam0);
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
    - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * phi)
    + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * phi)
    - (35 * e2 ** 3 / 3072) * Math.sin(6 * phi));
  const x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T ** 2 + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
  let y = k0 * (M + N * Math.tan(phi) * (A ** 2 / 2 + (5 - T + 9 * C + 4 * C ** 2) * A ** 4 / 24
    + (61 - 58 * T + T ** 2 + 600 * C - 330 * ep2) * A ** 6 / 720));
  if (lat < 0) y += 10000000;
  return { zona, x, y };
}

const nf0 = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0, useGrouping: true });
export function textoCoordenadas(lat, lng) {
  const u = utm(lat, lng);
  return {
    decimal: `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
    utm: `UTM ${u.zona}N: X ${nf0.format(u.x)} · Y ${nf0.format(u.y)}`,
  };
}

function anillos(geom) {
  return geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
}

function dentro([x, y], poly) {
  let inside = false;
  for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]; const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// Un punto que caiga dentro del recinto (el centro de masas si está dentro).
export function puntoInterior(geom) {
  const polys = anillos(geom);
  const poly = polys.reduce((a, b) => (b[0].length > a[0].length ? b : a));
  const ring = poly[0];
  let ax = 0; let ay = 0; let a2 = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i]; const [x2, y2] = ring[i + 1];
    const c = x1 * y2 - x2 * y1;
    a2 += c; ax += (x1 + x2) * c; ay += (y1 + y2) * c;
  }
  const candidatos = [];
  if (a2) candidatos.push([ax / (3 * a2), ay / (3 * a2)]);
  for (let i = 1; i < ring.length - 1; i++) {
    candidatos.push([(ring[0][0] + ring[i][0]) / 2, (ring[0][1] + ring[i][1]) / 2]);
  }
  const p = candidatos.find((c) => dentro(c, poly)) || ring[0];
  return { lat: p[1], lng: p[0] };
}

export function urlComoLlegar(lat, lng) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lng.toFixed(6)}&travelmode=driving`;
}

export async function copiar(texto) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    const t = document.createElement('textarea');
    t.value = texto; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.append(t); t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    t.remove();
    return ok;
  }
}

// ---- Medidas de tierras (superficie, perímetro y linde compartida) ----
// Se trabaja en metros con una proyección local (error despreciable a esta escala).
const KX = (lat0) => 111320 * Math.cos((lat0 * Math.PI) / 180);
const KY = 110540;

function anillosDe(geom) {
  return (geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates).flat();
}

function latMedia(geoms) {
  let s = 0; let n = 0;
  for (const g of geoms) for (const ring of anillosDe(g)) for (const [, y] of ring) { s += y; n++; }
  return n ? s / n : 0;
}

function aMetros(geom, lat0) {
  const kx = KX(lat0);
  return anillosDe(geom).map((ring) => ring.map(([x, y]) => [x * kx, y * KY]));
}

const area = (ring) => {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return s / 2;
};

export function medidasTierra(geom) {
  const lat0 = latMedia([geom]);
  const polys = (geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates);
  const kx = KX(lat0);
  let areaM2 = 0; let perimetroM = 0;
  for (const poly of polys) {
    poly.forEach((ringLL, i) => {
      const ring = ringLL.map(([x, y]) => [x * kx, y * KY]);
      areaM2 += (i === 0 ? 1 : -1) * Math.abs(area(ring));
      for (let j = 0; j < ring.length - 1; j++) perimetroM += Math.hypot(ring[j + 1][0] - ring[j][0], ring[j + 1][1] - ring[j][1]);
    });
  }
  return { areaM2, perimetroM };
}

function segmentos(rings) {
  const out = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [x1, y1] = ring[i]; const [x2, y2] = ring[i + 1];
      if (x1 !== x2 || y1 !== y2) out.push([x1, y1, x2, y2]);
    }
  }
  return out;
}

// Metros de linde que comparten dos tierras: tramos paralelos a menos de `tol`
// metros que se solapan. Sirve aunque un lado tenga más vértices que el otro.
export function lindeCompartida(geomA, geomB, tol = 0.5) {
  const lat0 = latMedia([geomA, geomB]);
  const A = segmentos(aMetros(geomA, lat0));
  const B = segmentos(aMetros(geomB, lat0));
  let total = 0;
  for (const [ax1, ay1, ax2, ay2] of A) {
    const dx = ax2 - ax1; const dy = ay2 - ay1;
    const L = Math.hypot(dx, dy);
    if (L < 0.05) continue;
    const ux = dx / L; const uy = dy / L;
    const minx = Math.min(ax1, ax2) - tol; const maxx = Math.max(ax1, ax2) + tol;
    const miny = Math.min(ay1, ay2) - tol; const maxy = Math.max(ay1, ay2) + tol;
    for (const [bx1, by1, bx2, by2] of B) {
      if (Math.max(bx1, bx2) < minx || Math.min(bx1, bx2) > maxx || Math.max(by1, by2) < miny || Math.min(by1, by2) > maxy) continue;
      // los dos extremos del tramo B cerca de la recta de A
      const d1 = Math.abs((bx1 - ax1) * uy - (by1 - ay1) * ux);
      const d2 = Math.abs((bx2 - ax1) * uy - (by2 - ay1) * ux);
      if (d1 > tol || d2 > tol) continue;
      const s1 = (bx1 - ax1) * ux + (by1 - ay1) * uy;
      const s2 = (bx2 - ax1) * ux + (by2 - ay1) * uy;
      const solape = Math.min(L, Math.max(s1, s2)) - Math.max(0, Math.min(s1, s2));
      if (solape > 0) total += solape;
    }
  }
  return total;
}

// Agrupa las tierras que se tocan (comparten más de `minimo` metros de linde) y
// calcula el perímetro de cada conjunto: suma de perímetros − 2 × lindes compartidas.
export function conjuntos(tierras, minimo = 1) {
  const n = tierras.length;
  const compartida = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      compartida[i][j] = compartida[j][i] = lindeCompartida(tierras[i].geom, tierras[j].geom);
    }
  }
  const visto = new Array(n).fill(false);
  const grupos = [];
  for (let i = 0; i < n; i++) {
    if (visto[i]) continue;
    const pila = [i]; const grupo = [];
    visto[i] = true;
    while (pila.length) {
      const a = pila.pop(); grupo.push(a);
      for (let b = 0; b < n; b++) if (!visto[b] && compartida[a][b] > minimo) { visto[b] = true; pila.push(b); }
    }
    grupo.sort((x, y) => x - y);
    let perimetro = grupo.reduce((s, k) => s + tierras[k].perimetroM, 0);
    let superficie = grupo.reduce((s, k) => s + tierras[k].areaM2, 0);
    for (const a of grupo) for (const b of grupo) if (a < b) perimetro -= 2 * compartida[a][b];
    grupos.push({ indices: grupo, perimetroM: perimetro, areaM2: superficie });
  }
  return grupos;
}
