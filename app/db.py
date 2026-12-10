"""Base de datos SQLite: esquema, conexión y utilidades."""
import json
import os
import sqlite3
import threading
import time

DATA_DIR = os.environ.get("DATA_DIR", "/data")
DB_PATH = os.path.join(DATA_DIR, "tierras.db")

_local = threading.local()
_rev_lock = threading.Lock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    pass_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device TEXT,
    created_at INTEGER NOT NULL,
    last_used INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Recintos SIGPAC marcados como propios. La clave es la referencia SIGPAC
-- completa (prov-mun-agr-zona-pol-par-rec), así dos móviles que marquen el
-- mismo recinto sin conexión no crean duplicados.
CREATE TABLE IF NOT EXISTS parcelas (
    key TEXT PRIMARY KEY,
    nombre TEXT NOT NULL DEFAULT '',
    titular TEXT NOT NULL DEFAULT '',
    pueblo TEXT NOT NULL DEFAULT '',
    props TEXT NOT NULL,
    geom TEXT NOT NULL,
    ha REAL NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    updated_by INTEGER,
    rev INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS parcelas_rev ON parcelas(rev);

CREATE TABLE IF NOT EXISTS notas (
    id TEXT PRIMARY KEY,
    parcela_key TEXT,
    fecha TEXT NOT NULL,
    texto TEXT NOT NULL,
    author_id INTEGER NOT NULL,
    author_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    rev INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notas_rev ON notas(rev);

-- Caché local de recintos SIGPAC descargados de la API oficial.
CREATE TABLE IF NOT EXISTS recintos (
    key TEXT PRIMARY KEY,
    provincia INTEGER, municipio INTEGER, agregado INTEGER, zona INTEGER,
    poligono INTEGER, parcela INTEGER, recinto INTEGER,
    props TEXT NOT NULL,
    geom TEXT NOT NULL,
    minx REAL, miny REAL, maxx REAL, maxy REAL,
    fetched_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS recintos_bbox ON recintos(minx, maxx, miny, maxy);
CREATE INDEX IF NOT EXISTS recintos_ref ON recintos(provincia, municipio, poligono, parcela);

-- Celdas de rejilla (0,01°) ya descargadas, para no repetir consultas.
CREATE TABLE IF NOT EXISTS celdas (
    cell TEXT PRIMARY KEY,
    fetched_at INTEGER NOT NULL,
    count INTEGER NOT NULL
);
"""

DEFAULT_CONFIG = {
    # Pueblos para el buscador. agregado/zona = null significa "cualquiera".
    "pueblos": [
        {"id": "brazacorta", "nombre": "Brazacorta", "provincia": 9, "municipio": 55,
         "agregado": None, "zona": None},
        {"id": "huerta-de-rey", "nombre": "Huerta de Rey", "provincia": 9, "municipio": 174,
         "agregado": None, "zona": None},
    ],
    # Nombres que aparecen como sugerencia en el campo "Titular".
    "titulares": [],
}


def now_ms():
    return int(time.time() * 1000)


def connect():
    conn = getattr(_local, "conn", None)
    if conn is None:
        os.makedirs(DATA_DIR, exist_ok=True)
        conn = sqlite3.connect(DB_PATH, timeout=15, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=15000")
        _local.conn = conn
    return conn


def _columnas(conn, tabla):
    return {r["name"] for r in conn.execute(f"PRAGMA table_info({tabla})")}


def _migrar(conn):
    """Cambios de esquema sobre bases de datos ya existentes."""
    # v1.0.8: cada tierra tiene dueño; lo ya marcado pasa a quien lo marcó.
    if "owner_id" not in _columnas(conn, "parcelas"):
        conn.execute("ALTER TABLE parcelas ADD COLUMN owner_id INTEGER")
        admin = conn.execute("SELECT id FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1").fetchone()
        conn.execute("UPDATE parcelas SET owner_id = COALESCE(updated_by, ?)", (admin["id"] if admin else None,))
    # Versión de visibilidad: cambia cuando a un usuario le cambian lo que puede ver
    # (le comparten o dejan de compartir), para forzar una sincronización completa.
    if "vis_version" not in _columnas(conn, "users"):
        conn.execute("ALTER TABLE users ADD COLUMN vis_version INTEGER NOT NULL DEFAULT 0")
    conn.execute("CREATE INDEX IF NOT EXISTS parcelas_owner ON parcelas(owner_id)")
    # v1.0.9: sesiones con IP; intentos fallidos guardados (sobreviven a reinicios).
    cols = _columnas(conn, "tokens")
    if "ip" not in cols:
        conn.execute("ALTER TABLE tokens ADD COLUMN ip TEXT")
    if "last_ip" not in cols:
        conn.execute("ALTER TABLE tokens ADD COLUMN last_ip TEXT")
    # v1.0.13: color elegido, superficie cultivable y cultivo por campaña.
    cols = _columnas(conn, "parcelas")
    if "color" not in cols:
        conn.execute("ALTER TABLE parcelas ADD COLUMN color TEXT NOT NULL DEFAULT ''")
    if "sup_cultivable" not in cols:
        conn.execute("ALTER TABLE parcelas ADD COLUMN sup_cultivable REAL")
    if "cultivos" not in cols:
        conn.execute("ALTER TABLE parcelas ADD COLUMN cultivos TEXT NOT NULL DEFAULT '{}'")
    conn.execute("""CREATE TABLE IF NOT EXISTS login_fallos (
        clave TEXT NOT NULL, ts INTEGER NOT NULL)""")
    conn.execute("CREATE INDEX IF NOT EXISTS login_fallos_clave ON login_fallos(clave, ts)")
    conn.execute("""CREATE TABLE IF NOT EXISTS compartidos (
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (owner_id, user_id))""")


def subir_vis(conn, user_ids=None):
    """Obliga a esos usuarios (o a todos) a hacer una sincronización completa."""
    if user_ids is None:
        conn.execute("UPDATE users SET vis_version = vis_version + 1")
    else:
        for uid in set(user_ids):
            conn.execute("UPDATE users SET vis_version = vis_version + 1 WHERE id = ?", (uid,))


def init_db():
    conn = connect()
    conn.executescript(SCHEMA)
    _migrar(conn)
    for key, value in DEFAULT_CONFIG.items():
        conn.execute("INSERT OR IGNORE INTO config(key, value) VALUES (?, ?)",
                     (key, json.dumps(value, ensure_ascii=False)))
    conn.execute("INSERT OR IGNORE INTO config(key, value) VALUES ('rev', '0')")
    conn.commit()


def get_config(key):
    row = connect().execute("SELECT value FROM config WHERE key = ?", (key,)).fetchone()
    return json.loads(row["value"]) if row else None


def set_config(key, value):
    conn = connect()
    conn.execute("INSERT INTO config(key, value) VALUES (?, ?) "
                 "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                 (key, json.dumps(value, ensure_ascii=False)))
    conn.commit()


def next_rev(conn):
    """Contador global de revisiones para la sincronización (dentro de la transacción)."""
    with _rev_lock:
        row = conn.execute("SELECT value FROM config WHERE key = 'rev'").fetchone()
        rev = int(row["value"]) + 1
        conn.execute("UPDATE config SET value = ? WHERE key = 'rev'", (str(rev),))
        return rev


def current_rev():
    row = connect().execute("SELECT value FROM config WHERE key = 'rev'").fetchone()
    return int(row["value"])


def snapshot():
    """Copia coherente de la base de datos (para que Backrest copie un fichero cerrado)."""
    dest_dir = os.path.join(DATA_DIR, "copias")
    os.makedirs(dest_dir, exist_ok=True)
    tmp = os.path.join(dest_dir, "tierras.db.tmp")
    src = sqlite3.connect(DB_PATH, timeout=30)
    dst = sqlite3.connect(tmp)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    os.replace(tmp, os.path.join(dest_dir, "tierras.db"))


def start_snapshot_thread(hour=4):
    """Hace la copia cada día a las `hour` (antes del backup de las 05:00) y al arrancar."""
    import logging
    from datetime import datetime, timedelta

    log = logging.getLogger("tierras.db")

    def loop():
        while True:
            try:
                snapshot()
                log.info("Copia de la base de datos hecha en copias/tierras.db")
            except Exception:  # noqa: BLE001
                log.exception("No se ha podido hacer la copia de la base de datos")
            now = datetime.now()
            nxt = now.replace(hour=hour, minute=0, second=0, microsecond=0)
            if nxt <= now:
                nxt += timedelta(days=1)
            time.sleep((nxt - now).total_seconds())

    threading.Thread(target=loop, name="snapshot", daemon=True).start()
