"""Proxy con caché en disco de las teselas del IGN (PNOA y mapa base).

Pasar las teselas por la Pi hace que sean del mismo origen que la app, lo que
permite guardarlas en el móvil para usarlas sin cobertura, y reduce peticiones
repetidas al IGN.
"""
import io
import math
import os
import threading
import time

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
    # Parcelas del Catastro (WMS de la Dirección General del Catastro). Se pide
    # cada tesela como un GetMap de 256x256 y se guarda 30 días, porque cambia.
    "catastro": {
        "wms": os.environ.get("CATASTRO_WMS", "https://ovc.catastro.meh.es/Cartografia/WMS/ServidorWMS.aspx"),
        "layers": os.environ.get("CATASTRO_LAYERS", "Catastro"),
        "ext": "png", "mime": "image/png", "maxz": 19, "minz": 15, "ttl_days": 30,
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


def _wms_url(cfg, z, x, y):
    w, s, e, n = _tile_bounds(z, x, y)
    # WMS 1.1.1 con EPSG:4326 (lon, lat). A estos zooms la diferencia con la
    # proyección del mapa dentro de una tesela es inapreciable.
    return (f"{cfg['wms']}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&SRS=EPSG:4326"
            f"&BBOX={w:.8f},{s:.8f},{e:.8f},{n:.8f}&WIDTH=256&HEIGHT=256"
            f"&LAYERS={cfg['layers']}&STYLES=&FORMAT=image/png&TRANSPARENT=TRUE")


def _transparente(data):
    """Si el PNG llega con fondo blanco opaco, vuelve transparente el blanco."""
    try:
        from PIL import Image, ImageChops
        img = Image.open(io.BytesIO(data)).convert("RGBA")
        r, g, b, a = img.split()
        casi_blanco = [c.point(lambda v: 255 if v > 245 else 0) for c in (r, g, b)]
        blanco = ImageChops.multiply(ImageChops.multiply(casi_blanco[0], casi_blanco[1]), casi_blanco[2])
        img.putalpha(ImageChops.subtract(a, blanco))
        out = io.BytesIO()
        img.save(out, "PNG", optimize=True)
        return out.getvalue()
    except Exception:  # noqa: BLE001
        return data


def _fresh(path, cfg):
    if not os.path.exists(path):
        return False
    ttl = cfg.get("ttl_days")
    return not ttl or time.time() - os.path.getmtime(path) < ttl * 86400


def get_tile(layer, z, x, y):
    cfg = LAYERS.get(layer)
    if not cfg:
        raise TileError(404, "Capa desconocida")
    if z < cfg.get("minz", 0) or z > cfg["maxz"] or not (0 <= x < 2 ** z and 0 <= y < 2 ** z):
        raise TileError(404, "Tesela fuera de rango")
    if not _allowed(z, x, y):
        raise TileError(404, "Fuera de la zona configurada")
    path = os.path.join(TILE_DIR, layer, str(z), str(x), f"{y}.{cfg['ext']}")
    if _fresh(path, cfg):
        return path, cfg["mime"]
    with _guard:
        lock = _locks.setdefault(path, threading.Lock())
    with lock:
        if _fresh(path, cfg):
            return path, cfg["mime"]
        url = _wms_url(cfg, z, x, y) if "wms" in cfg else cfg["url"].format(z=z, x=x, y=y)
        try:
            r = _session.get(url, timeout=20)
        except requests.RequestException as e:
            if os.path.exists(path):      # mejor una copia vieja que nada
                return path, cfg["mime"]
            raise TileError(502, f"El servidor de mapas no responde: {e}") from e
        ctype = r.headers.get("Content-Type", "")
        if r.status_code != 200 or not ctype.startswith("image/"):
            if os.path.exists(path):
                return path, cfg["mime"]
            raise TileError(502 if r.status_code >= 500 else 404, "Tesela no disponible")
        data = _transparente(r.content) if "wms" in cfg else r.content
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "wb") as fh:
            fh.write(data)
        os.replace(tmp, path)
    with _guard:
        _locks.pop(path, None)
    return path, cfg["mime"]
