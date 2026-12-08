"""Pruebas de la API con SIGPAC e IGN simulados (no salen a internet)."""
import importlib
import json
import os
import sys
import uuid

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def square(x, y, d=0.001):
    return {"type": "Polygon", "coordinates": [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]]}


FAKE = [
    {"type": "Feature", "id": 1, "geometry": square(-3.500, 41.800),
     "properties": {"dn_pk": 1, "provincia": 9, "municipio": 174, "agregado": 0, "zona": 0,
                    "poligono": 5, "parcela": 12, "recinto": 1, "pendiente_media": 3.1, "altitud": 900}},
    {"type": "Feature", "id": 2, "geometry": square(-3.4985, 41.8005),
     "properties": {"dn_pk": 2, "provincia": 9, "municipio": 174, "agregado": 0, "zona": 0,
                    "poligono": 5, "parcela": 12, "recinto": 2, "pendiente_media": 2.0, "altitud": 905}},
    {"type": "Feature", "id": 3, "geometry": square(-3.6, 41.75),
     "properties": {"dn_pk": 3, "provincia": 9, "municipio": 55, "agregado": 0, "zona": 0,
                    "poligono": 1, "parcela": 7, "recinto": 1, "pendiente_media": 1.0, "altitud": 850}},
]


RCCOOR_XML = b"""<?xml version="1.0" encoding="utf-8"?>
<consulta_coordenadas xmlns="http://www.catastro.meh.es/"><control><cucoor>1</cucoor><cuerr>0</cuerr></control>
<coordenadas><coord><pc><pc1>09174A0</pc1><pc2>0500012</pc2></pc><geo><xcen>-3.5</xcen><ycen>41.8</ycen><srs>EPSG:4326</srs></geo>
<ldt>Pol\xc3\xadgono 5 Parcela 12 LA HOYA. HUERTA DE REY (BURGOS)</ldt></coord></coordenadas></consulta_coordenadas>"""

GML_XML = b"""<?xml version="1.0" encoding="ISO-8859-1"?>
<gml:FeatureCollection xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:cp="http://inspire.ec.europa.eu/schemas/cp/4.0">
<gml:featureMember><cp:CadastralParcel gml:id="ES.SDGC.CP.09174A00500012"><cp:areaValue uom="m2">9245</cp:areaValue>
<cp:geometry><gml:MultiSurface><gml:surfaceMember><gml:Surface><gml:patches><gml:PolygonPatch>
<gml:exterior><gml:LinearRing><gml:posList srsDimension="2">41.8 -3.5 41.8 -3.499 41.801 -3.499 41.801 -3.5 41.8 -3.5</gml:posList></gml:LinearRing></gml:exterior>
</gml:PolygonPatch></gml:patches></gml:Surface></gml:surfaceMember></gml:MultiSurface></cp:geometry>
<cp:nationalCadastralReference>09174A00500012</cp:nationalCadastralReference></cp:CadastralParcel></gml:featureMember></gml:FeatureCollection>"""

DNPRC_XML = b"""<?xml version="1.0" encoding="utf-8"?>
<consulta_dnp xmlns="http://www.catastro.meh.es/"><bico><bi><ldt>LA HOYA</ldt></bi>
<lspr><spr><cspr>a</cspr><dspr><ccc>C-</ccc><dcc>LABOR O LABRADIO SECANO</dcc><ip>02</ip><ssp>9000</ssp></dspr></spr>
<spr><cspr>b</cspr><dspr><ccc>E-</ccc><dcc>PASTOS</dcc><ip>00</ip><ssp>245</ssp></dspr></spr></lspr></bico></consulta_dnp>"""

RCCOOR_ERROR = b"""<consulta_coordenadas xmlns="http://www.catastro.meh.es/"><control><cuerr>1</cuerr></control>
<lerr><err><cod>17</cod><des>NO HAY NINGUNA PARCELA EN ESAS COORDENADAS</des></err></lerr></consulta_coordenadas>"""


class FakeResp:
    def __init__(self, data, status=200, ctype="application/json", content=b""):
        self._data, self.status_code, self.content = data, status, content
        self.headers = {"Content-Type": ctype}

    def json(self):
        return self._data

    def raise_for_status(self):
        pass


