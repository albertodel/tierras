# Mis Tierras

Tus tierras en el mapa y las notas del campo, en tu propia Raspberry Pi.

- **Mapa** con la foto aérea del PNOA (IGN) y los recintos SIGPAC. Tocas un recinto y pulsas **«Es mía»**, o lo buscas por pueblo, polígono y parcela.
- **Mis tierras**: lista por pueblo con las hectáreas (calculadas a partir del recinto, son aproximadas).
- **Medir** distancias y superficies tocando el mapa o caminando con el GPS, y **tierras**: superficie y perímetro de una o varias (Ctrl + clic o «Seleccionar varias»), con el total y, si son colindantes, el perímetro del conjunto.
- **Cómo llegar** (abre Google Maps), **coordenadas** (decimales y UTM) del punto tocado o mantenido pulsado.
- **Capas**: foto aérea o mapa, recintos SIGPAC y **parcelas del Catastro** (WMS de la D. G. del Catastro, a través de la Pi). Con solo el Catastro visible, al tocar una parcela se ven su referencia catastral, superficie y cultivos (servicios OVC + WFS INSPIRE), con enlace a la Sede e impresión.
- Tocar fuera de un recinto cierra la ficha y quita la selección.
- **Imprimir o guardar en PDF** el plano de una tierra con sus datos y notas.
- **Importar** tierras desde Excel o CSV (columnas Pueblo, Polígono, Parcela, Recinto, Nombre, Cultivo, Superficie cultivable o Referencia catastral; si no hay columna de pueblo se usa el nombre de la hoja), con revisión antes de marcar. **Exportar** a Excel, CSV, KML (Google Earth) o GeoJSON (QGIS) eligiendo los datos: superficie SIGPAC y cultivable, cultivo de la campaña, perímetro, coordenadas, UTM, referencia SIGPAC, pendiente, altitud, notas…
- **Notas** del campo por tierra y fecha. Se pueden escribir **sin cobertura** y se envían solas al volver la conexión.
- **Cada tierra es de una cuenta de usuario** y sale en el mapa del color de esa cuenta, con **leyenda** (si dos usuarios se llaman igual, se distinguen por su usuario). Lo que marca cada uno es suyo; solo el administrador puede marcar, importar o pasar tierras a nombre de otro.
- **Colorear por** (en la leyenda): por dueño (solo el administrador o quien ve tierras compartidas), por cultivo de la campaña o con el color que elija cada uno para sus tierras. Se recuerda por cuenta: el administrador empieza por dueño y el resto por su color.
- **Cultivo por campaña** (de septiembre a agosto, p. ej. 2026/27) y **superficie cultivable** editable (por defecto la de SIGPAC). En «Mis tierras» salen las **hectáreas por cultivo** con barras y porcentaje.
- **Etiquetas sin amontonarse**: si dos recintos con el mismo nombre quedan cerca en la pantalla, solo se ve una etiqueta; al acercarse vuelven a salir todas.
- **Cada usuario ve sus tierras y notas.** Cada uno puede **compartir** las suyas con otros usuarios (las ven y escriben notas, pero no las cambian). El administrador lo ve todo y puede cambiar el dueño de una tierra.
- **Varias cuentas** abiertas en el mismo móvil; se cambia de una a otra tocando el avatar, sin contraseña.
- **Accesibilidad**: tamaño de letra (por defecto el del sistema; en iPhone sigue el *Tamaño del texto* de Ajustes), tema claro u oscuro, contraste alto, botones grandes, letra en negrita y sin animaciones.
- Se instala en el móvil como una app (PWA) desde el navegador.

> Las notas son para uso propio. El cuaderno oficial (obligatorio en digital para fitosanitarios desde el 1/1/2027) es el **CUECyL** de la Junta.

## Cómo funciona

