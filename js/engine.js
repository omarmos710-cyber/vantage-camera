// Vantage composition engine — runs fully on-device, no network.
// Works on a small analysis frame (ImageData ~320px long side) plus optional
// on-device AI results (objects, faces, poses, scene labels) in normalized coords.

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
const fl = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

// ---------- basic image ops ----------
function toLab(d, n) {
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n), Y8 = new Uint8Array(n), C = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = LIN[d[p]], g = LIN[d[p + 1]], b = LIN[d[p + 2]];
    const fx = fl((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
    const fy = fl(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const fz = fl((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    L[i] = 116 * fy - 16; A[i] = 500 * (fx - fy); B[i] = 200 * (fy - fz);
    C[i] = Math.hypot(A[i], B[i]);
    Y8[i] = (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]) | 0;
  }
  return { L, A, B, C, Y8 };
}
function boxBlur(src, w, h, r) {
  r = Math.max(1, r | 0);
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0; const o = y * w;
    for (let x = -r; x <= r; x++) s += src[o + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s / (2 * r + 1);
      s += src[o + Math.min(x + r + 1, w - 1)] - src[o + Math.max(x - r, 0)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / (2 * r + 1);
      s += tmp[Math.min(y + r + 1, h - 1) * w + x] - tmp[Math.max(y - r, 0) * w + x];
    }
  }
  return out;
}
const gauss = (s, w, h, r) => boxBlur(boxBlur(boxBlur(s, w, h, r), w, h, r), w, h, r);
function integral(a, w, h) {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += a[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  return I;
}
function rsum(I, w, h, x0, y0, x1, y1) { // pixel rect [x0,x1) [y0,y1)
  x0 = clamp(Math.round(x0), 0, w); x1 = clamp(Math.round(x1), 0, w);
  y0 = clamp(Math.round(y0), 0, h); y1 = clamp(Math.round(y1), 0, h);
  if (x1 <= x0 || y1 <= y0) return 0;
  const W = w + 1;
  return I[y1 * W + x1] - I[y0 * W + x1] - I[y1 * W + x0] + I[y0 * W + x0];
}
function stats(a) { let s = 0, s2 = 0; for (const v of a) { s += v; s2 += v * v; } const m = s / a.length; return { mean: m, std: Math.sqrt(Math.max(0, s2 / a.length - m * m)) }; }
function percentile(a, p) { const s = Float32Array.from(a).sort(); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

// ---------- gradients / lines ----------
function sobel(L, w, h) {
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h), mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const a = L[i - w - 1], b = L[i - w], c = L[i - w + 1], d = L[i - 1], f = L[i + 1], g = L[i + w - 1], hh = L[i + w], k = L[i + w + 1];
    const X = c + 2 * f + k - a - 2 * d - g, Y = g + 2 * hh + k - a - 2 * b - c;
    gx[i] = X; gy[i] = Y; mag[i] = Math.hypot(X, Y);
  }
  return { gx, gy, mag };
}

function houghLines(g, w, h, thr) {
  const diag = Math.ceil(Math.hypot(w, h)), NT = 180, NR = 2 * diag + 1;
  const acc = new Float32Array(NT * NR);
  const cs = new Float32Array(NT), sn = new Float32Array(NT);
  for (let t = 0; t < NT; t++) { cs[t] = Math.cos(t * Math.PI / 180); sn[t] = Math.sin(t * Math.PI / 180); }
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x, m = g.mag[i];
    if (m < thr) continue;
    let th = Math.atan2(g.gy[i], g.gx[i]) * 180 / Math.PI; if (th < 0) th += 180; th = Math.round(th) % 180;
    for (let dt = -2; dt <= 2; dt++) {
      const t = (th + dt + 180) % 180;
      const r = Math.round(x * cs[t] + y * sn[t]) + diag;
      acc[t * NR + r] += m * (dt === 0 ? 1 : 0.6);
    }
  }
  // peaks with non-max suppression
  const peaks = [];
  const minLen = 0.14 * Math.min(w, h);
  for (let k = 0; k < 40; k++) {
    let best = 0, bi = -1;
    for (let i = 0; i < acc.length; i++) if (acc[i] > best) { best = acc[i]; bi = i; }
    if (bi < 0 || best <= 0) break;
    const t = Math.floor(bi / NR), r = bi % NR - diag;
    for (let dt = -5; dt <= 5; dt++) {
      let tt = t + dt, rc = r;
      if (tt < 0) { tt += 180; rc = -r; } else if (tt >= 180) { tt -= 180; rc = -r; }
      for (let dr = -5; dr <= 5; dr++) { const ri = rc + dr + diag; if (ri >= 0 && ri < NR) acc[tt * NR + ri] = 0; }
    }
    const seg = traceSegment(g, w, h, t, r, thr * 0.6);
    if (seg && seg.len >= minLen) peaks.push({ theta: t, rho: r, votes: best, ...seg });
  }
  return peaks;
}
function traceSegment(g, w, h, t, r, thr) {
  const c = Math.cos(t * Math.PI / 180), s = Math.sin(t * Math.PI / 180);
  // direction along the line
  const dx = -s, dy = c, x0 = r * c, y0 = r * s;
  let best = null, runStart = null, gap = 0, lastOn = null;
  const L = Math.ceil(Math.hypot(w, h));
  for (let k = -L; k <= L; k++) {
    const x = x0 + dx * k, y = y0 + dy * k;
    const xi = Math.round(x), yi = Math.round(y);
    if (xi < 1 || yi < 1 || xi >= w - 1 || yi >= h - 1) { if (runStart !== null) { best = pickLonger(best, runStart, lastOn); runStart = null; } continue; }
    let on = false;
    for (let o = -1; o <= 1 && !on; o++) { const j = (yi + Math.round(c * o)) * w + xi + Math.round(s * o); if (j >= 0 && j < w * h && g.mag[j] >= thr) on = true; }
    if (on) { if (runStart === null) runStart = { x, y }; lastOn = { x, y }; gap = 0; }
    else if (runStart !== null) { gap++; if (gap > 4) { best = pickLonger(best, runStart, lastOn); runStart = null; gap = 0; } }
  }
  if (runStart !== null) best = pickLonger(best, runStart, lastOn);
  return best;
}
function pickLonger(best, a, b) {
  if (!a || !b) return best;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return !best || len > best.len ? { x1: a.x, y1: a.y, x2: b.x, y2: b.y, len } : best;
}
// line angle from horizontal (deg, -90..90)
function segAngle(l) { let a = Math.atan2(l.y2 - l.y1, l.x2 - l.x1) * 180 / Math.PI; if (a > 90) a -= 180; if (a < -90) a += 180; return a; }

function vanishingPoint(lines, w, h) {
  const diag = lines.filter((l) => { const a = Math.abs(segAngle(l)); return a > 8 && a < 82; });
  if (diag.length < 3) return null;
  const pts = [];
  for (let i = 0; i < diag.length; i++) for (let j = i + 1; j < diag.length; j++) {
    const p = intersect(diag[i], diag[j]); if (!p) continue;
    if (p.x < -0.25 * w || p.x > 1.25 * w || p.y < -0.25 * h || p.y > 1.25 * h) continue;
    const ang = Math.abs(Math.sin((segAngle(diag[i]) - segAngle(diag[j])) * Math.PI / 180));
    if (ang < 0.15) continue;
    pts.push({ ...p, wt: diag[i].len * diag[j].len * ang });
  }
  if (pts.length < 2) return null;
  const R = 0.06 * Math.hypot(w, h);
  let best = null;
  for (const p of pts) {
    let s = 0, sx = 0, sy = 0;
    for (const q of pts) if (Math.hypot(p.x - q.x, p.y - q.y) < R) { s += q.wt; sx += q.x * q.wt; sy += q.y * q.wt; }
    if (!best || s > best.s) best = { s, x: sx / s, y: sy / s };
  }
  const support = diag.filter((l) => distPointLine(best, l) < R * 0.7);
  if (support.length < 3) return null;
  const strength = support.reduce((a, l) => a + l.len, 0) / Math.hypot(w, h);
  const pos = support.filter((l) => segAngle(l) > 0).length, neg = support.length - pos;
  const nearEdge = (x, y) => x < w * 0.07 || x > w * 0.93 || y < h * 0.07 || y > h * 0.93;
  const anchored = support.filter((l) => nearEdge(l.x1, l.y1) || nearEdge(l.x2, l.y2)).length;
  const angs = support.map((l) => segAngle(l)), spread = Math.max(...angs) - Math.min(...angs);
  const far = support.filter((l) => Math.max(Math.hypot(l.x1 - best.x, l.y1 - best.y), Math.hypot(l.x2 - best.x, l.y2 - best.y)) > 0.35 * Math.hypot(w, h)).length;
  const valid = strength > 0.7 && support.length >= 4 && Math.min(pos, neg) >= 1 && (anchored >= 1 || spread >= 120);
  return { x: best.x / w, y: best.y / h, support, strength, valid, anchored, spread, far };
}
function intersect(a, b) {
  const d = (a.x1 - a.x2) * (b.y1 - b.y2) - (a.y1 - a.y2) * (b.x1 - b.x2);
  if (Math.abs(d) < 1e-6) return null;
  const t = ((a.x1 - b.x1) * (b.y1 - b.y2) - (a.y1 - b.y1) * (b.x1 - b.x2)) / d;
  return { x: a.x1 + t * (a.x2 - a.x1), y: a.y1 + t * (a.y2 - a.y1) };
}
function distPointLine(p, l) {
  const dx = l.x2 - l.x1, dy = l.y2 - l.y1;
  return Math.abs(dy * p.x - dx * p.y + l.x2 * l.y1 - l.y2 * l.x1) / Math.hypot(dx, dy);
}

function symmetryAxis(G, w, h, Lb) {
  let best = { score: 0, x: 0.5 };
  const yStep = 2;
  for (let ax = Math.round(w * 0.3); ax <= Math.round(w * 0.7); ax += 2) {
    const D = Math.min(ax, w - 1 - ax);
    let diff = 0, sum = 0, ldiff = 0, lsum = 0;
    for (let y = 0; y < h; y += yStep) {
      const o = y * w;
      for (let d = 2; d < D; d += 2) { const a = G[o + ax - d], b = G[o + ax + d]; diff += Math.abs(a - b); sum += a + b; if (Lb) { ldiff += Math.abs(Lb[o + ax - d] - Lb[o + ax + d]); lsum += 2; } }
    }
    const scG = sum > 0 ? 1 - diff / sum : 0, scL = Lb && lsum ? 1 - (ldiff / lsum) / 12 : 1;
    const sc = Math.min(scG, Math.max(0, scL));
    const cov = D / (w / 2);
    const s = sc * (0.6 + 0.4 * cov);
    if (s > best.score) best = { score: s, raw: sc, x: ax / w, halfWidth: D / w };
  }
  return best;
}

function kmeansPalette(F, n, k = 5) {
  const step = Math.max(1, Math.floor(n / 2500));
  const pts = [];
  for (let i = 0; i < n; i += step) pts.push([F.L[i], F.A[i], F.B[i]]);
  let cents = [];
  for (let j = 0; j < k; j++) cents.push(pts[Math.floor((j + 0.5) * pts.length / k)].slice());
  let lab = new Int32Array(pts.length);
  for (let it = 0; it < 8; it++) {
    for (let i = 0; i < pts.length; i++) {
      let bd = 1e9, bj = 0;
      for (let j = 0; j < k; j++) { const c = cents[j]; const d = (pts[i][0] - c[0]) ** 2 + (pts[i][1] - c[1]) ** 2 + (pts[i][2] - c[2]) ** 2; if (d < bd) { bd = d; bj = j; } }
      lab[i] = bj;
    }
    const acc = cents.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < pts.length; i++) { const a = acc[lab[i]]; a[0] += pts[i][0]; a[1] += pts[i][1]; a[2] += pts[i][2]; a[3]++; }
    cents = acc.map((a, j) => (a[3] ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : cents[j]));
  }
  const counts = new Array(k).fill(0); for (const l of lab) counts[l]++;
  return cents.map((c, j) => ({ lab: c, share: counts[j] / pts.length, hex: labToHex(c) })).sort((a, b) => b.share - a.share);
}
function labToHex([L, a, b]) {
  let y = (L + 16) / 116, x = a / 500 + y, z = y - b / 200;
  const f = (t) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  x = 0.95047 * f(x); y = f(y); z = 1.08883 * f(z);
  let r = 3.2406 * x - 1.5372 * y - 0.4986 * z, g = -0.9689 * x + 1.8758 * y + 0.0415 * z, bb = 0.0557 * x - 0.204 * y + 1.057 * z;
  const gm = (c) => clamp(Math.round(255 * (c > 0.0031308 ? 1.055 * c ** (1 / 2.4) - 0.055 : 12.92 * c)), 0, 255);
  return '#' + [r, g, bb].map((c) => gm(c).toString(16).padStart(2, '0')).join('');
}

