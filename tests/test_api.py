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
    # pegado al este de La Hoya (5/12/1): comparten la linde x = -3.499
    {"type": "Feature", "id": 4, "geometry": square(-3.499, 41.800),
     "properties": {"dn_pk": 4, "provincia": 9, "municipio": 174, "agregado": 0, "zona": 0,
                    "poligono": 6, "parcela": 1, "recinto": 1, "pendiente_media": 2.5, "altitud": 902}},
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
    assert keys == ["9-174-0-0-5-12-1", "9-174-0-0-5-12-2", "9-174-0-0-6-1-1"]
    ha = r.json["features"][0]["properties"]["ha"]
    assert 0.8 < ha < 1.0  # 0,001° x 0,001° a 41,8° N ≈ 0,92 ha
    assert client.get("/api/sigpac/recintos?bbox=-4,41,-3,42", headers=auth(token)).status_code == 400
    r = client.get("/api/sigpac/buscar?pueblo=huerta-de-rey&poligono=5&parcela=12", headers=auth(token))
    assert len(r.json["features"]) == 2
    r = client.get("/api/sigpac/buscar?pueblo=brazacorta&poligono=1&parcela=7", headers=auth(token))
    assert r.json["features"][0]["id"] == "9-55-0-0-1-7-1"
    r = client.get("/api/sigpac/pueblo/brazacorta", headers=auth(token))
    assert abs(r.json["lat"] - 41.7505) < 0.01


def _parcela(feat, **kw):
    d = {"key": "-".join(str(feat["properties"][f]) for f in ("provincia", "municipio", "agregado", "zona", "poligono", "parcela", "recinto")),
         "nombre": "La Hoya", "titular": "Alberto", "pueblo": "Huerta de Rey",
         "props": dict(feat["properties"]), "geom": feat["geometry"], "updated_at": 1000}
    d.update(kw)
    return d


def _nota(parcela_key, **kw):
    d = {"id": str(uuid.uuid4()), "parcela_key": parcela_key, "fecha": "2026-12-08", "texto": "Sembrado trigo",
         "created_at": 1000, "updated_at": 1000}
    d.update(kw)
    return d


def _usuario(client, token, username, nombre, admin=False):
    r = client.post("/api/usuarios", headers=auth(token),
                    json={"username": username, "display_name": nombre, "password": "campo2026", "is_admin": admin})
    assert r.status_code == 200, r.json
    return r.json["usuario"]["id"], client.post("/api/login", json={"username": username, "password": "campo2026"}).json["token"]


def test_sync_y_conflictos(client):
    token = setup_admin(client)
    parcela = _parcela(FAKE[0])
    nota = _nota(parcela["key"])
    r = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [parcela], "notas": [nota]})
    assert r.status_code == 200
    rev = r.json["rev"]
    assert r.json["parcelas"][0]["nombre"] == "La Hoya" and r.json["parcelas"][0]["owner_name"] == "Alberto"
    assert r.json["notas"][0]["author_name"] == "Alberto"
    # cambio antiguo (sin conexión) no pisa uno más nuevo
    client.post("/api/sync", headers=auth(token), json={"since": rev, "parcelas": [dict(parcela, nombre="Nuevo", updated_at=3000)]})
    r4 = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [dict(parcela, nombre="Viejo", updated_at=2000)]})
    assert r4.json["parcelas"][0]["nombre"] == "Nuevo"
    # clave que no coincide con la referencia -> rechazada
    bad = dict(parcela, key="9-174-0-0-5-99-1")
    r5 = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [bad]})
    assert r5.json["rejected"]["parcelas"] == ["9-174-0-0-5-99-1"]
    # borrar (tombstone) llega en sync incremental
    vis = r5.json["vis"]
    r6 = client.post("/api/sync", headers=auth(token), json={"since": 0, "notas": [dict(nota, deleted=True, updated_at=5000)]})
    r7 = client.post("/api/sync", headers=auth(token), json={"since": r6.json["rev"] - 1, "vis": vis})
    assert r7.json["completa"] is False and r7.json["notas"][0]["deleted"] is True


