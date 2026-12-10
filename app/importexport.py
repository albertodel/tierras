"""Importar tierras desde Excel/CSV y exportarlas (Excel, CSV, KML, GeoJSON)."""
import csv
import io
import json
import math
import re
import unicodedata
import xml.sax.saxutils as sax

from . import sigpac

MAX_FILAS = 2000

# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------


def normalizar(texto):
    """minúsculas, sin tildes ni signos: «Polígono Nº» -> «poligono n»."""
    t = unicodedata.normalize("NFD", str(texto or "").lower())
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def _sin_articulos(texto):
    return " ".join(w for w in normalizar(texto).split() if w not in ("de", "del", "la", "las", "el", "los", "y"))


def buscar_pueblo(nombre, pueblos):
    """Encuentra un pueblo de la configuración por nombre (tolera tildes y «de/del»)."""
    n = normalizar(nombre)
    if not n:
        return None
    for p in pueblos:
        if normalizar(p["nombre"]) == n:
            return p
    s = _sin_articulos(nombre)
    for p in pueblos:
        if _sin_articulos(p["nombre"]) == s:
            return p
    return None


def _decimal(v):
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v)
    try:
        return float(str(v).strip().replace(".", "").replace(",", ".")) if "," in str(v) else float(str(v).strip())
    except ValueError:
        return None


def _entero(v):
    if v is None:
        return None
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return int(v) if float(v).is_integer() else None
    m = re.fullmatch(r"\s*0*(\d+)(?:[.,]0+)?\s*", str(v))
    return int(m.group(1)) if m else None


# ---------------------------------------------------------------------------
# Lectura del fichero
# ---------------------------------------------------------------------------

SINONIMOS = {
    "pueblo": ("pueblo", "municipio", "localidad", "termino", "termino municipal", "pueblo municipio"),
    "poligono": ("poligono", "pol", "polig", "n poligono", "num poligono", "poligono n"),
    "parcela": ("parcela", "par", "parc", "n parcela", "num parcela", "parcela n"),
    "recinto": ("recinto", "rec", "recintos", "n recinto"),
    "nombre": ("nombre", "paraje", "denominacion", "finca", "nombre tierra", "sitio"),
    "titular": ("titular", "propietario", "dueno", "titularidad"),
    "refcat": ("referencia catastral", "ref catastral", "refcat", "referencia", "rc", "ref cat"),
    "cultivo": ("cultivo", "siembra", "sembrado", "producto", "cultivo campana"),
    "cultivable": ("superficie cultivable", "sup cultivable", "cultivable", "ha cultivables", "superficie util"),
}


def _columna(cabecera):
    h = normalizar(cabecera)
    for campo, nombres in SINONIMOS.items():
        if h in nombres:
            return campo
    return None


def _tablas(nombre_fichero, datos):
    """Devuelve [(nombre_hoja, filas)] con las filas como listas de valores."""
    if nombre_fichero.lower().endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook
        try:
            wb = load_workbook(io.BytesIO(datos), read_only=True, data_only=True)
        except Exception as e:  # noqa: BLE001
            raise ValueError("No se puede leer el Excel. Guárdalo como .xlsx y vuelve a probar.") from e
        out = []
        for ws in wb.worksheets:
            out.append((ws.title, [list(r) for r in ws.iter_rows(values_only=True)]))
        return out
    if nombre_fichero.lower().endswith((".csv", ".txt")):
        for enc in ("utf-8-sig", "cp1252", "latin-1"):
            try:
                texto = datos.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        try:
            dialecto = csv.Sniffer().sniff(texto[:4096], delimiters=";,\t")
        except csv.Error:
            dialecto = csv.excel
            dialecto.delimiter = ";"
        return [("", list(csv.reader(io.StringIO(texto), dialecto)))]
    raise ValueError("Formato no admitido: usa un Excel (.xlsx) o un CSV.")


