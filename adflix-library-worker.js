'use strict';
// 3.2.15: runs one full Adflix library walk off the main thread, so the
// synchronous readdir/stat/.nfo reads over a network share never stall
// the server. Started by adflix-library.js scanInWorker.
const { parentPort, workerData } = require('worker_threads');
const { scanLibrary, scanActorImages } = require('./adflix-library');

try {
  parentPort.postMessage({
    ok: true,
    items: scanLibrary(workerData.root),
    actorImages: [...scanActorImages(workerData.root)],
  });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
}
