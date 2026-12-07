# extension — MV3 shell (P3)

## P3-2 (المسار الكامل)

```
manifest.json                    MV3، Chrome ≥116، CSP + COOP/COEP (SAB)
background.js                    control plane: session، DRM، offscreen، timeout
shared/protocol.js               Envelope + تحقق 4KB + أكواد أخطاء
shared/state-machine.js          idle/starting/active/degraded/stopping/error
shared/pipeline.js               AudioWorklet ↔ SAB ↔ DSP worker
worklets/ring-buffer-worklet.js  نقل فقط، بدون DSP، repeat/fade عند underrun
dsp-worker.js                    محرك WASM، حلقة معالجة 128 frame
offscreen.js                     capture + الرسم الصوتي + fail-open
popup.html/js/css                واجهة RTL
tests/*.test.mjs                 Node tests للبروتوكول والـstate machine
tests/e2e.html/js                Harness حقيقي: oscillator → worklet → worker → analyser
```

- المسار: `tabCapture → AudioContext 48k → worklet (SAB) → worker (WASM) → destination`.
- أي fault (engine، underrun، capture) → `source → destination` مباشرة + حالة `degraded`
  بدون unmute (يمنع الصوت المزدوج).
- فشل قبل capture → إغلاق offscreen + unmute idempotent.
- لا شبكة، لا تيليمتري، لا remote code، لا `host_permissions`.

## P3 مكتمل

- **settings:** سلايدر قوة الفصل (0–100%) يُحفظ في `storage.local` ويُبث للـworker
  عبر `paramSab` (Atomics) بدون إعادة تشغيل.
- **tab follow:** التنقل داخل نفس التاب لا يعيد التشغيل؛ الانتقال إلى مضيف DRM
  يوقف الجلسة ويعيد الصوت الأصلي.
- **fullscreen:** حقن خفيف عبر `activeTab` + `scripting` يستمع لـ`fullscreenchange`
  ويستخدمه كفحص حياة للمسار — لا يوقف الالتقاط.
- **memory governor:** فحص كل 5s لـ`performance.memory`؛ تجاوز 256MB → fail-open
  (`E_MEMORY`). محرك T1 نفسه بذاكرة WASM ثابتة 64MB.
- **i18n:** `_locales/ar` و`_locales/en`، `default_locale=ar`، والـpopup يتبع لغة
  المتصفح مع RTL/LTR تلقائي. مفاتيح الاثنين متطابقة (يفحصها الـstatic gate).

## البناء والتغليف (CI فقط)

- `wasm` job ينتج `safi_dsp.mjs` + `safi_dsp.wasm`.
- `package` job ينسخهم إلى `extension/engine/` ويبني
  `safi-studio-extension.zip` + SHA-256.
- `e2e` job يشغّل Playwright + Chromium (xvfb) على harness الإضافة.
- `release` job ينشر الـzip على GitHub Releases عبر `workflow_dispatch`.

ممنوع: TypeScript للمحرك، remote code، تيليمتري، host_permissions عامة.
