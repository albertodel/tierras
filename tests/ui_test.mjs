// Prueba de la interfaz con Playwright (móvil). Uso: node tests/ui_test.mjs
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:8765';
const SHOTS = process.env.SHOTS || '/tmp/shots';
const errors = [];
const ok = (cond, msg) => { if (!cond) throw new Error(`FALLO: ${msg}`); console.log(`✓ ${msg}`); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'es-ES' });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });

// Vista inicial cerca de los recintos simulados y con zoom alto
await page.addInitScript(() => {
  localStorage.setItem('tierras.vista', JSON.stringify({ c: [41.8005, -3.4995], z: 16 }));
  window.open = (u) => { window.__abierto = u; return null; };
  window.print = () => { window.__impreso = document.getElementById('print-area')?.textContent || ''; };
});
await page.goto(BASE);

// 1. Configuración inicial
await page.waitForSelector('#auth-screen:not([hidden])');
ok(await page.isVisible('#auth-name-field'), 'pantalla de configuración inicial');
await page.screenshot({ path: `${SHOTS}/01-setup.png` });
await page.fill('#auth-display', 'Alberto');
await page.fill('#auth-user', 'alberto');
await page.fill('#auth-pass', 'secreto123');
await page.click('#auth-submit');
await page.waitForSelector('#app:not([hidden])');
ok(true, 'entra en la app tras crear el administrador');

// 2. Recintos cargados en el mapa y tocar uno
await page.waitForFunction(() => window.__L_layers.length >= 2);
await page.waitForTimeout(300);
await page.screenshot({ path: `${SHOTS}/02-mapa.png` });
await page.evaluate(() => window.__L_layers.find((l) => l.obj.id === '9-174-0-0-5-12-1').click());
await page.waitForSelector('#sheet:not([hidden])');
await page.waitForTimeout(400);
const sheetTxt = await page.textContent('#sheet');
ok(sheetTxt.includes('Pol. 5 · Parc. 12') && sheetTxt.includes('Huerta de Rey'), 'hoja con datos del recinto');
ok(sheetTxt.includes('Marcar toda la parcela (2 recintos)'), 'ofrece marcar toda la parcela');
await page.screenshot({ path: `${SHOTS}/03-hoja-recinto.png` });

// 3. Marcar toda la parcela
await page.click('text=Marcar toda la parcela');
await page.waitForSelector('dialog[open]');
await page.fill('dialog input[placeholder^="Por ejemplo"]', 'La Hoya');
ok(!(await page.textContent('dialog')).includes('Titular'), 'marcar: sin campo «Titular» de texto libre');
await page.screenshot({ path: `${SHOTS}/04-marcar.png` });
await page.click('dialog button[type=submit]');
await page.waitForFunction(() => !document.querySelector('dialog').open);
await page.waitForFunction(() => document.querySelector('#sync-chip').textContent.includes('Al día'), null, { timeout: 8000 });
ok(true, 'parcela marcada y sincronizada');

// 4. Mis tierras
await page.click('.tab[data-view=tierras]');
const tierras = await page.textContent('#tierras-content');
ok(tierras.includes('La Hoya') && tierras.includes('2 recintos'), 'aparece en Mis tierras agrupada');
await page.screenshot({ path: `${SHOTS}/05-mis-tierras.png` });

// 5. Nota desde la tierra
await page.click('#tierras-content .list-item');
await page.waitForSelector('dialog[open]');
await page.click('dialog >> text=Añadir nota');
ok((await page.$eval('dialog select', (s) => s.selectedOptions[0].textContent)).startsWith('La Hoya'), 'nota nueva con la tierra ya elegida');
await page.fill('dialog textarea', 'Sembrado trigo, 180 kg/ha. Tractor John Deere.');
await page.screenshot({ path: `${SHOTS}/06-nota.png` });
await page.click('dialog button[type=submit]');
await page.click('.tab[data-view=notas]');
const notas = await page.textContent('#notas-content');
ok(notas.includes('Sembrado trigo') && (await page.textContent('#notas-content .nota-tierra')) === 'La Hoya', 'nota visible en Notas con su tierra');
await page.screenshot({ path: `${SHOTS}/07-notas.png` });