// ---------- scene vocabulary ----------
const VOCAB = {
  food: ['pizza', 'plate', 'burrito', 'hotdog', 'cheeseburger', 'bagel', 'pretzel', 'ice cream', 'trifle', 'espresso', 'consomme', 'carbonara', 'guacamole', 'meat loaf', 'potpie', 'chocolate sauce', 'dough', 'french loaf', 'mashed potato', 'broccoli', 'cauliflower', 'strawberry', 'orange', 'lemon', 'fig', 'pineapple', 'banana', 'pomegranate', 'granny smith', 'eggnog', 'red wine', 'beer glass', 'coffee mug', 'teapot', 'frying pan', 'wok', 'soup bowl', 'mixing bowl', 'sandwich', 'apple', 'carrot', 'hot dog', 'donut', 'cake', 'cup', 'bowl', 'wine glass', 'fork', 'knife', 'spoon', 'menu', 'butcher shop', 'bakery'],
  interior: ['chandelier', 'studio couch', 'four-poster', 'dining table', 'home theater', 'library', 'restaurant', 'barbershop', 'bookcase', 'wardrobe', 'china cabinet', 'entertainment center', 'desk', 'table lamp', 'lampshade', 'quilt', 'window shade', 'shower curtain', 'bathtub', 'medicine chest', 'washbasin', 'dishwasher', 'refrigerator', 'microwave', 'stove', 'rocking chair', 'folding chair', 'throne', 'grand piano', 'upright', 'sliding door', 'cradle', 'crib', 'chair', 'couch', 'bed', 'tv', 'oven', 'sink', 'toilet', 'clock', 'vase', 'mirror', 'candle', 'altar', 'organ', 'bannister', 'radiator', 'window screen', 'theater curtain', 'prayer rug', 'pillow'],
  architecture: ['palace', 'monastery', 'mosque', 'church', 'castle', 'dome', 'bell cote', 'triumphal arch', 'obelisk', 'stupa', 'planetarium', 'boathouse', 'cinema', 'prison', 'steel arch bridge', 'suspension bridge', 'viaduct', 'pier', 'water tower', 'beacon', 'tile roof', 'vault', 'pedestal', 'megalith', 'fountain', 'stone wall', 'patio', 'greenhouse', 'barn', 'mobile home', 'apiary', 'pole', 'flagpole'],
  landscape: ['alp', 'cliff', 'valley', 'volcano', 'promontory', 'sandbar', 'seashore', 'lakeside', 'geyser', 'coral reef', 'breakwater', 'dam', 'canoe', 'yawl', 'catamaran', 'schooner', 'speedboat', 'paddle', 'boat', 'daisy', 'yellow lady\'s slipper', 'rapeseed', 'hay', 'corn', 'buckeye', 'acorn', 'mountain bike'],
  street: ['traffic light', 'street sign', 'streetcar', 'cab', 'minivan', 'trolleybus', 'parking meter', 'moving van', 'tram', 'police van', 'car', 'bus', 'truck', 'stop sign', 'bicycle', 'motorcycle', 'fire hydrant', 'bench', 'tricycle', 'scooter', 'garbage truck', 'sports car', 'convertible', 'limousine', 'jeep'],
  animal: ['cat', 'dog', 'bird', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe', 'baboon', 'monkey', 'macaque', 'gorilla', 'chimpanzee', 'orangutan', 'lemur', 'fox', 'wolf', 'lion', 'tiger', 'leopard', 'cheetah', 'panda', 'koala', 'hare', 'rabbit', 'hamster', 'squirrel', 'deer', 'ox', 'ram', 'goat', 'camel', 'llama', 'otter', 'seal', 'penguin', 'owl', 'eagle', 'parrot', 'duck', 'goose', 'swan', 'flamingo', 'peacock', 'turtle', 'lizard', 'frog', 'butterfly', 'admiral', 'monarch', 'ringlet', 'bee', 'ladybug', 'fish', 'shark', 'whale', 'dolphin', 'samoyed', 'retriever', 'terrier', 'spaniel', 'shepherd', 'poodle', 'husky', 'collie', 'corgi', 'beagle', 'tabby', 'retriever', 'terrier', 'spaniel', 'poodle', 'pug', 'chihuahua', 'persian cat', 'siamese cat', 'egyptian cat', 'tiger cat', 'hen', 'cock', 'goldfish', 'parrot', 'macaw'],
};
function vocabScore(labels, list) {
  let s = 0;
  for (const l of labels) { const n = (l.label || '').toLowerCase(); if (list.some((k) => n.includes(k))) s += l.score; }
  return s;
}

const NICE = { 'sports ball': 'ball', 'dining table': 'table', 'potted plant': 'plant', 'tv': 'screen', 'cell phone': 'phone', 'studio couch': 'sofa', 'four-poster': 'bed', 'china cabinet': 'cabinet', 'entertainment center': 'cabinet', 'home theater': 'room', 'window shade': 'window', 'lampshade': 'lamp', 'table lamp': 'lamp', 'upright': 'piano', 'granny smith': 'apple', 'french loaf': 'bread', 'espresso': 'coffee', 'coffee mug': 'coffee', 'tabby': 'cat', 'tiger cat': 'cat', 'egyptian cat': 'cat', 'persian cat': 'cat', 'siamese cat': 'cat' };
export function niceLabel(raw) {
  if (!raw) return 'subject';
  let s = String(raw).split(',')[0].trim().toLowerCase().replace(/_/g, ' ');
  return NICE[s] || s;
}

// ---------- main analysis ----------
export function analyze(img, ai = {}, opts = {}) {
  const { width: w, height: h, data } = img, n = w * h;
  const F = toLab(data, n);
  const g = sobel(F.L, w, h);
  const magStats = stats(g.mag);
  const edgeThr = Math.max(percentile(g.mag, 0.88), 18);
  const edge = new Float32Array(n); for (let i = 0; i < n; i++) edge[i] = g.mag[i] > edgeThr ? 1 : 0;

  // --- saliency: multi-scale center-surround in Lab + global contrast ---
  const r1 = Math.max(1, Math.round(w / 160));
  const Lc = gauss(F.L, w, h, r1), Ac = gauss(F.A, w, h, r1), Bc = gauss(F.B, w, h, r1);
  const rS = Math.round(w / 10), rS2 = Math.round(w / 5);
  const Ls = gauss(F.L, w, h, rS), As = gauss(F.A, w, h, rS), Bs = gauss(F.B, w, h, rS);
  const Ls2 = gauss(F.L, w, h, rS2), As2 = gauss(F.A, w, h, rS2), Bs2 = gauss(F.B, w, h, rS2);
  const mL = stats(F.L).mean, mA = stats(F.A).mean, mB = stats(F.B).mean;
  const edgeDen = gauss(edge, w, h, Math.round(w / 30));
  const edgeWide = gauss(edge, w, h, Math.round(w / 8));
  const S = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const c1 = Math.hypot(Lc[i] - Ls[i], 1.4 * (Ac[i] - As[i]), 1.4 * (Bc[i] - Bs[i]));
    const c2 = Math.hypot(Lc[i] - Ls2[i], 1.4 * (Ac[i] - As2[i]), 1.4 * (Bc[i] - Bs2[i]));
    const gl = Math.hypot(Lc[i] - mL, 1.4 * (Ac[i] - mA), 1.4 * (Bc[i] - mB));
    const dx = x / w - 0.5, dy = y / h - 0.5;
    const tex = Math.max(0, edgeDen[i] - edgeWide[i] * 0.9) * 70;      // textured thing on a plain ground
    const lite = Math.max(0, Lc[i] - Ls[i] - 16) * 0.8;                  // light sources / sparkle
    S[i] = (0.32 * c1 + 0.22 * c2 + 0.1 * gl + 0.3 * tex + 0.12 * lite) * (1 - 0.35 * (dx * dx + dy * dy) * 2);
  }
  // AI boosts
  const boost = (b, amt) => {
    const x0 = Math.floor(b.x * w), y0 = Math.floor(b.y * h), x1 = Math.ceil((b.x + b.w) * w), y1 = Math.ceil((b.y + b.h) * h);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.max(1, (x1 - x0) / 2), ry = Math.max(1, (y1 - y0) / 2);
    for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
      const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2; if (d < 1) S[y * w + x] += amt * (1 - d * 0.6);
    }
  };
  let Smax = percentile(S, 0.995) || 1;
  for (const f of ai.faces || []) boost(f.box, Smax * 1.0);
  for (const o of ai.objects || []) if (o.box.w * o.box.h < 0.7) boost(o.box, Smax * o.score * (o.label === 'person' ? 0.5 : 0.15));
  Smax = percentile(S, 0.995) || 1;
  for (let i = 0; i < n; i++) S[i] = Math.min(1, S[i] / Smax);
  const Sst = stats(S);

  // --- exposure / color ---
  const hist = new Uint32Array(256); for (let i = 0; i < n; i++) hist[F.Y8[i]]++;
  const clipHiMap = new Float32Array(n), clipLoMap = new Float32Array(n);
  let clipHi = 0, clipLo = 0;
  for (let i = 0; i < n; i++) { if (F.Y8[i] >= 250) { clipHi++; clipHiMap[i] = 1; } if (F.Y8[i] <= 5) { clipLo++; clipLoMap[i] = 1; } }
  const Lst = stats(F.L), Cst = stats(F.C);
  const exposure = { mean: Lst.mean, contrast: Lst.std, clipHi: clipHi / n, clipLo: clipLo / n, hist, colorfulness: Cst.mean + 0.3 * Cst.std, warmth: mB };
  const palette = kmeansPalette(F, n);

  // --- lines, horizon, VP, symmetry ---
  const lines = houghLines(g, w, h, Math.max(percentile(g.mag, 0.9), 22));
  const verticals = lines.filter((l) => Math.abs(Math.abs(segAngle(l)) - 90) < 12 && l.len > 0.2 * h);
  const horizontals = lines.filter((l) => Math.abs(segAngle(l)) < 12);
  // tilt estimate: verticals (architecture) first, else long horizon
  let tilt = null;
  if (verticals.length >= 2) {
    const devs = verticals.map((l) => { const a = segAngle(l); return { d: a > 0 ? a - 90 : a + 90, wt: l.len }; });
    devs.sort((a, b) => a.d - b.d);
    const tot = devs.reduce((s, d) => s + d.wt, 0); let c = 0, med = 0;
    for (const d of devs) { c += d.wt; if (c >= tot / 2) { med = d.d; break; } }
    tilt = { deg: -med, from: 'verticals', conf: Math.min(1, verticals.length / 5) };
  }
  // sky mask (top-connected, smooth, bluish or bright neutral)
  const sky = new Uint8Array(n);
  const isSkyPx = (i) => g.mag[i] < edgeThr * 0.5 && ((F.B[i] < -6 && F.L[i] > 40) || (F.L[i] > 78 && F.C[i] < 10));
  const stack = [];
  for (let x = 0; x < w; x++) if (isSkyPx(x)) { sky[x] = 1; stack.push(x); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    if (y > h * 0.75) continue;
    for (const j of [i - 1, i + 1, i + w, i - w]) {
      if (j < 0 || j >= n || sky[j]) continue;
      const xj = j % w; if (Math.abs(xj - x) > 1) continue;
      if (isSkyPx(j)) { sky[j] = 1; stack.push(j); }
    }
  }
  let skyN = 0, blueSky = 0; for (let i = 0; i < n; i++) if (sky[i]) { skyN++; if (F.B[i] < -6) blueSky++; }
  const skyFrac = skyN / n;
  // horizon: long near-horizontal line with sky/brighter region above, or sky boundary
  let horizon = null;
  const longH = horizontals.filter((l) => l.len > 0.45 * w).sort((a, b) => b.len - a.len);
  if (longH.length) {
    const l = longH[0], a = segAngle(l);
    const yMid = (l.y1 + l.y2) / 2;
    horizon = { y: yMid / h, angle: a, conf: Math.min(1, l.len / w), line: l };
    if (!tilt || tilt.conf < 0.4) tilt = { deg: a, from: 'horizon', conf: Math.min(1, l.len / w) * 0.9 };
  }
  if (skyFrac > 0.08) {
    // sky boundary average row
    let sumY = 0, cnt = 0;
    for (let x = 0; x < w; x++) { let y = 0; while (y < h && sky[y * w + x]) y++; if (y > 0 && y < h) { sumY += y; cnt++; } }
    if (cnt > w * 0.5) { const yb = sumY / cnt / h; if (!horizon || Math.abs(horizon.y - yb) > 0.08) horizon = { y: yb, angle: horizon ? horizon.angle : 0, conf: 0.7, sky: true }; }
  }
  const vp = vanishingPoint(lines, w, h);
  const Gs = gauss(g.mag, w, h, 1);
  const sym = symmetryAxis(Gs, w, h, gauss(F.L, w, h, 2));

  // integrals
  const IS = integral(S, w, h), IE = integral(edge, w, h), IH = integral(clipHiMap, w, h), IK = integral(sky, w, h);
  const ctx = { w, h, S, IS, IE, IH, IK, Sst, edgeMean: stats(edge).mean, g, edge, F, edgeDen };

  // --- scene classification ---
  const labels = [...(ai.scene || []), ...(ai.objects || []).map((o) => ({ label: o.label, score: o.score * 0.8 }))];
  const persons = buildPeople(ai);
  const bigPerson = persons.some((p) => (p.face || p.pose) && !p.inferred && (p.box.w * p.box.h > 0.05 || (p.face && p.face.box.h > 0.08)) && p.score > 0.45) || persons.some((p) => p.inferred && p.face && p.face.score > 0.9 && p.face.box.h > 0.1);
  const scores = {
    portrait: bigPerson ? 2 : persons.length ? 0.6 : 0,
    food: vocabScore(labels, VOCAB.food) * 1.4,
    interior: vocabScore(labels, VOCAB.interior) + (skyFrac < 0.02 ? 0.15 : 0),
    architecture: vocabScore(labels, VOCAB.architecture) * 1.2 + (verticals.length >= 4 ? 0.3 : 0) + (vp ? 0.2 : 0),
    landscape: vocabScore(labels, VOCAB.landscape) + (skyFrac > 0.15 ? 0.6 : 0) + (horizon && horizon.sky ? 0.3 : 0),
    street: vocabScore(labels, VOCAB.street),
    animal: vocabScore(labels, VOCAB.animal) * 1.3,
    night: Lst.mean < 26 ? 1.2 : 0,
  };
  let sceneType = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  sceneType = sceneType[1] > 0.12 ? sceneType[0] : 'still';
  let green = 0; for (let y = Math.floor(h * 0.5); y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (F.A[i] < -12 && F.C[i] > 18 && F.L[i] > 20) green++; }
  const greenFrac = green / (n * 0.5);
  const outdoorScore = scores.landscape + scores.street + scores.architecture * 0.5;
  const indoor = scores.interior > 2 * outdoorScore + 0.2 ? true : (scores.interior + scores.food * 0.5) > outdoorScore && blueSky / n < 0.04 && greenFrac < 0.3;

  // --- subjects ---
  const subjects = buildSubjects(ctx, ai, persons);

  return {
    w, h, aspect: w / h, S, edge, lines, verticals, horizontals, vp, sym, horizon, tilt, skyFrac, exposure, palette,
    sceneType, sceneScores: scores, indoor, subjects, persons, ctx, labels,
    sharpness: lapVar(F.L, w, h),
  };
}
function lapVar(L, w, h) {
  let s = 0, s2 = 0, k = 0;
  for (let y = 1; y < h - 1; y += 1) for (let x = 1; x < w - 1; x++) { const i = y * w + x; const v = 4 * L[i] - L[i - 1] - L[i + 1] - L[i - w] - L[i + w]; s += v; s2 += v * v; k++; }
  const m = s / k; return s2 / k - m * m;
}