def leer_fichero(nombre_fichero, datos):
    """Lee las filas de tierras. Cada hoja puede tener su propia cabecera; si no hay
    columna de pueblo, se usa el nombre de la hoja."""
    filas, avisos = [], []
    for hoja, rows in _tablas(nombre_fichero, datos):
        cab_idx, cols = None, {}
        for i, row in enumerate(rows[:15]):
            c = {}
            for j, v in enumerate(row):
                campo = _columna(v)
                if campo and campo not in c:
                    c[campo] = j
            if ("poligono" in c and "parcela" in c) or "refcat" in c:
                cab_idx, cols = i, c
                break
        if cab_idx is None:
            if any(any(v not in (None, "") for v in r) for r in rows):
                avisos.append(f"Hoja «{hoja or 'CSV'}»: no se encuentran las columnas Polígono y Parcela (ni Referencia catastral).")
            continue
        for i, row in enumerate(rows[cab_idx + 1:], start=cab_idx + 2):
            get = lambda campo: row[cols[campo]] if campo in cols and cols[campo] < len(row) else None  # noqa: E731
            valores = [v for v in row if v not in (None, "")]
            if not valores:
                continue
            if any("total" in normalizar(v) for v in valores if isinstance(v, str)):
                continue
            pol, par = _entero(get("poligono")), _entero(get("parcela"))
            rc = re.sub(r"\s", "", str(get("refcat") or "")).upper()
            if (pol is None or par is None) and re.fullmatch(r"\d{5}[A-Z]\d{8}", rc[:14]):
                # Referencia catastral de rústica: PP MMM S PPP PPPPP
                pol, par = int(rc[6:9]), int(rc[9:14])
            fila = {"hoja": hoja, "fila": i, "pueblo": str(get("pueblo") or hoja or "").strip(),
                    "poligono": pol, "parcela": par, "recinto": _entero(get("recinto")),
                    "nombre": str(get("nombre") or "").strip()[:80],
                    "titular": str(get("titular") or "").strip()[:60],
                    "cultivo": str(get("cultivo") or "").strip()[:40],
                    "cultivable": _decimal(get("cultivable"))}
            if pol is None or par is None:
                fila["error"] = "Falta el polígono o la parcela."
            filas.append(fila)
            if len(filas) >= MAX_FILAS:
                avisos.append(f"Solo se leen las primeras {MAX_FILAS} filas.")
                return filas, avisos
    return filas, avisos


# ---------------------------------------------------------------------------
# Búsqueda en SIGPAC de cada fila
# ---------------------------------------------------------------------------

def buscar_fila(fila, pueblos, marcadas):
    """`marcadas`: {key: owner_id} de las tierras ya marcadas (no borradas)."""
    base = {"hoja": fila.get("hoja"), "fila": fila.get("fila")}
    if fila.get("error"):
        return {**base, "estado": "error", "mensaje": fila["error"], "features": []}
    pueblo = buscar_pueblo(fila.get("pueblo"), pueblos)
    if not pueblo:
        return {**base, "estado": "sin_pueblo", "features": [],
                "mensaje": f"El pueblo «{fila.get('pueblo') or '?'}» no está en la lista de pueblos."}
    try:
        pol, par = int(fila["poligono"]), int(fila["parcela"])
    except (KeyError, TypeError, ValueError):
        return {**base, "estado": "error", "mensaje": "Polígono o parcela no válidos.", "features": []}
    try:
        fc = sigpac.buscar(pueblo, pol, par)
    except sigpac.SigpacError as e:
        return {**base, "estado": "error", "mensaje": str(e), "features": []}
    feats = fc["features"]
    if fila.get("recinto"):
        feats = [f for f in feats if f["properties"]["recinto"] == int(fila["recinto"])]
    if not feats:
        return {**base, "estado": "no_encontrada", "features": [],
                "mensaje": f"No está en SIGPAC: {pueblo['nombre']}, polígono {pol}, parcela {par}"
                           + (f", recinto {fila['recinto']}" if fila.get("recinto") else "") + "."}
    grupos = {(f["properties"]["agregado"], f["properties"]["zona"]) for f in feats}
    if len(grupos) > 1:
        lista = ", ".join(f"agregado {a} zona {z}" for a, z in sorted(grupos))
        return {**base, "estado": "varias", "features": [],
                "mensaje": f"Hay varias parcelas con ese número en {pueblo['nombre']} ({lista}). "
                           "Añade el agregado al pueblo en «Pueblos»."}
    duenos = {marcadas.get(f["id"]) for f in feats} - {None}
    estado = "ok"
    if duenos:
        estado = "ya" if duenos == {"yo"} else "ajena"
    return {**base, "estado": estado, "pueblo": pueblo["nombre"], "features": feats,
            "ha": round(sum(f["properties"]["ha"] for f in feats), 4),
            "mensaje": {"ya": "Ya la tienes marcada.",
                        "ajena": "Ya la tiene marcada otro usuario."}.get(estado, "")}


# ---------------------------------------------------------------------------
# Medidas para exportar
# ---------------------------------------------------------------------------

def _polys(geom):
    return [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]


def _lat_media(geoms):
    ys = [y for g in geoms for poly in _polys(g) for ring in poly for _, y in ring]
    return sum(ys) / len(ys) if ys else 0