def fake_get(url, params=None, timeout=None):
    params = params or {}
    if "ign.es" in url:
        return FakeResp(None, ctype="image/jpeg", content=b"\xff\xd8fakejpeg")
    if "Consulta_RCCOOR" in url:
        return FakeResp(None, ctype="text/xml", content=RCCOOR_XML)
    if "wfsCP" in url:
        return FakeResp(None, ctype="text/xml", content=GML_XML)
    if "Consulta_DNPRC" in url:
        return FakeResp(None, ctype="text/xml", content=DNPRC_XML)
    if "catastro" in url:
        import io
        from PIL import Image
        img = Image.new("RGB", (256, 256), (255, 255, 255))
        img.putpixel((10, 10), (200, 0, 0))
        buf = io.BytesIO(); img.save(buf, "PNG")
        return FakeResp(None, ctype="image/png", content=buf.getvalue())
    feats = FAKE
    if "bbox" in params:
        minx, miny, maxx, maxy = map(float, params["bbox"].split(","))
        feats = [f for f in feats if any(minx <= x <= maxx and miny <= y <= maxy
                                         for x, y in f["geometry"]["coordinates"][0])]
    for k in ("provincia", "municipio", "poligono", "parcela"):
        if k in params:
            feats = [f for f in feats if f["properties"][k] == int(params[k])]
    if params.get("offset"):
        feats = []
    return FakeResp({"type": "FeatureCollection", "features": feats, "links": []})


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DB_SNAPSHOT", "0")
    for mod in [m for m in list(sys.modules) if m == "app" or m.startswith("app.")]:
        del sys.modules[mod]
    app_mod = importlib.import_module("app")
    from app import catastro, sigpac, tiles
    monkeypatch.setattr(sigpac._session, "get", fake_get)
    monkeypatch.setattr(catastro._session, "get", fake_get)
    monkeypatch.setattr(tiles._session, "get", fake_get)
    app = app_mod.create_app()
    app.testing = True
    return app.test_client()


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def setup_admin(client):
    r = client.post("/api/setup", json={"username": "alberto", "password": "secreto123", "display_name": "Alberto"})
    assert r.status_code == 200, r.json
    return r.json["token"]


def test_setup_login_y_multiusuario(client):
    assert client.get("/api/estado").json["needs_setup"] is True
    token = setup_admin(client)
    assert client.get("/api/estado").json["needs_setup"] is False
    assert client.post("/api/setup", json={"username": "x", "password": "y"}).status_code == 409
    r = client.post("/api/usuarios", headers=auth(token),
                    json={"username": "padre", "display_name": "Papá", "password": "campo2026"})
    assert r.status_code == 200
    t2 = client.post("/api/login", json={"username": "padre", "password": "campo2026"}).json["token"]
    # dos sesiones válidas a la vez
    assert client.get("/api/me", headers=auth(token)).json["user"]["username"] == "alberto"
    assert client.get("/api/me", headers=auth(t2)).json["user"]["display_name"] == "Papá"
    # un usuario normal no administra
    assert client.get("/api/usuarios", headers=auth(t2)).status_code == 403
    client.post("/api/logout", headers=auth(t2))
    assert client.get("/api/me", headers=auth(t2)).status_code == 401


def test_bloqueo_por_intentos(client):
    setup_admin(client)
    for _ in range(5):
        assert client.post("/api/login", json={"username": "alberto", "password": "mal"}).status_code == 401
    assert client.post("/api/login", json={"username": "alberto", "password": "secreto123"}).status_code == 429


def test_ultimo_admin(client):
    token = setup_admin(client)
    me = client.get("/api/me", headers=auth(token)).json["user"]
    r = client.put(f"/api/usuarios/{me['id']}", headers=auth(token), json={"is_admin": False})
    assert r.status_code == 400


