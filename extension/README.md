# extension — MV3 shell (P3)

## P3-1 (هذا الـPR)

```
manifest.json          MV3، Chrome ≥116، module service worker، CSP + COOP/COEP
background.js          control plane: session، DRM، offscreen، timeout، fail-open
shared/protocol.js     Envelope {v,id,session,seq,ts,type,payload} + تحقق 4KB
shared/state-machine.js idle/starting/active/degraded/stopping/error
offscreen.js           data plane: تحميل safi_dsp.mjs + capture + passthrough آمن
popup.html/js/css      واجهة RTL: تشغيل/إيقاف/حالة
tests/*.test.mjs       Node tests للبروتوكول والـstate machine
```

- `streamId` يتولد في الـpopup (user gesture) ويُمرر للـbackground.
- أي فشل (DRM، capture، engine، offscreen، timeout) → `degraded` + unmute idempotent.
- لا شبكة، لا تيليمتري، لا remote code، لا `host_permissions`.

## حدود P3-1

- مسار الصوت حاليًا **passthrough** عبر `MediaStreamSource → destination` بعد
  التأكد من أن المحرك محمّل ويعمل (`fft_selftest`). المعالجة الفعلية في P3-2.
- P3-2 يضيف: `ring-buffer-worklet.js` + `dsp-worker.js` + SAB، ثم Playwright E2E
  (oscillator → worklet → worker → analyser) على GitHub Actions.

## البناء

`safi_dsp.mjs` + `safi_dsp.wasm` artifacts تُنسخ إلى `extension/engine/` عند
التغليف (CI فقط). في الريبو لا يوجد artifact، ولذلك `start` يفشل بـ`E_ENGINE`
ويرجع الصوت الأصلي — fail-open مقصود.

ممنوع: TypeScript للمحرك، remote code، تيليمتري، host_permissions عامة.