def _segmentos(geom, kx):
    out = []
    for poly in _polys(geom):
        for ring in poly:
            for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
                if (x1, y1) != (x2, y2):
                    out.append((x1 * kx, y1 * 110540, x2 * kx, y2 * 110540))
    return out


def perimetro_m(geoms):
    """Perímetro exterior del conjunto de recintos (sin contar las lindes interiores)."""
    if not geoms:
        return 0.0
    kx = 111320 * math.cos(math.radians(_lat_media(geoms)))
    segs = [_segmentos(g, kx) for g in geoms]
    total = sum(math.hypot(x2 - x1, y2 - y1) for s in segs for x1, y1, x2, y2 in s)
    tol = 0.5
    for i in range(len(segs)):
        for j in range(i + 1, len(segs)):
            for ax1, ay1, ax2, ay2 in segs[i]:
                L = math.hypot(ax2 - ax1, ay2 - ay1)
                if L < 0.05:
                    continue
                ux, uy = (ax2 - ax1) / L, (ay2 - ay1) / L
                for bx1, by1, bx2, by2 in segs[j]:
                    if (max(bx1, bx2) < min(ax1, ax2) - tol or min(bx1, bx2) > max(ax1, ax2) + tol
                            or max(by1, by2) < min(ay1, ay2) - tol or min(by1, by2) > max(ay1, ay2) + tol):
                        continue
                    if abs((bx1 - ax1) * uy - (by1 - ay1) * ux) > tol or abs((bx2 - ax1) * uy - (by2 - ay1) * ux) > tol:
                        continue
                    s1 = (bx1 - ax1) * ux + (by1 - ay1) * uy
                    s2 = (bx2 - ax1) * ux + (by2 - ay1) * uy
                    solape = min(L, max(s1, s2)) - max(0, min(s1, s2))
                    if solape > 0:
                        total -= 2 * solape
    return round(total, 1)


def _dentro(x, y, poly):
    dentro = False
    for ring in poly:
        for (xi, yi), (xj, yj) in zip(ring, ring[-1:] + ring[:-1]):
            if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
                dentro = not dentro
    return dentro


def punto_interior(geom):
    poly = max(_polys(geom), key=lambda p: len(p[0]))
    ring = poly[0]
    a2 = ax = ay = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        c = x1 * y2 - x2 * y1
        a2 += c
        ax += (x1 + x2) * c
        ay += (y1 + y2) * c
    candidatos = [(ax / (3 * a2), ay / (3 * a2))] if a2 else []
    candidatos += [((ring[0][0] + p[0]) / 2, (ring[0][1] + p[1]) / 2) for p in ring[1:-1]]
    x, y = next((c for c in candidatos if _dentro(c[0], c[1], poly)), ring[0])
    return y, x


def utm(lat, lon):
    zona = int((lon + 180) // 6) + 1
    a, f, k0 = 6378137.0, 1 / 298.257223563, 0.9996
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)
    phi, lam = math.radians(lat), math.radians(lon)
    lam0 = math.radians((zona - 1) * 6 - 180 + 3)
    N = a / math.sqrt(1 - e2 * math.sin(phi) ** 2)
    T, C, A = math.tan(phi) ** 2, ep2 * math.cos(phi) ** 2, math.cos(phi) * (lam - lam0)
    M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
             - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * phi)
             + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * phi)
             - (35 * e2 ** 3 / 3072) * math.sin(6 * phi))
    x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T ** 2 + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000
    y = k0 * (M + N * math.tan(phi) * (A ** 2 / 2 + (5 - T + 9 * C + 4 * C ** 2) * A ** 4 / 24
                                       + (61 - 58 * T + T ** 2 + 600 * C - 330 * ep2) * A ** 6 / 720))
    return zona, round(x), round(y + (10000000 if lat < 0 else 0))


# ---------------------------------------------------------------------------
# Exportación
# ---------------------------------------------------------------------------

CAMPOS = [  # (clave, título, por defecto)
    ("pueblo", "Pueblo", True),
    ("poligono", "Polígono", True),
    ("parcela", "Parcela", True),
    ("recintos", "Recinto(s)", True),
    ("nombre", "Nombre", True),
    ("dueno", "Dueño", True),
    ("superficie_ha", "Superficie SIGPAC (ha)", True),
    ("cultivable_ha", "Superficie cultivable (ha)", True),
    ("cultivo", "Cultivo", True),
    ("perimetro_m", "Perímetro (m)", True),
    ("ref_sigpac", "Referencia SIGPAC", False),
    ("lat", "Latitud", False),
    ("lon", "Longitud", False),
    ("utm_x", "UTM X (ETRS89 30N)", False),
    ("utm_y", "UTM Y (ETRS89 30N)", False),
    ("pendiente", "Pendiente media (%)", False),
    ("altitud", "Altitud (m)", False),
    ("notas", "Nº de notas", False),
    ("ultima_nota", "Última nota", False),
]
TITULOS = {k: t for k, t, _ in CAMPOS}


