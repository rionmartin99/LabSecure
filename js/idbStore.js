const DB_NAME = 'labsecure_db';
const DB_VERSION = 1;
const STORE_CAPTURES = 'captures';
const STORE_KV = 'kv';

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export class LocalIdbStore {
  constructor() {
    this.db = null;
    this.available = false;
    this._opening = null;
  }

  async open() {
    if (this.db) return true;
    if (this._opening) return this._opening;

    this._opening = (async () => {
      if (typeof indexedDB === 'undefined') {
        this.available = false;
        return false;
      }

      try {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            const d = req.result;
            if (!d.objectStoreNames.contains(STORE_CAPTURES)) {
              const store = d.createObjectStore(STORE_CAPTURES, { keyPath: 'id' });
              store.createIndex('by_timestamp', 'timestamp', { unique: false });
              store.createIndex('by_syncStatus', 'syncStatus', { unique: false });
            }
            if (!d.objectStoreNames.contains(STORE_KV)) {
              d.createObjectStore(STORE_KV, { keyPath: 'key' });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
        });

        this.db = db;
        this.available = true;
        return true;
      } catch {
        this.available = false;
        return false;
      } finally {
        this._opening = null;
      }
    })();

    return this._opening;
  }

  async _ensureDb() {
    if (!this.db) await this.open();
    return this.db;
  }

  async getKV(key, fallback = null) {
    const db = await this._ensureDb();
    if (!db) return fallback;
    try {
      const tx = db.transaction(STORE_KV, 'readonly');
      const row = await reqToPromise(tx.objectStore(STORE_KV).get(key));
      return row !== undefined ? row.value : fallback;
    } catch {
      return fallback;
    }
  }

  async setKV(key, value) {
    const db = await this._ensureDb();
    if (!db) return;
    try {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put({ key, value });
      await txDone(tx);
    } catch {
      // Ignore storage quota errors on KV
    }
  }

  async saveCapture(record, blob, syncStatus = 'synced') {
    const db = await this._ensureDb();
    if (!db || !record?.id) return null;

    const entry = {
      ...record,
      syncStatus,
      cachedAt: Date.now(),
      blob: blob || null,
      sizeBytes: record.sizeBytes || blob?.size || 0,
    };

    const tx = db.transaction(STORE_CAPTURES, 'readwrite');
    tx.objectStore(STORE_CAPTURES).put(entry);
    await txDone(tx);

    if (syncStatus === 'synced') {
      await this.pruneSyncedCache();
    } else if (syncStatus === 'pending') {
      await this.prunePendingCache();
    }
    return entry;
  }

  async markSynced(localId, serverRecord) {
    const db = await this._ensureDb();
    if (!db || !serverRecord?.id) return null;

    const tx = db.transaction(STORE_CAPTURES, 'readwrite');
    const store = tx.objectStore(STORE_CAPTURES);
    const existing = localId ? await reqToPromise(store.get(localId)) : null;
    if (localId && localId !== serverRecord.id) {
      store.delete(localId);
    }
    const merged = {
      ...serverRecord,
      syncStatus: 'synced',
      cachedAt: Date.now(),
      blob: existing?.blob || null,
      sizeBytes: serverRecord.sizeBytes || existing?.sizeBytes || 0,
    };
    store.put(merged);
    await txDone(tx);

    await this.pruneSyncedCache();
    return merged;
  }

  async getCapture(id) {
    const db = await this._ensureDb();
    if (!db || !id) return null;
    try {
      const tx = db.transaction(STORE_CAPTURES, 'readonly');
      return (await reqToPromise(tx.objectStore(STORE_CAPTURES).get(id))) || null;
    } catch {
      return null;
    }
  }

  async getAllCaptures({ limit = 200 } = {}) {
    const db = await this._ensureDb();
    if (!db) return [];
    try {
      const tx = db.transaction(STORE_CAPTURES, 'readonly');
      const all = (await reqToPromise(tx.objectStore(STORE_CAPTURES).getAll())) || [];
      all.sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0));
      return all.slice(0, limit);
    } catch {
      return [];
    }
  }

  async getPendingCaptures() {
    const db = await this._ensureDb();
    if (!db) return [];
    try {
      const tx = db.transaction(STORE_CAPTURES, 'readonly');
      const idx = tx.objectStore(STORE_CAPTURES).index('by_syncStatus');
      const pending = (await reqToPromise(idx.getAll('pending'))) || [];
      pending.sort((a, b) => Date.parse(a.timestamp || 0) - Date.parse(b.timestamp || 0));
      return pending;
    } catch {
      return [];
    }
  }

  async deleteCapture(id) {
    return this.deleteMany([id]);
  }

  async deleteMany(ids) {
    const db = await this._ensureDb();
    if (!db || !Array.isArray(ids) || ids.length === 0) return;
    const tx = db.transaction(STORE_CAPTURES, 'readwrite');
    const store = tx.objectStore(STORE_CAPTURES);
    for (const id of ids) {
      if (typeof id === 'string' && id) {
        store.delete(id);
      }
    }
    await txDone(tx);
  }

  async clearSyncedCache() {
    const db = await this._ensureDb();
    if (!db) return;
    const tx = db.transaction(STORE_CAPTURES, 'readwrite');
    const store = tx.objectStore(STORE_CAPTURES);
    const all = (await reqToPromise(store.getAll())) || [];
    for (const item of all) {
      if (item.syncStatus !== 'pending') {
        store.delete(item.id);
      }
    }
    await txDone(tx);
  }

  async clearAllCaptures() {
    const db = await this._ensureDb();
    if (!db) return;
    const tx = db.transaction(STORE_CAPTURES, 'readwrite');
    tx.objectStore(STORE_CAPTURES).clear();
    await txDone(tx);
  }

  async pruneSyncedCache(options = {}) {
    const maxItems =
      typeof options === 'number' ? options : Number(options?.maxItems) || 120;
    const maxBytes =
      typeof options === 'number'
        ? 50 * 1024 * 1024
        : Number(options?.maxBytes) || 50 * 1024 * 1024;

    const db = await this._ensureDb();
    if (!db) return;
    const tx = db.transaction(STORE_CAPTURES, 'readwrite');
    const store = tx.objectStore(STORE_CAPTURES);
    const all = (await reqToPromise(store.getAll())) || [];
    const synced = all.filter((item) => item.syncStatus === 'synced');
    synced.sort((a, b) => (b.cachedAt || 0) - (a.cachedAt || 0));

    let runningBytes = 0;
    let keptCount = 0;
    for (const item of synced) {
      const size = item.blob?.size || item.sizeBytes || 0;
      if (keptCount < maxItems && runningBytes + size <= maxBytes) {
        keptCount += 1;
        runningBytes += size;
      } else {
        store.delete(item.id);
      }
    }
    await txDone(tx);
  }

  async prunePendingCache(maxPendingBytes = 80 * 1024 * 1024) {
    const db = await this._ensureDb();
    if (!db) return;
    const tx = db.transaction(STORE_CAPTURES, 'readwrite');
    const store = tx.objectStore(STORE_CAPTURES);
    const all = (await reqToPromise(store.getAll())) || [];
    const pending = all.filter((item) => item.syncStatus === 'pending');
    pending.sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0));

    let runningBytes = 0;
    for (let i = 0; i < pending.length; i += 1) {
      const item = pending[i];
      const size = item.blob?.size || item.sizeBytes || 0;
      if (i === 0 || runningBytes + size <= maxPendingBytes) {
        runningBytes += size;
      } else {
        store.delete(item.id);
      }
    }
    await txDone(tx);
  }

  async getStats() {
    const db = await this._ensureDb();
    if (!db) {
      return { totalCount: 0, syncedCount: 0, pendingCount: 0, totalBytes: 0 };
    }
    try {
      const tx = db.transaction(STORE_CAPTURES, 'readonly');
      const all = (await reqToPromise(tx.objectStore(STORE_CAPTURES).getAll())) || [];
      let syncedCount = 0;
      let pendingCount = 0;
      let totalBytes = 0;
      for (const item of all) {
        if (item.syncStatus === 'pending') pendingCount += 1;
        else syncedCount += 1;
        totalBytes += item.blob?.size || item.sizeBytes || 0;
      }
      return {
        totalCount: all.length,
        syncedCount,
        pendingCount,
        totalBytes,
      };
    } catch {
      return { totalCount: 0, syncedCount: 0, pendingCount: 0, totalBytes: 0 };
    }
  }
}