def test_cada_uno_lo_suyo_y_compartir(client):
    token = setup_admin(client)                      # Alberto (administrador)
    pid, tp = _usuario(client, token, "padre", "Papá")
    vid, tv = _usuario(client, token, "vecino", "Vecino")
    hoya = _parcela(FAKE[0], nombre="La Hoya", titular="Papá")
    r = client.post("/api/sync", headers=auth(tp), json={"since": 0, "parcelas": [hoya],
                                                          "notas": [_nota(hoya["key"], texto="Abonado")]})
    assert r.json["parcelas"][0]["owner_id"] == pid
    # el vecino no ve nada de Papá
    rv = client.post("/api/sync", headers=auth(tv), json={"since": 0})
    assert rv.json["parcelas"] == [] and rv.json["notas"] == []
    # y no puede marcar el mismo recinto ni escribir notas en él
    rv = client.post("/api/sync", headers=auth(tv), json={"since": 0, "parcelas": [_parcela(FAKE[0], nombre="Mía")],
                                                          "notas": [_nota(hoya["key"], texto="intruso")]})
    assert rv.json["rejected"]["parcelas"] == [hoya["key"]] and rv.json["motivos"][0]["motivo"] == "ajena"
    assert len(rv.json["rejected"]["notas"]) == 1
    # el administrador lo ve todo
    ra = client.post("/api/sync", headers=auth(token), json={"since": 0})
    assert [p["owner_name"] for p in ra.json["parcelas"]] == ["Papá"] and len(ra.json["notas"]) == 1
    # Papá comparte con el vecino
    va = client.post("/api/sync", headers=auth(tv), json={"since": 0}).json
    assert client.put("/api/compartir", headers=auth(tp), json={"user_ids": [vid]}).json["con"] == [vid]
    assert client.get("/api/compartir", headers=auth(tv)).json["conmigo"] == [{"id": pid, "display_name": "Papá"}]
    rv = client.post("/api/sync", headers=auth(tv), json={"since": va["rev"], "vis": va["vis"]}).json
    assert rv["completa"] is True and len(rv["parcelas"]) == 1 and len(rv["notas"]) == 1
    # el vecino puede escribir notas en la tierra compartida, pero no cambiarla
    rv = client.post("/api/sync", headers=auth(tv), json={"since": rv["rev"], "vis": rv["vis"],
                     "notas": [_nota(hoya["key"], texto="Visto desde el camino")],
                     "parcelas": [dict(hoya, nombre="Cambiada", updated_at=9000)]}).json
    assert rv["rejected"]["parcelas"] == [hoya["key"]] and rv["rejected"]["notas"] == []
    # deja de compartir: copia completa sin la tierra
    client.put("/api/compartir", headers=auth(tp), json={"user_ids": []})
    rv = client.post("/api/sync", headers=auth(tv), json={"since": rv["rev"], "vis": rv["vis"]}).json
    assert rv["completa"] is True and rv["parcelas"] == []
    assert [n["texto"] for n in rv["notas"]] == ["Visto desde el camino"]   # su propia nota sí la ve


def test_admin_cambia_propietario(client):
    token = setup_admin(client)
    pid, tp = _usuario(client, token, "padre", "Papá")
    hoya = _parcela(FAKE[0])
    client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [hoya]})
    assert client.post("/api/sync", headers=auth(tp), json={"since": 0}).json["parcelas"] == []
    assert client.post("/api/parcelas/propietario", headers=auth(tp), json={"keys": [hoya["key"]], "owner_id": pid}).status_code == 403
    r = client.post("/api/parcelas/propietario", headers=auth(token), json={"keys": [hoya["key"]], "owner_id": pid})
    assert r.json["cambiadas"] == 1
    rp = client.post("/api/sync", headers=auth(tp), json={"since": 0}).json
    assert rp["parcelas"][0]["owner_id"] == pid
    # ahora Papá sí puede cambiarla; el admin también, y se conserva el dueño
    rp = client.post("/api/sync", headers=auth(tp), json={"since": 0, "parcelas": [dict(hoya, nombre="De Papá", updated_at=5000)]}).json
    assert rp["rejected"]["parcelas"] == [] and rp["parcelas"][0]["nombre"] == "De Papá"
    ra = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [dict(hoya, nombre="Retocada", updated_at=6000)]}).json
    assert ra["parcelas"][0]["owner_id"] == pid


