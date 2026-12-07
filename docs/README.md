# فهرس الوثائق

## القرار والرؤية

| الملف | المحتوى |
|---|---|
| [00-vision.md](00-vision.md) | الرؤية والمستخدم |
| [01-quality-model.md](01-quality-model.md) | مقياس الجودة من 10 |
| [02-principles.md](02-principles.md) | المبادئ |
| [03-constraints.md](03-constraints.md) | سقف 500MB والقيود |
| [04-architecture.md](04-architecture.md) | المعمارية والطائرات الأربع |
| [05-engine-tiers.md](05-engine-tiers.md) | T0–T3 |
| [06-dsp-chain.md](06-dsp-chain.md) | سلسلة Q-DSP |
| [07-quantization.md](07-quantization.md) | التكميم |
| [08-optional-model.md](08-optional-model.md) | الموديل الاختياري |
| [09-lookahead-and-sync.md](09-lookahead-and-sync.md) | lookahead والمزامنة |
| [10-ux-and-animation.md](10-ux-and-animation.md) | UX والأنيميشن |
| [11-extension-integration.md](11-extension-integration.md) | تكامل الإضافة |
| [12-cpp-wasm-engine.md](12-cpp-wasm-engine.md) | C ABI والمحرك |

## التنفيذ

| الملف | المحتوى |
|---|---|
| [13-evaluation.md](13-evaluation.md) | تقييم الجودة الحقيقي على CI (WP1) |
| [adr/0001-hybrid-locked.md](adr/0001-hybrid-locked.md) | P0 — تثبيت قرار Hybrid |
| [adr/0002-measurement-gated-dsp.md](adr/0002-measurement-gated-dsp.md) | القياس قبل التحسين + بوابة عدم التراجع |
| [adr/0003-long-window-music-mask.md](adr/0003-long-window-music-mask.md) | ماسك خلفية موسيقية طويلة المدى (WP2) |
| [adr/0004-wiener-music-mask.md](adr/0004-wiener-music-mask.md) | ماسك Wiener ضد الخلفية الموسيقية (WP2b) |
| [adr/0005-music-preserve.md](adr/0005-music-preserve.md) | مسار الحفاظ على الموسيقى الاختياري |
| [../engine/README.md](../engine/README.md) | بناء المحرك واختباراته (CI فقط) |

## المصدر الرسمي للخطة

الخطة الكاملة (P0–P6، الموديلات، الاختبارات، بوابات القبول) في
`C:\Users\Mahmoud\Desktop\plans`. هذا المجلد يوثّق ما نُفِّذ فقط، ولا يعيد كتابة الخطة.
