"""Servidor local de pruebas con SIGPAC/IGN simulados (no sale a internet)."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tests"))
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp(prefix="tierras-"))

from test_api import fake_get  # noqa: E402
from app import catastro, create_app, sigpac, tiles  # noqa: E402

sigpac._session.get = fake_get
tiles._session.get = fake_get
catastro._session.get = fake_get
app = create_app()

if __name__ == "__main__":
    print("DATA_DIR", os.environ["DATA_DIR"])
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "8765")), threaded=True)