function iou(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const I = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return I / (a.w * a.h + b.w * b.h - I + 1e-9);
}
function insideFrac(a, c) { // fraction of a inside c
  const x0 = Math.max(a.x, c.x), y0 = Math.max(a.y, c.y), x1 = Math.min(a.x + a.w, c.x + c.w), y1 = Math.min(a.y + a.h, c.y + c.h);
  return (Math.max(0, x1 - x0) * Math.max(0, y1 - y0)) / (a.w * a.h + 1e-9);
}

function buildPeople(ai) {
  const people = [];
  const pboxes = (ai.objects || []).filter((o) => o.label === 'person');
  for (const p of pboxes) people.push({ box: p.box, score: p.score });
  (ai.poses || []).forEach((kp) => {
    const vis = kp.filter((k) => (k.visibility ?? 1) > 0.4);
    if (vis.length < 6) return;
    const xs = vis.map((k) => k.x), ys = vis.map((k) => k.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    box.y -= box.h * 0.08; box.h *= 1.1;
    let m = people.find((p) => !p.pose && (iou(p.box, box) > 0.3 || insideFrac(box, p.box) > 0.7));
    if (!m) { m = { box, score: 0.6 }; people.push(m); }
    m.pose = kp;
  });
  for (const f of ai.faces || []) {
    const backed = people.some((p) => insideFrac(f.box, p.box) > 0.6);
    if (!backed && (f.score < 0.85 || f.box.h < 0.04)) continue; // e.g. "faces" on oranges
    // weak "faces" are usually the back of a head or a pattern — unless the body pose sees a nose right there
    const poseSaysFace = people.some((p) => p.pose && p.pose[0] && (p.pose[0].visibility ?? 0) > 0.8 && p.pose[0].x > f.box.x && p.pose[0].x < f.box.x + f.box.w && p.pose[0].y > f.box.y && p.pose[0].y < f.box.y + f.box.h);
    if (f.score < 0.7 && !poseSaysFace) continue;
    let m = people.find((p) => insideFrac(f.box, p.box) > 0.7 && !p.face);
    if (!m) { const fb = f.box; m = { box: { x: fb.x - fb.w * 1.2, y: fb.y - fb.h * 0.3, w: fb.w * 3.4, h: Math.min(1 - fb.y, fb.h * 7) }, score: 0.5, inferred: true }; people.push(m); }
    m.face = f;
  }
  for (const p of people) {
    // facing away? (body pose sees no nose/eyes) → a "face" there is the back of a head
    if (p.face && p.pose && !(p.face.score > 0.92)) { const n = p.pose[0], e1 = p.pose[2], e2 = p.pose[5]; if ((n?.visibility ?? 1) < 0.5 && (e1?.visibility ?? 1) < 0.5 && (e2?.visibility ?? 1) < 0.5) { p.face = null; p.backTurned = true; } }
    if (p.backTurned) { p.portraitable = false; p.eyes = { x: p.box.x + p.box.w / 2, y: p.box.y + p.box.h * 0.08 }; p.headTop = p.box.y; continue; }
    if (!p.face && p.pose) { // derive a face box from the body landmarks
      const n = p.pose[0], e1 = p.pose[7], e2 = p.pose[8], l = p.pose[2], r = p.pose[5];
      if (n && (n.visibility ?? 1) > 0.5 && e1 && e2) {
        const fw = Math.max(0.02, Math.abs(e1.x - e2.x) * 1.15), fh = fw * 1.35;
        p.face = { derived: true, box: { x: n.x - fw / 2, y: n.y - fh * 0.55, w: fw, h: fh }, kp: l && r ? { leftEye: l, rightEye: r, nose: n } : { nose: n } };
      }
    }
    if (p.face) {
      const k = p.face.kp || {};
      if (k.leftEye && k.rightEye) {
        const ex = (k.leftEye.x + k.rightEye.x) / 2, ey = (k.leftEye.y + k.rightEye.y) / 2, ed = Math.abs(k.leftEye.x - k.rightEye.x) + 1e-4;
        p.eyes = { x: ex, y: ey };
        p.facing = k.nose ? clamp((k.nose.x - ex) / ed, -1, 1) : 0;
      } else p.eyes = { x: p.face.box.x + p.face.box.w / 2, y: p.face.box.y + p.face.box.h * 0.4 };
      p.headTop = p.face.box.y - p.face.box.h * 0.25;
    } else if (p.pose) {
      const nose = p.pose[0], ls = p.pose[11], rs = p.pose[12];
      const sh = ls && rs ? (ls.y + rs.y) / 2 : nose.y + 0.1;
      p.eyes = { x: nose.x, y: nose.y - (sh - nose.y) * 0.15 };
      const ear = p.pose[7] && p.pose[8] ? Math.hypot(p.pose[7].x - p.pose[8].x, p.pose[7].y - p.pose[8].y) : 0;
      p.headTop = Math.max(p.box.y, nose.y - Math.max(0.03, (sh - nose.y) * 1.1, ear * 1.1));
      p.facing = ls && rs && p.pose[7] && p.pose[8] ? clamp((nose.x - (p.pose[7].x + p.pose[8].x) / 2) / (Math.abs(p.pose[7].x - p.pose[8].x) + 0.01), -1, 1) : 0;
    } else { p.eyes = { x: p.box.x + p.box.w / 2, y: p.box.y + p.box.h * 0.08 }; p.headTop = p.box.y; }
  }
  return people;
}

// Only names we trust are ever shown; everything else gets a plain, honest title.
const GOOD = {
  chandelier: 'chandelier', 'table lamp': 'lamp', lampshade: 'lamp', candle: 'candle', vase: 'vase', pot: 'plant', 'wall clock': 'clock', 'analog clock': 'clock',
  'grand piano': 'piano', upright: 'piano', 'acoustic guitar': 'guitar', 'electric guitar': 'guitar', violin: 'violin', cello: 'cello', drum: 'drum',
  'studio couch': 'sofa', 'rocking chair': 'chair', 'folding chair': 'chair', 'four-poster': 'bed', 'dining table': 'table', desk: 'desk', bookcase: 'bookcase', 'china cabinet': 'cabinet', wardrobe: 'wardrobe', 'pool table': 'pool table',
  laptop: 'laptop', notebook: 'laptop', 'desktop computer': 'computer', 'cellular telephone': 'phone', 'reflex camera': 'camera', 'Polaroid camera': 'camera', sunglasses: 'sunglasses', 'cowboy hat': 'hat', sombrero: 'hat', backpack: 'backpack', purse: 'bag', umbrella: 'umbrella', 'digital watch': 'watch',
  'mountain bike': 'bicycle', 'motor scooter': 'scooter', moped: 'scooter', 'sports car': 'car', convertible: 'car', cab: 'taxi', jeep: 'jeep', minivan: 'van', limousine: 'car', 'school bus': 'bus', trolleybus: 'bus', streetcar: 'tram', 'passenger car': 'train', 'steam locomotive': 'train', airliner: 'plane',
  speedboat: 'boat', canoe: 'canoe', yawl: 'sailboat', schooner: 'sailboat', catamaran: 'sailboat', gondola: 'gondola',
  'suspension bridge': 'bridge', 'steel arch bridge': 'bridge', viaduct: 'viaduct', fountain: 'fountain', church: 'church', mosque: 'mosque', palace: 'palace', castle: 'castle', dome: 'dome', beacon: 'lighthouse', 'triumphal arch': 'arch', obelisk: 'obelisk', 'water tower': 'tower', pier: 'pier',
  cliff: 'cliff', valley: 'valley', alp: 'mountain', volcano: 'volcano', lakeside: 'lake', seashore: 'shore', sandbar: 'beach', promontory: 'headland', 'coral reef': 'reef',
  pizza: 'pizza', cheeseburger: 'burger', hotdog: 'hot dog', burrito: 'burrito', bagel: 'bagel', 'ice cream': 'ice cream', espresso: 'coffee', cup: 'cup', 'coffee mug': 'coffee', teapot: 'teapot', plate: 'plate', 'soup bowl': 'bowl', 'french loaf': 'bread', trifle: 'dessert', 'chocolate sauce': 'dessert',
  strawberry: 'strawberries', orange: 'orange', lemon: 'lemon', banana: 'banana', pineapple: 'pineapple', pomegranate: 'pomegranate', 'granny smith': 'apple', fig: 'fig', broccoli: 'broccoli', cauliflower: 'cauliflower', 'head cabbage': 'cabbage', 'bell pepper': 'pepper', mushroom: 'mushroom', 'red wine': 'wine', 'wine bottle': 'wine', 'beer glass': 'beer', 'beer bottle': 'beer',
  daisy: 'daisy', 'tabby': 'cat', 'tiger cat': 'cat', 'Persian cat': 'cat', 'Siamese cat': 'cat', 'Egyptian cat': 'cat', 'golden retriever': 'dog', 'Labrador retriever': 'dog', 'German shepherd': 'dog', pug: 'dog', 'Chihuahua': 'dog', 'Pomeranian': 'dog', hen: 'hen', cock: 'rooster', peacock: 'peacock', flamingo: 'flamingo', goldfish: 'goldfish', macaw: 'parrot', horse: 'horse', 'sorrel': 'horse', camel: 'camel',
};
const GOODL = Object.fromEntries(Object.entries(GOOD).filter(([k, v]) => v).map(([k, v]) => [k.toLowerCase(), v]));
const STRICT = { fountain: 0.6, volcano: 0.65, valley: 0.55, alp: 0.5, cliff: 0.55, lakeside: 0.5, seashore: 0.5, sandbar: 0.55, promontory: 0.55, 'coral reef': 0.6, dome: 0.55, palace: 0.55, castle: 0.55, church: 0.5, mosque: 0.55, obelisk: 0.6, 'triumphal arch': 0.6, pier: 0.55, beacon: 0.55 };
export function trustedLabel(raw, score, sub) {
  const k = String(raw).split(',')[0].trim().toLowerCase();
  const v = GOODL[k];
  if (!v) return null;
  return score >= Math.max(STRICT[k] || 0, sub && sub.type === 'object' ? 0.5 : 0.35) ? v : null;
}
export function regionLabelOk(raw, score, sub) { return !!trustedLabel(raw, score, sub); }
const TYPE_BONUS = { person: 1.7, animal: 1.6, object: 1, salient: 1, group: 1.1 };
const STORY = ['boat', 'kite', 'bicycle', 'motorcycle', 'car', 'bus', 'train', 'airplane', 'umbrella', 'bench', 'horse', 'surfboard', 'skateboard', 'frisbee', 'sports ball', 'clock', 'vase', 'potted plant', 'cup', 'wine glass', 'cake', 'pizza', 'donut', 'sandwich', 'bowl', 'teddy bear', 'book', 'guitar'];
const ANIMALS = ['cat', 'dog', 'bird', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe'];

function buildSubjects(ctx, ai, persons) {
  const { w, h, S, IS, IE, Sst, edgeMean } = ctx;
  const subs = [];
  const density = (b) => rsum(IS, w, h, b.x * w, b.y * h, (b.x + b.w) * w, (b.y + b.h) * h) / Math.max(1, b.w * b.h * w * h);
  const texture = (b) => rsum(IE, w, h, b.x * w, b.y * h, (b.x + b.w) * w, (b.y + b.h) * h) / Math.max(1, b.w * b.h * w * h);
  // people: keep confident or large ones
  persons.forEach((p, i) => {
    const a = p.box.w * p.box.h;
    if ((p.score < 0.45 && a < 0.04 && !p.face) || a < 0.004) return;
    const v = (j) => p.pose && p.pose[j] && (p.pose[j].visibility ?? 1) > 0.5;
    p.portraitable = !p.backTurned && !!(p.face || (v(0) && v(11) && v(12)));
    // hands/arms only (food shots, cheers…) are not subjects; whole bodies seen from behind still are
    const body = p.score >= 0.5 && p.box.h > 0.15 && !p.inferred;
    if (!p.portraitable && !body) return;
    const cen = 1 - Math.min(1, Math.abs(p.box.x + p.box.w / 2 - 0.5) * 1.6), fz = p.face && !p.face.derived ? Math.min(0.5, p.face.box.h * 3) : 0;
    subs.push({ id: 'p' + i, type: 'person', label: 'person', box: p.box, person: p, sem: 0.4 + p.score * 0.6 + fz + cen * 0.3 });
  });
  // objects, grouped by label when repeated
  const objs = (ai.objects || []).filter((o) => o.label !== 'person' && o.box.w * o.box.h < 0.8 && o.box.w * o.box.h > 0.0015);
  const byLabel = {};
  for (const o of objs) (byLabel[o.label] = byLabel[o.label] || []).push(o);
  for (const [lab, list] of Object.entries(byLabel)) {
    list.sort((a, b) => b.score - a.score);
    if (list.length >= 3) {
      let u = list[0].box; for (const o of list) u = union(u, o.box);
      if (u.w * u.h < 0.7) subs.push({ id: 'g' + lab, type: 'group', label: niceLabel(lab) + 's', rawLabel: lab, box: u, sem: 0.55, count: list.length });
      subs.push({ id: 'o' + lab, type: ANIMALS.includes(lab) ? 'animal' : 'object', label: niceLabel(lab), rawLabel: lab, box: list[0].box, score: list[0].score, sem: list[0].score * 0.6, named: list[0].score >= 0.5 });
    } else for (const o of list) {
      if (subs.some((s) => s.type === 'object' && iou(s.box, o.box) > 0.6)) continue;
      subs.push({ id: 'o' + subs.length, type: ANIMALS.includes(o.label) ? 'animal' : 'object', label: niceLabel(o.label), rawLabel: o.label, box: o.box, score: o.score, sem: o.score, named: o.score >= 0.5 });
    }
  }
  // a plant standing in a vase/pot is one subject
  for (const pl of subs.filter((q) => q.rawLabel === 'potted plant')) for (const v of subs.filter((q) => q.rawLabel === 'vase' && q !== pl)) {
    const xo = Math.min(pl.box.x + pl.box.w, v.box.x + v.box.w) - Math.max(pl.box.x, v.box.x);
    if (xo > Math.min(pl.box.w, v.box.w) * 0.4 && gapBetween(pl.box, v.box) < 0.04 && v.box.y + v.box.h > pl.box.y + pl.box.h * 0.5) { pl.box = union(pl.box, v.box); v.merged = true; }
  }
  for (let i = subs.length - 1; i >= 0; i--) if (subs[i].merged) subs.splice(i, 1);
  // saliency blobs
  const thr = Math.max(0.35, Sst.mean + 1.5 * Sst.std);
  const lab = new Int32Array(w * h).fill(-1);
  let id = 0; const blobs = [];
  for (let i = 0; i < w * h; i++) {
    if (S[i] < thr || lab[i] >= 0) continue;
    const st = [i]; lab[i] = id; let x0 = w, y0 = h, x1 = 0, y1 = 0, mass = 0, mx = 0, my = 0, cnt = 0;
    while (st.length) {
      const j = st.pop(), x = j % w, y = (j / w) | 0;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      mass += S[j]; mx += x * S[j]; my += y * S[j]; cnt++;
      for (const k of [j - 1, j + 1, j - w, j + w, j - w - 1, j - w + 1, j + w - 1, j + w + 1]) {
        if (k < 0 || k >= w * h || lab[k] >= 0 || S[k] < thr * 0.75) continue;
        if (Math.abs((k % w) - x) > 1) continue;
        lab[k] = id; st.push(k);
      }
    }
    id++;
    if (cnt / (w * h) < 0.001) continue;
    blobs.push({ box: { x: x0 / w, y: y0 / h, w: (x1 - x0 + 1) / w, h: (y1 - y0 + 1) / h }, mass, cx: mx / mass / w, cy: my / mass / h, area: cnt / (w * h) });
  }
  blobs.sort((a, b) => b.mass - a.mass);
  const merged = [];
  for (const b of blobs) {
    const m = merged.find((q) => { const u = union(q.box, b.box); return gapBetween(q.box, b.box) < 0.025 && u.w * u.h < 0.14; });
    if (m) { m.box = union(m.box, b.box); m.cx = (m.cx * m.mass + b.cx * b.mass) / (m.mass + b.mass); m.cy = (m.cy * m.mass + b.cy * b.mass) / (m.mass + b.mass); m.mass += b.mass; m.area += b.area; }
    else merged.push({ ...b });
  }
  merged.sort((a, b) => b.mass - a.mass);
  const Cmean = stats(ctx.F.C).mean;
  for (const b of merged.slice(0, 8)) {
    const over = subs.find((s) => s.type !== 'group' && (iou(s.box, b.box) > 0.3 || insideFrac(b.box, s.box) > 0.75));
    if (over) { if (!over.centroid) over.centroid = { x: b.cx, y: b.cy }; continue; }
    const pad = 0.015;
    const box = { x: Math.max(0, b.box.x - pad), y: Math.max(0, b.box.y - pad), w: Math.min(1 - Math.max(0, b.box.x - pad), b.box.w + 2 * pad), h: Math.min(1 - Math.max(0, b.box.y - pad), b.box.h + 2 * pad) };
    const bright = meanIn(ctx.F.L, w, h, box), chroma = meanIn(ctx.F.C, w, h, box);
    const tx = texture(box) / (edgeMean + 1e-4);
    const a = box.w * box.h;
    const guess = bright > 85 && a < 0.01 ? 'light' : chroma > 25 && chroma > 2.2 * Cmean ? 'color accent' : tx > 1.6 ? 'detail' : 'subject';
    subs.push({ id: 's' + subs.length, type: 'salient', label: guess, box, centroid: { x: b.cx, y: b.cy }, sem: guess === 'light' ? 0.25 : 0.55, colorPop: guess === 'color accent' });
  }
  // the scene's main mass: where most of the attention sits, as one object (e.g. a whole butterfly)
  {
    const thr2 = Sst.mean + 0.9 * Sst.std; let tot = 0; const cx = new Float64Array(w), cy = new Float64Array(h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = S[y * w + x]; if (v > thr2) { cx[x] += v; cy[y] += v; tot += v; } }
    const q = (arr, f) => { let c = 0; for (let i = 0; i < arr.length; i++) { c += arr[i]; if (c >= f * tot) return i / arr.length; } return 1; };
    if (tot > 0) {
      const b = { x: q(cx, 0.06), y: q(cy, 0.06) }; b.w = q(cx, 0.94) - b.x; b.h = q(cy, 0.94) - b.y;
      const a = b.w * b.h;
      if (a > 0.06 && a < 0.8 && !subs.some((o) => o.type !== 'salient' && (iou(o.box, b) > 0.45 || ((o.type === 'person' || o.type === 'group' || o.type === 'animal') && (insideFrac(o.box, b) > 0.5 || insideFrac(b, o.box) > 0.5))))) {
        const pad = 0.02; const bb = { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), w: Math.min(1, b.w + 2 * pad), h: Math.min(1, b.h + 2 * pad) };
        if (density(bb) > Sst.mean * 1.1) subs.push({ id: 'mass', type: 'salient', label: 'subject', box: bb, sem: 0.75, mass: true });
      }
    }
  }
  // importance = attention density × size prior × semantic bonus
  for (const s of subs) {
    s.texture = texture(s.box) / (edgeMean + 1e-4);
    s.density = density(s.box) / (Sst.mean + 1e-4);
    if (!s.centroid) s.centroid = { x: s.box.x + s.box.w / 2, y: s.box.y + s.box.h / 2 };
    const a = s.box.w * s.box.h;
    const mass = rsum(IS, w, h, s.box.x * w, s.box.y * h, (s.box.x + s.box.w) * w, (s.box.y + s.box.h) * h) / (Sst.mean * w * h + 1e-6);
    const edge = (s.box.x < 0.02 || s.box.x + s.box.w > 0.98 ? 0.85 : 1) * (s.box.y < 0.02 || s.box.y + s.box.h > 0.98 ? 0.9 : 1);
    const story = s.type === 'object' && STORY.includes(s.rawLabel) && s.score >= 0.45 ? 2.2 : 1;
    s.weight = Math.pow(s.density, 0.45) * Math.pow(Math.min(mass, 0.5) * 4, 0.45) * Math.max(sizePrior(a), story > 1 ? 0.9 : 0) * edge * (TYPE_BONUS[s.type] || 1) * story * (0.5 + s.sem);
  }
  // a group of people is one subject for a photographer
  const allP = subs.filter((s) => s.type === 'person');
  const bigA = Math.max(0, ...allP.map((q) => q.box.w * q.box.h));
  const ppl = allP.filter((q) => q.box.w * q.box.h >= bigA * 0.2 && !q.person.inferred && q.person.score >= 0.45 && insideFrac(q.box, allP[0].box) < 0.8 || q === allP[0]); // comparable, real people form a group
  if (ppl.length >= 2) {
    let u = ppl[0].box; for (const q of ppl) u = union(u, q.box);
    if (u.w * u.h < 0.9) subs.push({ id: 'crowd', type: 'group', label: 'group', box: u, centroid: { x: u.x + u.w / 2, y: u.y + u.h * 0.4 }, weight: Math.max(...ppl.map((q) => q.weight)) * 1.15, texture: 1, density: 1, people: ppl.length, named: true });
  }
  // interaction groups: main person + nearby object (ball, guitar, cup…)
  const ps = ppl.length >= 2 ? null : allP.sort((a, b) => b.weight - a.weight)[0];
  if (ps) {
    const near = subs.filter((s) => (s.type === 'object' || s.type === 'animal') && gapBetween(s.box, ps.box) < 0.05 && s.box.w * s.box.h < ps.box.w * ps.box.h * 0.5).sort((a, b) => b.weight - a.weight)[0];
    if (near) {
      const u = union(ps.box, near.box);
      subs.push({ id: 'x', type: 'group', label: `${ps.label} with ${near.label}`, box: u, centroid: { x: u.x + u.w / 2, y: u.y + u.h / 2 }, weight: ps.weight * 1.05, texture: 1, density: 1, interaction: true, named: true, members: [ps, near] });
    }
  }
  subs.sort((a, b) => b.weight - a.weight);
  const max = subs[0]?.weight || 1;
  for (const s of subs) s.weight /= max;
  return subs.slice(0, 10);
}

const sizePrior = (a) => (a < 0.004 ? 0.5 : a < 0.01 ? 0.8 : a > 0.5 ? 0.5 : a > 0.3 ? 0.8 : 1);
function union(a, b) { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; }
function gapBetween(a, b) { const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w)); const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h)); return Math.hypot(dx, dy); }
function meanIn(arr, w, h, b) { let s = 0, c = 0; for (let y = Math.floor(b.y * h); y < Math.min(h, Math.ceil((b.y + b.h) * h)); y++) for (let x = Math.floor(b.x * w); x < Math.min(w, Math.ceil((b.x + b.w) * w)); x++) { s += arr[y * w + x]; c++; } return c ? s / c : 0; }

