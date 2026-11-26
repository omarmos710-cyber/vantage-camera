import { Tracker } from './tracker.js';
const t = new Tracker();
self.onmessage = (e) => {
  const { id, op, a } = e.data;
  try { const r = op === 'init' ? t.init(a.img, a.region, a.start) : t.update(a.img, a.scale || 1, a.zf || 1); self.postMessage({ id, ok: true, r }); }
  catch (err) { self.postMessage({ id, ok: false, e: String(err) }); }
};
