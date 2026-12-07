# extension — MV3 shell (P3)

هذا المجلد فارغ عمدًا في P1.

P3 ينقل/يكيّف shell بتاع Safi/NoMusic (`C:\Users\Mahmoud\Desktop\safi` للقراءة فقط):

- `manifest.json` (MV3، Chrome ≥116، `wasm-unsafe-eval`).
- `background.js` — tabCapture + offscreen lifecycle + fail-open.
- `offscreen.html/js` — AudioContext + Worklet + Worker.
- `worklets/ring-buffer-worklet.js`.
- `dsp-worker.js` — تحميل `safi_dsp.mjs` من `engine/`.
- `popup/` — RTL، T0/T1/T2/T3.

ممنوع: TypeScript للمحرك، remote code، تيليمترية، host_permissions عامة.
