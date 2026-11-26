// Main-thread client for the AI & tracking workers, with a main-thread fallback.
function rpc(url) {
  const w = new Worker(url, { type: 'module' });
  let n = 0; const pend = new Map();
  w.onmessage = (e) => { const p = pend.get(e.data.id); if (!p) return; pend.delete(e.data.id); e.data.ok ? p.res(e.data.r) : p.rej(new Error(e.data.e)); };
  w.onerror = (e) => { for (const p of pend.values()) p.rej(new Error('worker crashed: ' + (e.message || ''))); pend.clear(); };
  return { w, call: (op, a, tr = []) => new Promise((res, rej) => { const id = ++n; pend.set(id, { res, rej }); w.postMessage({ id, op, a }, tr); }) };
}
const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

export class AI {
  constructor() { this.p = null; this.mode = null; }
  init() {
    if (!this.p) this.p = (async () => {
      try {
        this.wk = rpc(new URL('./aiworker.js', import.meta.url));
        await timeout(this.wk.call('init'), 90000);
        this.mode = 'worker';
      } catch (e) {
        console.warn('AI worker unavailable, using main thread:', e);
        try { this.wk?.w.terminate(); } catch (_) {}
        this.wk = null;
        this.P = await import('./pipeline.js');
        await this.P.initAI();
        this.mode = 'main';
      }
      this.ready = true;
    })().catch((e) => { this.p = null; throw e; });
    return this.p;
  }
  scan(a) { return this.mode === 'worker' ? this.wk.call('scan', a, [a.big.data.buffer, a.small.data.buffer]) : this.P.scanFrame(a); }
  poses(img, max = 4) { return this.mode === 'worker' ? this.wk.call('poses', { img, max }, [img.data.buffer]) : this.P.personPoses(img, max); }
  pose(img) { return this.mode === 'worker' ? this.wk.call('pose', { img }, [img.data.buffer]) : this.P.poseOf(img); }
  mask(img) { return this.mode === 'worker' ? this.wk.call('mask', { img }, [img.data.buffer]) : this.P.personMask(img); }
}

export class Track {
  constructor() {
    try { this.wk = rpc(new URL('./trackworker.js', import.meta.url)); } catch (e) { this.wk = null; }
    this.local = null;
  }
  async _local() { if (!this.local) { const { Tracker } = await import('./tracker.js'); this.local = new Tracker(); } return this.local; }
  async init(img, region, start) {
    // keep a copy so a main-thread tracker can take over if the worker dies mid-guide
    this.last = { img: new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), region, start };
    if (this.wk) { try { return await timeout(this.wk.call('init', { img, region, start }, [img.data.buffer]), 4000); } catch (e) { this.wk = null; } }
    return (await this._local()).init(this.last.img, region, start);
  }
  async update(img, scale = 1, zf = 1) {
    if (this.wk) {
      try { return await timeout(this.wk.call('update', { img, scale, zf }, [img.data.buffer]), 4000); }
      catch (e) { this.wk = null; const L = await this._local(); if (this.last) L.init(this.last.img, this.last.region, this.last.start); return { region: this.last ? { ...(this.last.start || this.last.region) } : null, trusted: false, lost: false, conf: 0 }; }
    }
    return (await this._local()).update(img, scale, zf);
  }
}