def filas_exportacion(parcelas, notas, agrupar="tierra", campana="", nombres_cultivo=None):
    """`parcelas`: dicts con key, nombre, titular, pueblo, props, geom, ha, owner_name.
    `notas`: dicts con parcela_key, fecha, texto. Devuelve (filas, geometrías)."""
    grupos = {}
    for p in parcelas:
        pr = p["props"]
        if agrupar == "recinto":
            k = p["key"]
        else:
            k = (pr["provincia"], pr["municipio"], pr["agregado"], pr["zona"], pr["poligono"], pr["parcela"], p.get("owner_name"))
        grupos.setdefault(k, []).append(p)
    notas_por_key = {}
    for n in notas:
        if n.get("parcela_key"):
            notas_por_key.setdefault(n["parcela_key"], []).append(n)
    filas = []
    for recs in grupos.values():
        recs.sort(key=lambda r: r["props"]["recinto"])
        pr = recs[0]["props"]
        geoms = [r["geom"] for r in recs]
        ha = round(sum(r["ha"] or 0 for r in recs), 4)
        mayor = max(recs, key=lambda r: r["ha"] or 0)
        lat, lon = punto_interior(mayor["geom"])
        _, ux, uy = utm(lat, lon)
        pend = [(r["props"].get("pendiente_media"), r["ha"] or 0) for r in recs if r["props"].get("pendiente_media") is not None]
        alt = [(r["props"].get("altitud"), r["ha"] or 0) for r in recs if r["props"].get("altitud") is not None]
        media = lambda pares: round(sum(v * w for v, w in pares) / sum(w for _, w in pares), 1) if pares and sum(w for _, w in pares) else None  # noqa: E731
        ns = sorted((n for r in recs for n in notas_por_key.get(r["key"], [])), key=lambda n: n["fecha"])
        ref = f"{pr['provincia']}:{pr['municipio']}:{pr['agregado']}:{pr['zona']}:{pr['poligono']}:{pr['parcela']}"
        if agrupar == "recinto":
            ref += f":{pr['recinto']}"
        cult = sorted({(r.get("cultivos") or {}).get(campana) for r in recs} - {None})
        nombres_cultivo = nombres_cultivo or {}
        filas.append({
            "cultivable_ha": round(sum((r["sup_cultivable"] if r.get("sup_cultivable") is not None else (r["ha"] or 0))
                                       for r in recs), 4),
            "cultivo": ", ".join(nombres_cultivo.get(c, c) for c in cult),
            "pueblo": recs[0].get("pueblo") or "",
            "poligono": pr["poligono"], "parcela": pr["parcela"],
            "recintos": ", ".join(str(r["props"]["recinto"]) for r in recs),
            "nombre": next((r["nombre"] for r in recs if r.get("nombre")), ""),
            "dueno": recs[0].get("owner_name") or "",
            "superficie_ha": ha,
            "perimetro_m": perimetro_m(geoms),
            "ref_sigpac": ref,
            "lat": round(lat, 6), "lon": round(lon, 6), "utm_x": ux, "utm_y": uy,
            "pendiente": media(pend), "altitud": media(alt),
            "notas": len(ns),
            "ultima_nota": f"{ns[-1]['fecha']}: {ns[-1]['texto'][:200]}" if ns else "",
            "_geoms": geoms,
        })
    filas.sort(key=lambda f: (normalizar(f["pueblo"]), f["poligono"], f["parcela"], f["recintos"]))
    return filas