// 6. Sin conexión: nota guardada en local y enviada al volver
await ctx.setOffline(true);
await page.evaluate(() => window.dispatchEvent(new Event('offline')));
await page.click('#btn-nueva-nota');
await page.fill('dialog textarea', 'Nota sin cobertura');
await page.click('dialog button[type=submit]');
await page.waitForFunction(() => document.querySelector('#sync-chip').textContent.includes('Sin conexión · 1 pendiente'));
ok(true, 'sin conexión: 1 pendiente');
await page.screenshot({ path: `${SHOTS}/08-offline.png` });
// Recargar la app sin conexión: la sirve el service worker
await page.reload();
await page.waitForSelector('#app:not([hidden])', { timeout: 10000 });
await page.waitForFunction(() => document.querySelector('#notas-content').textContent.includes('Nota sin cobertura'));
ok(true, 'la app abre sin conexión y conserva la nota pendiente');
await page.click('.tab[data-view=notas]');
await ctx.setOffline(false);
await page.evaluate(() => window.dispatchEvent(new Event('online')));
await page.waitForFunction(() => document.querySelector('#sync-chip').textContent.includes('Al día'), null, { timeout: 8000 });
ok(true, 'al volver la conexión se envía');

// 7. Accesibilidad
await page.click('#avatar-btn');
await page.click('dialog >> text=Accesibilidad');
await page.click('dialog .seg[aria-label="Tamaño de letra"] >> text=Muy grande');
await page.click('dialog .seg[aria-label="Contraste"] >> text=Alto');
ok(await page.evaluate(() => document.documentElement.dataset.text === 'muy-grande' && document.documentElement.dataset.contrast === 'high'), 'cambia tamaño de letra y contraste');
ok(!(await page.textContent('#dialog-body')).includes('null'), 'sin textos «null» en el diálogo');
await page.screenshot({ path: `${SHOTS}/09-accesibilidad.png` });
await page.click('dialog >> text=Volver a lo del sistema');
ok(await page.evaluate(() => !document.documentElement.dataset.text && document.documentElement.classList.contains('text-system')), 'vuelve a seguir al sistema');
await page.click('#dialog-close');

// 8. Crear usuario y tener dos cuentas abiertas
await page.click('#avatar-btn');
await page.click('dialog >> text=Usuarios');
await page.click('dialog >> text=Nuevo usuario');
await page.fill('dialog form input >> nth=0', 'padre');
await page.fill('dialog form input >> nth=1', 'Papá');
await page.fill('dialog form input[type=password]', 'campo2026');
await page.click('dialog button[type=submit]');
await page.waitForSelector('dialog >> text=@padre');
ok(true, 'usuario creado');
await page.click('#dialog-close');
await page.click('#avatar-btn');
await page.click('dialog >> text=Añadir otra cuenta');
await page.fill('#auth-user', 'padre');
await page.fill('#auth-pass', 'campo2026');
await page.click('#auth-submit');
await page.waitForSelector('#app:not([hidden])');
ok((await page.textContent('#avatar-btn')) === 'P', 'segunda cuenta activa');
await page.click('.tab[data-view=tierras]');
await page.waitForTimeout(800);
ok((await page.textContent('#tierras-content')).includes('Todavía no hay tierras'), 'la segunda cuenta no ve las tierras de otro sin compartir');
// Alberto comparte sus tierras con Papá
await page.click('#avatar-btn');
await page.click('dialog .account >> text=Alberto');
await page.waitForFunction(() => document.querySelector('#avatar-btn').textContent === 'A');
await page.click('#avatar-btn');
await page.click('dialog >> text=Compartir mis tierras');
await page.click('dialog label:has-text("Papá")');
await page.screenshot({ path: `${SHOTS}/19-compartir.png` });
await page.click('dialog button[type=submit]');
await page.waitForFunction(() => !document.querySelector('dialog').open);
// Papá ya las ve, con su dueño, y puede escribir notas pero no cambiarlas
await page.click('#avatar-btn');
await page.click('dialog .account >> text=Papá');
await page.waitForFunction(() => document.querySelector('#avatar-btn').textContent === 'P');
await page.click('.tab[data-view=notas]');
await page.waitForFunction(() => document.querySelector('#notas-content').textContent.includes('Sembrado trigo'), null, { timeout: 10000 });
ok(true, 'tras compartir, la segunda cuenta recibe tierras y notas');
await page.click('.tab[data-view=tierras]');
ok((await page.textContent('#tierras-content')).includes('de Alberto'), 'la tierra compartida indica su dueño');
await page.click('#tierras-content .list-item');
const ficha = await page.textContent('dialog');
ok(ficha.includes('compartida contigo') && !(await page.$('dialog button:text-is("Editar")')), 'tierra compartida: se ve pero no se puede cambiar');
await page.screenshot({ path: `${SHOTS}/20-compartida.png` });
await page.click('#dialog-close');
await page.click('.tab[data-view=mapa]');
await page.waitForSelector('#leyenda select');
const modosPapa = await page.$$eval('#leyenda select option', (os) => os.map((o) => `${o.textContent}${o.selected ? '*' : ''}`));
ok(modosPapa.join('|') === 'Dueño|Cultivo|Mi color*', `usuario con tierras compartidas: puede colorear por dueño y empieza en «Mi color» (${modosPapa.join(' | ')})`);
await page.click('.tab[data-view=tierras]');
await page.click('#avatar-btn');
await page.screenshot({ path: `${SHOTS}/10-cuentas.png` });
await page.click('dialog .account >> text=Alberto');
await page.waitForFunction(() => document.querySelector('#avatar-btn').textContent === 'A');
ok(true, 'cambio de cuenta sin contraseña');