def test_migracion_tierras_antiguas(tmp_path, monkeypatch):
    """Una base de datos de antes (sin dueños) se migra: cada tierra pasa a quien la marcó."""
    import sqlite3
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DB_SNAPSHOT", "0")
    conn = sqlite3.connect(tmp_path / "tierras.db")
    conn.executescript("""
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
        pass_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
      CREATE TABLE parcelas (key TEXT PRIMARY KEY, nombre TEXT NOT NULL DEFAULT '', titular TEXT NOT NULL DEFAULT '',
        pueblo TEXT NOT NULL DEFAULT '', props TEXT NOT NULL, geom TEXT NOT NULL, ha REAL NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, updated_by INTEGER, rev INTEGER NOT NULL);
      INSERT INTO users(username, display_name, pass_hash, is_admin, created_at) VALUES ('alberto','Alberto','x',1,0),('padre','Papá','x',0,0);
      INSERT INTO parcelas(key, props, geom, updated_at, updated_by, rev) VALUES ('a','{}','{}',1,2,1),('b','{}','{}',1,NULL,2);
    """)
    conn.commit(); conn.close()
    for mod in [m for m in list(sys.modules) if m == "app" or m.startswith("app.")]:
        del sys.modules[mod]
    importlib.import_module("app").create_app()
    conn = sqlite3.connect(tmp_path / "tierras.db")
    assert dict(conn.execute("SELECT key, owner_id FROM parcelas").fetchall()) == {"a": 2, "b": 1}
    assert conn.execute("SELECT vis_version FROM users WHERE id = 1").fetchone()[0] == 0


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


def test_bloqueo_sobrevive_reinicio(client, tmp_path):
    setup_admin(client)
    for _ in range(5):
        client.post("/api/login", json={"username": "alberto", "password": "mal"})
    # "Reinicio": se vuelve a crear la app sobre la misma carpeta de datos
    for mod in [m for m in list(sys.modules) if m == "app" or m.startswith("app.")]:
        del sys.modules[mod]
    app2 = importlib.import_module("app").create_app()
    app2.testing = True
    c2 = app2.test_client()
    assert c2.post("/api/login", json={"username": "alberto", "password": "secreto123"}).status_code == 429


def test_avisos_discord(client, monkeypatch):
    from app import avisos
    enviados = []
    monkeypatch.setenv("DISCORD_WEBHOOK", "https://discord.example/webhook")
    monkeypatch.setattr(avisos.requests, "post", lambda url, json=None, timeout=None: enviados.append(json["content"]))
    monkeypatch.setattr(avisos.threading, "Thread", lambda target, daemon=None: type("T", (), {"start": lambda self: target()})())
    setup_admin(client)
    client.post("/api/login", json={"username": "alberto", "password": "secreto123", "device": "Android · Chrome"})
    assert any("dispositivo nuevo" in m and "Android · Chrome" in m for m in enviados)
    n = len(enviados)
    client.post("/api/login", json={"username": "alberto", "password": "secreto123", "device": "Android · Chrome"})
    assert len(enviados) == n          # mismo dispositivo e IP: sin aviso
    for _ in range(5):
        client.post("/api/login", json={"username": "alberto", "password": "mal"})
    bloqueos = [m for m in enviados if "bloqueado" in m]
    assert len(bloqueos) == 1 and "IP" in bloqueos[0]
    client.post("/api/login", json={"username": "alberto", "password": "mal"})
    assert len([m for m in enviados if "bloqueado" in m]) == 1   # no inunda el canal


def test_sesiones(client):
    t1 = setup_admin(client)
    t2 = client.post("/api/login", json={"username": "alberto", "password": "secreto123", "device": "iPhone · Safari"}).json["token"]
    t3 = client.post("/api/login", json={"username": "alberto", "password": "secreto123", "device": "Windows · Chrome"}).json["token"]
    s = client.get("/api/me/sesiones", headers=auth(t1)).json["sesiones"]
    assert len(s) == 3 and sum(x["actual"] for x in s) == 1
    otra = next(x for x in s if x["device"] == "iPhone · Safari")
    s = client.delete(f"/api/me/sesiones/{otra['id']}", headers=auth(t1)).json["sesiones"]
    assert len(s) == 2
    assert client.get("/api/me", headers=auth(t2)).status_code == 401
    client.post("/api/me/sesiones/cerrar-otras", headers=auth(t1))
    assert client.get("/api/me", headers=auth(t3)).status_code == 401
    assert client.get("/api/me", headers=auth(t1)).status_code == 200
    # el administrador puede cerrar todas las sesiones de otro usuario
    client.post("/api/usuarios", headers=auth(t1), json={"username": "padre", "display_name": "Papá", "password": "campo2026"})
    tp = client.post("/api/login", json={"username": "padre", "password": "campo2026"}).json["token"]
    uid = client.get("/api/me", headers=auth(tp)).json["user"]["id"]
    assert client.post(f"/api/usuarios/{uid}/cerrar-sesiones", headers=auth(t1)).json["cerradas"] == 1
    assert client.get("/api/me", headers=auth(tp)).status_code == 401


