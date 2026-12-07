# Safi-Studio — المخطط الرئيسي

## 1. الفكرة

بناء محرك فصل موسيقى/كلام **خاص بنا**، لا مجرد واجهة لموديل جاهز. المحرك
يكتب بـ C++20 ويُجمع إلى WebAssembly (SIMD128)، ويعمل في Worker منفصل داخل
إضافة Chrome/Edge. الهدف: أعلى جودة ممكنة **تحت 500MB رام**، مع الحفاظ على
الكلام طبيعيًا وواضحًا.

## 2. الابتكار: Q-DSP

Q-DSP = **Quantized Sparse DSP**. يجمع:

1. تحليل ستيريو لكل تردد: pan/coherence/phase.
2. HPSS (harmonic/percussive) بمتوسطات تشغيلية.
3. **Sparse NMF مكمّم** بقواميس 4-bit/8-bit.
4. **Harmonic comb** من تتبع pitch للحفاظ على الكلام.
5. **Transient-aware quantization**: بتات أكثر للحظات الحروف.
6. Wiener/MMSE gate + limiter + ducking آمن.

التفاصيل في [docs/06-dsp-chain.md](docs/06-dsp-chain.md) و
[docs/07-quantization.md](docs/07-quantization.md) و
[docs/research/01-hypotheses.md](docs/research/01-hypotheses.md).

## 3. الطبقات (كلها ≤500MB)

| الطبقة | المحرك | الجودة المستهدفة | الرام | التأخير | المدى |
|---|---|---|---|---|---|
| T0 | Passthrough | 10/10 (صوت أصلي) | 0 | 0 | أي موقع |
| T1 | Q-DSP Core | 7.0–7.5 | ≤50MB | ≤150ms | أي موقع، 2GB |
| T2 | Q-DSP + FastEnhancer/RNNoise | 7.5–8.0 | ≤100MB | ≤150ms | أي موقع |
| T3 | Q-DSP + موديل صغير اختياري | 8.0–8.5 | **≤500MB** | 1–3s بداية | YouTube/مواقع MSE |

لا توجد طبقة أعلى من 500MB. لا توجد طبقة "Pro" أو "Native" في هذه الخطة.

## 4. المراحل

| المرحلة | الاسم | المخرج | البوابة |
|---|---|---|---|
| P0 | تثبيت الخطة | هذه الوثائق | موافقة صريحة |
| P1 | الأساس | repo + CI + هيكل + قواعد | بناء واختبار ناجح |
| P2 | Q-DSP Core | محرك + tests + benchmark | G2 |
| P3 | التكامل | إضافة جديدة + حالة + fail-open | G3 |
| P4 | Studio | موديل اختياري + lookahead + أنيميشن | G4 |
| P5 | التقوية | أمان، أداء، إتاحة، إصدار | G5 |

## 5. مقياس الجودة

من 10 نقاط فقط. التفاصيل في [docs/01-quality-model.md](docs/01-quality-model.md).

| البُعد | T1 | T2 | T3 |
|---|---|---|---|
| نقاء الصوت | 7.0 | 7.5 | 8.5 |
| فصل الموسيقى (جانبي) | 7.0 | 7.5 | 8.3 |
| فصل الموسيقى (مركزي) | 4.5 | 4.5 | 7.5 |
| الطبيعية | 8.0 | 8.0 | 8.2 |
| الوضوح | 8.0 | 8.2 | 8.8 |
| خلو الأرتيفاكت | 7.5 | 7.8 | 8.3 |
| الاستقرار | 9.0 | 9.0 | 8.5 |
| كفاءة الموارد | 9.0 | 8.5 | 6.0 |

## 6. ما لن نفعله

- لن ندعي 99.99% أو 10/10.
- لن نستخدم موديل/طبقة فوق 500MB.
- لن نكسر v0.1.1 أو نعدله.
- لن نعتمد على سحابة أو تيليمتري.
- لن نشحن DRM circumvention.

## 7. الملفات

- الرؤية: `docs/00-vision.md`
- الجودة: `docs/01-quality-model.md`
- المبادئ: `docs/02-principles.md`
- القيود: `docs/03-constraints.md`
- المعمارية: `docs/04-architecture.md`
- الطبقات: `docs/05-engine-tiers.md`
- DSP: `docs/06-dsp-chain.md`
- التكميم: `docs/07-quantization.md`
- الموديل الاختياري: `docs/08-optional-model.md`
- lookahead: `docs/09-lookahead-and-sync.md`
- UX/الأنيميشن: `docs/10-ux-and-animation.md`
- التكامل: `docs/11-extension-integration.md`
- C++/WASM: `docs/12-cpp-wasm-engine.md`
- الاختبارات: `docs/13-testing-strategy.md`
- CI: `docs/14-ci-cd.md`
- الأداء: `docs/15-performance-budgets.md`
- الأمان: `docs/16-security-privacy.md`
- الرخص: `docs/17-licensing.md`
- خارطة الطريق: `docs/18-roadmap.md`
- المهام: `docs/19-task-backlog.md`
- البوابات: `docs/20-acceptance-gates.md`
- المخاطر: `docs/21-risk-register.md`
- القرارات: `docs/22-decision-log.md`
- المصطلحات: `docs/23-glossary.md`
- الهيكل: `docs/24-repo-structure.md`
- البنشمارك: `docs/25-benchmark-corpus.md`
- الإصدار: `docs/26-release-process.md`
- الدعم: `docs/27-support-diagnostics.md`
- القانون: `docs/28-legal-and-tos.md`
- المنافسة: `docs/29-competitive-position.md`
- خريطة الملفات: `docs/30-file-map.md`
- أسئلة مفتوحة: `docs/31-open-questions.md`
- الأبحاث: `docs/research/`
- مهام المراحل: `docs/tasks/`
- ADRs: `docs/adr/`