// 9. Buscar
await page.click('.tab[data-view=mapa]');
await page.click('#btn-buscar');
await page.selectOption('dialog select', 'brazacorta');
await page.fill('dialog input >> nth=0', '1');
await page.fill('dialog input >> nth=1', '7');
await page.click('dialog button[type=submit]');
await page.waitForSelector('#sheet:not([hidden])');
ok((await page.textContent('#sheet')).includes('Brazacorta'), 'búsqueda por polígono y parcela');
await page.screenshot({ path: `${SHOTS}/11-busqueda.png` });

// 9b. Medir: cuadrado de 0,001° x 0,001° a 41,8° N ≈ 83 m x 111 m ≈ 0,92 ha
await page.click('#sheet .sheet-close');
await page.click('#btn-medir');
await page.waitForSelector('#medir-panel:not([hidden])');
const pt = (lat, lng) => page.evaluate(([a, b]) => window.__map.fire('click', { latlng: { lat: a, lng: b } }), [lat, lng]);
await pt(41.8, -3.5); await pt(41.8, -3.499);
ok(/^8[23] m$/.test((await page.textContent('#medir-panel .resultado')).trim()), 'mide la distancia (≈83 m)');
ok(!(await page.textContent('#medir-panel')).includes('null'), 'panel de medir sin «null»');
await page.click('#medir-panel >> text=Superficie');
await pt(41.801, -3.499); await pt(41.801, -3.5);
const sup = await page.textContent('#medir-panel .resultado');
ok(sup.startsWith('0,92 ha'), `mide la superficie (${sup.trim()})`);
await page.screenshot({ path: `${SHOTS}/13-medir.png` });
await page.click('#medir-panel >> text=Deshacer punto');
await page.click('#medir-panel >> text=Deshacer punto');
ok((await page.textContent('#medir-panel')).includes('faltan'), 'deshacer punto');
await page.click('#medir-panel >> text=Terminar');
ok(await page.isHidden('#medir-panel'), 'termina la medición');

