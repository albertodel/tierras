#!/bin/sh
# Lanza un servidor limpio con datos simulados y ejecuta la prueba de interfaz.
cd "$(dirname "$0")/.."
# Leaflet simulado (en Docker va el real)
mkdir -p static/vendor/leaflet && cp tests/leaflet-stub.js static/vendor/leaflet/leaflet.js && echo "/* stub */" > static/vendor/leaflet/leaflet.css
pkill -f run_dev.py 2>/dev/null; sleep 0.5
PORT=8765 python3 tests/run_dev.py > /tmp/dev.log 2>&1 &
sleep 2
PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-/opt/pw-browsers} node tests/ui_test.mjs
