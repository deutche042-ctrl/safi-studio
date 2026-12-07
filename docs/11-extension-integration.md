# 11 — تكامل الإضافة

## المكوّنات

```
manifest.json
background.js        (control plane)
offscreen.html/js    (data plane)
ring-buffer-worklet.js
dsp-worker.js
fastenhancer-worker.js (optional)
rnnoise-worklet.js     (optional)
content.js             (fullscreen + MSE)
popup/options
```

## manifest

- MV3.
- permissions: `tabCapture`, `activeTab`, `offscreen`, `storage`, `scripting`, `tabs?`.
- لا host_permissions عامة.
- CSP `wasm-unsafe-eval`.
- `cross_origin_embedder_policy`/`cross_origin_opener_policy` إن استخدمنا threads.
- `minimum_chrome_version` 116.

## State Machine

```
idle → starting → active → degraded → stopping → idle
                    │          │
                    └→ error ←─┘
```

- `starting`: getMediaStreamId + getUserMedia + engine init.
- `active`: processing.
- `degraded`: passthrough.
- `stopping`: cleanup.
- `error`: terminal.

## Session

- `sessionId` متزايد.
- `epoch` لكل async.
- النتائج القديمة تُهمل.
- `STOP` idempotent.

## Protocol

```ts
type Envelope = { v: 1; id: string; session: string; seq: number; ts: number };
type Command = start | stop | set | ping;
type Event = state | metrics | fault;
```

- تحقق schema.
- `sender.id`.
- timeout 2s.
- لا رسائل صوت.

## fail-open

- dry branch دائم.
- underrun → repeat/fade، لا `fill(0)`.
- watchdog 250ms.
- `ensureUnmuted` في `finally`.
- service worker موت → offscreen يكمل.

## دورة الحياة

- Service worker: stateless، snapshot في `storage.session`.
- Offscreen: واحد فقط، idempotent.
- AudioContext: `interactive`، resume، close.
- Workers: terminate.
- Tracks: stop.
- Nodes: disconnect.

## COOP/COEP

- إذا threads: أضف المفاتيح.
- تحقق `crossOriginIsolated`.
- fallback single-thread.

## DRM

- blocklist data-driven.
- لا capture.
- لا mute.
- رسالة واضحة.

## Fullscreen

- content script workaround.
- لا يكسر الالتقاط.

## SPA

- tab follow.
- لا تعيد التشغيل عند كل URL.
- retry واحد بعد navigation كامل.
