# --- Leaflet (se descarga del registro npm al construir la imagen) ---
FROM node:22-alpine AS vendor
WORKDIR /v
RUN npm pack leaflet@1.9.4 --silent && tar xzf leaflet-1.9.4.tgz

# --- Aplicación ---
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    TILE_DIR=/cache/tiles \
    TZ=Europe/Madrid
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY wsgi.py .
COPY app ./app
COPY static ./static
COPY --from=vendor /v/package/dist/leaflet.js /v/package/dist/leaflet.css ./static/vendor/leaflet/
COPY --from=vendor /v/package/dist/images ./static/vendor/leaflet/images
RUN useradd -u 1000 -m tierras && mkdir -p /data /cache/tiles && chown -R tierras /data /cache
USER tierras
VOLUME ["/data", "/cache"]
EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/estado', timeout=4)" || exit 1
# Un solo proceso con varios hilos: SQLite y el límite de intentos de acceso viven en memoria compartida.
CMD ["gunicorn", "-b", "0.0.0.0:8000", "-w", "1", "--threads", "8", "--timeout", "120", "--access-logfile", "-", "wsgi:app"]
