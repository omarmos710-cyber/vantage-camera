// On-device AI (MediaPipe Tasks, bundled locally — no network, no API).
let V = null, fileset = null;
const M = {};
const base = new URL('../', import.meta.url).href;

async function make(Cls, model, extra = {}, cpuOnly = false) {
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: base + 'models/' + model, delegate }, runningMode: 'IMAGE', ...extra });
  if (cpuOnly) return await Cls.createFromOptions(fileset, opts('CPU'));
  try { return await Cls.createFromOptions(fileset, opts('GPU')); }
  catch (e) { console.warn('GPU delegate failed, using CPU', model, e); return await Cls.createFromOptions(fileset, opts('CPU')); }
}

export async function initAI(progress = () => {}) {
  if (!V) {
    progress('Loading vision engine…');
    V = await import('../vendor/vision_bundle.mjs');
    fileset = await V.FilesetResolver.forVisionTasks(base + 'vendor');
  }
  if (!M.det) { progress('Loading object detector…'); M.det = await make(V.ObjectDetector, 'efficientdet_lite0.tflite', { maxResults: 12, scoreThreshold: 0.3 }, true); }
  if (!M.cls) { progress('Loading scene classifier…'); M.cls = await make(V.ImageClassifier, 'efficientnet_lite0.tflite', { maxResults: 5 }, true); }
  if (!M.face) { progress('Loading face finder…'); M.face = await make(V.FaceDetector, 'blaze_face_short_range.tflite', { minDetectionConfidence: 0.5 }, true); }
  progress('');
  return true;
}
export async function ensurePose() {
  if (!M.pose) { await initAI(); M.pose = await make(V.PoseLandmarker, 'pose_landmarker_lite.task', { numPoses: 2, minPoseDetectionConfidence: 0.5 }); }
  return M.pose;
}
export async function ensureSeg() {
  if (!M.seg) { await initAI(); M.seg = await make(V.ImageSegmenter, 'selfie_segmenter.tflite', { outputConfidenceMasks: true, outputCategoryMask: false }); }
  return M.seg;
}
export const aiReady = () => !!(M.det && M.cls && M.face);

// canvas: an analysis-size canvas of the scene. Returns normalized results.
export async function perceive(canvas, { withPose = true } = {}) {
  const W = canvas.width, H = canvas.height;
  const out = { objects: [], faces: [], poses: [], scene: [] };
  if (!aiReady()) return out;
  try {
    const d = M.det.detect(canvas);
    out.objects = d.detections.map((x) => ({
      label: x.categories[0].categoryName, score: x.categories[0].score,
      box: { x: x.boundingBox.originX / W, y: x.boundingBox.originY / H, w: x.boundingBox.width / W, h: x.boundingBox.height / H },
    }));
  } catch (e) { console.warn(e); }
  try {
    const c = M.cls.classify(canvas);
    out.scene = (c.classifications[0]?.categories || []).map((k) => ({ label: k.categoryName, score: k.score }));
  } catch (e) { console.warn(e); }
  try {
    const f = M.face.detect(canvas);
    out.faces = f.detections.map((x) => {
      const kp = x.keypoints || [];
      // MediaPipe order: right eye, left eye, nose, mouth, right ear, left ear (person's sides)
      return {
        score: x.categories?.[0]?.score ?? 1,
        box: { x: x.boundingBox.originX / W, y: x.boundingBox.originY / H, w: x.boundingBox.width / W, h: x.boundingBox.height / H },
        kp: { rightEye: kp[0], leftEye: kp[1], nose: kp[2], mouth: kp[3] },
      };
    });
  } catch (e) { console.warn(e); }
  const hasPeople = out.faces.length || out.objects.some((o) => o.label === 'person');
  if (withPose && hasPeople) {
    try { const p = await ensurePose(); out.poses = p.detect(canvas).landmarks || []; } catch (e) { console.warn(e); }
  }
  return out;
}

// classify a region of a (higher-res) canvas → specific label
const tmp = document.createElement('canvas');
export function classifyRegion(src, box) {
  if (!M.cls) return null;
  const W = src.width, H = src.height;
  const pad = 0.12;
  const x = Math.max(0, (box.x - box.w * pad) * W), y = Math.max(0, (box.y - box.h * pad) * H);
  const w = Math.min(W - x, box.w * (1 + 2 * pad) * W), h = Math.min(H - y, box.h * (1 + 2 * pad) * H);
  if (w < 8 || h < 8) return null;
  const s = 224 / Math.max(w, h);
  tmp.width = Math.max(1, Math.round(w * s)); tmp.height = Math.max(1, Math.round(h * s));
  tmp.getContext('2d').drawImage(src, x, y, w, h, 0, 0, tmp.width, tmp.height);
  try { const cs = M.cls.classify(tmp).classifications[0]?.categories || []; return cs.length ? { label: cs[0].categoryName, score: cs[0].score, all: cs.map((c) => ({ label: c.categoryName, score: c.score })) } : null; }
  catch (e) { return null; }
}

export async function poseOf(canvas) {
  const p = await ensurePose();
  try { return p.detect(canvas).landmarks || []; } catch (e) { return []; }
}

// person mask (Float32Array w*h, 1 = person) for portrait blur
export async function personMask(canvas) {
  const seg = await ensureSeg();
  const r = seg.segment(canvas);
  const m = r.confidenceMasks?.[0];
  if (!m) return null;
  const arr = m.getAsFloat32Array().slice();
  const res = { data: arr, w: m.width, h: m.height };
  r.close?.();
  return res;
}