// 9b2. Medir tierras: una, otra (sustituye), varias con Ctrl y colindantes
const capa = (id) => `window.__L_layers.filter((l) => l.obj.id === '${id}').pop()`;
await page.click('#btn-medir');
await page.click('#medir-panel >> text=Tierras');
await page.evaluate(`${capa('9-174-0-0-5-12-1')}.click({ latlng: { lat: 41.8005, lng: -3.4995 } })`);
let pm = await page.textContent('#medir-panel');
ok(pm.includes('1. La Hoya') && pm.includes('0,92 ha') && pm.includes('perímetro 387 m'), 'mide una tierra (superficie y perímetro)');
await page.evaluate(`${capa('9-174-0-0-6-1-1')}.click({ latlng: { lat: 41.8005, lng: -3.4985 } })`);
pm = await page.textContent('#medir-panel');
ok(pm.includes('1. Pol. 6 · Parc. 1') && !pm.includes('La Hoya'), 'tocar otra sustituye a la anterior');
await page.evaluate(`${capa('9-174-0-0-5-12-1')}.click({ latlng: { lat: 41.8005, lng: -3.4995 }, originalEvent: { ctrlKey: true } })`);
pm = await page.textContent('#medir-panel');
ok(pm.includes('2. La Hoya') && pm.includes('Total: 1,83 ha') && pm.includes('Son colindantes') && pm.includes('perímetro 553 m'), `Ctrl + clic añade y calcula el conjunto (${pm.match(/Conjunto:[^]*?m(?=\s|$)/)?.[0] || ''})`);
await page.waitForTimeout(300);
await page.screenshot({ path: `${SHOTS}/22-medir-tierras.png` });
await page.check('#medir-panel input[type=checkbox]');
await page.evaluate(`${capa('9-174-0-0-6-1-1')}.click({ latlng: { lat: 41.8005, lng: -3.4985 } })`);
pm = await page.textContent('#medir-panel');
ok(pm.includes('1. La Hoya') && !pm.includes('Pol. 6') && !pm.includes('Total'), 'con «Seleccionar varias», tocar una seleccionada la quita');
ok(!pm.includes('null'), 'panel de tierras sin «null»');
await page.click('#medir-panel >> text=Terminar');

// 9c. Coordenadas, cómo llegar y mantener pulsado
await page.evaluate(() => window.__map.fire('contextmenu', { latlng: { lat: 41.8, lng: -3.5 } }));
await page.waitForSelector('#sheet:not([hidden])');
const hoja = await page.textContent('#sheet');
const m = hoja.match(/UTM 30N: X ([\d.]+) · Y ([\d.]+)/);
const X = Number(m?.[1].replaceAll('.', '')); const Y = Number(m?.[2].replaceAll('.', ''));
ok(hoja.includes('41.800000, -3.500000') && X > 458000 && X < 459000 && Y > 4627000 && Y < 4629000, `coordenadas y UTM (X ${X}, Y ${Y})`);
await page.click('#sheet >> text=Cómo llegar');
ok((await page.evaluate(() => window.__abierto)).includes('destination=41.800000,-3.500000'), 'cómo llegar abre Google Maps');
await page.screenshot({ path: `${SHOTS}/14-punto.png` });
await page.click('#sheet .sheet-close');

// 9d. Capas
await page.click('#btn-capa');
await page.click('dialog >> text=Parcelas del Catastro');
ok(await page.evaluate(() => JSON.parse(localStorage.getItem('tierras.capas')).catastro === true), 'activa la capa de catastro');
await page.screenshot({ path: `${SHOTS}/15-capas.png` });
await page.click('dialog >> text=Hecho');

// 9e. Imprimir
await page.click('.tab[data-view=tierras]');
await page.click('#tierras-content .list-item');
await page.click('dialog >> text=Imprimir o PDF');
await page.click('dialog >> button:has-text("Imprimir")');
await page.waitForFunction(() => window.__impreso, null, { timeout: 15000 });
const impreso = await page.evaluate(() => window.__impreso);
ok(impreso.includes('La Hoya') && impreso.includes('Sembrado trigo') && impreso.includes('Superficie'), 'hoja de impresión con plano, datos y notas');
ok(await page.evaluate(() => document.querySelector('#print-area img').src.startsWith('data:image/jpeg')), 'plano dibujado como imagen');
await page.emulateMedia({ media: 'print' });
await page.screenshot({ path: `${SHOTS}/16-impresion.png`, fullPage: true });
await page.emulateMedia({ media: 'screen' });
await page.click('.tab[data-view=mapa]');

// 9f. Imprimir desde el mapa un recinto que no es mío (Brazacorta 1/7)
await page.evaluate(() => { window.__impreso = ''; });
await page.click('#btn-buscar');
await page.selectOption('dialog select', 'brazacorta');
await page.fill('dialog input >> nth=0', '1');
await page.fill('dialog input >> nth=1', '7');
await page.click('dialog button[type=submit]');
await page.waitForSelector('#sheet:not([hidden])');
await page.click('#sheet >> text=Imprimir o PDF');
await page.click('dialog >> button:has-text("Imprimir")');
await page.waitForFunction(() => window.__impreso, null, { timeout: 15000 });
const ajeno = await page.evaluate(() => window.__impreso);
ok(ajeno.includes('Pol. 1 · Parc. 7') && ajeno.includes('No marcada como tuya') && !ajeno.includes('Notas'), 'imprime desde el mapa un recinto que no es mío');
await page.click('#sheet .sheet-close');