def a_xlsx(filas, campos):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    wb = Workbook()
    ws = wb.active
    ws.title = "Tierras"
    ws.append([TITULOS[c] for c in campos])
    for cell in ws[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="2F6B31")
        cell.alignment = Alignment(vertical="center", wrap_text=True)
    for f in filas:
        ws.append([f[c] for c in campos])
    formatos = {"superficie_ha": "0.0000", "cultivable_ha": "0.0000", "perimetro_m": "#,##0", "utm_x": "0", "utm_y": "0", "lat": "0.000000", "lon": "0.000000"}
    for j, c in enumerate(campos, start=1):
        letra = get_column_letter(j)
        ancho = max(len(TITULOS[c]), *(len(str(f[c])) for f in filas)) if filas else len(TITULOS[c])
        ws.column_dimensions[letra].width = min(max(10, ancho + 2), 60)
        if c in formatos:
            for row in ws.iter_rows(min_row=2, min_col=j, max_col=j):
                row[0].number_format = formatos[c]
    fila_total = len(filas) + 2
    for col in ("superficie_ha", "cultivable_ha"):
        if col in campos and filas:
            j = campos.index(col) + 1
            letra = get_column_letter(j)
            ws.cell(row=fila_total, column=1, value="TOTAL").font = Font(bold=True)
            celda = ws.cell(row=fila_total, column=j, value=f"=SUM({letra}2:{letra}{fila_total - 1})")
            celda.font = Font(bold=True)
            celda.number_format = "0.0000"
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(campos))}{len(filas) + 1}"
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def a_csv(filas, campos):
    out = io.StringIO()
    w = csv.writer(out, delimiter=";")
    w.writerow([TITULOS[c] for c in campos])
    for f in filas:
        w.writerow([str(f[c]).replace(".", ",") if isinstance(f[c], float) else f[c] for c in campos])
    return out.getvalue().encode("utf-8-sig")   # con BOM: Excel en español lo abre bien


def a_geojson(filas, campos):
    feats = []
    for f in filas:
        polys = [p for g in f["_geoms"] for p in _polys(g)]
        geom = {"type": "Polygon", "coordinates": polys[0]} if len(polys) == 1 else {"type": "MultiPolygon", "coordinates": polys}
        feats.append({"type": "Feature", "properties": {TITULOS[c]: f[c] for c in campos}, "geometry": geom})
    return json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False).encode()


def a_kml(filas, campos):
    esc = sax.escape
    partes = ['<?xml version="1.0" encoding="UTF-8"?>',
              '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Mis Tierras</name>',
              '<Style id="tierra"><LineStyle><color>ff00e1ff</color><width>3</width></LineStyle>'
              '<PolyStyle><color>4000e1ff</color></PolyStyle></Style>']
    for f in filas:
        nombre = f["nombre"] or f"{f['pueblo']} · Pol. {f['poligono']} · Parc. {f['parcela']}"
        datos = "".join(f'<Data name="{esc(TITULOS[c])}"><value>{esc(str(f[c]))}</value></Data>' for c in campos)
        geoms = []
        for g in f["_geoms"]:
            for poly in _polys(g):
                anillos = []
                for i, ring in enumerate(poly):
                    coords = " ".join(f"{x:.7f},{y:.7f},0" for x, y in ring)
                    tag = "outerBoundaryIs" if i == 0 else "innerBoundaryIs"
                    anillos.append(f"<{tag}><LinearRing><coordinates>{coords}</coordinates></LinearRing></{tag}>")
                geoms.append(f"<Polygon>{''.join(anillos)}</Polygon>")
        partes.append(f"<Placemark><name>{esc(nombre)}</name><styleUrl>#tierra</styleUrl>"
                      f"<ExtendedData>{datos}</ExtendedData><MultiGeometry>{''.join(geoms)}</MultiGeometry></Placemark>")
    partes.append("</Document></kml>")
    return "".join(partes).encode()


def plantilla_xlsx():
    from openpyxl import Workbook
    from openpyxl.styles import Font
    wb = Workbook()
    ws = wb.active
    ws.title = "Tierras"
    ws.append(["Pueblo", "Polígono", "Parcela", "Recinto", "Nombre", "Cultivo", "Superficie cultivable"])
    for c in ws[1]:
        c.font = Font(bold=True)
    ws.append(["Huerta de Rey", 5, 12, None, "La Hoya", "Trigo", 1.75])
    ws.append(["Brazacorta", 1, 7, 2, "El Monte", "Barbecho", None])
    ws2 = wb.create_sheet("Instrucciones")
    for linea in [
        "Una fila por tierra. Pueblo, Polígono y Parcela son obligatorios.",
        "Recinto es opcional: si se deja vacío, se marcan todos los recintos de la parcela.",
        "Cultivo (opcional) es el de la campaña actual: trigo, cebada, avena, barbecho, girasol...",
        "Superficie cultivable (opcional) en hectáreas; si se deja vacía se usa la de SIGPAC.",
        "Si el Excel tiene una hoja por pueblo, se puede quitar la columna Pueblo: se usa el nombre de la hoja.",
        "En lugar de Polígono y Parcela se puede poner una columna «Referencia catastral» (14 caracteres de rústica).",
        "Las filas con la palabra «Total» se ignoran.",
    ]:
        ws2.append([linea])
    ws2.column_dimensions["A"].width = 100
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
