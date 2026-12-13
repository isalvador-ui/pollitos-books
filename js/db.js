// Almacenamiento local (IndexedDB). Todo queda en el dispositivo.
const DB_NAME = 'pollitos-books';
const DB_VERSION = 1;
export const STORES = {
  books: 'id',        // metadatos de cada libro
  files: 'id',        // archivo EPUB/PDF (Blob)
  covers: 'id',       // portada (Blob)
  annotations: 'id',  // subrayados, notas y marcadores
  locations: 'id',    // índice de posiciones del EPUB (caché)
  daily: 'key',       // tiempo de lectura por día y libro
  collections: 'id',  // colecciones
  settings: 'key',    // ajustes
};

let dbp;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, keyPath] of Object.entries(STORES)) {
        if (!db.objectStoreNames.contains(name)) {
          const s = db.createObjectStore(name, { keyPath });
          if (name === 'annotations') s.createIndex('bookId', 'bookId');
          if (name === 'daily') s.createIndex('bookId', 'bookId');
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}

async function store(name, mode = 'readonly') {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export const db = {
  async get(name, key) { return wrap((await store(name)).get(key)); },
  async all(name) { return wrap((await store(name)).getAll()); },
  async put(name, value) { return wrap((await store(name, 'readwrite')).put(value)); },
  async del(name, key) { return wrap((await store(name, 'readwrite')).delete(key)); },
  async clear(name) { return wrap((await store(name, 'readwrite')).clear()); },
  async byIndex(name, index, value) { return wrap((await store(name)).index(index).getAll(value)); },
  async setting(key, fallback) { const r = await this.get('settings', key); return r ? r.value : fallback; },
  async setSetting(key, value) { return this.put('settings', { key, value }); },
};

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
