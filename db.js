/* IndexedDB storage. Every batch is one transaction: it saves completely or not at all. */
(function (root) {
  'use strict';
  const STORES = ['journal', 'sessions', 'topics', 'revisions', 'meta'];
  let db = null, memory = null;

  const open = () => new Promise(resolve => {
    const fail = () => { memory = Object.fromEntries(STORES.map(s => [s, new Map()])); resolve(false); };
    try {
      const req = indexedDB.open('tueslearner', 1);
      req.onupgradeneeded = () => STORES.forEach(name => {
        const store = req.result.createObjectStore(name, { keyPath: 'id' });
        if (name === 'topics') store.createIndex('key', 'key', { unique: true });
      });
      req.onsuccess = () => { db = req.result; db.onversionchange = () => db.close(); resolve(true); };
      req.onerror = fail;
    } catch (e) { fail(); }
  });

  const all = name => memory ? Promise.resolve([...memory[name].values()].map(v => structuredClone(v)))
    : new Promise((resolve, reject) => {
      const req = db.transaction(name).objectStore(name).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

  /* ops: [store, 'put', record] | [store, 'del', id] | [store, 'clear'] */
  const batch = ops => {
    if (!ops.length) return Promise.resolve();
    if (memory) {
      ops.forEach(([s, a, v]) => a === 'put' ? memory[s].set(v.id, structuredClone(v))
        : a === 'del' ? memory[s].delete(v) : memory[s].clear());
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction([...new Set(ops.map(o => o[0]))], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error);
      try {
        ops.forEach(([s, a, v]) => {
          const store = tx.objectStore(s);
          if (a === 'put') store.put(v); else if (a === 'del') store.delete(v); else store.clear();
        });
      } catch (e) { tx.abort(); reject(e); }
    });
  };
  root.Store = { open, all, batch };
})(typeof self !== 'undefined' ? self : globalThis);