// ---------- shot composition ----------
const PTS = {
  'upper-left third': [1 / 3, 1 / 3, 1], 'upper-right third': [2 / 3, 1 / 3, 1], 'lower-left third': [1 / 3, 2 / 3, 1], 'lower-right third': [2 / 3, 2 / 3, 1],
  'upper third': [0.5, 1 / 3, 0.93], 'lower third': [0.5, 2 / 3, 0.88], 'left third': [1 / 3, 0.5, 0.9], 'right third': [2 / 3, 0.5, 0.9],
  'golden point (upper-left)': [0.382, 0.382, 0.97], 'golden point (upper-right)': [0.618, 0.382, 0.97], 'golden point (lower-left)': [0.382, 0.618, 0.95], 'golden point (lower-right)': [0.618, 0.618, 0.95],
  'center': [0.5, 0.5, 0.78],
};

function cropFor(anchor, px, py, cw, A) {
  if (A.minW && cw < A.minW) cw = A.minW;
  const ch = cw * A.aspect / A.ar; // normalized height
  if (cw > 1.0001 || ch > 1.0001) return null;
  let x = anchor.x - px * cw, y = anchor.y - py * ch;
  x = clamp(x, 0, 1 - cw); y = clamp(y, 0, 1 - ch);
  return { x, y, w: cw, h: ch };
}

