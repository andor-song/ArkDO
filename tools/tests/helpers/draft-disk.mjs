import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

// Each test device has a separate in-memory SQLite disk for ArkData. A new page
// VM gets no process state; only the persisted tables survive. Never emulate
// encryption by copying the draft payload to the preferences disk.
const databases = new WeakMap();
export function privateDraftDatabase(disk = new Map()) {
  if (!databases.has(disk)) databases.set(disk, new DatabaseSync(':memory:'));
  const db = databases.get(disk);
  const io = { db, failInit: false, failRead: false, failWrite: false, openResults: 0 };
  const write = (sql, args) => {
    if (io.failWrite) throw Error('write');
    return db.prepare(sql).run(...args);
  };
  class RdbPredicates {
    constructor(table) { this.table = table; this.filters = []; this.args = []; }
    equalTo(key, value) { this.filters.push(`${key}=?`); this.args.push(value); return this; }
    where() { return this.filters.join(' AND '); }
  }
  const store = {
    async executeSql(sql) { db.exec(sql); },
    querySqlSync(sql, args) {
      if (io.failRead) throw Error('read');
      const query = db.prepare(sql); query.setReturnArrays(true);
      const rows = query.all(...args); let i = -1;
      io.openResults++;
      return { rowCount: rows.length, goToFirstRow() { i = 0; return !!rows[i]; },
        goToNextRow: () => !!rows[++i], getString: index => rows[i][index], close() { io.openResults--; } };
    },
    insertSync(table, values) {
      const keys = Object.keys(values);
      return write(`INSERT INTO ${table} (${keys}) VALUES (${keys.map(() => '?')})`, Object.values(values)).lastInsertRowid;
    },
    updateSync(values, p) {
      return write(`UPDATE ${p.table} SET ${Object.keys(values).map(k => k + '=?')} WHERE ${p.where()}`,
        [...Object.values(values), ...p.args]).changes;
    },
    deleteSync(p) { return write(`DELETE FROM ${p.table} WHERE ${p.where()}`, p.args).changes; }
  };
  io.platform = { util: { generateRandomUUID: randomUUID }, relationalStore: { RdbPredicates, SecurityLevel: { S3: 3 },
    async getRdbStore(_, config) {
      io.config = config;
      if (io.failInit || config.securityLevel !== 3 || config.encrypt !== true) throw Error('no encrypted storage');
      return store;
    } } };
  return io;
}

// A fresh preferences cache sees only the writes flushed by the previous process.
export function draftPreferences(disk) {
  return draftStorage(disk).preferences;
}

export function draftStorage(disk = new Map()) {
  const cache = new Map(disk);
  const io = { disk, cache, failRead: false, failWrite: false, failFlush: false, failInit: false };
  const store = {
    hasSync(key) { if (io.failRead) throw Error('read'); return cache.has(key); },
    getSync(key, fallback) { if (io.failRead) throw Error('read'); return cache.has(key) ? cache.get(key) : fallback; },
    putSync(key, value) { if (io.failWrite) throw Error('write'); cache.set(key, value); },
    deleteSync(key) { if (io.failWrite) throw Error('delete'); cache.delete(key); },
    flushSync() {
      if (io.failFlush) throw Error('flush');
      disk.clear();
      for (const [key, value] of cache) disk.set(key, value);
    }
  };
  io.preferences = { getPreferencesSync() { if (io.failInit) throw Error('init'); return store; } };
  return io;
}