def _excel_como_el_de_alberto():
    """Una hoja por pueblo, sin columna Pueblo, con fila de totales y otra hoja con refcat."""
    import io
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.title = "Huerta del Rey"          # con «del»: la app tiene «Huerta de Rey»
    ws.append(["Parcelas catastrales"])
    ws.append(["Polígono", "Parcela", "Paraje", "Superficie"])
    ws.append([5, 12, "La Hoya", 1.83])
    ws.append([6, "1", "El Pico", 0.92])
    ws.append([99, 99, "No existe", 1])
    ws.append(["TOTAL", None, None, 3.75])
    ws2 = wb.create_sheet("Brazacorta")
    ws2.append(["Referencia catastral", "Titular"])
    ws2.append(["09055A00100007", "Papá"])
    ws3 = wb.create_sheet("Quintanilla")   # pueblo que no está en la lista
    ws3.append(["Polígono", "Parcela"])
    ws3.append([1, 1])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_importar_excel(client):
    import io
    token = setup_admin(client)
    r = client.post("/api/importar/leer", headers=auth(token),
                    data={"fichero": (io.BytesIO(_excel_como_el_de_alberto()), "parcelas.xlsx")},
                    content_type="multipart/form-data")
    assert r.status_code == 200, r.json
    filas = r.json["filas"]
    assert [(f["pueblo"], f["poligono"], f["parcela"], f["nombre"]) for f in filas] == [
        ("Huerta del Rey", 5, 12, "La Hoya"), ("Huerta del Rey", 6, 1, "El Pico"), ("Huerta del Rey", 99, 99, "No existe"),
        ("Brazacorta", 1, 7, ""), ("Quintanilla", 1, 1, "")]
    assert filas[3]["titular"] == "Papá"
    res = client.post("/api/importar/buscar", headers=auth(token), json={"filas": filas}).json["resultados"]
    assert [x["estado"] for x in res] == ["ok", "ok", "no_encontrada", "ok", "sin_pueblo"]
    assert len(res[0]["features"]) == 2 and res[0]["pueblo"] == "Huerta de Rey"
    # tras marcar La Hoya, al volver a importar sale como «ya»
    f = res[0]["features"][0]
    parcela = {"key": f["id"], "nombre": "La Hoya", "titular": "", "pueblo": "Huerta de Rey",
               "props": f["properties"], "geom": f["geometry"], "updated_at": 1000}
    client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [parcela]})
    res = client.post("/api/importar/buscar", headers=auth(token), json={"filas": filas[:1]}).json["resultados"]
    assert res[0]["estado"] == "ya"


def test_importar_csv_y_errores(client):
    import io
    token = setup_admin(client)
    csv_bytes = "Municipio;Pol.;Parc.;Recinto\nBRAZACORTA;1;7;1\n;;;\nBrazacorta;x;7;\n".encode("cp1252")
    r = client.post("/api/importar/leer", headers=auth(token),
                    data={"fichero": (io.BytesIO(csv_bytes), "tierras.csv")}, content_type="multipart/form-data")
    filas = r.json["filas"]
    assert filas[0]["pueblo"] == "BRAZACORTA" and filas[0]["recinto"] == 1
    assert "error" in filas[1]
    res = client.post("/api/importar/buscar", headers=auth(token), json={"filas": filas}).json["resultados"]
    assert [x["estado"] for x in res] == ["ok", "error"]
    r = client.post("/api/importar/leer", headers=auth(token),
                    data={"fichero": (io.BytesIO(b"hola"), "cosa.pdf")}, content_type="multipart/form-data")
    assert r.status_code == 400


