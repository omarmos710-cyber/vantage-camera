// Background worker: all on-device AI runs here so the camera never stutters.
import * as P from './pipeline.js';
self.onmessage = async (e) => {
  const { id, op, a } = e.data;
  try {
    let r;
    if (op === 'init') { if (typeof OffscreenCanvas === 'undefined') throw new Error('no OffscreenCanvas in worker'); r = await P.initAI(); }
    else if (op === 'scan') r = await P.scanFrame(a);
    else if (op === 'pose') r = await P.poseOf(a.img);
    else if (op === 'poses') r = await P.personPoses(a.img, a.max || 4);
    else if (op === 'mask') r = await P.personMask(a.img);
    self.postMessage({ id, ok: true, r });
  } catch (err) { self.postMessage({ id, ok: false, e: String((err && err.message) || err) }); }
};
