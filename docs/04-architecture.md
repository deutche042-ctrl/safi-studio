# 04 — المعمارية

## نظرة عامة

النظام أربع طائرات منفصلة:

```
UI (Popup/Options)
  │ أوامر/حالة
  ▼
Control Plane (Service Worker)
  │ tabCapture + offscreen lifecycle + DRM + tab follow
  ▼
Data Plane (Offscreen Document)
  │ AudioContext 48k + MediaStreamSource + Worklet + Worker
  ▼
Engine Plane (C++/WASM)
  │ Q-DSP + optional small model
  ▼
Output (destination)
```

## المكوّنات

| المكوّن | المسؤولية | لا يفعل |
|---|---|---|
| Popup/Options | العرض، الأوامر، الإعدادات | لا يلمس الصوت |
| Service Worker | الالتقاط، دورة الحياة، fail-open | لا يحتفظ بحالة صوتية |
| Offscreen | AudioContext، الرسم البياني، الـWorker | لا يتحدث لصفحة الويب |
| Worklet | ring buffer، fade، إخراج | لا يشغل موديل/FFT |
| Worker | Q-DSP WASM، موديل اختياري | لا يلمس DOM |
| Engine | DSP/Masks/Quantization | لا يعرف Chrome |

## تدفق T1 (Q-DSP Core)

```
tabCapture → MediaStreamSource → ring worklet → SAB
  → DSP Worker (Q-DSP) → SAB → output worklet
  → analyser → limiter → destination
```

## تدفق T3 (Studio اختياري)

```
tabCapture أو MSE lookahead
  → PCM/decoded chunks → timeline buffer
  → Q-DSP + optional model (≤500MB)
  → sync (video clock) → output
```

## الحالة (State Machine)

```
idle → starting → active → degraded → stopping → idle
                    │          │
                    └→ error ←─┘
```

- `starting`: capture + engine init.
- `active`: audio processed.
- `degraded`: passthrough (fail-open) مع إشعار.
- `stopping`: تنظيف.
- `error`: فشل نهائي مع إجراء.

## الجلسة (Session)

- كل تشغيل له `sessionId` متزايد.
- كل رسالة تحمل `{v, id, session, seq, ts}`.
- أي نتيجة من جلسة قديمة تُهمل.
- `STOP` idempotent.

## البروتوكول

- `cmd`: start/stop/set/ping.
- `evt`: state/metrics/fault.
- تحقق schema + `sender.id`.
- مهلة 2s لكل أمر.
- أخطاء مرمزة: `E_DRM`, `E_NO_AUDIO`, `E_CAPTURE`, `E_ENGINE`, `E_OFFSCREEN`, `E_TAB_CLOSED`.

## fail-open

1. فشل المحرك → passthrough مع crossfade.
2. فشل الرسم البياني → إيقاف الالتقاط، unmute.
3. موت Service Worker → offscreen يكمل؛ عند الصحوة يعيد التوفيق.
4. تحت أي فشل: `ensureUnmuted(tabId)` idempotent.

## الذاكرة

- T1: ≤50MB (WASM heap + buffers).
- T2: ≤100MB.
- T3: ≤500MB (شامل الموديل والـbuffers).
- لا تخصيص في مسار الصوت.
- حجز مسبق لكل buffers.
- مراقب ذاكرة يخفض الطبقة قبل OOM.

## الخيوط

- AudioWorklet: 128-frame quantum، رفيع.
- Worker: 2–4 threads كحد أقصى، fallback single-thread.
- لا pthreads داخل AudioWorklet.
- لا oversubscription على 2 cores.
