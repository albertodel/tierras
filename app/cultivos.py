"""Catálogo de cultivos y campañas agrícolas (de septiembre a agosto)."""
import datetime
import re

from .importexport import normalizar

# (código, nombre, color en el mapa)
CULTIVOS = [
    ("trigo", "Trigo", "#ffa000"),
    ("cebada", "Cebada", "#9ccc65"),
    ("avena", "Avena", "#ffcc80"),
    ("centeno", "Centeno", "#a1887f"),
    ("triticale", "Triticale", "#bf360c"),
    ("maiz", "Maíz", "#fdd835"),
    ("girasol", "Girasol", "#ff7043"),
    ("colza", "Colza", "#e6ee9c"),
    ("guisante", "Guisante", "#66bb6a"),
    ("veza", "Veza", "#26a69a"),
    ("yeros", "Yeros", "#4db6ac"),
    ("alfalfa", "Alfalfa", "#2e7d32"),
    ("vinedo", "Viñedo", "#8e24aa"),
    ("barbecho", "Barbecho", "#8d6e63"),
    ("pastos", "Pastos / erial", "#bdbdbd"),
    ("otro", "Otro", "#78909c"),
]
CODIGOS = {c for c, _, _ in CULTIVOS}
NOMBRES = {c: n for c, n, _ in CULTIVOS}
CAMPANA_RE = re.compile(r"^\d{4}/\d{2}$")


def campana_actual(hoy=None):
    hoy = hoy or datetime.date.today()
    y = hoy.year if hoy.month >= 9 else hoy.year - 1
    return f"{y}/{(y + 1) % 100:02d}"


def desde_texto(texto):
    """«Trigo blando» -> trigo; «BARBECHO» -> barbecho; desconocido -> otro."""
    t = normalizar(texto)
    if not t:
        return None
    for codigo, nombre, _ in CULTIVOS:
        if t == codigo or t == normalizar(nombre):
            return codigo
    for codigo, nombre, _ in CULTIVOS:
        if codigo != "otro" and (codigo in t.split() or normalizar(nombre).split()[0] in t.split()):
            return codigo
    return "otro"


def limpiar(cultivos):
    """Valida el diccionario {campaña: código} que llega del móvil."""
    out = {}
    if not isinstance(cultivos, dict):
        return out
    for campana, codigo in list(cultivos.items())[:40]:
        if CAMPANA_RE.match(str(campana)) and codigo in CODIGOS:
            out[str(campana)] = codigo
    return out
