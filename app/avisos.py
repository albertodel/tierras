"""Avisos a Discord (opcional): intentos de acceso bloqueados e inicios de sesión.

Se activa poniendo la variable de entorno DISCORD_WEBHOOK con la URL del webhook.
Se envían en segundo plano para no retrasar la respuesta de la app.
"""
import logging
import os
import threading
import time

import requests

log = logging.getLogger("tierras.avisos")
_ultimos = {}
_lock = threading.Lock()


def _webhook():
    return os.environ.get("DISCORD_WEBHOOK", "").strip()


def enviar(texto, clave=None, cada_s=900):
    """Envía un aviso. Con `clave`, como mucho uno cada `cada_s` segundos (evita inundar el canal)."""
    url = _webhook()
    if not url:
        return
    if clave:
        with _lock:
            ahora = time.time()
            if ahora - _ultimos.get(clave, 0) < cada_s:
                return
            _ultimos[clave] = ahora

    def _post():
        try:
            requests.post(url, json={"username": "Mis Tierras", "content": texto[:1900]}, timeout=10)
        except requests.RequestException as e:
            log.warning("No se ha podido enviar el aviso a Discord: %s", e)

    threading.Thread(target=_post, daemon=True).start()
