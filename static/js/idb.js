// Envoltorio mínimo de IndexedDB con promesas.

export function openDB(name, version, upgrade) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version);
    req.onupgradeneeded = () => upgrade(req.result, req.transaction);
    req.onsuccess = () => resolve(new DB(req.result));
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Base de datos bloqueada por otra pestaña'));
  });
}

const wrap = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

class DB {
  constructor(db) { this.db = db; }

  close() { this.db.close(); }

  async get(store, key) {
    return wrap(this.db.transaction(store).objectStore(store).get(key));
  }

  async all(store) {
    return wrap(this.db.transaction(store).objectStore(store).getAll());
  }

  async put(store, value) {
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    return done(tx);
  }

  async putMany(store, values) {
    if (!values.length) return;
    const tx = this.db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const v of values) os.put(v);
    return done(tx);
  }

  async del(store, key) {
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    return done(tx);
  }

  async clear(store) {
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    return done(tx);
  }

  async count(store) {
    return wrap(this.db.transaction(store).objectStore(store).count());
  }

  // Recorre un almacén y devuelve los valores que cumplan el filtro.
  async filter(store, fn) {
    return new Promise((resolve, reject) => {
      const out = [];
      const req = this.db.transaction(store).objectStore(store).openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return resolve(out);
        if (fn(cur.value)) out.push(cur.value);
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transacción abortada'));
  });
}
