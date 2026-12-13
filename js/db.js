// IndexedDB storage. 'books' holds small metadata (fast library listing),
// 'content' holds the chapter HTML, keyed by the same id.

const DB_NAME = 'folio';
const DB_VER = 1;
let dbp;

function open() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('content')) db.createObjectStore('content', { keyPath: 'id' });
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }
  return dbp;
}

function wrap(req) {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function tx(stores, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(stores, mode);
    let out;
    Promise.resolve(fn(t)).then((v) => (out = v), rej);
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Storage transaction aborted'));
  });
}

export const getAllBooks = () => tx('books', 'readonly', (t) => wrap(t.objectStore('books').getAll()));
export const getBook = (id) => tx('books', 'readonly', (t) => wrap(t.objectStore('books').get(id)));
export const putBook = (meta) => tx('books', 'readwrite', (t) => { t.objectStore('books').put(meta); });
export const getContent = (id) => tx('content', 'readonly', (t) => wrap(t.objectStore('content').get(id)));

export function addBook(meta, content) {
  return tx(['books', 'content'], 'readwrite', (t) => {
    t.objectStore('content').put(content);
    t.objectStore('books').put(meta);
  });
}

export function deleteBook(id) {
  return tx(['books', 'content'], 'readwrite', (t) => {
    t.objectStore('books').delete(id);
    t.objectStore('content').delete(id);
  });
}

// ---- Share-target inbox (written by the service worker, separate DB to avoid version coupling)
export function takeInbox() {
  return new Promise((res) => {
    const req = indexedDB.open('folio-inbox', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('items', { autoIncrement: true });
    req.onerror = () => res([]);
    req.onsuccess = () => {
      const db = req.result;
      const t = db.transaction('items', 'readwrite');
      const st = t.objectStore('items');
      const all = st.getAll();
      all.onsuccess = () => { st.clear(); };
      t.oncomplete = () => { db.close(); res(all.result || []); };
      t.onerror = () => res([]);
    };
  });
}
