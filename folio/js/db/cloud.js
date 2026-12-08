// claude.ai document store: each reader's library lives in their private
// subtree data/users/<id>/library/<table>/<key>, so it follows them across
// devices and nobody else on the artifact can read it.

import { TABLE_KEYS } from './local.js';
import { sleep, withTimeout } from '../util.js';
import { t } from '../i18n.js';

const clean = (o) => JSON.parse(JSON.stringify(o));
const clone = (o) => (o ? JSON.parse(JSON.stringify(o)) : o);
const PAGE = 1000;

export class CloudBackend {
  kind = 'cloud';

  constructor(db, uid) {
    this.db = db;
    this.uid = uid;
    this.queue = new Map();
    this.onError = null;
  }

  async init() { return this; }

  col(table) { return this.db.collection(`data/users/${this.uid}/library/${table}`); }

  async getAll(table) {
    // Read in windows of 1000, ordered by updatedAt, so big notebooks load whole.
    const out = new Map();
    let last = null;
    for (let i = 0; i < 100; i++) {
      let q = this.col(table).orderBy('updatedAt', 'asc');
      if (last !== null) q = q.where('updatedAt', '>=', last);
      const snap = await withTimeout(q.limit(PAGE).get(), 20000, t('Your library took too long to answer.'));
      for (const d of snap.docs) out.set(d.id, clone(d.data()));
      if (snap.size < PAGE) break;
      const tail = snap.docs[snap.docs.length - 1].data().updatedAt;
      if (tail === last || typeof tail !== 'number') break;
      last = tail;
    }
    return [...out.values()];
  }

  async get(table, key) {
    const snap = await withTimeout(this.col(table).doc(key).get(), 15000, t('Your library took too long to answer.'));
    return snap.exists ? clone(snap.data()) : null;
  }

  put(table, obj) {
    const key = obj[TABLE_KEYS[table] || 'id'];
    return this.write(table, key, { op: 'set', data: clean(obj) });
  }

  delete(table, key) { return this.write(table, key, { op: 'delete' }); }

  async where(table, field, value) {
    const snap = await withTimeout(this.col(table).where(field, '==', value).limit(PAGE).get(), 20000,
      t('Your library took too long to answer.'));
    return snap.docs.map((d) => clone(d.data()));
  }

  subscribe(table, onRows, onError) {
    return this.col(table).limit(PAGE).onSnapshot(
      (snap) => onRows(snap.docs.map((d) => clone(d.data())), snap.metadata),
      (err) => onError?.(err),
    );
  }

  // One write at a time per document; a burst collapses into the latest value.
  write(table, key, op) {
    const path = `${table}/${key}`;
    return new Promise((resolve, reject) => {
      let q = this.queue.get(path);
      if (!q) {
        q = { running: false, next: null, waiters: [] };
        this.queue.set(path, q);
      }
      q.next = op;
      q.waiters.push({ resolve, reject });
      if (!q.running) this.drain(table, key, path, q);
    });
  }

  async drain(table, key, path, q) {
    q.running = true;
    while (q.next) {
      const op = q.next;
      const waiters = q.waiters;
      q.next = null;
      q.waiters = [];
      try {
        await this.exec(table, key, op, 0);
        waiters.forEach((w) => w.resolve());
      } catch (e) {
        waiters.forEach((w) => w.reject(e));
        this.onError?.(e);
      }
    }
    q.running = false;
    this.queue.delete(path);
  }

  async exec(table, key, op, attempt) {
    const ref = this.col(table).doc(key);
    try {
      if (op.op === 'delete') await ref.delete();
      else await ref.set(op.data);
    } catch (e) {
      const retriable = e?.code === 'unavailable' || e?.code === 'resource_exhausted';
      if (retriable && attempt < 2) {
        await sleep(700 + Math.random() * 900 * (attempt + 1));
        return this.exec(table, key, op, attempt + 1);
      }
      throw e;
    }
  }

  get pending() { return this.queue.size; }

  async clear() {
    for (const table of Object.keys(TABLE_KEYS)) {
      const rows = await this.getAll(table);
      for (const r of rows) await this.delete(table, r[TABLE_KEYS[table]]);
    }
  }
}
