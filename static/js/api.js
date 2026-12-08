// Llamadas al servidor con el token de la cuenta activa.
import * as accounts from './accounts.js';

export class OfflineError extends Error {
  constructor() { super('Sin conexión con el servidor'); this.offline = true; }
}
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `Error ${status}`);
    this.status = status;
    this.code = body?.error;
  }
}

let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

export async function api(path, { method = 'GET', body, token, timeout = 30000 } = {}) {
  const acc = token === undefined ? accounts.active() : null;
  const tok = token === undefined ? acc?.token : token;
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let resp;
  try {
    resp = await fetch(path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal,
      cache: 'no-store',
    });
  } catch {
    throw new OfflineError();
  } finally {
    clearTimeout(timer);
  }
  // Si algo intermedio (p. ej. Cloudflare Access) devuelve HTML, no es nuestra API.
  const type = resp.headers.get('Content-Type') || '';
  if (!type.includes('application/json')) {
    if (resp.status >= 500 || resp.status === 0) throw new OfflineError();
    throw new ApiError(resp.status, { message: 'Respuesta inesperada del servidor' });
  }
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 401 && acc && tok) {
    onUnauthorized(acc);
  }
  if (!resp.ok) throw new ApiError(resp.status, data);
  return data;
}
