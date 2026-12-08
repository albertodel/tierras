"""Usuarios, contraseñas, tokens de sesión y límite de intentos de acceso."""
import base64
import functools
import hashlib
import hmac
import os
import secrets
import time

from flask import g, jsonify, request

from . import avisos, db

TOKEN_MAX_IDLE_DAYS = int(os.environ.get("TOKEN_MAX_IDLE_DAYS", "180"))
TRUST_PROXY = os.environ.get("TRUST_PROXY", "1") == "1"

# --- Contraseñas (scrypt de la librería estándar, sin dependencias) ---------

_N, _R, _P = 2 ** 14, 8, 1


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.scrypt(password.encode(), salt=salt, n=_N, r=_R, p=_P, dklen=32)
    return "scrypt${}${}".format(base64.b64encode(salt).decode(), base64.b64encode(dk).decode())


def check_password(password: str, stored: str) -> bool:
    try:
        _, salt_b64, dk_b64 = stored.split("$")
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
    except ValueError:
        return False
    dk = hashlib.scrypt(password.encode(), salt=salt, n=_N, r=_R, p=_P, dklen=len(expected))
    return hmac.compare_digest(dk, expected)


def validate_password(password: str):
    if not password or len(password) < 8:
        return "La contraseña tiene que tener al menos 8 caracteres."
    return None


# --- Tokens ------------------------------------------------------------------

def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_token(user_id: int, device: str) -> str:
    token = secrets.token_urlsafe(32)
    now = db.now_ms()
    ip = client_ip()
    conn = db.connect()
    conn.execute("INSERT INTO tokens(token_hash, user_id, device, created_at, last_used, ip, last_ip) "
                 "VALUES (?, ?, ?, ?, ?, ?, ?)", (_hash_token(token), user_id, device[:120], now, now, ip, ip))
    conn.commit()
    return token


def session_id(token_hash: str) -> str:
    """Identificador corto y público de una sesión (no permite reconstruir el token)."""
    return token_hash[:16]


def current_session_id():
    return session_id(_hash_token(g.token))


def revoke_token(token: str):
    conn = db.connect()
    conn.execute("DELETE FROM tokens WHERE token_hash = ?", (_hash_token(token),))
    conn.commit()


def user_from_token(token: str):
    conn = db.connect()
    row = conn.execute(
        "SELECT u.*, t.last_used FROM tokens t JOIN users u ON u.id = t.user_id "
        "WHERE t.token_hash = ?", (_hash_token(token),)).fetchone()
    if not row or not row["active"]:
        return None
    now = db.now_ms()
    if now - row["last_used"] > TOKEN_MAX_IDLE_DAYS * 86400 * 1000:
        revoke_token(token)
        return None
    # Actualiza "último uso" como mucho una vez por hora para no escribir en cada petición.
    if now - row["last_used"] > 3600 * 1000:
        conn.execute("UPDATE tokens SET last_used = ?, last_ip = ? WHERE token_hash = ?",
                     (now, client_ip(), _hash_token(token)))
        conn.commit()
    return row


def public_user(row):
    return {"id": row["id"], "username": row["username"], "display_name": row["display_name"],
            "is_admin": bool(row["is_admin"])}


def _bearer():
    header = request.headers.get("Authorization", "")
    if header.startswith("Bearer "):
        return header[7:].strip()
    return None


def login_required(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        token = _bearer()
        user = user_from_token(token) if token else None
        if not user:
            return jsonify(error="no_autenticado", message="La sesión ha caducado. Vuelve a entrar."), 401
        g.user = user
        g.token = token
        return fn(*args, **kwargs)
    return wrapper


def admin_required(fn):
    @functools.wraps(fn)
    @login_required
    def wrapper(*args, **kwargs):
        if not g.user["is_admin"]:
            return jsonify(error="prohibido", message="Solo el administrador puede hacer esto."), 403
        return fn(*args, **kwargs)
    return wrapper


# --- Límite de intentos (guardado en la base de datos) ---------------------------

MAX_FAILS = 5
WINDOW_S = 15 * 60


def client_ip():
    if TRUST_PROXY:
        cf = request.headers.get("CF-Connecting-IP")
        if cf:
            return cf.strip()
        xff = request.headers.get("X-Forwarded-For")
        if xff:
            return xff.split(",")[0].strip()
    return request.remote_addr or "?"


def _keys(username):
    return ("ip:" + client_ip(), "user:" + (username or "").lower())


def _limite(clave):
    # Por IP se bloquea pronto; por usuario se tolera más, para que un ataque
    # desde fuera no deje a la familia sin poder entrar.
    return MAX_FAILS if clave.startswith("ip:") else MAX_FAILS * 4


def is_locked(username) -> int:
    """Devuelve los segundos que quedan de bloqueo (0 si no está bloqueado)."""
    now = time.time()
    desde = int((now - WINDOW_S) * 1000)
    conn = db.connect()
    wait = 0
    for clave in _keys(username):
        rows = conn.execute("SELECT ts FROM login_fallos WHERE clave = ? AND ts > ? ORDER BY ts",
                            (clave, desde)).fetchall()
        if len(rows) >= _limite(clave):
            wait = max(wait, int(WINDOW_S - (now - rows[0]["ts"] / 1000)) + 1)
    return wait


def register_fail(username):
    now = db.now_ms()
    conn = db.connect()
    conn.execute("DELETE FROM login_fallos WHERE ts < ?", (now - WINDOW_S * 1000,))
    for clave in _keys(username):
        conn.execute("INSERT INTO login_fallos(clave, ts) VALUES (?, ?)", (clave, now))
    conn.commit()
    # ¿Acaba de quedar bloqueado algo? Aviso a Discord (como mucho uno cada 15 min por clave).
    for clave in _keys(username):
        n = conn.execute("SELECT COUNT(*) FROM login_fallos WHERE clave = ? AND ts > ?",
                         (clave, now - WINDOW_S * 1000)).fetchone()[0]
        if n >= _limite(clave):
            que = f"la IP {clave[3:]}" if clave.startswith("ip:") else f"el usuario «{clave[5:]}»"
            avisos.enviar(f"🔒 **Mis Tierras**: bloqueado {que} durante 15 min tras {n} intentos fallidos "
                          f"(último intento: usuario «{username}», IP {client_ip()}).", clave=f"bloqueo:{clave}")


def clear_fails(username):
    conn = db.connect()
    for clave in _keys(username):
        conn.execute("DELETE FROM login_fallos WHERE clave = ?", (clave,))
    conn.commit()
