"""Acceso a la API oficial OGC API-Features de SIGPAC (FEGA) con caché en SQLite.

Servicio: https://sigpac-hubcloud.es/ogcapi  (licencia CC BY 4.0)
Coordenadas en lon/lat (CRS84 / ETRS89).
"""
import json
import logging
import math
import os
import threading
from concurrent.futures import ThreadPoolExecutor

import requests

from . import db

log = logging.getLogger("tierras.sigpac")

API = os.environ.get("SIGPAC_API", "https://sigpac-hubcloud.es/ogcapi").rstrip("/")
COLLECTION = "recintos"
CELL = 0.01                      # tamaño de celda de caché en grados (~0,8 x 1,1 km)
CELL_TTL_MS = int(os.environ.get("SIGPAC_CACHE_DAYS", "30")) * 86400 * 1000
PAGE = 1000
MAX_PAGES = 20
MAX_BBOX_DEG = 0.06              # lado máximo de una consulta por zona
TIMEOUT = 30

_session = requests.Session()
_session.headers["User-Agent"] = "MisTierras/1.0 (uso particular, homelab)"
_cell_locks = {}
_cell_locks_guard = threading.Lock()

REF_FIELDS = ("provincia", "municipio", "agregado", "zona", "poligono", "parcela", "recinto")


class SigpacError(Exception):
    pass


# --- Geometría ---------------------------------------------------------------

def _rings(geom):
    if not geom:
        return []
    if geom["type"] == "Polygon":
        return [geom["coordinates"]]
    if geom["type"] == "MultiPolygon":
        return geom["coordinates"]
    return []


def bbox_of(geom):
    xs, ys = [], []
    for poly in _rings(geom):
        for ring in poly:
            for x, y in ring:
                xs.append(x)
                ys.append(y)
    if not xs:
        return None
    return min(xs), min(ys), max(xs), max(ys)


def area_ha(geom):
    """Superficie aproximada (proyección local equirectangular; error < 0,5 % a esta escala)."""
    bb = bbox_of(geom)
    if not bb:
        return 0.0
    lat0 = math.radians((bb[1] + bb[3]) / 2)
    kx = 111320.0 * math.cos(lat0)
    ky = 110540.0

    def ring_area(ring):
        s = 0.0
        for i in range(len(ring) - 1):
            x1, y1 = ring[i][0] * kx, ring[i][1] * ky
            x2, y2 = ring[i + 1][0] * kx, ring[i + 1][1] * ky
            s += x1 * y2 - x2 * y1
        return abs(s) / 2

    total = 0.0
    for poly in _rings(geom):
        if not poly:
            continue
        total += ring_area(poly[0]) - sum(ring_area(h) for h in poly[1:])
    return round(total / 10000.0, 4)


def ref_key(p):
    return "-".join(str(int(p.get(f) or 0)) for f in REF_FIELDS)


def normalize(feature):
    """Convierte un feature de la API en nuestro formato compacto."""
    p = {k.lower(): v for k, v in (feature.get("properties") or {}).items()}
    geom = feature.get("geometry")
    if not geom or any(p.get(f) is None for f in ("provincia", "municipio", "poligono", "parcela", "recinto")):
        return None
    props = {f: int(p.get(f) or 0) for f in REF_FIELDS}
    for extra in ("pendiente_media", "altitud", "uso_sigpac", "superficie", "coef_regadio"):
        if p.get(extra) is not None:
            props[extra] = p[extra]
    props["ha"] = area_ha(geom)
    props["key"] = ref_key(props)
    return {"type": "Feature", "id": props["key"], "properties": props, "geometry": geom}


# --- Peticiones a la API -----------------------------------------------------

def _fetch_items(params, validate=None):
    """Descarga todas las páginas de una consulta de items.

    `validate(features)` se aplica a la primera página: si devuelve False se para,
    para no descargar media España si la API ignorase algún filtro.
    """
    out = []
    offset = 0
    for _ in range(MAX_PAGES):
        q = dict(params, f="json", limit=PAGE, offset=offset)
        try:
            r = _session.get(f"{API}/collections/{COLLECTION}/items", params=q, timeout=TIMEOUT)
        except requests.RequestException as e:
            raise SigpacError(f"No se puede conectar con SIGPAC: {e}") from e
        if r.status_code != 200:
            raise SigpacError(f"SIGPAC respondió {r.status_code}")
        data = r.json()
        feats = data.get("features") or []
        if offset == 0 and validate and feats and not validate(feats):
            raise SigpacError("La API de SIGPAC no ha aplicado el filtro de búsqueda. "
                              "Usa «Ir al pueblo» y toca el recinto en el mapa.")
        out.extend(feats)
        has_next = any(link.get("rel") == "next" for link in data.get("links") or [])
        if len(feats) < PAGE and not has_next:
            break
        if not feats:
            break
        offset += len(feats)
    return out


def _store(features):
    conn = db.connect()
    now = db.now_ms()
    stored = []
    for f in features:
        nf = normalize(f)
        if not nf:
            continue
        bb = bbox_of(nf["geometry"])
        p = nf["properties"]
        conn.execute(
            "INSERT INTO recintos(key, provincia, municipio, agregado, zona, poligono, parcela, recinto,"
            " props, geom, minx, miny, maxx, maxy, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(key) DO UPDATE SET props=excluded.props, geom=excluded.geom, minx=excluded.minx,"
            " miny=excluded.miny, maxx=excluded.maxx, maxy=excluded.maxy, fetched_at=excluded.fetched_at",
            (p["key"], p["provincia"], p["municipio"], p["agregado"], p["zona"], p["poligono"],
             p["parcela"], p["recinto"], json.dumps(p), json.dumps(nf["geometry"]),
             bb[0], bb[1], bb[2], bb[3], now))
        stored.append(nf)
    conn.commit()
    return stored


