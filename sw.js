// Offline support. Each deploy = one versioned cache installed atomically; the page reloads into it when idle.
// Also swallows the AI library's usage-logging calls so nothing leaves the phone.
const V = 'vantage-v7';
const CORE = ['./', 'index.html', 'manifest.json', 'css/app.css', 'js/app.js', 'js/ai.js', 'js/engine.js', 'js/tracker.js', 'js/poses.js', 'js/editor.js', 'js/store.js', 'js/bridge.js', 'js/pipeline.js', 'js/aiworker.js', 'js/trackworker.js', 'js/exif.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const HEAVY = ['vendor/vision_bundle.mjs', 'vendor/vision_wasm_internal.js', 'vendor/vision_wasm_internal.wasm',
  'models/efficientdet_lite0.tflite', 'models/efficientnet_lite0.tflite', 'models/blaze_face_full_range.tflite', 'models/blaze_face_short_range.tflite', 'models/pose_landmarker_lite.task', 'models/selfie_segmenter.tflite'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll([...CORE, ...HEAVY].map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.hostname.endsWith('googleapis.com') || u.pathname.endsWith('/_nolog')) { e.respondWith(new Response(null, { status: 204 })); return; }
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const heavy = /\/(models|vendor)\//.test(u.pathname);
  if (heavy) {
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request).then((res) => { if (res.ok) { const cl = res.clone(); caches.open(V).then((c) => c.put(e.request, cl)); } return res; })));
  } else {
    // app files come from the version that was installed together (atomic); a new deploy installs a new version
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request).then((res) => { if (res.ok) { const cl = res.clone(); caches.open(V).then((c) => c.put(e.request, cl)); } return res; }).catch(() => caches.match('index.html'))));
  }
});
