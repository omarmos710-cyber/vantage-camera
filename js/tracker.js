// Template tracker: keeps the chosen shot locked on the scene while you move.
// Multi-scale normalized cross-correlation in a local search window, with an
// honesty check: a lock is only trusted when the best match clearly beats the
// runner-up (repeating windows, tiles etc. produce look-alike matches).

const PW = 32;

function toGray(img) {
  const { width: w, height: h, data } = img, g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  return { g, w, h };
}
function sample(G, x, y) {
  const { g, w, h } = G;
  x = Math.max(0, Math.min(w - 1.001, x)); y = Math.max(0, Math.min(h - 1.001, y));
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return g[i] * (1 - fx) * (1 - fy) + g[i + 1] * fx * (1 - fy) + g[i + w] * (1 - fx) * fy + g[i + w + 1] * fx * fy;
}
// resample the normalized window [wx,wy,ww,wh] of G at `f` samples per source px
function resampleWindow(G, wx, wy, ww, wh, nw, nh) {
  const out = new Float32Array(nw * nh), sx = (ww * G.w) / nw, sy = (wh * G.h) / nh, ox = wx * G.w, oy = wy * G.h;
  const fine = sx < 1.5;
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const cx = ox + (x + 0.5) * sx - 0.5, cy = oy + (y + 0.5) * sy - 0.5;
    out[y * nw + x] = fine ? sample(G, cx, cy) : (sample(G, cx - sx / 4, cy - sy / 4) + sample(G, cx + sx / 4, cy - sy / 4) + sample(G, cx - sx / 4, cy + sy / 4) + sample(G, cx + sx / 4, cy + sy / 4)) / 4;
  }
  return out;
}

