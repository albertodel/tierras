"""Mis Tierras — servidor Flask."""
import io
import json
import logging
import os
import re
import uuid

from flask import Flask, g, jsonify, request, send_file, send_from_directory

import unicodedata

from . import auth, avisos, catastro, cultivos, db, importexport, sigpac, tiles

VERSION = "1.0.14"
STATIC_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static")
MAX_GEOM_BYTES = 300_000
MAX_TEXT = 5000
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"),
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")


def err(code, message, status=400):
    return jsonify(error=code, message=message), status


def _str(value, maxlen=200):
    return str(value or "").strip()[:maxlen]


def _int_or_none(value):
    if value in (None, "", "null"):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ValueError(value)


def _orden(texto):
    """Clave para ordenar alfabéticamente en español (sin que las tildes vayan al final)."""
    base = unicodedata.normalize("NFD", texto.lower())
    return "".join(c for c in base if unicodedata.category(c) != "Mn")


def create_app():
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 8 * 1024 * 1024
    app.json.ensure_ascii = False
    db.init_db()
    if os.environ.get("DB_SNAPSHOT", "1") == "1":
        db.start_snapshot_thread(int(os.environ.get("DB_SNAPSHOT_HOUR", "4")))

    # --- Cabeceras -------------------------------------------------------------
    @app.after_request
    def headers(resp):
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("Referrer-Policy", "same-origin")
        resp.headers.setdefault("X-Frame-Options", "DENY")
        resp.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
            "script-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; "
            "frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
        resp.headers.setdefault("Permissions-Policy", "geolocation=(self), camera=(), microphone=()")
        if request.path.startswith("/api/"):
            resp.headers["Cache-Control"] = "no-store"
        return resp

    # --- Ficheros estáticos ----------------------------------------------------
    def static_file(path, cache="no-cache"):
        resp = send_from_directory(STATIC_DIR, path)
        resp.headers["Cache-Control"] = cache
        return resp

    @app.get("/")
    def index():
        return static_file("index.html")

    @app.get("/sw.js")
    def service_worker():
        resp = static_file("sw.js")
        resp.headers["Service-Worker-Allowed"] = "/"
        return resp

    @app.get("/manifest.webmanifest")
    def manifest():
        resp = static_file("manifest.webmanifest")
        resp.mimetype = "application/manifest+json"
        return resp

    @app.get("/static/<path:path>")
    def static_assets(path):
        return static_file(path)

    # --- Estado y configuración inicial ------------------------------------------
    @app.get("/api/estado")
    def estado():
        n = db.connect().execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"]
        return jsonify(needs_setup=(n == 0), version=VERSION)

    @app.post("/api/setup")
    def setup():
        conn = db.connect()
        if conn.execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"] > 0:
            return err("ya_configurado", "La aplicación ya está configurada.", 409)
        data = request.get_json(silent=True) or {}
        username = _str(data.get("username"), 40).lower()
        display = _str(data.get("display_name"), 60) or username
        password = data.get("password") or ""
        if not re.fullmatch(r"[a-z0-9._-]{3,40}", username):
            return err("usuario_invalido", "El usuario solo puede tener letras, números, punto y guion (mín. 3).")
        problem = auth.validate_password(password)
        if problem:
            return err("password_invalida", problem)
        cur = conn.execute("INSERT INTO users(username, display_name, pass_hash, is_admin, created_at) "
                           "VALUES (?, ?, ?, 1, ?)", (username, display, auth.hash_password(password), db.now_ms()))
        conn.commit()
        row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
        token = auth.create_token(row["id"], _str(data.get("device"), 120) or "navegador")
        return jsonify(token=token, user=auth.public_user(row))

    # --- Sesiones ----------------------------------------------------------------
    @app.post("/api/login")
    def login():
        data = request.get_json(silent=True) or {}
        username = _str(data.get("username"), 40).lower()
        password = data.get("password") or ""
        wait = auth.is_locked(username)
        if wait:
            minutes = max(1, round(wait / 60))
            return err("bloqueado", f"Demasiados intentos. Prueba otra vez en {minutes} min.", 429)
        row = db.connect().execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        if not row or not row["active"] or not auth.check_password(password, row["pass_hash"]):
            auth.register_fail(username)
            return err("credenciales", "Usuario o contraseña incorrectos.", 401)
        auth.clear_fails(username)
        device = _str(data.get("device"), 120) or "navegador"
        conn = db.connect()
        conocido = conn.execute("SELECT 1 FROM tokens WHERE user_id = ? AND device = ? AND (ip = ? OR last_ip = ?)",
                                (row["id"], device, auth.client_ip(), auth.client_ip())).fetchone()
        token = auth.create_token(row["id"], device)
        if not conocido:
            avisos.enviar(f"🔑 **Mis Tierras**: {row['display_name']} (@{row['username']}) ha entrado desde un "
                          f"dispositivo nuevo: {device}, IP {auth.client_ip()}.")
        return jsonify(token=token, user=auth.public_user(row))

    @app.post("/api/logout")
    @auth.login_required
    def logout():
        auth.revoke_token(g.token)
        return jsonify(ok=True)

    @app.get("/api/me")
    @auth.login_required
    def me():
        return jsonify(user=auth.public_user(g.user), version=VERSION)

    @app.put("/api/me")
    @auth.login_required
    def update_me():
        data = request.get_json(silent=True) or {}
        display = _str(data.get("display_name"), 60)
        if not display:
            return err("nombre_vacio", "El nombre no puede estar vacío.")
        conn = db.connect()
        conn.execute("UPDATE users SET display_name = ? WHERE id = ?", (display, g.user["id"]))
        conn.commit()
        row = conn.execute("SELECT * FROM users WHERE id = ?", (g.user["id"],)).fetchone()
        return jsonify(user=auth.public_user(row))

    # --- Sesiones abiertas -------------------------------------------------------------
    def sesiones_de(uid):
        actual = auth.current_session_id()
        rows = db.connect().execute(
            "SELECT token_hash, device, created_at, last_used, ip, last_ip FROM tokens WHERE user_id = ?"
            " ORDER BY last_used DESC", (uid,)).fetchall()
        return [{"id": auth.session_id(r["token_hash"]), "device": r["device"] or "navegador",
                 "created_at": r["created_at"], "last_used": r["last_used"],
                 "ip": r["last_ip"] or r["ip"] or "", "actual": auth.session_id(r["token_hash"]) == actual}
                for r in rows]

    @app.get("/api/me/sesiones")
    @auth.login_required
    def mis_sesiones():
        return jsonify(sesiones=sesiones_de(g.user["id"]))

    @app.delete("/api/me/sesiones/<sid>")
    @auth.login_required
    def cerrar_sesion(sid):
        if not re.fullmatch(r"[0-9a-f]{16}", sid):
            return err("sesion", "Sesión no válida.")
        conn = db.connect()
        conn.execute("DELETE FROM tokens WHERE user_id = ? AND substr(token_hash, 1, 16) = ?", (g.user["id"], sid))
        conn.commit()
        return jsonify(sesiones=sesiones_de(g.user["id"]))

    @app.post("/api/me/sesiones/cerrar-otras")
    @auth.login_required
    def cerrar_otras():
        conn = db.connect()
        conn.execute("DELETE FROM tokens WHERE user_id = ? AND substr(token_hash, 1, 16) != ?",
                     (g.user["id"], auth.current_session_id()))
        conn.commit()
        return jsonify(sesiones=sesiones_de(g.user["id"]))

    @app.post("/api/usuarios/<int:uid>/cerrar-sesiones")
    @auth.admin_required
    def cerrar_sesiones_usuario(uid):
        conn = db.connect()
        n = conn.execute("DELETE FROM tokens WHERE user_id = ?", (uid,)).rowcount
        conn.commit()
        return jsonify(ok=True, cerradas=n)

    @app.post("/api/me/password")
    @auth.login_required
    def change_password():
        data = request.get_json(silent=True) or {}
        if not auth.check_password(data.get("actual") or "", g.user["pass_hash"]):
            return err("credenciales", "La contraseña actual no es correcta.", 403)
        problem = auth.validate_password(data.get("nueva") or "")
        if problem:
            return err("password_invalida", problem)
        conn = db.connect()
        conn.execute("UPDATE users SET pass_hash = ? WHERE id = ?",
                     (auth.hash_password(data["nueva"]), g.user["id"]))
        conn.commit()
        return jsonify(ok=True)

    # --- Usuarios (administración) -------------------------------------------------
    def user_row_out(r):
        out = auth.public_user(r)
        out["active"] = bool(r["active"])
        return out

    @app.get("/api/usuarios")
    @auth.admin_required
    def list_users():
        rows = db.connect().execute("SELECT * FROM users ORDER BY display_name").fetchall()
        return jsonify(usuarios=[user_row_out(r) for r in rows])

    @app.post("/api/usuarios")
    @auth.admin_required
    def create_user():
        data = request.get_json(silent=True) or {}
        username = _str(data.get("username"), 40).lower()
        display = _str(data.get("display_name"), 60) or username
        if not re.fullmatch(r"[a-z0-9._-]{3,40}", username):
            return err("usuario_invalido", "El usuario solo puede tener letras, números, punto y guion (mín. 3).")
        problem = auth.validate_password(data.get("password") or "")
        if problem:
            return err("password_invalida", problem)
        conn = db.connect()
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            return err("usuario_existe", "Ya existe un usuario con ese nombre.", 409)
        cur = conn.execute("INSERT INTO users(username, display_name, pass_hash, is_admin, created_at) "
                           "VALUES (?, ?, ?, ?, ?)",
                           (username, display, auth.hash_password(data["password"]),
                            1 if data.get("is_admin") else 0, db.now_ms()))
        conn.commit()
        row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
        return jsonify(usuario=user_row_out(row))

    def _admins_left(conn, excluding):
        return conn.execute("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND active = 1 AND id != ?",
                            (excluding,)).fetchone()["n"]

    @app.put("/api/usuarios/<int:uid>")
    @auth.admin_required
    def update_user(uid):
        data = request.get_json(silent=True) or {}
        conn = db.connect()
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
        if not row:
            return err("no_existe", "Ese usuario no existe.", 404)
        display = _str(data.get("display_name"), 60) or row["display_name"]
        is_admin = 1 if data.get("is_admin", bool(row["is_admin"])) else 0
        active = 1 if data.get("active", bool(row["active"])) else 0
        if (not is_admin or not active) and row["is_admin"] and _admins_left(conn, uid) == 0:
            return err("ultimo_admin", "Tiene que quedar al menos un administrador activo.")
        if data.get("password"):
            problem = auth.validate_password(data["password"])
            if problem:
                return err("password_invalida", problem)
        conn.execute("UPDATE users SET display_name = ?, is_admin = ?, active = ? WHERE id = ?",
                     (display, is_admin, active, uid))
        if is_admin != row["is_admin"]:
            db.subir_vis(conn, [uid])
        if data.get("password"):
            conn.execute("UPDATE users SET pass_hash = ? WHERE id = ?", (auth.hash_password(data["password"]), uid))
            conn.execute("DELETE FROM tokens WHERE user_id = ?", (uid,))
        if not active:
            conn.execute("DELETE FROM tokens WHERE user_id = ?", (uid,))
        conn.commit()
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
        return jsonify(usuario=user_row_out(row))

    @app.delete("/api/usuarios/<int:uid>")
    @auth.admin_required
    def delete_user(uid):
        if uid == g.user["id"]:
            return err("propio", "No puedes borrar tu propio usuario.")
        conn = db.connect()
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
        if not row:
            return err("no_existe", "Ese usuario no existe.", 404)
        if row["is_admin"] and _admins_left(conn, uid) == 0:
            return err("ultimo_admin", "Tiene que quedar al menos un administrador activo.")
        # Sus tierras pasan al administrador que lo borra (sus notas se conservan).
        conn.execute("UPDATE parcelas SET owner_id = ?, rev = ? WHERE owner_id = ?", (g.user["id"], db.next_rev(conn), uid))
        conn.execute("DELETE FROM users WHERE id = ?", (uid,))
        db.subir_vis(conn)
        conn.commit()
        return jsonify(ok=True)

    # --- Configuración compartida -------------------------------------------------------
    @app.get("/api/config")
    @auth.login_required
    def get_config():
        return jsonify(pueblos=db.get_config("pueblos"), titulares=db.get_config("titulares"),
                       cultivos=[{"codigo": c, "nombre": n, "color": col} for c, n, col in cultivos.CULTIVOS],
                       campana=cultivos.campana_actual())

    @app.put("/api/config")
    @auth.admin_required
    def put_config():
        data = request.get_json(silent=True) or {}
        if "pueblos" in data:
            pueblos = []
            try:
                for p in data["pueblos"][:50]:
                    nombre = _str(p.get("nombre"), 60)
                    if not nombre:
                        continue
                    pid = _str(p.get("id"), 60) or re.sub(r"[^a-z0-9]+", "-", nombre.lower()).strip("-")
                    pueblos.append({"id": pid, "nombre": nombre,
                                    "provincia": int(p["provincia"]), "municipio": int(p["municipio"]),
                                    "agregado": _int_or_none(p.get("agregado")),
                                    "zona": _int_or_none(p.get("zona"))})
            except (KeyError, TypeError, ValueError):
                return err("pueblo_invalido", "Revisa los códigos de los pueblos: tienen que ser números.")
            pueblos.sort(key=lambda p: _orden(p["nombre"]))
            db.set_config("pueblos", pueblos)
        if "titulares" in data:
            titulares = [_str(t, 60) for t in data["titulares"][:30] if _str(t, 60)]
            db.set_config("titulares", titulares)
        return get_config()

    # --- SIGPAC ------------------------------------------------------------------------
    def find_pueblo(pid):
        return next((p for p in db.get_config("pueblos") if p["id"] == pid), None)

    @app.get("/api/sigpac/recintos")
    @auth.login_required
    def sigpac_recintos():
        try:
            minx, miny, maxx, maxy = (float(v) for v in request.args.get("bbox", "").split(","))
        except ValueError:
            return err("bbox", "Parámetro bbox incorrecto.")
        if maxx - minx > sigpac.MAX_BBOX_DEG or maxy - miny > sigpac.MAX_BBOX_DEG:
            return err("zona_grande", "Zona demasiado grande: acerca más el mapa.", 400)
        try:
            return jsonify(sigpac.recintos_bbox(minx, miny, maxx, maxy))
        except sigpac.SigpacError as e:
            app.logger.warning("SIGPAC recintos %s: %s", request.args.get("bbox"), e)
            return err("sigpac", str(e), 502)

    @app.get("/api/sigpac/buscar")
    @auth.login_required
    def sigpac_buscar():
        pueblo = find_pueblo(request.args.get("pueblo", ""))
        if not pueblo:
            return err("pueblo", "Elige un pueblo de la lista.")
        try:
            poligono = int(request.args.get("poligono", ""))
            parcela = _int_or_none(request.args.get("parcela"))
        except ValueError:
            return err("numeros", "El polígono y la parcela tienen que ser números.")
        try:
            return jsonify(sigpac.buscar(pueblo, poligono, parcela))
        except sigpac.SigpacError as e:
            app.logger.warning("SIGPAC buscar %s: %s", dict(request.args), e)
            return err("sigpac", str(e), 502)

    @app.get("/api/sigpac/pueblo/<pid>")
    @auth.login_required
    def sigpac_pueblo(pid):
        pueblo = find_pueblo(pid)
        if not pueblo:
            return err("pueblo", "Ese pueblo no está en la lista.", 404)
        try:
            centro = sigpac.centro_pueblo(pueblo)
        except sigpac.SigpacError as e:
            return err("sigpac", str(e), 502)
        if not centro:
            return err("sin_datos", "SIGPAC no devuelve recintos para ese pueblo. Revisa sus códigos.", 404)
        return jsonify(centro)

    # --- Catastro ----------------------------------------------------------------------
    @app.get("/api/catastro/punto")
    @auth.login_required
    def catastro_punto():
        try:
            lat = float(request.args.get("lat", ""))
            lon = float(request.args.get("lon", ""))
        except ValueError:
            return err("coordenadas", "Coordenadas incorrectas.")
        if not (27 <= lat <= 44.5 and -19 <= lon <= 5):
            return err("fuera", "El punto está fuera de España.")
        try:
            return jsonify(catastro.por_punto(lat, lon))
        except catastro.CatastroError as e:
            app.logger.warning("Catastro %s,%s: %s", lat, lon, e)
            return err("catastro", str(e), 404 if "no hay" in str(e).lower() else 502)

    # --- Teselas -----------------------------------------------------------------------
    @app.get("/tiles/<layer>/<int:z>/<int:x>/<int:y>")
    def tile(layer, z, x, y):
        try:
            path, mime = tiles.get_tile(layer, z, x, y)
        except tiles.TileError as e:
            return err("tesela", str(e), e.status)
        resp = send_file(path, mimetype=mime, conditional=True)
        resp.headers["Cache-Control"] = "public, max-age=2592000"
        return resp

    # --- Visibilidad: cada uno ve lo suyo y lo que le comparten; el admin, todo ----------
    def visibles(user):
        if user["is_admin"]:
            return None
        ids = {user["id"]}
        ids.update(r["owner_id"] for r in db.connect().execute(
            "SELECT owner_id FROM compartidos WHERE user_id = ?", (user["id"],)))
        return ids

    def filtro_parcelas(vis, alias="p"):
        if vis is None:
            return "1=1", []
        ph = ",".join("?" * len(vis))
        return f"{alias}.owner_id IN ({ph})", list(vis)

    def filtro_notas(vis):
        if vis is None:
            return "1=1", []
        ph = ",".join("?" * len(vis))
        return (f"(n.author_id IN ({ph}) OR n.parcela_key IN (SELECT key FROM parcelas WHERE owner_id IN ({ph})))",
                list(vis) * 2)

    # --- Sincronización -------------------------------------------------------------------
    def parcela_out(r):
        return {"key": r["key"], "nombre": r["nombre"], "titular": r["titular"], "pueblo": r["pueblo"],
                "props": json.loads(r["props"]), "geom": json.loads(r["geom"]), "ha": r["ha"],
                "deleted": bool(r["deleted"]), "updated_at": r["updated_at"], "rev": r["rev"],
                "owner_id": r["owner_id"], "owner_name": r["owner_name"] or "",
                "owner_username": r["owner_username"] or "",
                "color": r["color"] or "", "sup_cultivable": r["sup_cultivable"],
                "cultivos": json.loads(r["cultivos"] or "{}")}

    def nota_out(r):
        return {"id": r["id"], "parcela_key": r["parcela_key"], "fecha": r["fecha"], "texto": r["texto"],
                "author_id": r["author_id"], "author_name": r["author_name"], "created_at": r["created_at"],
                "updated_at": r["updated_at"], "deleted": bool(r["deleted"]), "rev": r["rev"]}

    def apply_parcela(conn, item, now, rechazos):
        props = item.get("props") or {}
        geom = item.get("geom") or {}
        key = _str(item.get("key"), 80)
        if not key or sigpac.ref_key(props) != key:
            return rechazos.append({"key": key, "motivo": "datos"})
        if geom.get("type") not in ("Polygon", "MultiPolygon") or len(json.dumps(geom)) > MAX_GEOM_BYTES:
            return rechazos.append({"key": key, "motivo": "datos"})
        updated = min(int(item.get("updated_at") or now), now + 300_000)
        existing = conn.execute("SELECT updated_at, owner_id, deleted FROM parcelas WHERE key = ?", (key,)).fetchone()
        owner = g.user["id"]
        # Solo el administrador puede poner una tierra a nombre de otro usuario.
        pedido = item.get("owner_id")
        if g.user["is_admin"] and pedido not in (None, ""):
            try:
                pedido = int(pedido)
            except (TypeError, ValueError):
                pedido = None
            if pedido and not conn.execute("SELECT 1 FROM users WHERE id = ?", (pedido,)).fetchone():
                pedido = None
        else:
            pedido = None
        if existing:
            ajena = existing["owner_id"] not in (None, g.user["id"])
            if ajena and not existing["deleted"] and not g.user["is_admin"]:
                return rechazos.append({"key": key, "motivo": "ajena"})
            if not existing["deleted"] or g.user["is_admin"]:
                owner = existing["owner_id"] or owner   # al editar se conserva el dueño
            if existing["updated_at"] > updated and not (existing["deleted"] and ajena):
                return None  # la versión del servidor es más reciente; el cliente la recibirá
        if pedido:
            owner = pedido
        if existing and existing["owner_id"] not in (None, owner):
            db.subir_vis(conn)      # cambia de dueño: todos recargan lo que ven
        clean_props = {f: int(props.get(f) or 0) for f in sigpac.REF_FIELDS}
        for extra in ("pendiente_media", "altitud", "uso_sigpac"):
            if props.get(extra) is not None:
                clean_props[extra] = props[extra]
        ha = sigpac.area_ha(geom)
        clean_props["ha"] = ha
        clean_props["key"] = key
        color = _str(item.get("color"), 7)
        if color and not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            color = ""
        sup = item.get("sup_cultivable")
        try:
            sup = None if sup in (None, "") else max(0.0, min(float(sup), ha * 1.05 + 0.01))
        except (TypeError, ValueError):
            sup = None
        rev = db.next_rev(conn)
        conn.execute(
            "INSERT INTO parcelas(key, nombre, titular, pueblo, props, geom, ha, deleted, updated_at, updated_by, rev,"
            " owner_id, color, sup_cultivable, cultivos) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
            " ON CONFLICT(key) DO UPDATE SET nombre=excluded.nombre,"
            " titular=excluded.titular, pueblo=excluded.pueblo, props=excluded.props, geom=excluded.geom,"
            " ha=excluded.ha, deleted=excluded.deleted, updated_at=excluded.updated_at,"
            " updated_by=excluded.updated_by, rev=excluded.rev, owner_id=excluded.owner_id, color=excluded.color,"
            " sup_cultivable=excluded.sup_cultivable, cultivos=excluded.cultivos",
            (key, _str(item.get("nombre"), 80), _str(item.get("titular"), 60), _str(item.get("pueblo"), 60),
             json.dumps(clean_props), json.dumps(geom), ha, 1 if item.get("deleted") else 0,
             updated, g.user["id"], rev, owner, color, sup,
             json.dumps(cultivos.limpiar(item.get("cultivos")))))
        return None

    def apply_nota(conn, item, now, rechazos, vis):
        try:
            nid = str(uuid.UUID(str(item.get("id"))))
        except ValueError:
            return rechazos.append({"id": item.get("id"), "motivo": "datos"})
        fecha = _str(item.get("fecha"), 10)
        if not DATE_RE.match(fecha):
            return rechazos.append({"id": nid, "motivo": "datos"})
        texto = str(item.get("texto") or "")[:MAX_TEXT]
        parcela_key = _str(item.get("parcela_key"), 80) or None
        if parcela_key and vis is not None:
            row = conn.execute("SELECT owner_id FROM parcelas WHERE key = ?", (parcela_key,)).fetchone()
            if row and row["owner_id"] not in vis:
                return rechazos.append({"id": nid, "motivo": "ajena"})
        updated = min(int(item.get("updated_at") or now), now + 300_000)
        existing = conn.execute("SELECT author_id, updated_at, created_at FROM notas WHERE id = ?", (nid,)).fetchone()
        if existing:
            if existing["author_id"] != g.user["id"] and not g.user["is_admin"]:
                return rechazos.append({"id": nid, "motivo": "permiso"})
            if existing["updated_at"] > updated:
                return None
        if not texto.strip() and not item.get("deleted"):
            return rechazos.append({"id": nid, "motivo": "datos"})
        rev = db.next_rev(conn)
        if existing:
            conn.execute("UPDATE notas SET parcela_key=?, fecha=?, texto=?, updated_at=?, deleted=?, rev=? "
                         "WHERE id=?", (parcela_key, fecha, texto, updated, 1 if item.get("deleted") else 0, rev, nid))
        else:
            created = min(int(item.get("created_at") or updated), now + 300_000)
            conn.execute("INSERT INTO notas(id, parcela_key, fecha, texto, author_id, author_name, created_at,"
                         " updated_at, deleted, rev) VALUES (?,?,?,?,?,?,?,?,?,?)",
                         (nid, parcela_key, fecha, texto, g.user["id"],
                          g.user["display_name"], created, updated, 1 if item.get("deleted") else 0, rev))
        return None

    @app.post("/api/sync")
    @auth.login_required
    def sync():
        data = request.get_json(silent=True) or {}
        try:
            since = int(data.get("since") or 0)
        except (TypeError, ValueError):
            since = 0
        conn = db.connect()
        now = db.now_ms()
        vis = visibles(g.user)
        rech_p, rech_n = [], []
        try:
            conn.execute("BEGIN IMMEDIATE")
            for item in (data.get("parcelas") or [])[:2000]:
                apply_parcela(conn, item, now, rech_p)
            for item in (data.get("notas") or [])[:5000]:
                apply_nota(conn, item, now, rech_n, vis)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        # Si le han cambiado lo que puede ver (compartir, cambio de dueño...), copia completa.
        vis_version = conn.execute("SELECT vis_version FROM users WHERE id = ?", (g.user["id"],)).fetchone()[0]
        completa = since == 0 or data.get("vis") != vis_version
        desde = 0 if completa else since
        # Se fija la revisión antes de leer, para no saltarse cambios que otro
        # dispositivo confirme mientras tanto (se recibirán en la siguiente sync).
        upto = db.current_rev()
        borradas = " AND {a}.deleted = 0" if completa else ""
        fp, ap = filtro_parcelas(vis)
        fn, an = filtro_notas(vis)
        parcelas = conn.execute(
            "SELECT p.*, u.display_name AS owner_name, u.username AS owner_username FROM parcelas p"
            f" LEFT JOIN users u ON u.id = p.owner_id WHERE p.rev > ? AND p.rev <= ? AND {fp}{borradas.format(a='p')}"
            " ORDER BY p.rev",
            [desde, upto] + ap).fetchall()
        notas = conn.execute(
            f"SELECT n.* FROM notas n WHERE n.rev > ? AND n.rev <= ? AND {fn}{borradas.format(a='n')} ORDER BY n.rev",
            [desde, upto] + an).fetchall()
        return jsonify(rev=upto, vis=vis_version, completa=completa,
                       parcelas=[parcela_out(r) for r in parcelas], notas=[nota_out(r) for r in notas],
                       rejected={"parcelas": [r["key"] for r in rech_p], "notas": [r["id"] for r in rech_n]},
                       motivos=rech_p + rech_n)

    # --- Importar y exportar ---------------------------------------------------------
    @app.get("/api/importar/plantilla")
    @auth.login_required
    def plantilla():
        return send_file(io.BytesIO(importexport.plantilla_xlsx()), as_attachment=True,
                         download_name="plantilla-mis-tierras.xlsx",
                         mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")

    @app.post("/api/importar/leer")
    @auth.login_required
    def importar_leer():
        f = request.files.get("fichero")
        if not f or not f.filename:
            return err("fichero", "Elige un fichero Excel (.xlsx) o CSV.")
        try:
            filas, avisos_ = importexport.leer_fichero(f.filename, f.read())
        except ValueError as e:
            return err("fichero", str(e))
        if not filas:
            return err("vacio", " ".join(avisos_) or "No se ha encontrado ninguna tierra en el fichero.")
        for fila in filas:
            fila["cultivo_codigo"] = cultivos.desde_texto(fila.get("cultivo"))
        return jsonify(filas=filas, avisos=avisos_, campana=cultivos.campana_actual())

    @app.post("/api/importar/buscar")
    @auth.login_required
    def importar_buscar():
        data = request.get_json(silent=True) or {}
        filas = (data.get("filas") or [])[:15]
        conn = db.connect()
        marcadas = {r["key"]: ("yo" if r["owner_id"] == g.user["id"] else "otro") for r in conn.execute(
            "SELECT key, owner_id FROM parcelas WHERE deleted = 0")}
        pueblos = db.get_config("pueblos")
        return jsonify(resultados=[importexport.buscar_fila(f, pueblos, marcadas) for f in filas])

    @app.get("/api/exportar")
    @auth.login_required
    def exportar():
        formato = request.args.get("formato", "xlsx")
        agrupar = "recinto" if request.args.get("agrupar") == "recinto" else "tierra"
        validos = [c for c, _, _ in importexport.CAMPOS]
        campos = [c for c in request.args.get("campos", "").split(",") if c in validos] or \
            [c for c, _, d in importexport.CAMPOS if d]
        vis = visibles(g.user)
        conn = db.connect()
        fp, ap = filtro_parcelas(vis)
        sql = ("SELECT p.*, u.display_name AS owner_name, u.username AS owner_username FROM parcelas p"
               f" LEFT JOIN users u ON u.id = p.owner_id WHERE p.deleted = 0 AND {fp}")
        args = list(ap)
        dueno = request.args.get("dueno")
        if dueno and dueno.isdigit():
            sql += " AND p.owner_id = ?"
            args.append(int(dueno))
        parcelas = [{"key": r["key"], "nombre": r["nombre"], "titular": r["titular"], "pueblo": r["pueblo"],
                     "props": json.loads(r["props"]), "geom": json.loads(r["geom"]), "ha": r["ha"],
                     "sup_cultivable": r["sup_cultivable"], "cultivos": json.loads(r["cultivos"] or "{}"),
                     "owner_name": f"{r['owner_name']} (@{r['owner_username']})" if r["owner_username"] else ""}
                    for r in conn.execute(sql, args)]
        fn, an = filtro_notas(vis)
        notas = [dict(r) for r in conn.execute(
            f"SELECT n.parcela_key, n.fecha, n.texto FROM notas n WHERE n.deleted = 0 AND {fn}", an)]
        campana = request.args.get("campana", "")
        if not cultivos.CAMPANA_RE.match(campana):
            campana = cultivos.campana_actual()
        filas = importexport.filas_exportacion(parcelas, notas, agrupar, campana, cultivos.NOMBRES)
        fecha = __import__("datetime").date.today().isoformat()
        tipos = {
            "xlsx": (importexport.a_xlsx, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"),
            "csv": (importexport.a_csv, "text/csv; charset=utf-8", "csv"),
            "kml": (importexport.a_kml, "application/vnd.google-earth.kml+xml", "kml"),
            "geojson": (importexport.a_geojson, "application/geo+json", "geojson"),
        }
        if formato not in tipos:
            return err("formato", "Formato no válido.")
        fn_, mime, ext = tipos[formato]
        return send_file(io.BytesIO(fn_(filas, campos)), as_attachment=True,
                         download_name=f"mis-tierras-{fecha}.{ext}", mimetype=mime)

    @app.get("/api/exportar/campos")
    @auth.login_required
    def campos_exportar():
        return jsonify(campos=[{"clave": c, "titulo": t, "defecto": d} for c, t, d in importexport.CAMPOS])

    # --- Compartir y dueños -------------------------------------------------------------
    @app.get("/api/usuarios/nombres")
    @auth.login_required
    def nombres_usuarios():
        rows = db.connect().execute("SELECT id, display_name, username FROM users WHERE active = 1 ORDER BY display_name")
        return jsonify(usuarios=[{"id": r["id"], "display_name": r["display_name"], "username": r["username"]} for r in rows])

    @app.get("/api/compartir")
    @auth.login_required
    def get_compartir():
        conn = db.connect()
        con = [r["user_id"] for r in conn.execute("SELECT user_id FROM compartidos WHERE owner_id = ?", (g.user["id"],))]
        conmigo = [{"id": r["id"], "display_name": r["display_name"]} for r in conn.execute(
            "SELECT u.id, u.display_name FROM compartidos c JOIN users u ON u.id = c.owner_id WHERE c.user_id = ?"
            " ORDER BY u.display_name", (g.user["id"],))]
        return jsonify(con=con, conmigo=conmigo)

    @app.put("/api/compartir")
    @auth.login_required
    def put_compartir():
        data = request.get_json(silent=True) or {}
        try:
            nuevos = {int(u) for u in data.get("user_ids") or []} - {g.user["id"]}
        except (TypeError, ValueError):
            return err("usuarios", "Lista de usuarios no válida.")
        conn = db.connect()
        validos = {r["id"] for r in conn.execute("SELECT id FROM users")}
        nuevos &= validos
        antes = {r["user_id"] for r in conn.execute("SELECT user_id FROM compartidos WHERE owner_id = ?", (g.user["id"],))}
        conn.execute("DELETE FROM compartidos WHERE owner_id = ?", (g.user["id"],))
        for uid in nuevos:
            conn.execute("INSERT INTO compartidos(owner_id, user_id) VALUES (?, ?)", (g.user["id"], uid))
        db.subir_vis(conn, antes ^ nuevos)
        conn.commit()
        return get_compartir()

    @app.post("/api/parcelas/propietario")
    @auth.admin_required
    def cambiar_propietario():
        data = request.get_json(silent=True) or {}
        conn = db.connect()
        try:
            owner = int(data.get("owner_id"))
        except (TypeError, ValueError):
            return err("usuario", "Elige un usuario.")
        if not conn.execute("SELECT 1 FROM users WHERE id = ?", (owner,)).fetchone():
            return err("usuario", "Ese usuario no existe.", 404)
        keys = [_str(k, 80) for k in (data.get("keys") or [])][:500]
        conn.execute("BEGIN IMMEDIATE")
        for k in keys:
            # No se toca updated_at: así no se pierde un cambio hecho sin conexión justo antes.
            conn.execute("UPDATE parcelas SET owner_id = ?, rev = ? WHERE key = ?", (owner, db.next_rev(conn), k))
        db.subir_vis(conn)
        conn.commit()
        return jsonify(ok=True, cambiadas=len(keys))

    @app.errorhandler(404)
    def not_found(e):
        if request.path.startswith("/api/"):
            return err("no_existe", "No encontrado.", 404)
        return e

    @app.errorhandler(500)
    def server_error(e):
        return err("servidor", "Error interno del servidor.", 500)

    return app