def test_exportar(client):
    import io
    from openpyxl import load_workbook
    token = setup_admin(client)
    feats = [FAKE[0], FAKE[3]]
    parcelas = [{"key": "-".join(str(f["properties"][k]) for k in ("provincia", "municipio", "agregado", "zona", "poligono", "parcela", "recinto")),
                 "nombre": n, "titular": "Alberto", "pueblo": "Huerta de Rey", "props": dict(f["properties"]),
                 "geom": f["geometry"], "updated_at": 1000} for f, n in zip(feats, ["La Hoya", "El Pico"])]
    client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": parcelas,
                "notas": [{"id": str(uuid.uuid4()), "parcela_key": parcelas[0]["key"], "fecha": "2026-12-01",
                           "texto": "Sembrado", "created_at": 1, "updated_at": 1}]})
    r = client.get("/api/exportar?formato=xlsx&campos=pueblo,poligono,parcela,nombre,superficie_ha,perimetro_m,utm_x,notas,ultima_nota",
                   headers=auth(token))
    assert r.status_code == 200 and r.headers["Content-Disposition"].startswith("attachment")
    ws = load_workbook(io.BytesIO(r.data)).active
    rows = list(ws.iter_rows(values_only=True))
    assert rows[0] == ("Pueblo", "Polígono", "Parcela", "Nombre", "Superficie SIGPAC (ha)", "Perímetro (m)",
                       "UTM X (ETRS89 30N)", "Nº de notas", "Última nota")
    assert rows[1][3] == "La Hoya" and 386 < rows[1][5] < 389 and 458000 < rows[1][6] < 459000
    assert rows[1][7] == 1 and rows[1][8] == "2026-12-01: Sembrado"
    assert rows[3][0] == "TOTAL" and rows[3][4].startswith("=SUM(")
    r = client.get("/api/exportar?formato=csv&campos=nombre,superficie_ha", headers=auth(token))
    texto = r.data.decode("utf-8-sig")
    assert texto.splitlines()[0] == "Nombre;Superficie SIGPAC (ha)" and ",9" in texto.splitlines()[1]
    r = client.get("/api/exportar?formato=kml", headers=auth(token))
    assert b"<Placemark><name>La Hoya</name>" in r.data and b"-3.5000000,41.8000000,0" in r.data
    r = client.get("/api/exportar?formato=geojson&campos=nombre", headers=auth(token))
    gj = json.loads(r.data)
    assert len(gj["features"]) == 2 and gj["features"][0]["properties"] == {"Nombre": "La Hoya"}
    assert client.get("/api/exportar?formato=exe", headers=auth(token)).status_code == 400
    # otro usuario sin compartir no exporta nada de Alberto
    client.post("/api/usuarios", headers=auth(token), json={"username": "padre", "display_name": "Papá", "password": "campo2026"})
    tp = client.post("/api/login", json={"username": "padre", "password": "campo2026"}).json["token"]
    gj = json.loads(client.get("/api/exportar?formato=geojson", headers=auth(tp)).data)
    assert gj["features"] == []


def test_perimetro_conjunto_python():
    from app import importexport
    a = FAKE[0]["geometry"]; b = FAKE[3]["geometry"]
    assert abs(importexport.perimetro_m([a]) - 387.1) < 1
    assert abs(importexport.perimetro_m([a, b]) - 553) < 1.5


def test_dueno_al_marcar(client):
    token = setup_admin(client)
    pid, tp = _usuario(client, token, "padre", "Alberto")        # mismo nombre que el admin
    # el admin marca una tierra a nombre de su padre (sin conexión iría igual, por la sync)
    r = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [_parcela(FAKE[0], owner_id=pid)]}).json
    p = r["parcelas"][0]
    assert p["owner_id"] == pid and p["owner_username"] == "padre"
    rp = client.post("/api/sync", headers=auth(tp), json={"since": 0}).json
    assert rp["parcelas"][0]["owner_id"] == pid
    # un usuario normal no puede poner tierras a nombre de otro: se le asignan a él
    me = client.get("/api/me", headers=auth(token)).json["user"]["id"]
    rp = client.post("/api/sync", headers=auth(tp), json={"since": 0, "parcelas": [_parcela(FAKE[3], owner_id=me)]}).json
    assert {x["key"]: x["owner_id"] for x in rp["parcelas"]}["9-174-0-0-6-1-1"] == pid
    # el admin pasa la tierra de su padre a sí mismo por la sync: el padre deja de verla
    vis = rp["vis"]
    client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [_parcela(FAKE[0], owner_id=me, updated_at=9000)]})
    rp = client.post("/api/sync", headers=auth(tp), json={"since": rp["rev"], "vis": vis}).json
    assert rp["completa"] is True and [x["key"] for x in rp["parcelas"]] == ["9-174-0-0-6-1-1"]
    # en la exportación se distingue a los dos «Alberto»
    gj = json.loads(client.get("/api/exportar?formato=geojson&campos=dueno", headers=auth(token)).data)
    assert sorted(f["properties"]["Dueño"] for f in gj["features"]) == ["Alberto (@alberto)", "Alberto (@padre)"]


