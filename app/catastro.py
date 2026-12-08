"""Consulta de parcelas del Catastro por coordenadas (servicios públicos y gratuitos de la DGC).

1. Consulta_RCCOOR (OVCCoordenadas): referencia catastral y descripción del punto.
2. WFS INSPIRE CP (GetParcel): geometría y superficie de la parcela.
3. Consulta_DNPRC (OVCCallejero): datos no protegidos; en rústica, las subparcelas
   con su cultivo y superficie. Si falla, se devuelve el resto igualmente.
"""
import json
import logging
import os
import re
import xml.etree.ElementTree as ET

import requests

from . import db

log = logging.getLogger("tierras.catastro")

OVC = os.environ.get("CATASTRO_OVC", "https://ovc.catastro.meh.es/ovcservweb/OVCSWLocalizacionRC")
WFS = os.environ.get("CATASTRO_WFS", "https://ovc.catastro.meh.es/INSPIRE/wfsCP.aspx")
CACHE_MS = 30 * 86400 * 1000
TIMEOUT = 25
REFCAT_RE = re.compile(r"^[0-9A-Z]{14}$")

_session = requests.Session()
_session.headers["User-Agent"] = "MisTierras/1.0 (uso particular, homelab)"


class CatastroError(Exception):
    pass


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def _find_all(root, name):
    return [e for e in root.iter() if _local(e.tag) == name]


def _text(root, name):
    for e in root.iter():
        if _local(e.tag) == name and e.text and e.text.strip():
            return e.text.strip()
    return None


def _get_xml(url, params):
    try:
        r = _session.get(url, params=params, timeout=TIMEOUT)
    except requests.RequestException as e:
        raise CatastroError(f"No se puede conectar con el Catastro: {e}") from e
    if r.status_code != 200:
        raise CatastroError(f"El Catastro respondió {r.status_code}")
    try:
        return ET.fromstring(r.content)
    except ET.ParseError as e:
        raise CatastroError("Respuesta del Catastro no válida") from e


def _error_ovc(root):
    """Los servicios OVC devuelven los errores dentro del XML (lerr/err/des)."""
    for err in _find_all(root, "err"):
        des = _text(err, "des")
        if des:
            return des
    return None


# --- 1. Referencia catastral por coordenadas -----------------------------------

def refcat_por_punto(lat, lon):
    root = _get_xml(f"{OVC}/OVCCoordenadas.asmx/Consulta_RCCOOR",
                    {"SRS": "EPSG:4326", "Coordenada_X": f"{lon:.7f}", "Coordenada_Y": f"{lat:.7f}"})
    pc1, pc2 = _text(root, "pc1"), _text(root, "pc2")
    if not pc1 or not pc2:
        msg = _error_ovc(root) or "No hay parcela catastral en ese punto."
        raise CatastroError(msg.capitalize() if msg.isupper() else msg)
    return (pc1 + pc2).upper(), _text(root, "ldt") or ""


# --- 2. Geometría (GML del WFS INSPIRE) -------------------------------------------

def _coords(poslist):
    nums = [float(v) for v in poslist.split()]
    pares = list(zip(nums[0::2], nums[1::2]))
    if not pares:
        return []
    # EPSG:4326 en GML 3.2 va como lat lon; en España lat ∈ [27, 44] y lon ∈ [-19, 5].
    a, b = pares[0]
    if 27 <= a <= 44.5 and -19 <= b <= 5:
        pares = [(y, x) for x, y in pares]
    ring = [[round(x, 7), round(y, 7)] for x, y in pares]
    if ring[0] != ring[-1]:
        ring.append(ring[0])
    return ring


def _poligonos_gml(root):
    polys = []
    for patch in [e for e in root.iter() if _local(e.tag) in ("PolygonPatch", "Polygon")]:
        exterior = [e for e in patch if _local(e.tag) == "exterior"]
        if not exterior:
            continue
        rings = []
        for part in exterior + [e for e in patch if _local(e.tag) == "interior"]:
            pl = _text(part, "posList")
            if pl:
                rings.append(_coords(pl))
        if rings and len(rings[0]) >= 4:
            polys.append(rings)
    return polys


def geometria(refcat):
    root = _get_xml(WFS, {"service": "wfs", "version": "2.0.0", "request": "getfeature",
                          "STOREDQUERIE_ID": "GetParcel", "srsname": "EPSG:4326", "REFCAT": refcat})
    polys = _poligonos_gml(root)
    if not polys:
        raise CatastroError("El Catastro no ha devuelto la geometría de la parcela.")
    geom = {"type": "Polygon", "coordinates": polys[0]} if len(polys) == 1 else \
        {"type": "MultiPolygon", "coordinates": polys}
    area = _text(root, "areaValue")
    return geom, (float(area) if area else None)


# --- 3. Datos no protegidos: subparcelas de rústica ------------------------------

def subparcelas(refcat):
    root = _get_xml(f"{OVC}/OVCCallejero.asmx/Consulta_DNPRC",
                    {"Provincia": "", "Municipio": "", "RC": refcat})
    out = []
    for spr in _find_all(root, "spr"):
        cultivo = _text(spr, "dcc")
        sup = _text(spr, "ssp")
        if not cultivo and not sup:
            continue
        out.append({"codigo": _text(spr, "cspr") or "", "cultivo": (cultivo or "").capitalize(),
                    "intensidad": _text(spr, "ip") or "", "superficie_m2": float(sup) if sup else None})
    return out


# --- Consulta completa con caché ------------------------------------------------------

def _init_cache():
    db.connect().execute("CREATE TABLE IF NOT EXISTS catastro (refcat TEXT PRIMARY KEY, data TEXT NOT NULL,"
                         " fetched_at INTEGER NOT NULL)")


def por_refcat(refcat, descripcion=""):
    refcat = refcat.upper()
    if not REFCAT_RE.match(refcat):
        raise CatastroError("Referencia catastral no válida.")
    _init_cache()
    conn = db.connect()
    row = conn.execute("SELECT data, fetched_at FROM catastro WHERE refcat = ?", (refcat,)).fetchone()
    if row and db.now_ms() - row["fetched_at"] < CACHE_MS:
        return json.loads(row["data"])
    geom, area = geometria(refcat)
    try:
        subs = subparcelas(refcat)
    except CatastroError as e:
        log.info("Sin subparcelas para %s: %s", refcat, e)
        subs = []
    data = {"refcat": refcat, "descripcion": descripcion, "superficie_m2": area, "geometry": geom,
            "subparcelas": subs,
            "sede": f"https://www1.sedecatastro.gob.es/CYCBienInmueble/OVCListaBienes.aspx?rc1={refcat[:7]}&rc2={refcat[7:]}"}
    conn.execute("INSERT INTO catastro(refcat, data, fetched_at) VALUES (?, ?, ?) ON CONFLICT(refcat) DO UPDATE"
                 " SET data = excluded.data, fetched_at = excluded.fetched_at",
                 (refcat, json.dumps(data, ensure_ascii=False), db.now_ms()))
    conn.commit()
    return data


def por_punto(lat, lon):
    refcat, ldt = refcat_por_punto(lat, lon)
    data = por_refcat(refcat, ldt)
    if ldt and not data.get("descripcion"):
        data["descripcion"] = ldt
    return data
