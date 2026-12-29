// A fresh preferences cache sees only the writes flushed by the previous process.
export function draftPreferences(disk) {
  const cache = new Map(disk);
  return { getPreferencesSync: () => ({
    getSync: (key, fallback) => cache.get(key) ?? fallback,
    hasSync: key => cache.has(key),
    putSync: (key, value) => cache.set(key, value),
    deleteSync: key => cache.delete(key),
    flushSync() { disk.clear(); for (const [key, value] of cache) disk.set(key, value); }
  }) };
}
