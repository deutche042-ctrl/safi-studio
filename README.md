# Safi-Studio — خطة المشروع الكاملة

> **حالة المشروع:** P0 موقّع، وP1 قيد التنفيذ (repo + CI + FFT + اختبارات).
> لا بناء ولا اختبار على جهازك؛ كل شيء على GitHub Actions.
> الفولدر القديم `C:\Users\Mahmoud\Desktop\safi` لا يُمس.

## المشروع في سطر

محرك فصل موسيقى/كلام **مكتوب بأيدينا** (C++/WASM)، يعمل محليًا داخل
Chrome/Edge، بهدف **أعلى جودة ممكنة تحت سقف 500MB رام**، مع موديلات
اختيارية صغيرة فقط عند الحاجة.

## شاهد (ديمو)

[![قبل/بعد](https://github.com/deutche042-ctrl/safi-studio/releases/latest/download/demo-before-after.gif)](https://github.com/deutche042-ctrl/safi-studio/releases/latest/download/demo-before-after.mp4)

| الفيديو | الوصف |
|---|---|
| [demo-before-after.mp4](https://github.com/deutche042-ctrl/safi-studio/releases/latest/download/demo-before-after.mp4) | قبل/بعد على صوت فيه كلام + موسيقى (ناتج المحرك الحقيقي). |
| [demo-ui.mp4](https://github.com/deutche042-ctrl/safi-studio/releases/latest/download/demo-ui.mp4) | جولة في الواجهة والإعدادات. |
| [promo.mp4](https://github.com/deutche042-ctrl/safi-studio/releases/latest/download/promo.mp4) | إعلان قصير بالعربي. |

> الفيديوهات تُبنى تلقائيًا على GitHub Actions (فحص `demo`) من ناتج فحص `quality`
> الحقيقي، وتُرفَق مع الـRelease.

## القواعد الثابتة

1. **سقف الرام: 500MB** لكل الطبقات والموديلات. أي شيء فوق ذلك خارج النطاق.
2. **السوفتوير أولاً**: المحرك DSP/Q-DSP هو المنتج. الموديل مجرد إضافة اختيارية.
3. **تقييم الجودة من 10** فقط: نقاء الصوت، فصل الموسيقى، الطبيعية، الوضوح،
   الأرتيفاكت، الاستقرار. لا نستخدم صيغة dB في وثائق الجودة.
4. **لا ادعاء بالكمال**: لا 99.99% ولا 10/10. أعلى هدف مسموح 8.5/10.
5. **fail-open**: أي فشل يرجع الصوت الأصلي؛ لا تاب صامت.
6. **محلي بالكامل**: لا باك-إند، لا تيليمتري، لا API مدفوع، لا remote code.
7. **الرخص**: Apache-2.0 للكود، ومكتبات/أوزان permissive فقط.
8. **القياس قبل الادعاء**: كل رقم جودة لازم يكون له اختبار ومرجع.

## ماذا نقرأ أولاً؟

| الملف | لماذا |
|---|---|
| [PLAN.md](PLAN.md) | الفهرس الرئيسي والمراحل |
| [docs/00-vision.md](docs/00-vision.md) | الرؤية والهدف |
| [docs/01-quality-model.md](docs/01-quality-model.md) | مقياس الـ10 نقاط |
| [docs/03-constraints.md](docs/03-constraints.md) | سقف 500MB والقيود |
| [docs/06-dsp-chain.md](docs/06-dsp-chain.md) | سلسلة Q-DSP |
| [docs/07-quantization.md](docs/07-quantization.md) | ابتكار التكميم |
| [docs/19-task-backlog.md](docs/19-task-backlog.md) | 150+ مهمة |
| [docs/20-acceptance-gates.md](docs/20-acceptance-gates.md) | بوابات القبول |

## هيكل الفولدر

```
Safi-Studio/
├─ README.md
├─ PLAN.md
├─ LICENSE / NOTICE
├─ engine/           ← C++20 + KISS FFT + C ABI
├─ extension/        ← MV3 shell (P3)
├─ models/           ← سجل الأوزان (فارغ الآن)
├─ ci/               ← license gate + SBOM
├─ docs/             ← الوثائق + ADRs
├─ .github/workflows/ci.yml
└─ dist/             ← artifacts (gitignored)
```

## البناء والاختبار

- **ممنوع محليًا.** `engine/` يُبنى ويُختبر فقط على GitHub Actions.
- Jobs: `native` (ASan/UBSan + CTest)، `wasm` (Emscripten SIMD + Node smoke)،
  `license` (رخص + SBOM).
- التفاصيل: [engine/README.md](engine/README.md) و[ci.yml](.github/workflows/ci.yml).

## خارج النطاق الآن

- أي موديل/وزن (يبدأ في P4، وبعد فلتر 500MB و≥6.5/10).
- Firefox وAndroid (لاحقًا، بعد Chrome/Edge).
- النشر على المتجر (P5).
- أي مورد يتجاوز 500MB.