// 9g. Tocar fuera de un recinto cierra la ficha y quita la selección
await page.evaluate(() => window.__L_layers.find((l) => l.obj.id === '9-174-0-0-5-12-1').click());
await page.waitForSelector('#sheet:not([hidden])');
await page.evaluate(() => window.__map.fire('click', { latlng: { lat: 41.79, lng: -3.51 } }));
ok(await page.isHidden('#sheet'), 'tocar fuera cierra la ficha');

// 9h. Solo Catastro: tocar el mapa consulta la parcela catastral
await page.click('#btn-capa');
await page.click('dialog >> text=Recintos SIGPAC');
await page.click('dialog >> text=Hecho');
ok(await page.evaluate(() => { const c = JSON.parse(localStorage.getItem('tierras.capas')); return c.catastro && !c.recintos; }), 'solo catastro visible');
await page.evaluate(() => window.__map.fire('click', { latlng: { lat: 41.8005, lng: -3.4995 } }));
await page.waitForFunction(() => document.querySelector('#sheet-body').textContent.includes('09174A0 0500012'));
const cat = await page.textContent('#sheet-body');
ok(cat.includes('Parcela 12') && cat.includes('0,92 ha') && cat.includes('Labor o labradio secano') && !cat.includes('null'), 'ficha del Catastro con referencia, superficie y cultivos');
await page.waitForTimeout(500);
await page.screenshot({ path: `${SHOTS}/17-catastro.png` });
await page.click('#sheet >> text=Ver en la Sede del Catastro');
ok((await page.evaluate(() => window.__abierto)).includes('rc1=09174A0&rc2=0500012'), 'enlace a la Sede del Catastro');
await page.evaluate(() => { window.__impreso = ''; });
await page.click('#sheet >> text=Imprimir o PDF');
await page.waitForFunction(() => window.__impreso, null, { timeout: 15000 });
ok((await page.evaluate(() => window.__impreso)).includes('Parcela catastral 09174A00500012'), 'imprime la parcela catastral');
await page.click('#sheet .sheet-close');
await page.click('#btn-capa');
await page.click('dialog >> text=Recintos SIGPAC');
await page.click('dialog >> text=Hecho');

// 9i. Pueblos en orden alfabético (buscador)
await page.click('#avatar-btn');
await page.click('dialog >> text=Pueblos');
await page.click('dialog button:has-text("Añadir pueblo")');
await page.fill('dialog .card:last-of-type input >> nth=0', 'Alcubilla');
await page.fill('dialog .card:last-of-type input >> nth=2', '7');
await page.click('dialog button[type=submit]');
await page.click('#btn-buscar');
const orden = await page.$$eval('dialog select option', (os) => os.map((o) => o.textContent));
ok(JSON.stringify(orden) === JSON.stringify(['Alcubilla', 'Brazacorta', 'Huerta de Rey']), `pueblos ordenados (${orden.join(', ')})`);
await page.click('#dialog-close');

// 9j. El administrador cambia el dueño de La Hoya a Papá
await page.click('.tab[data-view=tierras]');
await page.click('#tierras-content .list-item');
await page.click('dialog >> text=Cambiar dueño');
await page.selectOption('dialog select', { label: 'Papá' });
await page.click('dialog button[type=submit]');
await page.waitForFunction(() => document.querySelector('#tierras-content').textContent.includes('de Papá'), null, { timeout: 10000 });
ok(true, 'el administrador cambia el dueño y sigue viéndola');

// 9k. Sesiones abiertas
await page.click('#avatar-btn');
await page.click('dialog >> text=Cambiar mi nombre o contraseña');
await page.waitForFunction(() => document.querySelector('#dialog-body').textContent.includes('este dispositivo'), null, { timeout: 10000 });
ok((await page.textContent('#dialog-body')).includes('Sesiones abiertas') && !(await page.textContent('#dialog-body')).includes('null'), 'lista de sesiones abiertas, sin «null»');
await page.screenshot({ path: `${SHOTS}/21-sesiones.png`, fullPage: true });
await page.click('#dialog-close');