const JOINTS = [13, 14, 15, 16, 25, 26, 27, 28, 23, 24]; // elbows, wrists, knees, ankles, hips

function scoreCrop(c, S, A, K) {
  const { w, h, IS, IE, IH } = A.ctx;
  const comp = {};
  const px = (v) => v * w, py = (v) => v * h;
  const area = c.w * c.h;
  // subject inclusion & size
  const sb = K.box;
  comp.inc = insideFrac(sb, c);
  const sArea = sb.w * sb.h * comp.inc;
  const ratio = sArea / area;
  comp.size = Math.exp(-((Math.log((ratio + 1e-5) / K.ideal)) ** 2) / (2 * (K.sizeSigma || 0.5) ** 2));
  // placement
  if (K.anchor) {
    const ax = (K.anchor.x - c.x) / c.w, ay = (K.anchor.y - c.y) / c.h;
    const d = Math.hypot(ax - K.px, ay - K.py);
    comp.place = Math.exp(-((d / 0.05) ** 2)) * (K.pq ?? 1);
    comp.anchorIn = { x: ax, y: ay };
    if (K.facing && Math.abs(K.facing) > 0.15) comp.lead = (K.facing > 0 ? ax < 0.46 : ax > 0.54) ? 1 : Math.abs(ax - 0.5) < 0.05 ? 0.6 : 0.15;
  }
  // border cleanliness: saliency & edges in a 6% band vs inside
  const bw = c.w * 0.06, bh = c.h * 0.06;
  const inner = { x: c.x + bw, y: c.y + bh, w: c.w - 2 * bw, h: c.h - 2 * bh };
  const sAll = rsum(IS, w, h, px(c.x), py(c.y), px(c.x + c.w), py(c.y + c.h));
  const sIn = rsum(IS, w, h, px(inner.x), py(inner.y), px(inner.x + inner.w), py(inner.y + inner.h));
  const eAll = rsum(IE, w, h, px(c.x), py(c.y), px(c.x + c.w), py(c.y + c.h));
  const eIn = rsum(IE, w, h, px(inner.x), py(inner.y), px(inner.x + inner.w), py(inner.y + inner.h));
  const bandA = (area - inner.w * inner.h) * w * h, inA = inner.w * inner.h * w * h;
  const sBand = (sAll - sIn) / Math.max(1, bandA), sInD = sIn / Math.max(1, inA);
  const eBand = (eAll - eIn) / Math.max(1, bandA);
  comp.border = clamp(1.25 - sBand / (sInD + 0.02) * 0.9, 0, 1) * clamp(1.2 - eBand / (A.ctx.edgeMean * 2 + 0.01), 0.3, 1);
  // cut penalties for other subjects
  let cut = 0;
  for (const o of A.subjects) {
    if (o === K.subject) continue;
    const f = insideFrac(o.box, c);
    if (f > 0.1 && f < 0.9 && !(K.subject && K.subject.members && K.subject.members.includes(o))) cut += (o.type === 'person' ? 0.5 : o.type === 'object' ? 0.25 : 0.12) * Math.min(1, o.weight);
  }
  for (const p of A.persons) {
    if (p.face) { const f = insideFrac(p.face.box, c); if (f > 0.05 && f < 0.95) cut += 0.9; }
    if (p.pose) for (const j of JOINTS) {
      const k = p.pose[j]; if (!k || (k.visibility ?? 1) < 0.5) continue;
      const nearX = Math.min(Math.abs(k.x - c.x), Math.abs(k.x - c.x - c.w)) < 0.02 && k.y > c.y && k.y < c.y + c.h;
      const nearY = Math.min(Math.abs(k.y - c.y), Math.abs(k.y - c.y - c.h)) < 0.02 && k.x > c.x && k.x < c.x + c.w;
      if (nearX || nearY) cut += 0.35;
    }
  }
  comp.cuts = clamp(1 - cut, 0, 1);
  // simplicity: edge density in crop outside subject relative to global
  const eSub = rsum(IE, w, h, px(Math.max(c.x, sb.x)), py(Math.max(c.y, sb.y)), px(Math.min(c.x + c.w, sb.x + sb.w)), py(Math.min(c.y + c.h, sb.y + sb.h)));
  const bgArea = Math.max(1, (area - sArea) * w * h);
  const bgDen = (eAll - eSub) / bgArea;
  comp.simple = clamp(1.35 - (bgDen / (A.ctx.edgeMean + 1e-3)) * 0.55, 0, 1);
  // horizon placement
  if (A.horizon && A.horizon.conf > 0.35) {
    const yh = (A.horizon.y - c.y) / c.h;
    if (yh > 0 && yh < 1) comp.horizon = K.centerHorizon ? Math.exp(-(((yh - 0.5) / 0.08) ** 2)) : Math.max(Math.exp(-(((yh - 1 / 3) / 0.07) ** 2)), Math.exp(-(((yh - 2 / 3) / 0.07) ** 2))) * (yh < 0.08 || yh > 0.92 ? 0.3 : 1);
  }
  // exposure: blown highlights in crop
  const hi = rsum(IH, w, h, px(c.x), py(c.y), px(c.x + c.w), py(c.y + c.h)) / Math.max(1, area * w * h);
  comp.expo = clamp(1 - Math.max(0, hi - 0.02) * 6, 0, 1);
  // head room for people
  if (K.headTop != null) {
    const hr = (K.headTop - c.y) / c.h;
    comp.head = hr < 0 ? 0 : Math.exp(-(((hr - (K.headIdeal ?? 0.07)) / 0.05) ** 2));
  }
  // kind-specific extras
  if (K.extra) Object.assign(comp, K.extra(c));
  // weighted total
  let tot = 0, wsum = 0;
  for (const [k, wt] of Object.entries(K.weights)) { if (comp[k] == null) continue; tot += comp[k] * wt; wsum += wt; }
  let score = wsum ? tot / wsum : 0;
  if (K.requireInc && comp.inc < 0.97) score *= comp.inc ** 6;
  score *= 0.45 + 0.55 * comp.cuts;
  return { score, comp };
}

const W_HERO = { inc: 3, size: 2, place: 2.2, border: 1.4, cuts: 1.6, simple: 1, horizon: 0.8, expo: 0.5, lead: 1.2, head: 1 };

function searchShot(A, K, anchor, placements, widths) {
  let best = null;
  for (const pn of placements) {
    const [px, py, pq] = PTS[pn];
    for (const cw of widths) {
      const c = cropFor(anchor, px, py, cw, A); if (!c) continue;
      const r = scoreCrop(c, null, A, { ...K, anchor, px, py, pq });
      if (!best || r.score > best.score) best = { crop: c, score: r.score, comp: r.comp, point: pn };
    }
  }
  return best;
}
function widthsAround(cw0, A) {
  const maxW = Math.min(1, A.ar / A.aspect);
  return [0.6, 0.72, 0.85, 1, 1.18, 1.4, 1.7].map((k) => Math.min(maxW, cw0 * k)).filter((v, i, a) => v > 0.12 && a.indexOf(v) === i);
}
const ALLP = Object.keys(PTS);
const THIRDS = ALLP.filter((p) => p !== 'center');

function findDetail(A, sub, ar) {
  const { w, h, IE, IS } = A.ctx;
  const b = sub.box;
  let best = null;
  for (const f of [0.38, 0.5, 0.62]) {
    let dw = b.w * f, dh = dw * A.aspect / ar;
    if (dh > b.h * 0.9) { dh = b.h * f; dw = dh * ar / A.aspect; }
    for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) {
      const x = b.x + (b.w - dw) * i / 6, y = b.y + (b.h - dh) * j / 6;
      const a = dw * dh * w * h;
      const e = rsum(IE, w, h, x * w, y * h, (x + dw) * w, (y + dh) * h) / a;
      const s = rsum(IS, w, h, x * w, y * h, (x + dw) * w, (y + dh) * h) / a;
      const v = e * 0.6 + s * 0.4;
      if (!best || v > best.v) best = { v, box: { x, y, w: dw, h: dh }, e };
    }
  }
  return best;
}

