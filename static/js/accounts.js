// Cuentas abiertas en este dispositivo (varias a la vez, como en Gmail).
// Cada cuenta guarda su propio token; cambiar de cuenta no pide contraseña.

const KEY = 'tierras.cuentas';
const ACTIVE = 'tierras.activa';

function read() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
}
function write(list) { localStorage.setItem(KEY, JSON.stringify(list)); }

export function list() { return read(); }

export function active() {
  const list = read();
  const id = Number(localStorage.getItem(ACTIVE));
  return list.find((a) => a.id === id) || list[0] || null;
}

export function setActive(id) { localStorage.setItem(ACTIVE, String(id)); }

export function upsert(user, token) {
  const list = read().filter((a) => a.id !== user.id);
  list.push({ ...user, token, expired: false });
  write(list);
  setActive(user.id);
}

export function update(id, changes) {
  write(read().map((a) => (a.id === id ? { ...a, ...changes } : a)));
}

export function remove(id) {
  const list = read().filter((a) => a.id !== id);
  write(list);
  if (Number(localStorage.getItem(ACTIVE)) === id) {
    if (list[0]) setActive(list[0].id); else localStorage.removeItem(ACTIVE);
  }
}