def _cell_lock(cell):
    with _cell_locks_guard:
        return _cell_locks.setdefault(cell, threading.Lock())


def _ensure_cell(ix, iy):
    cell = f"{ix}:{iy}"
    with _cell_lock(cell):
        conn = db.connect()
        row = conn.execute("SELECT fetched_at FROM celdas WHERE cell = ?", (cell,)).fetchone()
        if row and db.now_ms() - row["fetched_at"] < CELL_TTL_MS:
            return
        minx, miny = ix * CELL, iy * CELL
        bbox = f"{minx:.5f},{miny:.5f},{minx + CELL:.5f},{miny + CELL:.5f}"
        feats = _fetch_items({"bbox": bbox})
        _store(feats)
        conn.execute("INSERT INTO celdas(cell, fetched_at, count) VALUES (?, ?, ?) "
                     "ON CONFLICT(cell) DO UPDATE SET fetched_at=excluded.fetched_at, count=excluded.count",
                     (cell, db.now_ms(), len(feats)))
        conn.commit()


def _rows_to_fc(rows):
    feats = [{"type": "Feature", "id": r["key"], "properties": json.loads(r["props"]),
              "geometry": json.loads(r["geom"])} for r in rows]
    return {"type": "FeatureCollection", "features": feats}


def recintos_bbox(minx, miny, maxx, maxy):
    if maxx - minx > MAX_BBOX_DEG or maxy - miny > MAX_BBOX_DEG:
        raise SigpacError("Zona demasiado grande: acerca más el mapa.")
    cells = [(ix, iy)
             for ix in range(math.floor(minx / CELL), math.floor(maxx / CELL) + 1)
             for iy in range(math.floor(miny / CELL), math.floor(maxy / CELL) + 1)]
    errors = []

    def work(c):
        try:
            _ensure_cell(*c)
        except SigpacError as e:
            errors.append(str(e))

    with ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(work, cells))
    rows = db.connect().execute(
        "SELECT key, props, geom FROM recintos WHERE maxx >= ? AND minx <= ? AND maxy >= ? AND miny <= ?",
        (minx, maxx, miny, maxy)).fetchall()
    fc = _rows_to_fc(rows)
    if errors and not rows:
        raise SigpacError(errors[0])
    fc["incompleto"] = bool(errors)
    return fc


def _matches(p, filt):
    return all(v is None or int(p.get(k, -1)) == int(v) for k, v in filt.items())


def buscar(pueblo, poligono, parcela=None):
    filt = {"provincia": pueblo["provincia"], "municipio": pueblo["municipio"],
            "agregado": pueblo.get("agregado"), "zona": pueblo.get("zona"),
            "poligono": poligono, "parcela": parcela}
    # 1) caché local (si la parcela ya se descargó antes)
    sql = "SELECT key, props, geom FROM recintos WHERE " + " AND ".join(
        f"{k} = ?" for k, v in filt.items() if v is not None)
    args = [v for v in filt.values() if v is not None]
    conn = db.connect()
    rows = conn.execute(sql, args).fetchall()
    if rows and parcela is not None:
        return _rows_to_fc(rows)
    # 2) consulta a la API filtrando por atributos
    params = {k: v for k, v in filt.items() if v is not None}

    def coincide(feats):
        return any(_matches({k.lower(): v for k, v in (f.get("properties") or {}).items()}, filt) for f in feats)

    feats = _fetch_items(params, validate=coincide)
    stored = _store(feats)
    found = [f for f in stored if _matches(f["properties"], filt)]
    if feats and not found:
        log.warning("La API de SIGPAC ha ignorado el filtro por atributos (%s)", params)
    return {"type": "FeatureCollection", "features": found}


def centro_pueblo(pueblo):
    conn = db.connect()
    args = [pueblo["provincia"], pueblo["municipio"]]
    sql = "SELECT AVG((minx+maxx)/2) AS x, AVG((miny+maxy)/2) AS y, COUNT(*) AS n FROM recintos " \
          "WHERE provincia = ? AND municipio = ?"
    if pueblo.get("agregado") is not None:
        sql += " AND agregado = ?"
        args.append(pueblo["agregado"])
    row = conn.execute(sql, args).fetchone()
    if row and row["n"]:
        return {"lon": row["x"], "lat": row["y"]}
    params = {"provincia": pueblo["provincia"], "municipio": pueblo["municipio"]}
    if pueblo.get("agregado") is not None:
        params["agregado"] = pueblo["agregado"]
    try:
        r = _session.get(f"{API}/collections/{COLLECTION}/items",
                         params=dict(params, f="json", limit=50), timeout=TIMEOUT)
        r.raise_for_status()
        feats = r.json().get("features") or []
    except (requests.RequestException, ValueError) as e:
        raise SigpacError(f"No se puede conectar con SIGPAC: {e}") from e
    stored = [f for f in _store(feats) if _matches(f["properties"], params)]
    if not stored:
        return None
    xs, ys = [], []
    for f in stored:
        bb = bbox_of(f["geometry"])
        xs.append((bb[0] + bb[2]) / 2)
        ys.append((bb[1] + bb[3]) / 2)
    return {"lon": sum(xs) / len(xs), "lat": sum(ys) / len(ys)}
