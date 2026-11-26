// Local gallery (IndexedDB) — your photos never leave the phone.
const DB = 'vantage', ST = 'shots';
let dbp = null;
function open() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST, { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
const tx = async (mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction(ST, mode); const s = t.objectStore(ST); const r = fn(s); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); };
export const add = (rec) => tx('readwrite', (s) => s.add(rec));
export const del = (id) => tx('readwrite', (s) => s.delete(id));
export const get = (id) => tx('readonly', (s) => s.get(id));
export async function all() { const d = await open(); return new Promise((res, rej) => { const out = []; const t = d.transaction(ST, 'readonly'); const c = t.objectStore(ST).openCursor(null, 'prev'); c.onsuccess = () => { const cur = c.result; if (cur) { out.push(cur.value); cur.continue(); } else res(out); }; c.onerror = () => rej(c.error); }); }
export const put = (rec) => tx('readwrite', (s) => s.put(rec));
