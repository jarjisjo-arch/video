// IndexedDB storage: the whole library on this device.
// Tables hold plain records; `files` and `covers` hold Blobs.

import { t } from '../i18n.js';

const DB_NAME = 'folio';
const DB_VERSION = 2; // 2: the To read list (wants)
export const TABLE_KEYS = { books: 'id', notes: 'id', shelves: 'id', wants: 'id', days: 'id', kv: 'key' };
const BLOB_STORES = ['files', 'covers'];

const req = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

function openDB() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('IndexedDB is not available')); return; }
    let r;
    try { r = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const [name, keyPath] of Object.entries(TABLE_KEYS)) {
        if (!db.objectStoreNames.contains(name)) {
          const s = db.createObjectStore(name, { keyPath });
          if (name === 'notes') s.createIndex('bookId', 'bookId');
        }
      }
      for (const name of BLOB_STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      }
    };
    r.onsuccess = () => {
      const db = r.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error(t('Bookden is open in another tab that is blocking an upgrade.')));
  });
}

export class LocalBackend {
  kind = 'local';

  async init() {
    this.db = await openDB();
    // A quick write/read probe: some private modes open the DB but refuse writes.
    await this.put('kv', { key: '__probe', value: Date.now() });
    return this;
  }

  _tx(name, mode, fn) {
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = this.db.transaction(name, mode); } catch (e) { reject(e); return; }
      const out = fn(tx.objectStore(name));
      tx.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage transaction was aborted'));
    });
  }

  getAll(table) { return this._tx(table, 'readonly', (s) => s.getAll()); }
  async get(table, key) { return (await this._tx(table, 'readonly', (s) => s.get(key))) ?? null; }
  put(table, obj) { return this._tx(table, 'readwrite', (s) => s.put(obj)).then(() => undefined); }
  delete(table, key) { return this._tx(table, 'readwrite', (s) => s.delete(key)).then(() => undefined); }

  where(table, field, value) {
    if (table === 'notes' && field === 'bookId') {
      return this._tx('notes', 'readonly', (s) => s.index('bookId').getAll(value));
    }
    return this.getAll(table).then((rows) => rows.filter((r) => r[field] === value));
  }

  subscribe(table, onRows, onError) {
    this.getAll(table).then((rows) => onRows(rows, { fromCache: false })).catch(onError);
    return () => {};
  }

  async putBlob(kind, id, blob) { await this.put(kind, { id, blob }); }
  async getBlob(kind, id) { return (await this.get(kind, id))?.blob || null; }
  deleteBlob(kind, id) { return this.delete(kind, id); }
  async blobKeys(kind) { return this._tx(kind, 'readonly', (s) => s.getAllKeys()); }

  async clear() {
    for (const name of [...Object.keys(TABLE_KEYS), ...BLOB_STORES]) {
      await this._tx(name, 'readwrite', (s) => s.clear());
    }
  }
}

// Used when the browser refuses storage entirely (some private windows).
export class MemoryBackend {
  kind = 'memory';
  tables = new Map();

  async init() { return this; }
  _t(name) {
    if (!this.tables.has(name)) this.tables.set(name, new Map());
    return this.tables.get(name);
  }
  async getAll(table) { return [...this._t(table).values()].map((r) => structuredClone(r)); }
  async get(table, key) { const r = this._t(table).get(key); return r ? structuredClone(r) : null; }
  async put(table, obj) { this._t(table).set(obj[TABLE_KEYS[table] || 'id'], structuredClone(obj)); }
  async delete(table, key) { this._t(table).delete(key); }
  async where(table, field, value) { return (await this.getAll(table)).filter((r) => r[field] === value); }
  subscribe(table, onRows) { this.getAll(table).then((rows) => onRows(rows, { fromCache: false })); return () => {}; }
  async putBlob(kind, id, blob) { this._t(kind).set(id, blob); }
  async getBlob(kind, id) { return this._t(kind).get(id) || null; }
  async deleteBlob(kind, id) { this._t(kind).delete(id); }
  async blobKeys(kind) { return [...this._t(kind).keys()]; }
  async clear() { this.tables.clear(); }
}