def test_recintos_y_busqueda(client):
    token = setup_admin(client)
    r = client.get("/api/sigpac/recintos?bbox=-3.505,41.795,-3.495,41.805", headers=auth(token))
    assert r.status_code == 200, r.json
    keys = sorted(f["id"] for f in r.json["features"])
    assert keys == ["9-174-0-0-5-12-1", "9-174-0-0-5-12-2"]
    ha = r.json["features"][0]["properties"]["ha"]
    assert 0.8 < ha < 1.0  # 0,001° x 0,001° a 41,8° N ≈ 0,92 ha
    assert client.get("/api/sigpac/recintos?bbox=-4,41,-3,42", headers=auth(token)).status_code == 400
    r = client.get("/api/sigpac/buscar?pueblo=huerta-de-rey&poligono=5&parcela=12", headers=auth(token))
    assert len(r.json["features"]) == 2
    r = client.get("/api/sigpac/buscar?pueblo=brazacorta&poligono=1&parcela=7", headers=auth(token))
    assert r.json["features"][0]["id"] == "9-55-0-0-1-7-1"
    r = client.get("/api/sigpac/pueblo/brazacorta", headers=auth(token))
    assert abs(r.json["lat"] - 41.7505) < 0.01


def test_sync_y_conflictos(client):
    token = setup_admin(client)
    client.post("/api/usuarios", headers=auth(token),
                json={"username": "padre", "display_name": "Papá", "password": "campo2026"})
    t2 = client.post("/api/login", json={"username": "padre", "password": "campo2026"}).json["token"]
    feat = FAKE[0]
    props = dict(feat["properties"])
    parcela = {"key": "9-174-0-0-5-12-1", "nombre": "La Hoya", "titular": "Alberto", "pueblo": "Huerta de Rey",
               "props": props, "geom": feat["geometry"], "updated_at": 1000}
    nid = str(uuid.uuid4())
    nota = {"id": nid, "parcela_key": parcela["key"], "fecha": "2026-12-08", "texto": "Sembrado trigo",
            "created_at": 1000, "updated_at": 1000}
    r = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [parcela], "notas": [nota]})
    assert r.status_code == 200
    rev = r.json["rev"]
    assert r.json["parcelas"][0]["nombre"] == "La Hoya"
    assert r.json["notas"][0]["author_name"] == "Alberto"
    # el otro usuario lo recibe
    r2 = client.post("/api/sync", headers=auth(t2), json={"since": 0})
    assert len(r2.json["parcelas"]) == 1 and len(r2.json["notas"]) == 1
    # y no puede editar la nota de otro
    r3 = client.post("/api/sync", headers=auth(t2), json={"since": rev, "notas": [dict(nota, texto="x", updated_at=2000)]})
    assert r3.json["rejected"]["notas"] == [nid]
    # cambio antiguo (sin conexión) no pisa uno más nuevo
    client.post("/api/sync", headers=auth(token), json={"since": rev, "parcelas": [dict(parcela, nombre="Nuevo", updated_at=3000)]})
    r4 = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [dict(parcela, nombre="Viejo", updated_at=2000)]})
    assert r4.json["parcelas"][0]["nombre"] == "Nuevo"
    # clave que no coincide con la referencia -> rechazada
    bad = dict(parcela, key="9-174-0-0-5-99-1")
    r5 = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [bad]})
    assert r5.json["rejected"]["parcelas"] == ["9-174-0-0-5-99-1"]
    # borrar (tombstone) llega en sync incremental
    r6 = client.post("/api/sync", headers=auth(token), json={"since": 0, "notas": [dict(nota, deleted=True, updated_at=5000)]})
    last = r6.json["rev"]
    r7 = client.post("/api/sync", headers=auth(t2), json={"since": last - 1})
    assert r7.json["notas"][0]["deleted"] is True


def test_config_pueblos(client):
    token = setup_admin(client)
    r = client.put("/api/config", headers=auth(token), json={"pueblos": [
        {"nombre": "Quintanarraya", "provincia": 9, "municipio": 174, "agregado": "3", "zona": ""}],
        "titulares": ["Alberto", "Papá"]})
    assert r.status_code == 200
    assert r.json["pueblos"][0] == {"id": "quintanarraya", "nombre": "Quintanarraya", "provincia": 9,
                                    "municipio": 174, "agregado": 3, "zona": None}
    r = client.put("/api/config", headers=auth(token), json={"pueblos": [{"nombre": "X", "provincia": "a", "municipio": 1}]})
    assert r.status_code == 400


