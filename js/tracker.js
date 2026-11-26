// Template tracker: keeps the chosen shot locked on the scene while you move.
// Normalized cross-correlation over a small grayscale frame, multi-scale.

const PW = 28; // patch width in samples

function toGray(img) {
  const { width: w, height: h, data } = img, g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  return { g, w, h };
}
function sample(G, x, y) { // bilinear
  const { g, w, h } = G;
  x = Math.max(0, Math.min(w - 1.001, x)); y = Math.max(0, Math.min(h - 1.001, y));
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return g[i] * (1 - fx) * (1 - fy) + g[i + 1] * fx * (1 - fy) + g[i + w] * (1 - fx) * fy + g[i + w + 1] * fx * fy;
}
function resize(G, nw, nh) { // area-ish resize
  const out = new Float32Array(nw * nh), sx = G.w / nw, sy = G.h / nh;
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) out[y * nw + x] = sample(G, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5);
  return { g: out, w: nw, h: nh };
}

export class Tracker {
  init(img, region) {
    const G = toGray(img);
    this.ph = Math.max(8, Math.min(60, Math.round(PW * (region.h * G.h) / (region.w * G.w))));
    // patch of region (with slight context) normalized
    const p = new Float32Array(PW * this.ph);
    for (let v = 0; v < this.ph; v++) for (let u = 0; u < PW; u++) {
      p[v * PW + u] = sample(G, (region.x + region.w * (u + 0.5) / PW) * G.w - 0.5, (region.y + region.h * (v + 0.5) / this.ph) * G.h - 0.5);
    }
    let m = 0; for (const x of p) m += x; m /= p.length;
    let s = 0; for (let i = 0; i < p.length; i++) { p[i] -= m; s += p[i] * p[i]; }
    this.norm = Math.sqrt(s) || 1;
    this.patch = p;
    this.region = { ...region };
    this.aspectPx = (region.w * G.w) / (region.h * G.h);
    this.conf = 1; this.lost = 0;
  }
  // scaleHint: how much bigger the region should appear vs last frame (zoom changes)
  update(img, scaleHint = 1) {
    const G = toGray(img);
    const prev = this.region;
    const scales = this.lost > 2 ? [0.7, 0.85, 1, 1.18, 1.4] : [0.92, 1, 1.09];
    const win = this.lost > 2 ? 1 : 0.3;
    let best = { c: -2 };
    for (const k of scales) {
      const rw = prev.w * k * scaleHint; // normalized width of region
      if (rw > 1.05 || rw < 0.04) continue;
      const f = PW / (rw * G.w); // samples per frame px
      const nw = Math.max(PW + 1, Math.round(G.w * f)), nh = Math.max(this.ph + 1, Math.round(G.h * f));
      if (nw * nh > 90000) continue;
      const R = resize(G, nw, nh);
      // search window in resized coords (top-left of patch)
      const cx = (prev.x + prev.w / 2) * nw, cy = (prev.y + prev.h / 2) * nh;
      const x0 = Math.max(0, Math.round(cx - PW / 2 - win * nw)), x1 = Math.min(nw - PW, Math.round(cx - PW / 2 + win * nw));
      const y0 = Math.max(0, Math.round(cy - this.ph / 2 - win * nh)), y1 = Math.min(nh - this.ph, Math.round(cy - this.ph / 2 + win * nh));
      const step = 2;
      const ncc = (x, y) => {
        let s = 0, sum = 0, sum2 = 0; const g = R.g, P = this.patch;
        for (let v = 0; v < this.ph; v++) {
          const o = (y + v) * nw + x, po = v * PW;
          for (let u = 0; u < PW; u++) { const a = g[o + u]; s += a * P[po + u]; sum += a; sum2 += a * a; }
        }
        const n = PW * this.ph, varr = sum2 - sum * sum / n;
        return varr > 1e-3 ? s / (Math.sqrt(varr) * this.norm) : -1;
      };
      let lb = { c: -2 };
      for (let y = y0; y <= y1; y += step) for (let x = x0; x <= x1; x += step) { const c = ncc(x, y); if (c > lb.c) lb = { c, x, y }; }
      if (lb.c < -1) continue;
      for (let y = Math.max(0, lb.y - 1); y <= Math.min(nh - this.ph, lb.y + 1); y++) for (let x = Math.max(0, lb.x - 1); x <= Math.min(nw - PW, lb.x + 1); x++) { const c = ncc(x, y); if (c > lb.c) lb = { c, x, y }; }
      const c = lb.c - Math.abs(Math.log(k)) * 0.05;
      if (c > best.c) best = { c, raw: lb.c, region: { x: lb.x / nw, y: lb.y / nh, w: PW / nw, h: this.ph / nh } };
    }
    if (best.c > 0.42) {
      const a = 0.65; // smoothing
      const r = best.region;
      this.region = { x: prev.x * (1 - a) + r.x * a, y: prev.y * (1 - a) + r.y * a, w: prev.w * (1 - a) + r.w * a, h: prev.h * (1 - a) + r.h * a };
      this.conf = best.raw; this.lost = 0;
    } else { this.conf = Math.max(0, best.raw || 0); this.lost++; }
    return { region: this.region, conf: this.conf, lost: this.lost > 3 };
  }
}