export function compose(A, opts = {}) {
  const ar = opts.ar || 3 / 4; // crop aspect w/h
  A.ar = ar;
  A.minW = Math.min(opts.minCropW || 0, Math.min(1, ar / A.aspect));
  const shots = [];
  const subs = A.subjects;
  const top = subs.slice(0, 4);
  const maxW = Math.min(1, ar / A.aspect);

  // 1. Hero shots for top subjects (non-person)
  for (const s of subs.filter((s) => s.type !== 'person' && s.weight > 0.3).slice(0, 4)) {
    const a = s.box.w * s.box.h;
    const ideal = a > 0.15 ? 0.45 : a > 0.05 ? 0.25 : 0.14;
    const anchor = s.centroid && s.type === 'salient' ? s.centroid : { x: s.box.x + s.box.w / 2, y: s.box.y + s.box.h / 2 };
    const cw0 = Math.sqrt(a / ideal * (ar / A.aspect));
    s.selfSym = boxSymmetry(A, s.box);
    const centred = s.mass || s.selfSym > 0.72 || (A.sym.raw > 0.72 && Math.abs(anchor.x - A.sym.x) < 0.05);
    const pl = centred ? ALLP : THIRDS;
    const pb = { x: s.box.x - s.box.w * 0.04, y: s.box.y - s.box.h * 0.04, w: s.box.w * 1.08, h: s.box.h * 1.08 };
    const r = searchShot(A, { box: pb, subject: s, ideal, weights: W_HERO, requireInc: true }, centred ? { x: s.box.x + s.box.w / 2, y: anchor.y } : anchor, pl, widthsAround(cw0, A));
    if (r && centred && r.point === 'center') r.score *= 1.04;
    if (r) shots.push({ ...r, kind: s.colorPop ? 'color' : s.interaction ? 'action' : s.id === 'crowd' ? 'crowd' : 'hero', subject: s, label: s.label });
  }
  // 2. Detail shots on textured subjects
  for (const s of subs.filter((s) => s.texture > 1.3 && s.box.w * s.box.h > 0.05 && s.weight > 0.6 && ['object', 'salient', 'animal'].includes(s.type)).slice(0, 1)) {
    const d = findDetail(A, s, ar); if (!d) continue;
    const anchor = { x: d.box.x + d.box.w / 2, y: d.box.y + d.box.h / 2 };
    const minDet = A.sceneType === 'still' || A.sceneType === 'food' ? 0 : 0.25; // a detail must still be a real photo, not a postage stamp
    const r = searchShot(A, { box: d.box, subject: s, ideal: 0.55, sizeSigma: 0.45, weights: { inc: 2, size: 2, place: 1, border: 0.6, expo: 0.6, simple: 0.3 } }, anchor, ['center', 'upper third', 'golden point (upper-left)', 'golden point (upper-right)'], [d.box.w / 0.8, d.box.w / 0.7, d.box.w / 0.62].map((v) => Math.min(maxW, Math.max(minDet, v))));
    if (r) shots.push({ ...r, kind: 'detail', subject: s, label: s.label });
  }
  // 3. People shots
  for (const p of A.persons.filter((p) => p.portraitable && subs.some((q) => q.person === p && q.weight > 0.35)).slice(0, 2)) {
    const s = subs.find((q) => q.person === p);
    const facing = p.facing || 0;
    const eye = p.eyes, headTop = p.headTop;
    const side = Math.abs(facing) > 0.15 ? (facing > 0 ? ['upper-left third', 'golden point (upper-left)'] : ['upper-right third', 'golden point (upper-right)']) : ['upper third', 'upper-left third', 'upper-right third'];
    const faceH = p.face ? p.face.box.h : p.box.h / 7;
    const pk = (i) => (p.pose && p.pose[i] && (p.pose[i].visibility ?? 1) > 0.5 ? p.pose[i] : null);
    // in motion (arms up/out, legs spread)? a head-and-shoulders would lose the action
    const kp = (i) => (p.pose && p.pose[i] && (p.pose[i].visibility ?? 1) > 0.5 ? p.pose[i] : null);
    const dyn = p.pose && ((kp(15) && kp(11) && kp(15).y < kp(11).y) || (kp(16) && kp(12) && kp(16).y < kp(12).y) || (kp(27) && kp(28) && kp(23) && kp(24) && Math.abs(kp(27).x - kp(28).x) > Math.abs(kp(23).x - kp(24).x) * 3));
    // headshot — only with a real detected face (never the back of a head)
    if (p.face && !p.face.derived && !dyn) {
      const ch = Math.max(faceH * 3.4, (eye.y - headTop) * 4), cw = ch * ar / A.aspect;
      const fb = p.face.box, box = { x: fb.x - fb.w * 0.3, y: headTop, w: fb.w * 1.6, h: fb.y + fb.h * 1.5 - headTop };
      const r = searchShot(A, { box, subject: s, ideal: 0.22, sizeSigma: 0.7, facing, headTop, headIdeal: 0.06, weights: { inc: 3, place: 2, head: 2, lead: 1.4, border: 0.8, cuts: 1.2, simple: 0.8, size: 0.8 }, requireInc: true }, eye, side, [cw * 0.9, cw, cw * 1.15].map((v) => Math.min(maxW, v)));
      if (r) shots.push({ ...r, kind: 'headshot', subject: s, label: 'portrait' });
    }
    // half body (to just below the hips)
    const hip = pk(23) && pk(24) ? (pk(23).y + pk(24).y) / 2 : eye.y + faceH * 3.6;
    if (hip < 1.05 && !dyn) {
      const ch = Math.max(0.2, (Math.min(1, hip + faceH * 0.6) - eye.y) * 1.5, (eye.y - headTop + 0.03) * 3.3), cw = ch * ar / A.aspect;
      const box = { x: p.box.x, y: headTop, w: p.box.w, h: Math.min(1, hip) - headTop };
      const r = searchShot(A, { box, subject: s, ideal: 0.3, sizeSigma: 0.8, facing, headTop, headIdeal: 0.08, weights: { inc: 1.5, place: 2, head: 2, lead: 1.2, border: 1, cuts: 2, simple: 1 } }, eye, side, [cw * 0.92, cw, cw * 1.1].map((v) => Math.min(maxW, v)));
      if (r) shots.push({ ...r, kind: 'half', subject: s, label: 'half body' });
    }
    // full body
    const ankle = pk(27) && pk(28) ? Math.max(pk(27).y, pk(28).y) : p.box.y + p.box.h;
    if (ankle < 0.99 && headTop > 0.01) {
      const bodyH = ankle - headTop, ch = Math.min(1, bodyH / 0.8), cw = ch * ar / A.aspect;
      const box = { x: p.box.x, y: headTop, w: p.box.w, h: bodyH + 0.01 };
      const anchor = { x: p.box.x + p.box.w / 2, y: headTop + bodyH / 2 };
      const r = searchShot(A, { box, subject: s, ideal: 0.3, sizeSigma: 1, facing, headTop, headIdeal: 0.08, weights: { inc: 3, place: 1.5, head: 1.5, lead: 1, border: 1, cuts: 1.5, simple: 1, horizon: 0.6 }, requireInc: true }, anchor, ['left third', 'right third', 'center'], [cw, cw * 1.1, cw * 1.25].map((v) => Math.min(maxW, v)));
      if (r) shots.push({ ...r, kind: 'full', subject: s, label: 'full body' });
      // environmental
      const r2 = searchShot(A, { box, subject: s, ideal: 0.08, sizeSigma: 0.8, facing, weights: { inc: 3, place: 2, lead: 1.2, border: 1, cuts: 1.2, simple: 0.6, horizon: 1 }, requireInc: true }, anchor, ['left third', 'right third', 'golden point (lower-left)', 'golden point (lower-right)'], [maxW, maxW * 0.9, maxW * 0.8]);
      if (r2) shots.push({ ...r2, kind: 'environment', subject: s, label: 'environmental portrait' });
    }
  }
  // 4. Symmetry
  if (A.sym.score > 0.74 && A.sym.raw > 0.72) {
    const axis = A.sym.x, half = A.sym.halfWidth;
    let best = null;
    for (const f of [1, 0.88, 0.75, 0.62]) {
      const cw = Math.min(maxW, 2 * half * f), ch = cw * A.aspect / ar; if (ch > 1) continue;
      for (let j = 0; j <= 4; j++) {
        const c = { x: clamp(axis - cw / 2, 0, 1 - cw), y: (1 - ch) * j / 4, w: cw, h: ch };
        const axisIn = (axis - c.x) / c.w;
        const box = { x: c.x + c.w * 0.25, y: c.y + c.h * 0.25, w: c.w * 0.5, h: c.h * 0.5 };
        const r = scoreCrop(c, null, A, { box, ideal: 0.25, sizeSigma: 2, centerHorizon: true, weights: { border: 1, simple: 0.6, horizon: 0.8, expo: 0.5, axis: 3, cover: 1 }, extra: () => ({ axis: Math.exp(-(((axisIn - 0.5) / 0.03) ** 2)), cover: cw / (2 * half) }) });
        if (!best || r.score > best.score) best = { crop: c, score: r.score * (0.7 + 0.4 * A.sym.score), comp: r.comp, point: 'center' };
      }
    }
    if (best) shots.push({ ...best, kind: 'symmetry', label: 'symmetry' });
  }
  // 5. Leading lines / vanishing point
  const linesScene = (['interior', 'architecture', 'street'].includes(A.sceneType) && (A.sceneScores[A.sceneType] || 0) >= 0.4) || (A.sceneType === 'landscape' && A.vp && A.vp.far >= 3 && A.vp.anchored >= 3);
  if (A.vp && A.vp.valid && linesScene && A.vp.x > 0.05 && A.vp.x < 0.95 && A.vp.y > 0.05 && A.vp.y < 0.95) {
    const vp = A.vp, segLen = (c) => {
      let tot = 0, inside = 0;
      for (const l of vp.support) { tot += l.len; inside += clipLen(l, c, A.w, A.h); }
      return tot ? inside / tot : 0;
    };
    const r = searchShot(A, { box: { x: vp.x - 0.02, y: vp.y - 0.02, w: 0.04, h: 0.04 }, ideal: 0.004, sizeSigma: 5, weights: { place: 2, lines: 2.5, border: 0.8, horizon: 0.4, expo: 0.4 }, extra: (c) => ({ lines: segLen(c) }) }, vp, ['center', 'upper third', 'upper-left third', 'upper-right third', 'golden point (upper-left)', 'golden point (upper-right)'], [maxW, maxW * 0.85, maxW * 0.7, maxW * 0.58]);
    if (r && r.comp.lines >= 0.55) shots.push({ ...r, score: r.score * (0.75 + Math.min(0.35, vp.strength)), kind: 'lines', label: 'leading lines' });
  }
  // 6. Wide / establishing
  {
    const s = top[0];
    const anchor = s ? s.centroid : { x: 0.5, y: 0.5 };
    let best = null;
    for (const f of [1, 0.92, 0.84]) {
      const cw = maxW * f;
      for (const pn of ['left third', 'right third', 'upper-left third', 'upper-right third', 'lower-left third', 'lower-right third', 'center']) {
        const [px, py, pq] = PTS[pn];
        const c = cropFor(anchor, px, py, cw, A); if (!c) continue;
        const r = scoreCrop(c, null, A, { box: s ? s.box : { x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, subject: s, anchor, px, py, pq, ideal: 0.08, sizeSigma: 2, weights: { inc: 2, place: 1.2, border: 1.2, cuts: 1, horizon: 1.4, expo: 0.6, simple: 0.4 } });
        if (!best || r.score > best.score) best = { crop: c, score: r.score, comp: r.comp, point: pn };
      }
    }
    if (best) shots.push({ ...best, score: best.score * 0.85, kind: 'wide', subject: s, label: 'whole scene' });
  }
  // 7. Minimal / negative space
  {
    const s = subs.find((q) => q.weight > 0.4 && q.box.w * q.box.h < 0.05 && q.label !== 'light');
    if (s) {
      const anchor = s.centroid;
      const r = searchShot(A, { box: s.box, subject: s, ideal: 0.035, sizeSigma: 0.6, facing: s.person?.facing, weights: { inc: 3, size: 1.5, place: 2, simple: 3.2, border: 1.5, cuts: 1, expo: 0.4, lead: 1 }, requireInc: true }, anchor, THIRDS, [maxW, maxW * 0.85, maxW * 0.7, maxW * 0.55]);
      if (r && r.comp.simple > 0.78 && (r.comp.place ?? 0) > 0.5 && r.comp.size > 0.4) shots.push({ ...r, kind: 'minimal', subject: s, label: s.label });
    }
  }
  // scene priors
  const prior = { hero: 1, detail: 0.85, color: 1, headshot: 1.05, half: 1.02, full: 1, environment: 0.95, symmetry: 1.02, lines: 1, wide: 0.9, minimal: 0.9 };
  if (A.sceneType === 'interior' || A.sceneType === 'architecture') { prior.symmetry = 1.12; prior.lines = 1.1; prior.wide = 1.05; prior.detail = 0.7; }
  if (A.sceneType === 'landscape') { prior.wide = 1.12; prior.minimal = 1.05; }
  if (A.sceneType === 'portrait') { prior.headshot = 1.15; prior.half = 1.12; prior.lines = 0.7; prior.symmetry = 0.8; prior.detail = 0.75; }
  if (A.sceneType === 'architecture') { prior.hero = 0.9; prior.wide = 1.12; }
  if (A.sceneType === 'food' || A.sceneType === 'animal') { prior.hero = 1.15; prior.action = 1.15; prior.detail = 0.6; prior.lines = 0.5; prior.symmetry = 0.7; prior.minimal = 0.85; }
  if (A.sceneType === 'food' || A.sceneType === 'still') { prior.hero = 1.1; prior.detail = 1.08; }
  prior.action = 1.12; prior.crowd = 1.15;
  if (A.vp && A.vp.valid && Math.abs(A.vp.x - 0.5) < 0.12 && ['interior', 'architecture', 'street'].includes(A.sceneType)) prior.lines = 1.22; // a centred one-point perspective is the shot
  if (A.sceneType === 'food') prior.detail = 0.5;
  const storyScene = ['landscape', 'street', 'animal', 'portrait'].includes(A.sceneType);
  for (const s of shots) {
    s.final = s.score * (prior[s.kind] || 1) * (s.subject ? 0.45 + 0.55 * Math.min(1, s.subject.weight) : 0.85);
    // a recognisable subject (boat, kite, dog…) beats an anonymous texture in story scenes
    if (s.subject && storyScene) s.final *= s.subject.named || s.subject.type === 'person' || s.subject.type === 'animal' ? 1.12 : 0.9;
  }
  shots.sort((a, b) => b.final - a.final);
  for (let i = shots.length - 1; i >= 0; i--) if (shots[i].final < 0.3 && i > 0) shots.splice(i, 1);
  // diversity
  const out = [];
  for (const s of shots) {
    if (out.some((o) => iou(o.crop, s.crop) > 0.72 || (o.kind === s.kind && o.subject && o.subject === s.subject))) continue;
    out.push(s); if (out.length >= (opts.max || 6)) break;
  }
  out.forEach((s, i) => { s.id = i; s.title = shotTitle(s, A); s.tip = shotTip(s, A); s.zoom = 1 / s.crop.w; });
  return out;
}
function clipLen(l, c, w, h) {
  // approximate: sample points along the segment
  let inside = 0; const N = 20;
  for (let i = 0; i <= N; i++) { const x = (l.x1 + (l.x2 - l.x1) * i / N) / w, y = (l.y1 + (l.y2 - l.y1) * i / N) / h; if (x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h) inside++; }
  return l.len * inside / (N + 1);
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function shotTitle(s, A) {
  const named = s.subject ? s.subject.named || s.subject.type === 'person' || s.subject.interaction : false;
  const L = named ? cap(s.label || 'subject') : describe(s.subject, A);
  if (s.kind === 'detail' && !named) return A && ['interior', 'architecture'].includes(A.sceneType) && s.subject && s.subject.texture > 2.2 ? 'Ornate detail' : 'Close-up detail';
  return { crowd: s.subject?.people === 2 ? 'The pair' : `Group of ${s.subject?.people || ''}`.trim(), action: L, hero: L, detail: `${L} · detail`, color: `${L} · color pop`, headshot: 'Portrait · head & shoulders', half: 'Portrait · half body', full: 'Portrait · full body', environment: 'Environmental portrait', symmetry: 'Perfect symmetry', lines: 'Leading lines', wide: 'The whole scene', minimal: `${L} · negative space` }[s.kind] || L;
}
// honest, descriptive name for things the AI can't name with confidence
function describe(sub, A) {
  if (!sub) return 'Focal point';
  const c = sub.centroid || { x: 0.5, y: 0.5 };
  const where = (c.y < 0.33 ? 'top' : c.y > 0.67 ? 'bottom' : '') + (c.x < 0.33 ? (c.y < 0.33 || c.y > 0.67 ? ' left' : 'left') : c.x > 0.67 ? (c.y < 0.33 || c.y > 0.67 ? ' right' : 'right') : '');
  const ornate = A && ['interior', 'architecture'].includes(A.sceneType);
  const kind = sub.label === 'light' ? 'Glowing light' : sub.colorPop ? 'Color accent' : sub.type === 'group' ? cap(sub.label) : sub.texture > 2.2 && ornate ? 'Ornate piece' : sub.texture > 1.8 ? 'Textured detail' : sub.texture < 0.6 ? 'Clean shape' : 'Focal point';
  return where.trim() ? `${kind} · ${where.trim()}` : kind;
}
function shotTip(s, A) {
  const named = s.subject && (s.subject.named || s.subject.type === 'person' || s.subject.interaction);
  const l = named ? s.label || 'subject' : s.subject && s.subject.label === 'light' ? 'light' : 'subject', pt = s.point || 'center';
  const hz = s.comp.horizon != null && A.horizon ? (s.comp.anchorIn ? '' : '') + ` Horizon sits on a third line.` : '';
  const edge = s.comp.border < 0.55 ? ' Watch the edges — keep them clean.' : '';
  switch (s.kind) {
    case 'crowd': return 'Everyone in, faces on the upper third, a little air at the edges — shoot a burst for open eyes.';
    case 'action': return `Keep both in the frame and leave space where the action is heading.`;
    case 'hero': return `Put the ${l} on the ${pt}; give it room to breathe.${hz}${edge}`;
    case 'color': return `Let the ${l} be the only strong color — put it on the ${pt}.`;
    case 'detail': return `Fill the frame with the ${l}'s texture and fine work.`;
    case 'headshot': return `Eyes on the top third, leave space in front of the face.`;
    case 'half': return `Cut below the hips — never at a joint. Eyes on the top third.`;
    case 'full': return `Head to toe with a little space above and below the feet.`;
    case 'environment': return `Small figure, big place — the setting tells the story.`;
    case 'symmetry': return `Center the axis exactly — symmetry rewards precision.`;
    case 'lines': return `Let the lines lead the eye into the vanishing point (${pt}).`;
    case 'wide': return `Show the space; ${l} on the ${pt}, verticals straight.${hz}`;
    case 'minimal': return `Small ${l}, lots of calm space — minimal and clean.`;
  }
  return '';
}

// ---------- pro coaching tips for the whole scene ----------
export function sceneAdvice(A, sensors = {}) {
  const t = [];
  const e = A.exposure;
  const pitch = sensors.pitch, roll = sensors.roll;
  if (A.tilt && Math.abs(A.tilt.deg) > 1 && A.tilt.conf > 0.35 && (roll == null)) t.push({ k: 'level', text: `Tilted ${Math.abs(A.tilt.deg).toFixed(1)}° — level the ${A.tilt.from === 'horizon' ? 'horizon' : 'verticals'}.` });
  if ((A.sceneType === 'interior' || A.sceneType === 'architecture') && pitch != null && Math.abs(pitch) > 6) t.push({ k: 'keystone', text: `Phone is tipped ${pitch > 0 ? 'up' : 'down'} ${Math.abs(pitch).toFixed(0)}° — hold it vertical (step back instead) so walls stay straight.` });
  if (e.clipHi > 0.06) t.push({ k: 'expo', text: 'Highlights are blown — turn so the bright window/sky leaves the frame, or put it behind your subject.' });
  else if (e.mean < 28) t.push({ k: 'expo', text: 'Low light — brace the phone or use the 3s timer to avoid blur.' });
  if (e.clipLo > 0.12 && e.clipHi > 0.02) t.push({ k: 'dr', text: 'High contrast scene — expose for the subject, recover shadows in Edit.' });
  if (e.contrast < 12 && e.mean > 30) t.push({ k: 'flat', text: 'Flat, soft light — great for portraits; add contrast in Edit for punch.' });
  const subj = A.subjects[0];
  if (subj && subj.type === 'person' && subj.person.face) {
    const fb = subj.person.face.box, above = { x: fb.x, y: Math.max(0, fb.y - fb.h * 1.2), w: fb.w, h: fb.h * 1.1 };
    const { w, h, IE } = A.ctx;
    const den = rsum(IE, w, h, above.x * w, above.y * h, (above.x + above.w) * w, (above.y + above.h) * h) / Math.max(1, above.w * above.h * w * h);
    if (den > A.ctx.edgeMean * 2.2) t.push({ k: 'merge', text: 'Something busy sits right behind the head — step sideways.' });
    const lum = meanIn(A.ctx.F.L, w, h, fb);
    if (lum < A.exposure.mean - 18) t.push({ k: 'backlit', text: 'Face is backlit — turn so the light falls on the face, or raise exposure.' });
  }
  const angle = {
    interior: 'Interiors: shoot from chest height, keep the phone vertical, use 0.5× for the whole room.',
    architecture: 'Architecture: step back rather than tilting up; find the symmetry line.',
    food: 'Food: flat dishes overhead, burgers & drinks at 45°; side light from a window.',
    portrait: 'People: shoot at eye level; slightly lower makes them look taller.',
    landscape: 'Landscape: put something in the foreground for depth; horizon on a third.',
    street: 'Street: wait for a person to walk into your frame — patience wins.',
    animal: 'Animals: get down to their eye level and focus on the eyes.',
    night: 'Night: rest the phone on something, use the timer, and let lights glow.',
    still: 'Still life: simplify — remove one thing from the frame.',
  }[A.sceneType];
  if (angle) t.push({ k: 'angle', text: angle });
  return t;
}

// ---------- fast live metrics (every frame) ----------
export function liveMetrics(img) {
  const { width: w, height: h, data } = img, n = w * h;
  const hist = new Uint32Array(64); let s = 0, hi = 0, lo = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) { const y = (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) | 0; hist[y >> 2]++; s += y; if (y >= 250) hi++; if (y <= 5) lo++; }
  return { hist, mean: s / n, clipHi: hi / n, clipLo: lo / n };
}

// refine subject names with the classifier on each region
export function labelSubjects(A, classify) {
  for (const s of A.subjects.slice(0, 6)) {
    if (s.type === 'person' || s.type === 'group') continue;
    if (s.type === 'object' && s.score >= 0.5) continue; // detector is confident — keep its name
    const r = classify(s.box); if (!r) continue;
    if (s.type === 'animal') {
      const fam = (r.all || [r]).map((c) => ({ f: animalFamily(c.label), c })).find((x) => x.f && x.c.score > 0.2);
      if (fam && fam.f !== s.label && (fam.c.score > 0.35 || fam.c.score > (s.score || 0) * 0.5)) { s.label = fam.f; s.named = true; }
      continue;
    }
    const coco = A.subjects.find((o) => (o.type === 'object' || o.type === 'animal') && o !== s && o.score >= 0.4 && iou(o.box, s.box) > 0.3);
    for (const c of r.all || [r]) {
      const t = trustedLabel(c.label, c.score, s);
      if (!t) continue;
      if (coco && ANIMALS.includes(coco.rawLabel) && t !== niceLabel(coco.rawLabel)) { s.label = niceLabel(coco.rawLabel); s.named = true; break; } // e.g. detector "dog" beats classifier "cat"
      s.label = t; s.cls = c; s.named = true; break;
    }
  }
  for (const s of A.subjects) if (s.interaction) s.label = `${s.members[0].label} with ${s.members[1].label}`;
  // an unnamed region that is really a named thing (whole pizza made of detected slices…) takes its name
  for (const s of A.subjects) {
    if (s.named || s.type === 'person') continue;
    const o = A.subjects.filter((q) => q !== s && (q.named || ((q.type === 'object' || q.type === 'group' || q.type === 'animal') && (q.score ?? 0.6) >= 0.45)) && q.type !== 'person' && (iou(q.box, s.box) > 0.5 || insideFrac(s.box, q.box) > 0.7)).sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0];
    if (o) { s.label = o.type === 'group' && o.rawLabel ? niceLabel(o.rawLabel) : o.label; s.named = true; }
  }
}