def test_teselas(client):
    r = client.get("/tiles/foto/15/16066/12124")   # zona de Burgos
    assert r.status_code == 200 and r.mimetype == "image/jpeg"
    r = client.get("/tiles/foto/15/0/0")           # fuera de la región
    assert r.status_code == 404
    assert client.get("/tiles/otra/1/0/0").status_code == 404


def test_estaticos_y_cabeceras(client):
    r = client.get("/")
    assert r.status_code == 200
    assert "script-src 'self'" in r.headers["Content-Security-Policy"]
    assert client.get("/sw.js").headers["Service-Worker-Allowed"] == "/"


def test_snapshot(client, tmp_path):
    from app import db
    setup_admin(client)
    db.snapshot()
    import sqlite3
    conn = sqlite3.connect(tmp_path / "copias" / "tierras.db")
    assert conn.execute("SELECT username FROM users").fetchone()[0] == "alberto"


def test_busqueda_si_la_api_ignora_filtros(client, monkeypatch):
    from app import sigpac
    token = setup_admin(client)

    def ignora(url, params=None, timeout=None):
        return FakeResp({"features": [FAKE[2]] * 5, "links": [{"rel": "next"}]})

    monkeypatch.setattr(sigpac._session, "get", ignora)
    r = client.get("/api/sigpac/buscar?pueblo=huerta-de-rey&poligono=5&parcela=12", headers=auth(token))
    assert r.status_code == 502 and "filtro" in r.json["message"]


def test_catastro_transparente(client):
    import io
    from PIL import Image
    assert client.get("/tiles/catastro/14/8033/6062").status_code == 404   # zoom < 15
    r = client.get("/tiles/catastro/16/32132/24250")
    assert r.status_code == 200 and r.mimetype == "image/png"
    img = Image.open(io.BytesIO(r.data))
    assert img.mode == "RGBA" and img.getpixel((0, 0))[3] == 0 and img.getpixel((10, 10))[3] == 255


def test_catastro_por_punto(client, monkeypatch):
    token = setup_admin(client)
    r = client.get("/api/catastro/punto?lat=41.8005&lon=-3.4995", headers=auth(token))
    assert r.status_code == 200, r.json
    d = r.json
    assert d["refcat"] == "09174A00500012"
    assert "Parcela 12" in d["descripcion"]
    assert d["superficie_m2"] == 9245
    # el GML viene en orden lat lon: tiene que quedar lon, lat
    assert d["geometry"]["type"] == "Polygon" and d["geometry"]["coordinates"][0][0] == [-3.5, 41.8]
    assert [s["cultivo"] for s in d["subparcelas"]] == ["Labor o labradio secano", "Pastos"]
    assert d["sede"].endswith("rc1=09174A0&rc2=0500012")
    # punto sin parcela -> 404 con el mensaje del Catastro
    from app import catastro
    monkeypatch.setattr(catastro._session, "get", lambda url, params=None, timeout=None: FakeResp(None, ctype="text/xml", content=RCCOOR_ERROR))
    r = client.get("/api/catastro/punto?lat=41.9&lon=-3.4", headers=auth(token))
    assert r.status_code == 404 and "parcela" in r.json["message"].lower()
    assert client.get("/api/catastro/punto?lat=50&lon=10", headers=auth(token)).status_code == 400


def test_pueblos_en_orden_alfabetico(client):
    token = setup_admin(client)
    r = client.put("/api/config", headers=auth(token), json={"pueblos": [
        {"nombre": "Quintanarraya", "provincia": 9, "municipio": 174},
        {"nombre": "Ávila de prueba", "provincia": 5, "municipio": 19},
        {"nombre": "Hinojar del Rey", "provincia": 9, "municipio": 174},
        {"nombre": "Brazacorta", "provincia": 9, "municipio": 55}]})
    assert [p["nombre"] for p in r.json["pueblos"]] == ["Ávila de prueba", "Brazacorta", "Hinojar del Rey", "Quintanarraya"]
