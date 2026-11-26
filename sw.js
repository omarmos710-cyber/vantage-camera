// Offline cache: everything (app + AI models) is stored on the phone after first load.
const V = 'vantage-v1';
const FILES = ['./', 'index.html', 'manifest.json', 'css/app.css', 'js/app.js', 'js/ai.js', 'js/engine.js', 'js/tracker.js', 'js/poses.js', 'js/editor.js', 'js/store.js',
  'vendor/vision_bundle.mjs', 'vendor/vision_wasm_internal.js', 'vendor/vision_wasm_internal.wasm',
  'models/efficientdet_lite0.tflite', 'models/efficientnet_lite0.tflite', 'models/blaze_face_short_range.tflite', 'models/pose_landmarker_lite.task', 'models/selfie_segmenter.tflite',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request).then((res) => {
    if (res.ok && new URL(e.request.url).origin === location.origin) { const cl = res.clone(); caches.open(V).then((c) => c.put(e.request, cl)); }
    return res;
  })));
});
