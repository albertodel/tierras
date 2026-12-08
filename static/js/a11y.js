// Ajustes de accesibilidad. Por defecto todo sigue al sistema (móvil u ordenador).
// Se guardan por cuenta, en este dispositivo.

export const DEFAULTS = { text: 'system', theme: 'system', contrast: 'system', motion: 'system', big: false, bold: false };

const key = (uid) => `tierras.a11y.${uid ?? 'anon'}`;

export function load(uid) {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(key(uid))) }; } catch { return { ...DEFAULTS }; }
}

export function save(uid, prefs) {
  localStorage.setItem(key(uid), JSON.stringify(prefs));
  apply(prefs);
}

export function apply(prefs) {
  const html = document.documentElement;
  html.classList.toggle('text-system', prefs.text === 'system');
  setAttr(html, 'data-text', prefs.text === 'system' || prefs.text === 'normal' ? null : prefs.text);
  setAttr(html, 'data-theme', prefs.theme === 'system' ? null : prefs.theme);
  setAttr(html, 'data-contrast', prefs.contrast === 'system' ? null : prefs.contrast);
  setAttr(html, 'data-motion', prefs.motion === 'system' ? null : prefs.motion);
  setAttr(html, 'data-big', prefs.big ? '1' : null);
  setAttr(html, 'data-bold', prefs.bold ? '1' : null);
  const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1f201c' : '#2f6b31');
}

function setAttr(node, name, value) {
  if (value === null) node.removeAttribute(name); else node.setAttribute(name, value);
}

export const OPTIONS = {
  text: [['system', 'Como el sistema'], ['normal', 'Normal'], ['grande', 'Grande'], ['muy-grande', 'Muy grande'], ['enorme', 'Enorme']],
  theme: [['system', 'Como el sistema'], ['light', 'Claro'], ['dark', 'Oscuro']],
  contrast: [['system', 'Como el sistema'], ['normal', 'Normal'], ['high', 'Alto']],
  motion: [['system', 'Como el sistema'], ['normal', 'Con animaciones'], ['reduce', 'Sin animaciones']],
};
