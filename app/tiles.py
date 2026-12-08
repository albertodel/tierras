"""Proxy con caché en disco de las teselas del IGN (PNOA y mapa base).

Pasar las teselas por la Pi hace que sean del mismo origen que la app, lo que
permite guardarlas en el móvil para usarlas sin cobertura, y reduce peticiones
repetidas al IGN.
"""
import math
import os
import threading

import requests

from . import db

LAYERS = {
    # Ortofoto PNOA máxima actualidad (CC BY 4.0 · © IGN)
    "foto": {
        "url": "https://www.ign.es/wmts/pnoa-ma?service=WMTS&request=GetTile&version=1.0.0"
               "&Format=image/jpeg&layer=OI.OrthoimageCoverage&style=default"
               "&tilematrixset=GoogleMapsCompatible&TileMatrix={z}&TileRow={y}&TileCol={x}",
        "ext": "jpg", "mime": "image/jpeg", "maxz": 19,
    },
    # Mapa base del IGN (calles, caminos, nombres)
    "mapa": {
        "url": "https://www.ign.es/wmts/ign-base?service=WMTS&request=GetTile&version=1.0.0"
               "&Format=image/png&layer=IGNBaseTodo&style=default"
               "&tilematrixset=GoogleMapsCompatible&TileMatrix={z}&TileRow={y}&TileCol={x}",
        "ext": "png", "mime": "image/png", "maxz": 18,
    },
}

# Caché de teselas aparte de los datos, para poder excluirla de las copias de seguridad.
TILE_DIR = os.environ.get("TILE_DIR", os.path.join(db.DATA_DIR, "tiles"))
# Zona permitida para zoom alto (por defecto, provincia de Burgos y alrededores),
# para que el proxy no sirva como descarga libre de toda España.
REGION = [float(v) for v in os.environ.get("TILE_REGION", "-4.4,41.3,-2.5,43.4").split(",")]
FREE_ZOOM = 9   # por debajo de este zoom se sirve cualquier zona

_session = requests.Session()
_session.headers["User-Agent"] = "MisTierras/1.0 (uso particular, homelab)"
_locks = {}
_guard = threading.Lock()


class TileError(Exception):
    def __init__(self, status, msg):
        super().__init__(msg)
        self.status = status


def _tile_bounds(z, x, y):
    n = 2 ** z
    lon1 = x / n * 360 - 180
    lon2 = (x + 1) / n * 360 - 180
    lat1 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / n))))
    lat2 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    return lon1, lat1, lon2, lat2


def _allowed(z, x, y):
    if z < FREE_ZOOM:
        return True
    w, s, e, n = _tile_bounds(z, x, y)
    return not (e < REGION[0] or w > REGION[2] or n < REGION[1] or s > REGION[3])


def get_tile(layer, z, x, y):
    cfg = LAYERS.get(layer)
    if not cfg:
        raise TileError(404, "Capa desconocida")
    if z < 0 or z > cfg["maxz"] or not (0 <= x < 2 ** z and 0 <= y < 2 ** z):
        raise TileError(404, "Tesela fuera de rango")
    if not _allowed(z, x, y):
        raise TileError(404, "Fuera de la zona configurada")
    path = os.path.join(TILE_DIR, layer, str(z), str(x), f"{y}.{cfg['ext']}")
    if os.path.exists(path):
        return path, cfg["mime"]
    with _guard:
        lock = _locks.setdefault(path, threading.Lock())
    with lock:
        if os.path.exists(path):
            return path, cfg["mime"]
        try:
            r = _session.get(cfg["url"].format(z=z, x=x, y=y), timeout=20)
        except requests.RequestException as e:
            raise TileError(502, f"IGN no responde: {e}") from e
        ctype = r.headers.get("Content-Type", "")
        if r.status_code != 200 or not ctype.startswith("image/"):
            raise TileError(502 if r.status_code >= 500 else 404, "Tesela no disponible")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "wb") as fh:
            fh.write(r.content)
        os.replace(tmp, path)
    with _guard:
        _locks.pop(path, None)
    return path, cfg["mime"]
