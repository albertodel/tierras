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