function boxSymmetry(A, b) {
  const { w, h, g } = A.ctx, M = g.mag;
  const x0 = Math.max(1, Math.floor(b.x * w)), x1 = Math.min(w - 2, Math.ceil((b.x + b.w) * w)), y0 = Math.max(1, Math.floor(b.y * h)), y1 = Math.min(h - 2, Math.ceil((b.y + b.h) * h));
  const ax = (x0 + x1) / 2, D = Math.floor((x1 - x0) / 2);
  if (D < 4 || y1 - y0 < 4) return 0;
  const L = A.ctx.F.L;
  let diff = 0, sum = 0, ld = 0, n = 0;
  for (let y = y0; y <= y1; y++) for (let d = 1; d < D; d++) { const i1 = y * w + Math.floor(ax - d), i2 = y * w + Math.ceil(ax + d); diff += Math.abs(M[i1] - M[i2]); sum += M[i1] + M[i2]; ld += Math.abs(L[i1] - L[i2]); n++; }
  return sum ? Math.max(0, Math.min(1 - diff / sum, 1 - ld / n / 30)) : 0;
}

// ---------- viewpoint coaching: things a photographer would ask you to MOVE for ----------
export function suggestMoves(A, sensors = {}, shots = []) {
  const m = [], top = A.subjects[0], { w, h, IE, IH } = A.ctx;
  const name = top && (top.named || top.type === 'person') ? top.label : 'subject';
  const dens = (x, y, ww, hh) => rsum(IE, w, h, x * w, y * h, (x + ww) * w, (y + hh) * h) / Math.max(1, ww * hh * w * h);
  const hot = (x, y, ww, hh) => rsum(IH, w, h, x * w, y * h, (x + ww) * w, (y + hh) * h) / Math.max(1, ww * hh * w * h);
  const add = (id, text, pri, icon, check) => m.push({ id, kind: 'move', text, pri, icon, check });
  // subject cut by the frame edge
  if (top && top.weight > 0.6 && top.box.w * top.box.h < 0.6) {
    const b = top.box, sides = [];
    if (b.x < 0.01) sides.push('left'); if (b.x + b.w > 0.99) sides.push('right'); if (b.y < 0.01) sides.push('top'); if (b.y + b.h > 0.99) sides.push('bottom');
    if (sides.length === 1) add('cut', `The ${name} is cut off at the ${sides[0]} — step back or turn ${sides[0] === 'top' ? 'up' : sides[0] === 'bottom' ? 'down' : sides[0]}.`, 0.9, sides[0]);
    else if (sides.length > 1) add('cut', `The ${name} fills the frame and is cut off — step back${sensors.atWidest ? '' : ' (or use 0.5×)'}.`, 0.85, 'back');
  }
  // too small even for the tightest sharp crop → walk closer
  if (top && A.minW) {
    const need = Math.sqrt((top.box.w * top.box.h) / 0.2 * (A.ar / A.aspect));
    if (need < A.minW * 0.8) add('closer', `Walk closer to the ${name} — about ${Math.min(4, A.minW / need).toFixed(1)}× closer for a sharp, full-frame shot.`, 0.8, 'forward');
  }
  // background merges with head
  for (const p of A.persons.slice(0, 1)) if (p.face) {
    const fb = p.face.box;
    const ay = fb.y - fb.h * 1.9, ah = fb.h * 1.1;
    const above = ay > 0 ? dens(fb.x - fb.w * 0.2, ay, fb.w * 1.4, ah) : 0, L = dens(Math.max(0, fb.x - fb.w * 2), fb.y - fb.h, fb.w * 1.5, fb.h * 2), R = dens(fb.x + fb.w * 1.5, fb.y - fb.h, fb.w * 1.5, fb.h * 2);
    if (above > A.ctx.edgeMean * 2.6 && above > 0.12) add('merge', `Something busy sits right behind the head — step ${L < R ? 'right' : 'left'} a little (the background shifts the other way).`, 0.95, L < R ? 'right' : 'left');
    const lum = meanIn(A.ctx.F.L, w, h, fb);
    if (lum < A.exposure.mean - 18 && A.exposure.clipHi > 0.02) add('backlit', 'The face is backlit — walk around so the light falls on the face (light beside you).', 0.85, 'around');
  }
  for (const p of A.persons.slice(0, 1)) if (p.face && !p.face.derived && p.face.box.h > 0.38) add('tooclose', 'You are very close — step back a little for a classic head-and-shoulders portrait (and less nose distortion).', 0.75, 'back');
  // low subjects: get down to their level
  if (top && top.type === 'animal' && top.box.y + top.box.h / 2 > 0.5 && sensors.pitch != null && sensors.pitch < -12) add('low', `Get down to the ${name}'s eye level — crouch until the camera is at its height.`, 0.85, 'down');
  // food: angle advice using the phone's tilt
  if (A.sceneType === 'food') {
    const flat = A.subjects.some((s) => /plate|pizza|bowl|cake|dining table|table/.test(s.rawLabel || s.label || ''));
    if (flat && sensors.pitch != null && sensors.pitch > -60) add('overhead', 'Flat dish — shoot straight down from above (hold the phone level over it).', 0.85, 'up', 'overhead');
    else add('angle45', 'For drinks, burgers and tall food, shoot at a 45° angle or table level.', 0.5, 'down');
  }
  // converging verticals
  if ((A.sceneType === 'interior' || A.sceneType === 'architecture') && sensors.pitch != null && Math.abs(sensors.pitch) > 6) add('keystone', `Phone is tipped ${sensors.pitch > 0 ? 'up' : 'down'} ${Math.abs(sensors.pitch).toFixed(0)}° — hold it vertical and step back instead, so walls stay straight.`, 0.9, 'back', 'vertical');
  // nearly symmetric — move to centre the axis
  if ((A.sceneType === 'interior' || A.sceneType === 'architecture') && A.sym.raw > 0.62 && Math.abs(A.sym.x - 0.5) > 0.04) add('symcenter', `This space is almost symmetric — step ${A.sym.x < 0.5 ? 'left' : 'right'} until its center line is in the middle of the frame.`, 0.75, A.sym.x < 0.5 ? 'left' : 'right');
  // one-point perspective
  if (A.vp && A.vp.valid && ['interior', 'architecture', 'street'].includes(A.sceneType) && (A.sceneScores[A.sceneType] || 0) >= 0.4 && A.vp.strength > 1.5 && Math.abs(A.vp.x - 0.5) > 0.12 && A.vp.y > 0.25 && A.vp.y < 0.75)
    add('vp', `The lines meet ${A.vp.x < 0.5 ? 'left' : 'right'} of centre — turn ${A.vp.x < 0.5 ? 'left' : 'right'} until they meet in the middle, then step sideways onto the space's centre line for a clean one-point perspective.`, 0.7, A.vp.x < 0.5 ? 'left' : 'right');
  // horizon splitting the frame
  if (A.horizon && A.horizon.conf > 0.5 && Math.abs(A.horizon.y - 0.5) < 0.06 && !A.indoor) {
    const skyBusy = dens(0, 0, 1, A.horizon.y) > dens(0, A.horizon.y, 1, 1 - A.horizon.y);
    add('horizon', `The horizon cuts the frame in half — tilt ${skyBusy ? 'up to give the sky' : 'down to give the foreground'} two-thirds.`, 0.7, skyBusy ? 'up' : 'down');
  }
  // bright hotspot at an edge
  const bands = { left: [0, 0, 0.08, 1], right: [0.92, 0, 0.08, 1], top: [0, 0, 1, 0.08], bottom: [0, 0.92, 1, 0.08] };
  for (const [side, r] of Object.entries(bands)) if (hot(...r) > 0.12) { add('hotspot', `A bright spot at the ${side} edge pulls the eye away — turn ${side === 'left' ? 'right' : side === 'right' ? 'left' : side === 'top' ? 'down' : 'up'} a little to drop it.`, 0.65, side === 'left' ? 'right' : side === 'right' ? 'left' : side === 'top' ? 'down' : 'up'); break; }
  // clutter on one side
  const dl = dens(0, 0, 0.2, 1), dr = dens(0.8, 0, 0.2, 1), mean = A.ctx.edgeMean;
  if (top && Math.max(dl, dr) > mean * 2 && Math.max(dl, dr) > 2 * Math.min(dl, dr)) {
    const busy = dl > dr ? 'left' : 'right';
    if (!(busy === 'left' && top.box.x < 0.2) && !(busy === 'right' && top.box.x + top.box.w > 0.8)) add('clutter', `The ${busy} side is cluttered — turn slightly ${busy === 'left' ? 'right' : 'left'} to drop it.`, 0.55, busy === 'left' ? 'right' : 'left');
  }
  const crowd = A.subjects.find((q) => q.id === 'crowd');
  if (crowd && crowd.box.w > Math.min(1, A.ar / A.aspect) * 0.97) add('wide', `The group is wider than your${A.ar < 1 ? ' portrait' : ''} frame — turn the phone sideways (or pick 16:9), or step back, so nobody is cut.`, 0.8, 'back');
  // camera height for people
  const P0 = A.persons.find((p) => p.portraitable && p.box.h > 0.3);
  if (P0 && sensors.pitch != null) {
    if (sensors.pitch < -15) add('height', `You're shooting down on them (${Math.abs(sensors.pitch).toFixed(0)}°) — lower the phone to their chest or eye height; it's more flattering.`, 0.8, 'down', 'level');
    else if (sensors.pitch > 15) add('height', `You're shooting up from below (${sensors.pitch.toFixed(0)}°) — raise the phone to eye level unless you want a heroic look.`, 0.6, 'up', 'level');
  }
  // lens instead of feet: a small, distant person or subject
  const smallP = A.persons.find((p) => p.portraitable && p.box.h < 0.22 && p.box.h > 0.06);
  if (smallP && !m.some((x) => x.id === 'closer')) add('lens', 'They are small in the frame — walk closer, or switch to 2×/3× (a longer lens also flatters faces and blurs the background).', 0.7, 'forward');
  // landscapes want a foreground
  if (A.sceneType === 'landscape' && A.horizon && A.horizon.conf > 0.4) {
    const fg = dens(0, 0.67, 1, 0.33), sal = rsum(A.ctx.IS, w, h, 0, 0.67 * h, w, h) / Math.max(1, 0.33 * w * h);
    if (fg < A.ctx.edgeMean * 0.7 && sal < A.ctx.Sst.mean * 0.9) add('foreground', 'The bottom of the frame is empty — find a foreground (rocks, flowers, a path) and get low so it leads into the scene.', 0.65, 'down');
  }
  // busy background behind a still-life / product subject → simplify
  if (top && (top.type === 'object' || top.type === 'salient') && top.box.w * top.box.h < 0.25) {
    const b = top.box, ring = dens(Math.max(0, b.x - b.w * 0.5), Math.max(0, b.y - b.h * 0.5), Math.min(1, b.w * 2), Math.min(1, b.h * 2));
    if (ring > A.ctx.edgeMean * 2.2 && A.sceneType !== 'interior' && A.sceneType !== 'architecture') add('simplify', `The background around the ${name} is busy — get closer or use 2×, and pick an angle with a plain wall or sky behind it.`, 0.6, 'forward');
  }
  // harsh backlight on the whole scene
  if (A.exposure.clipHi > 0.12 && top && meanIn(A.ctx.F.L, w, h, top.box) < A.exposure.mean - 12) add('sun', 'Strong light behind your subject — move so the light comes from the side or behind you.', 0.7, 'around');
  m.sort((a, b) => b.pri - a.pri);
  return m.slice(0, 4);
}

