// On-device AI core (MediaPipe Tasks, bundled locally — no network, no API).
// Works both inside a Web Worker and on the main thread.
let V = null, fileset = null;
const M = {};
const base = new URL('../', import.meta.url).href;
const mkCanvas = (w, h) => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));

async function make(Cls, model, extra = {}, cpuOnly = false) {
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: base + 'models/' + model, delegate }, runningMode: 'IMAGE', ...extra });
  if (cpuOnly) return await Cls.createFromOptions(fileset, opts('CPU'));
  try { return await Cls.createFromOptions(fileset, opts('GPU')); }
  catch (e) { return await Cls.createFromOptions(fileset, opts('CPU')); }
}
export async function initAI() {
  if (!V) {
    V = await import('../vendor/vision_bundle.mjs');
    fileset = await V.FilesetResolver.forVisionTasks(base + 'vendor');
  }
  if (!M.det) M.det = await make(V.ObjectDetector, 'efficientdet_lite0.tflite', { maxResults: 15, scoreThreshold: 0.3 }, true);
  if (!M.cls) M.cls = await make(V.ImageClassifier, 'efficientnet_lite0.tflite', { maxResults: 5 }, true);
  if (!M.face) {
    try { M.face = await make(V.FaceDetector, 'blaze_face_full_range.tflite', { minDetectionConfidence: 0.55 }, true); M.faceFull = true; }
    catch (e) { M.face = await make(V.FaceDetector, 'blaze_face_short_range.tflite', { minDetectionConfidence: 0.6 }, true); }
  }
  return true;
}
export async function ensurePose() {
  if (!M.pose) { await initAI(); M.pose = await make(V.PoseLandmarker, 'pose_landmarker_lite.task', { numPoses: 6, minPoseDetectionConfidence: 0.4, minPosePresenceConfidence: 0.4 }); }
  return M.pose;
}
export async function ensureSeg() {
  if (!M.seg) { await initAI(); M.seg = await make(V.ImageSegmenter, 'selfie_segmenter.tflite', { outputConfidenceMasks: true, outputCategoryMask: false }); }
  return M.seg;
}
export const aiReady = () => !!(M.det && M.cls && M.face);
export const faceModel = () => (M.faceFull ? 'full' : 'short');

const box = (bb, W, H) => ({ x: bb.originX / W, y: bb.originY / H, w: bb.width / W, h: bb.height / H });
// img: ImageData / canvas. Returns normalized results.
export async function perceive(img, { withPose = true } = {}) {
  const W = img.width, H = img.height;
  const out = { objects: [], faces: [], poses: [], scene: [] };
  out.objects = M.det.detect(img).detections.map((x) => ({ label: x.categories[0].categoryName, score: x.categories[0].score, box: box(x.boundingBox, W, H) }));
  out.scene = (M.cls.classify(img).classifications[0]?.categories || []).map((k) => ({ label: k.categoryName, score: k.score }));
  out.faces = M.face.detect(img).detections.map((x) => {
    const kp = x.keypoints || [];
    return { score: x.categories?.[0]?.score ?? 1, box: box(x.boundingBox, W, H), kp: { rightEye: kp[0], leftEye: kp[1], nose: kp[2], mouth: kp[3] } };
  });
  const hasPeople = out.faces.length || out.objects.some((o) => o.label === 'person' && o.score > 0.4);
  if (withPose && hasPeople) { try { out.poses = (await ensurePose()).detect(img).landmarks || []; } catch (e) {} }
  return out;
}

// classify a region (top-5) of an image source
let tmp = null, src2 = null;
export function classifyRegion(img, b) {
  if (!M.cls) return null;
  const W = img.width, H = img.height, pad = 0.1;
  const x = Math.max(0, (b.x - b.w * pad) * W), y = Math.max(0, (b.y - b.h * pad) * H);
  const w = Math.min(W - x, b.w * (1 + 2 * pad) * W), h = Math.min(H - y, b.h * (1 + 2 * pad) * H);
  if (w < 10 || h < 10) return null;
  let source = img;
  if (typeof ImageData !== 'undefined' && img instanceof ImageData) { if (!src2 || src2.width !== W || src2.height !== H) src2 = mkCanvas(W, H); src2.getContext('2d').putImageData(img, 0, 0); source = src2; }
  const s = 224 / Math.max(w, h), tw = Math.max(1, Math.round(w * s)), th = Math.max(1, Math.round(h * s));
  if (!tmp) tmp = mkCanvas(tw, th); tmp.width = tw; tmp.height = th;
  tmp.getContext('2d').drawImage(source, x, y, w, h, 0, 0, tw, th);
  try { const cs = M.cls.classify(tmp).classifications[0]?.categories || []; return cs.length ? { label: cs[0].categoryName, score: cs[0].score, all: cs.map((c) => ({ label: c.categoryName, score: c.score })) } : null; }
  catch (e) { return null; }
}
export async function poseOf(img) { const p = await ensurePose(); try { return p.detect(img).landmarks || []; } catch (e) { return []; } }
export async function personMask(img) {
  const seg = await ensureSeg();
  const r = seg.segment(img);
  const m = r.confidenceMasks?.[0];
  if (!m) return null;
  const res = { data: m.getAsFloat32Array().slice(), w: m.width, h: m.height };
  r.close?.();
  return res;
}
// several people: find each person, then run the pose model on each crop (the single-shot model often sees only one)
let pcan = null;
export async function personPoses(img, maxPeople = 4) {
  const p = await ensurePose();
  const W = img.width, H = img.height;
  const people = M.det.detect(img).detections.filter((d) => d.categories[0].categoryName === 'person' && d.categories[0].score > 0.4)
    .map((d) => d.boundingBox).sort((a, b) => b.width * b.height - a.width * a.height).slice(0, maxPeople);
  if (people.length <= 1) { try { return p.detect(img).landmarks || []; } catch (e) { return []; } }
  let src = img;
  if (typeof ImageData !== 'undefined' && img instanceof ImageData) { if (!src2 || src2.width !== W || src2.height !== H) src2 = mkCanvas(W, H); src2.getContext('2d').putImageData(img, 0, 0); src = src2; }
  const out = [];
  for (const b of people) {
    const px = b.width * 0.2, py = b.height * 0.1;
    const x = Math.max(0, b.originX - px), y = Math.max(0, b.originY - py), w = Math.min(W - x, b.width + 2 * px), h = Math.min(H - y, b.height + 2 * py);
    const k = 256 / Math.max(w, h), cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
    if (!pcan) pcan = mkCanvas(cw, ch); pcan.width = cw; pcan.height = ch;
    pcan.getContext('2d').drawImage(src, x, y, w, h, 0, 0, cw, ch);
    let lm = null; try { lm = (p.detect(pcan).landmarks || [])[0]; } catch (e) {}
    if (lm) out.push(lm.map((q) => ({ ...q, x: (x + q.x * w) / W, y: (y + q.y * h) / H })));
  }
  return out;
}