const CW = 24;
function normPatch(p) { let m = 0; for (const x of p) m += x; m /= p.length; let s = 0; for (let i = 0; i < p.length; i++) { p[i] -= m; s += p[i] * p[i]; } return Math.sqrt(s) || 1; }
export class Tracker {
  // wider context (2× the shot) — checks that the surroundings match too, so look-alike textures can't fool the lock
  _context(G, r) {
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, w = r.w * 2, h = r.h * 2;
    const ch = Math.max(8, Math.round(CW * (h * G.h) / (w * G.w)));
    const p = resampleWindow(G, cx - w / 2, cy - h / 2, w, h, CW, ch);
    return { p, n: normPatch(p), ch };
  }
  _ctxScore(G, r) {
    if (!this.ctx) return 1;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, x0 = Math.max(0, cx - r.w), x1 = Math.min(1, cx + r.w), y0 = Math.max(0, cy - r.h), y1 = Math.min(1, cy + r.h);
    if (((x1 - x0) * (y1 - y0)) / (4 * r.w * r.h) < 0.7) return 1; // big shots: the context would be mostly off-frame — skip
    const c = this._context(G, r);
    if (c.ch !== this.ctx.ch) return 1;
    let s = 0; for (let i = 0; i < c.p.length; i++) s += c.p[i] * this.ctx.p[i];
    return s / (c.n * this.ctx.n);
  }
  init(img, region, start) {
    const G = toGray(img);
    this.ph = Math.max(10, Math.min(64, Math.round(PW * (region.h * G.h) / (region.w * G.w))));
    const p = resampleWindow(G, region.x, region.y, region.w, region.h, PW, this.ph);
    let m = 0; for (const x of p) m += x; m /= p.length;
    let s = 0; for (let i = 0; i < p.length; i++) { p[i] -= m; s += p[i] * p[i]; }
    this.norm = Math.sqrt(s) || 1;
    this.texture = Math.sqrt(s / p.length); // template contrast (grey levels)
    this.srcPx = region.w * G.w;
    this.patch = p;
    this.ctx = this._context(G, region);
    this.region = { ...(start || region) };
    this.conf = 1; this.margin = 1; this.bad = 0; this.streak = 1;
    return { texture: this.texture };
  }
  // find the reference shot inside a different photo (e.g. the native iPhone photo) around a predicted region
  locate(img, pred) {
    this.region = { ...pred }; this.bad = 10; this.streak = 0;
    let r = null;
    for (let i = 0; i < 2; i++) { r = this.update(img, 1, 1, { raw: true }); if (r.conf > 0.6) break; this.bad = 10; }
    // fine pass: small scale steps around the coarse answer
    this.bad = 0; this.streak = 0;
    const f = this.update(img, 1, 1, { raw: true, scales: [0.9, 0.95, 1, 1.05, 1.1], win: 0.06 });
    return f.conf >= r.conf - 0.02 ? f : r;
  }
  // zf: the camera zoomed by this factor (about the frame centre) since the last frame
  update(img, scaleHint = 1, zf = 1, opt = {}) {
    const G = toGray(img);
    const prev = this.region;
    if (zf !== 1) { prev.x = (prev.x - 0.5) * zf + 0.5; prev.y = (prev.y - 0.5) * zf + 0.5; prev.w *= zf; prev.h *= zf; this.bad = Math.max(this.bad, 1); }
    if (scaleHint !== 1) { const cx = prev.x + prev.w / 2, cy = prev.y + prev.h / 2; prev.w *= scaleHint; prev.h *= scaleHint; prev.x = cx - prev.w / 2; prev.y = cy - prev.h / 2; }
    const searching = this.bad > 3;
    const scales = opt.scales || (searching ? [0.7, 0.85, 1, 1.18, 1.4] : [0.94, 1, 1.06]);
    const win = opt.win ?? (this.bad > 10 ? 1.2 : searching ? 0.45 : 0.22); // keep widening until it's found again
    let best = null;
    for (const k of scales) {
      const rw = prev.w * k, rh = prev.h * k;
      if (rw > 1.05 || rw < 0.03) continue;
      const cx = prev.x + prev.w / 2, cy = prev.y + prev.h / 2;
      const pad = 0.35; // allow the shot to sit partly outside the frame (edge shots, wider-than-view shots)
      const wx = Math.max(-rw * pad, cx - rw / 2 - win), wy = Math.max(-rh * pad, cy - rh / 2 - win);
      const wx2 = Math.min(1 + rw * pad, cx + rw / 2 + win), wy2 = Math.min(1 + rh * pad, cy + rh / 2 + win);
      const ww = wx2 - wx, wh = wy2 - wy;
      const nw = Math.round((PW * ww) / rw), nh = Math.round((this.ph * wh) / rh);
      if (nw <= PW || nh <= this.ph) continue;
      const R = resampleWindow(G, wx, wy, ww, wh, nw, nh);
      // integral images for fast local mean/variance
      const I = new Float64Array((nw + 1) * (nh + 1)), I2 = new Float64Array((nw + 1) * (nh + 1));
      for (let y = 0; y < nh; y++) { let s = 0, s2 = 0; for (let x = 0; x < nw; x++) { const v = R[y * nw + x]; s += v; s2 += v * v; I[(y + 1) * (nw + 1) + x + 1] = I[y * (nw + 1) + x + 1] + s; I2[(y + 1) * (nw + 1) + x + 1] = I2[y * (nw + 1) + x + 1] + s2; } }
      const n = PW * this.ph, P = this.patch, ph = this.ph;
      const ncc = (x, y) => {
        const a = (y) * (nw + 1) + x, b = (y + ph) * (nw + 1) + x;
        const sum = I[b + PW] - I[a + PW] - I[b] + I[a], sum2 = I2[b + PW] - I2[a + PW] - I2[b] + I2[a];
        const varr = sum2 - (sum * sum) / n; if (varr < 1) return -1;
        let s = 0;
        for (let v = 0; v < ph; v++) { const o = (y + v) * nw + x, po = v * PW; for (let u = 0; u < PW; u++) s += R[o + u] * P[po + u]; }
        return s / (Math.sqrt(varr) * this.norm);
      };
      // coarse grid of scores, then true local maxima only (neighbouring positions of one peak don't count as rivals)
      const step = Math.max(2, Math.round(Math.sqrt(((nw - PW) * (nh - ph)) / 9000)));
      const gw = Math.floor((nw - PW) / step) + 1, gh = Math.floor((nh - ph) / step) + 1;
      const grid = new Float32Array(gw * gh);
      for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) grid[j * gw + i] = ncc(i * step, j * step);
      const peaks = [];
      for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
        const v = grid[j * gw + i]; if (v < 0.2) continue;
        let isMax = true;
        for (let dj = -1; dj <= 1 && isMax; dj++) for (let di = -1; di <= 1; di++) { if (!di && !dj) continue; const ii = i + di, jj = j + dj; if (ii >= 0 && jj >= 0 && ii < gw && jj < gh && grid[jj * gw + ii] > v) { isMax = false; break; } }
        if (isMax) peaks.push({ c: v, x: i * step, y: j * step });
      }
      if (!peaks.length) continue;
      // motion prior: the shot rarely jumps far between frames, so prefer peaks near the predicted spot
      const px0 = ((cx - rw / 2 - wx) / ww) * nw, py0 = ((cy - rh / 2 - wy) / wh) * nh;
      for (const q of peaks) q.adj = q.c - (searching ? 0.02 : 0.1) * Math.hypot(q.x - px0, q.y - py0) / PW;
      peaks.sort((a, b) => b.adj - a.adj);
      let lb = peaks[0];
      const rr = Math.max(1, step - 1);
      for (let y = Math.max(0, lb.y - rr); y <= Math.min(nh - ph, lb.y + rr); y++) for (let x = Math.max(0, lb.x - rr); x <= Math.min(nw - PW, lb.x + rr); x++) { const c = ncc(x, y); if (c > lb.c) lb = { c, x, y }; }
      const rivals = peaks.filter((q) => Math.abs(q.x - lb.x) > PW * 0.6 || Math.abs(q.y - lb.y) > ph * 0.6).sort((a, b) => b.c - a.c);
      const margin = lb.c - (rivals[0] ? rivals[0].c : 0.2);
      const score = lb.c - Math.abs(Math.log(k)) * 0.25;
      if (!best || score > best.score) best = { score, raw: lb.c, margin, region: { x: wx + (lb.x / nw) * ww, y: wy + (lb.y / nh) * wh, w: rw, h: rh } };
    }
    let trusted = best && best.raw > 0.55 && best.margin > 0.06;
    if (trusted) { const cs = this._ctxScore(G, best.region); best.ctx = cs; if (cs < 0.45) trusted = false; }
    // a confident lock that suddenly jumps more than half a shot-width is treated as suspect
    if (trusted && this.streak > 0) { const r = best.region, jx = Math.abs(r.x + r.w / 2 - (prev.x + prev.w / 2)) / prev.w, jy = Math.abs(r.y + r.h / 2 - (prev.y + prev.h / 2)) / prev.h; if (Math.max(jx, jy) > 0.5) trusted = false; }
    if (best && best.raw > 0.45 && (trusted || this.bad < 2)) {
      const a = opt.raw ? 1 : trusted ? 0.7 : 0.35, r = best.region;
      this.region = { x: prev.x * (1 - a) + r.x * a, y: prev.y * (1 - a) + r.y * a, w: prev.w * (1 - a) + r.w * a, h: prev.h * (1 - a) + r.h * a };
    }
    this.conf = best ? best.raw : 0; this.margin = best ? best.margin : 0;
    this.bad = trusted ? 0 : this.bad + 1;
    this.streak = trusted ? (this.streak || 0) + 1 : 0;
    return { region: { ...this.region }, conf: this.conf, margin: this.margin, trusted, steady: this.streak >= 3, lost: this.bad > 4, weak: this.texture < 6 || this.srcPx < 14 };
  }
}