// 9l. Importar desde CSV y exportar a Excel
await page.click('.tab[data-view=tierras]');
await page.click('#tierras-content >> text=Importar');
await page.setInputFiles('dialog input[type=file]', {
  name: 'tierras.csv', mimeType: 'text/csv',
  buffer: Buffer.from('Pueblo;Polígono;Parcela;Nombre\nHuerta del Rey;6;1;El Pico\nBrazacorta;1;7;\nQuintanilla;1;1;\nTOTAL;;;\n'),
});
await page.click('dialog button[type=submit]');
await page.waitForFunction(() => document.querySelector('#dialog-body').textContent.includes('encontradas'), null, { timeout: 15000 });
const rev = await page.textContent('#dialog-body');
ok(rev.includes('2 encontradas') && rev.includes('1 con problemas') && rev.includes('Pueblo desconocido') && rev.includes('El Pico'), 'importar: revisa filas encontradas y con problemas');
await page.screenshot({ path: `${SHOTS}/23-importar.png`, fullPage: true });
await page.click('dialog >> text=Marcar 2 tierras');
await page.waitForFunction(() => document.querySelector('#tierras-content').textContent.includes('El Pico'), null, { timeout: 10000 });
ok((await page.textContent('#tierras-content')).includes('Brazacorta'), 'importar: marca las tierras');
await page.click('#tierras-content >> text=Exportar');
await page.waitForSelector('dialog >> text=Datos');
await page.click('dialog label:has-text("UTM X")');
await page.screenshot({ path: `${SHOTS}/24-exportar.png`, fullPage: true });
const [descarga] = await Promise.all([page.waitForEvent('download'), page.click('dialog >> button:has-text("Descargar")')]);
ok(/^mis-tierras-\d{4}-\d{2}-\d{2}\.xlsx$/.test(descarga.suggestedFilename()), `exporta a Excel (${descarga.suggestedFilename()})`);
await descarga.saveAs('/tmp/shots/export.xlsx');

// 9m. Leyenda y dos usuarios con el mismo nombre
const ley = await page.textContent('#leyenda');
ok(ley.includes('Tus tierras') && ley.includes('Papá') && ley.includes('Recintos SIGPAC'), `leyenda del mapa (${ley.replace(/\s+/g, ' ').trim()})`);
await page.click('#avatar-btn');
await page.click('dialog >> text=Usuarios');
await page.click('dialog >> text=Nuevo usuario');
await page.fill('dialog form input >> nth=0', 'alberto2');
await page.fill('dialog form input >> nth=1', 'Alberto');
await page.fill('dialog form input[type=password]', 'campo2026');
await page.click('dialog button[type=submit]');
await page.waitForSelector('dialog >> text=@alberto2');
await page.click('#dialog-close');
await page.click('.tab[data-view=tierras]');
await page.click('#tierras-content .list-item:has-text("El Pico")');
await page.click('dialog >> text=Cambiar dueño');
await page.waitForSelector('dialog select');
const opciones = await page.$$eval('dialog select option', (os) => os.map((o) => o.textContent));
ok(opciones.includes('Alberto (@alberto2)') && opciones.includes('Alberto (@alberto)'), `cambiar dueño distingue nombres iguales (${opciones.join(' | ')})`);
await page.selectOption('dialog select', { label: 'Alberto (@alberto2)' });
await page.click('dialog button[type=submit]');
await page.waitForFunction(() => document.querySelector('#leyenda').textContent.includes('@alberto2'), null, { timeout: 10000 });
const ley2 = await page.textContent('#leyenda');
ok(ley2.includes('Alberto (@alberto2)') && ley2.includes('Tus tierras'), 'la leyenda distingue al otro «Alberto» y tiene su propio color');
await page.click('.tab[data-view=mapa]');
await page.waitForTimeout(300);
await page.screenshot({ path: `${SHOTS}/25-leyenda.png` });