| Pieza | Detalle |
|---|---|
| Servidor | Python 3.13 + Flask + SQLite (`/data/tierras.db`), gunicorn con 1 proceso y 8 hilos |
| Recintos | [API OGC de SIGPAC](https://sigpac-hubcloud.es/ogcapi) del FEGA (CC BY 4.0). Se guardan en caché en la Pi por celdas de 0,01° durante 30 días |
| Foto aérea / mapa | WMTS del IGN (PNOA y mapa base), servidos a través de la Pi (`/tiles/...`) con caché en disco (`/cache/tiles`) |
| Móvil | IndexedDB (tierras, notas y cola de envíos) + service worker (app y teselas sin conexión) |
| Sincronización | `POST /api/sync` con revisiones; si dos personas cambian lo mismo, gana el último cambio. Cuando cambia lo que un usuario puede ver (compartir, cambio de dueño) recibe una copia completa |
| Sesiones | Token por dispositivo y cuenta (caduca tras 180 días sin uso); lista de sesiones abiertas con opción de cerrarlas. Bloqueo de 15 min tras 5 intentos fallidos desde la misma IP (20 por usuario), guardado en la base de datos. Avisos opcionales a Discord |

**Importante:** el modo sin conexión y el GPS solo funcionan entrando por **HTTPS** (es una exigencia de los navegadores). Por eso el acceso desde fuera va por un túnel de Cloudflare. En casa, por `http://tierras.pi`, todo lo demás funciona.

## Despliegue

### 1. Repositorio e imagen

1. Crea el repositorio `albertodel/tierras` en GitHub y sube este código desde la Pi (por SSH, igual que con nóminas).
2. La acción `.github/workflows/docker.yml` pasa las pruebas y publica `ghcr.io/albertodel/tierras:latest` para `arm64` y `amd64`.
3. Si el paquete de GHCR sale privado: GitHub → Packages → tierras → Package settings → *Change visibility* → Public (o añade credenciales de GHCR en Portainer).

### 2. Túnel de Cloudflare

1. Compra un dominio (un `.es` cuesta unos 10 €/año) y añádelo a Cloudflare (plan Free). Cambia los DNS del dominio a los que te indique Cloudflare.
2. Cloudflare → **Zero Trust** → *Networks* → **Tunnels** → *Create a tunnel* → tipo **Cloudflared** → nombre `pi`.
3. En el paso de instalación elige **Docker** y copia solo el **token** (lo que va después de `--token`).
4. *Public Hostname*: subdominio `tierras`, dominio el tuyo, servicio **HTTP** → `tierras:8000`.

### 3. Stack en Portainer

*Stacks → Add stack → `tierras`* → pega `docker-compose.yml`. En *Environment variables* añade `TUNNEL_TOKEN` con el token del paso anterior → *Deploy*.

- El puerto **8090** es para entrar en casa. Si ya lo usas, cámbialo.
- Si de momento no quieres túnel, borra el servicio `cloudflared`.

### 4. Primera vez

Abre `https://tierras.tudominio.es`. La app pide crear el **usuario administrador**. Luego, en el menú de la cuenta (avatar):

- **Usuarios** → crea las cuentas (por ejemplo, `padre`).
- **Pueblos** → vienen Brazacorta (09-055) y Huerta de Rey (09-174). Hinojar del Rey, Peñalba de Castro y Quintanarraya pertenecen a Huerta de Rey. Si en SIGPAC tienen polígonos propios como *agregado*, toca un recinto suyo en el mapa: la ficha muestra «Mun. 174 · Agr. X». Añádelo como pueblo con ese agregado. Mientras tanto, el buscador de Huerta de Rey muestra todas las coincidencias y deja elegir.

### 5. Integración con el homelab (como siempre)

1. **Pi-hole** → Local DNS: `tierras.pi` → `192.168.1.10`.
2. **NPM** → Proxy host `tierras.pi` → `http://192.168.1.10:8090`, con Websockets activado.
3. **Homepage** → grupo *Herramientas*, `href: http://tierras.pi`, icono `mdi-sprout`.
4. **Uptime Kuma** → monitor HTTP a `http://192.168.1.10:8090/api/estado` y otro a `https://tierras.tudominio.es/api/estado` (este comprueba el túnel).
5. **Backrest**: el volumen `tierras_tierras_data` entra solo en el backup. Añade la exclusión `/sources/volumes/tierras_tierras_cache` (son teselas que se pueden volver a descargar; el Drive va justo). La app hace cada día a las 04:00 una copia coherente de la base de datos en `copias/tierras.db`, antes del backup de las 05:00.

### 6. En el móvil

- **Android (Chrome):** menú ⋮ → *Instalar aplicación* (o *Añadir a pantalla de inicio*).
- **iPhone (Safari):** botón Compartir → *Añadir a pantalla de inicio*.

Para el campo: **menú de la cuenta → Usar sin conexión → «Descargar alrededor de mis tierras»**, con wifi. Las notas sin cobertura quedan como «por enviar» y salen solas.

## Desarrollo y pruebas

```bash
pip install -r requirements.txt pytest
python -m pytest -q                 # API con SIGPAC e IGN simulados
tests/run_ui.sh                     # interfaz con Playwright (necesita node + playwright)
python tests/run_dev.py             # servidor local con datos simulados en :8765
```

Variables de entorno: `DISCORD_WEBHOOK` (avisos de accesos bloqueados e inicios de sesión desde dispositivos nuevos), `DATA_DIR`, `TILE_DIR`, `TILE_REGION` (zona servida a zoom ≥ 9), `CATASTRO_WMS`, `CATASTRO_LAYERS`, `SIGPAC_API`, `SIGPAC_CACHE_DAYS`, `TOKEN_MAX_IDLE_DAYS`, `TRUST_PROXY`, `DB_SNAPSHOT`, `DB_SNAPSHOT_HOUR`.

## Ideas para más adelante

- Fotos en las notas.
- Conectar con **LubeLogger**: que una labor sume horas a la máquina.
- Exportar las notas a CSV o PDF por campaña.
- Campos opcionales por tierra (cultivo de la campaña), si hiciera falta.

## Atribuciones

Recintos: SIGPAC · Fondo Español de Garantía Agraria (FEGA), CC BY 4.0. Parcelas: © Dirección General del Catastro. Foto aérea y mapa base: PNOA y mapa base © Instituto Geográfico Nacional, CC BY 4.0. Mapa: [Leaflet](https://leafletjs.com) (BSD-2).
