# 08 — الموديل الاختياري (≤500MB)

## القاعدة

الموديل **اختياري**، صغير، وليس أساس المنتج. أي موديل/طبقة فوق 500MB
مرفوض ولا يُذكر.

## الخيارات المسموحة

| الموديل | الحجم | الدور | الرخصة | ملاحظات |
|---|---|---|---|---|
| MRX int8 | ~31MB | speech/music/effects | MIT | أفضل خيار قانوني صغير |
| SCNet fp16 | ~23MB | 4-stem | MIT code* | رخصة checkpoint تحتاج تأكيد |
| FastEnhancer | ~5MB | speech enhancer | MIT | ليس فاصلًا |
| RNNoise | ~16MB | post-filter | BSD-3 | ليس فاصلًا |
| Spleeter 2-stem | ~218MB | baseline | weights unclear | جودة أقل، اختياري |

`*` رخصة الكود MIT؛ الوزن يحتاج مراجعة.

## لماذا هذه فقط؟

- كلها ≤500MB.
- لها مسار بحثي/هندسي معروف.
- لا تحتاج سحابة.
- يمكن تشغيلها في Worker/WASM.

## كيف تُستخدم؟

1. **T3 Studio**: Q-DSP + موديل كـ prior/refiner.
2. **T2 Voice**: FastEnhancer/RNNoise كـ post-filter.
3. **T1 Core**: بدون أي موديل.

## التدفق

```
Q-DSP mask
  → optional model mask/prior
  → fusion (weighted geometric mean)
  → Wiener refinement
  → output
```

- وزن الموديل لا يتجاوز 0.6.
- إذا اختلف الموديل مع Q-DSP بشدة → Q-DSP.
- إذا فشل الموديل → Q-DSP.

## التحميل

- مستخدم يختار.
- عرض الحجم/الرخصة/الرام.
- SHA-256.
- IndexedDB/Cache.
- حذف فوري.
- لا تحميل تلقائي.

## الجودة (من 10)

| الطبقة | نقاء | فصل | طبيعية |
|---|---|---|---|
| Q-DSP فقط | 7.0 | 7.0 | 8.0 |
| + MRX | 8.3 | 8.3 | 8.0 |
| + SCNet | 8.5 | 8.5 | 8.2 |
| + Spleeter | 7.8 | 7.8 | 7.5 |

## قيود

- لا موديل >500MB.
- لا وزن غير مرخص.
- لا remote code.
- لا تحميل بدون موافقة.
- لا ادعاء 10/10.