// 9n. Cultivo, superficie cultivable, color propio, métricas y etiquetas
await page.click('.tab[data-view=tierras]');
await page.click('#tierras-content .list-item:has-text("El Pico")');
await page.click('dialog >> button:has-text("Editar")');
await page.waitForSelector('dialog form select');
await page.fill('dialog form input >> nth=0', 'La Hoya');
await page.selectOption('dialog form select >> nth=1', { label: 'Cebada' });
await page.fill('dialog form input.sup-cultivable', '0,5');
await page.click('dialog .muestra-color >> nth=2');
await page.screenshot({ path: `${SHOTS}/26-editar-tierra.png`, fullPage: true });
await page.click('dialog button[type=submit]');
await page.waitForSelector('dialog >> text=Cultivo 2026/27');
const ficha2 = await page.textContent('dialog');
ok(ficha2.includes('Cebada') && ficha2.includes('0,50 ha cultivables'), 'la ficha muestra cultivo y superficie cultivable');
await page.click('#dialog-close');
await page.waitForFunction(() => document.querySelector('#sync-chip').textContent.includes('Al día'), null, { timeout: 8000 });
const met = await page.textContent('#tierras-content .metricas');
ok(met.includes('Cebada') && met.includes('Sin indicar') && met.includes('cultivables de') && met.includes('%'), `métricas por cultivo (${met.replace(/\s+/g, ' ').trim()})`);
ok((await page.$$eval('#tierras-content .list-item', (ls) => ls.map((l) => l.textContent).join('|'))).includes('Cebada'), 'la lista muestra el cultivo');
await page.screenshot({ path: `${SHOTS}/27-metricas.png`, fullPage: true });
await page.click('.tab[data-view=mapa]');
await page.waitForSelector('#leyenda select');
await page.selectOption('#leyenda select', 'cultivo');
await page.waitForFunction(() => document.querySelector('#leyenda').textContent.includes('Cebada'));
const leyC = await page.textContent('#leyenda');
ok(leyC.includes('Cebada · 0,50 ha') && leyC.includes('Sin indicar'), `leyenda por cultivo (${leyC.replace(/\s+/g, ' ').trim()})`);
ok(await page.evaluate(() => window.__L_layers.some((l) => l.opts?.style?.color === '#9ccc65')), 'en el mapa la tierra sale con el color de la cebada');
await page.screenshot({ path: `${SHOTS}/28-leyenda-cultivo.png` });
await page.selectOption('#leyenda select >> nth=0', 'propio');
await page.waitForFunction(() => document.querySelector('#leyenda').textContent.includes('La Hoya'));
ok(await page.evaluate(() => window.__L_layers.some((l) => l.opts?.style?.color === '#fb8c00')), 'modo «Mi color»: la tierra sale con el color elegido');
const mismaVista = await page.evaluate(() => localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('tierras.colorear.'))));
ok(mismaVista === 'propio', 'el modo de color se recuerda por cuenta');
// Dos tierras con el mismo nombre, una al lado de otra: de lejos, una sola etiqueta.
const visibles = async (z) => page.evaluate(async (zoom) => {
  window.__map.setView([41.8005, -3.4995], zoom);
  return (await import(document.querySelector('script[type=module]').src.replace('app.js', 'map.js'))).etiquetasVisibles();
}, z);
const lejos = await visibles(15);
const cerca = await visibles(19);
ok(lejos.filter((t) => t === 'La Hoya').length === 1 && cerca.filter((t) => t === 'La Hoya').length === 3,
  `etiquetas repetidas: de lejos ${lejos.filter((t) => t === 'La Hoya').length} «La Hoya», de cerca ${cerca.filter((t) => t === 'La Hoya').length} (una por recinto)`);
await page.click('.tab[data-view=tierras]');
await page.click('#tierras-content button:has-text("Exportar")');
await page.waitForSelector('dialog >> text=Campaña (para el cultivo)');
ok(true, 'exportar: se elige la campaña del cultivo');
await page.click('#dialog-close');

// 10. Escritorio
await page.setViewportSize({ width: 1280, height: 800 });
await page.click('.tab[data-view=tierras]');
await page.screenshot({ path: `${SHOTS}/12-escritorio.png` });

await browser.close();
if (errors.length) { console.log('\nErrores en la página:\n' + errors.join('\n')); process.exit(1); }
console.log('\nTodo correcto.');