const DOGW = ['terrier', 'retriever', 'spaniel', 'hound', 'shepherd', 'poodle', 'samoyed', 'husky', 'malamute', 'collie', 'corgi', 'pembroke', 'cardigan', 'pug', 'chihuahua', 'pomeranian', 'beagle', 'dachshund', 'dalmatian', 'bulldog', 'mastiff', 'setter', 'pointer', 'schnauzer', 'sheepdog', 'pinscher', 'boxer', 'great dane', 'labrador', 'shih-tzu', 'maltese', 'papillon', 'spitz', 'chow', 'keeshond', 'whippet', 'greyhound', 'vizsla', 'weimaraner', 'rottweiler', 'doberman', 'newfoundland', 'saint bernard', 'leonberg', 'pekinese', 'basenji', 'borzoi', 'kelpie', 'briard', 'komondor', 'bernese', 'appenzeller', 'entlebucher', 'eskimo dog', 'affenpinscher', 'griffon', 'lhasa', 'dingo', 'malinois', 'groenendael', 'kuvasz', 'schipperke', 'toy poodle', 'miniature', 'basset', 'bloodhound', 'redbone', 'coonhound', 'foxhound', 'otterhound', 'saluki', 'deerhound', 'wolfhound', 'bluetick', 'pug-dog'];
const CATW = ['tabby', 'tiger cat', 'persian cat', 'siamese cat', 'egyptian cat'];
function animalFamily(raw) {
  const n = String(raw).toLowerCase();
  if (CATW.some((w) => n.includes(w))) return 'cat';
  if (DOGW.some((w) => n.includes(w))) return 'dog';
  if (n.includes('squirrel')) return 'squirrel';
  if (/butterfly|admiral|ringlet|monarch|lycaenid/.test(n)) return 'butterfly';
  if (/rabbit|hare/.test(n)) return 'rabbit';
  if (/hamster|guinea pig/.test(n)) return 'hamster';
  return null;
}