def test_cultivos_color_y_superficie_cultivable(client):
    import io
    from openpyxl import load_workbook
    from app import cultivos
    import datetime
    token = setup_admin(client)
    cfg = client.get("/api/config", headers=auth(token)).json
    assert any(c["codigo"] == "barbecho" for c in cfg["cultivos"]) and cultivos.CAMPANA_RE.match(cfg["campana"])
    assert cultivos.campana_actual(datetime.date(2026, 9, 1)) == "2026/27"
    assert cultivos.campana_actual(datetime.date(2026, 8, 31)) == "2025/26"
    assert cultivos.desde_texto("TRIGO blando") == "trigo" and cultivos.desde_texto("Barbecho") == "barbecho"
    assert cultivos.desde_texto("Viñedo") == "vinedo" and cultivos.desde_texto("cosa rara") == "otro"
    camp = cfg["campana"]
    p = _parcela(FAKE[0], nombre="La Hoya", color="#ff0000", sup_cultivable=0.5,
                 cultivos={camp: "trigo", "2025/26": "barbecho", "malo": "trigo", "2024/25": "patatas"})
    r = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [p]}).json
    q = [x for x in r["parcelas"] if x["key"] == p["key"]][0]
    assert q["color"] == "#ff0000" and q["sup_cultivable"] == 0.5
    assert q["cultivos"] == {camp: "trigo", "2025/26": "barbecho"}
    # color no válido y superficie mayor que la de SIGPAC se corrigen
    p2 = dict(p, color="red;x", sup_cultivable=999, updated_at=p["updated_at"] + 10)
    r = client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [p2]}).json
    q = [x for x in r["parcelas"] if x["key"] == p["key"]][0]
    assert q["color"] == "" and q["sup_cultivable"] <= q["ha"] * 1.05 + 0.011
    p3 = dict(p, sup_cultivable=0.5, updated_at=p["updated_at"] + 20)
    client.post("/api/sync", headers=auth(token), json={"since": 0, "parcelas": [p3]})
    x = client.get(f"/api/exportar?formato=xlsx&campos=nombre,superficie_ha,cultivable_ha,cultivo&campana={camp}",
                   headers=auth(token))
    rows = list(load_workbook(io.BytesIO(x.data)).active.iter_rows(values_only=True))
    assert rows[0] == ("Nombre", "Superficie SIGPAC (ha)", "Superficie cultivable (ha)", "Cultivo")
    assert rows[1][0] == "La Hoya" and rows[1][2] == 0.5 and rows[1][3] == "Trigo"
    assert rows[2][0] == "TOTAL" and rows[2][2].startswith("=SUM(")
    x = client.get("/api/exportar?formato=csv&campos=nombre,cultivo&campana=2025/26", headers=auth(token))
    assert x.data.decode("utf-8-sig").splitlines()[1] == "La Hoya;Barbecho"


def test_importar_cultivo_y_cultivable(client):
    import io
    from openpyxl import Workbook
    from app import importexport
    wb = Workbook(); ws = wb.active
    ws.append(["Pueblo", "Polígono", "Parcela", "Nombre", "Cultivo", "Superficie cultivable"])
    ws.append(["Huerta de Rey", 5, 12, "La Hoya", "Cebada", "1,75"])
    ws.append(["Huerta de Rey", 5, 13, "El Pico", "", None])
    buf = io.BytesIO(); wb.save(buf)
    filas, _ = importexport.leer_fichero("t.xlsx", buf.getvalue())
    assert filas[0]["cultivo"] == "Cebada" and filas[0]["cultivable"] == 1.75
    assert filas[1]["cultivo"] == "" and filas[1]["cultivable"] is None
