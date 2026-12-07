# 07 — التكميم (Quantization)

## لماذا؟

التكميم يقلل الذاكرة وعرض النطاق ويسرع الحساب. لكنه **لا يخلق جودة**؛
الجودة من الخوارزمية. نستخدمه لجعل Q-DSP أخف وأسرع تحت 500MB.

## 1. 8-bit log magnitude

- نحوّل `|X|` إلى log ثم 8-bit.
- lookup table للـ exp.
- الماسكات تُحسب على 8-bit.
- المخرجات النهائية float32.
- الفائدة: ذاكرة أقل 4×، cache أفضل.
- الخطر: فقدان تفاصيل quiet bins؛ نستخدم offset/scale لكل نطاق.

## 2. 4-bit sparse NMF dictionaries

- `W` قواميس speech/music.
- 4-bit per entry + scale.
- 8-bit indices.
- warm-start `H` float32.
- 3 iterations.
- الفائدة: ذاكرة القواميس 8× أقل.
- الخطر: warble؛ نختبر 4/6/8-bit.

## 3. INT8 tiny prior (اختياري)

- VAD/voice probability صغير ≤5MB.
- INT8 weights.
- يعمل كـ prior للماسك، لا كفاصل.
- إذا فشل → Q-DSP بدون prior.

## 4. Transient-aware bit allocation

- في الهجوم (2–8kHz): بتات أكثر.
- في steady-state: بتات أقل.
- الفائدة: حماية الحروف دون زيادة عامة.

## 5. Fixed-point?

- FFT float32 أسرع على SIMD الحالي.
- نستخدم fixed-point فقط في masks/NMF إن ثبت أسرع.
- لا نضحّي بالجودة.

## 6. ميزانية الذاكرة

| العنصر | T1 | T3 |
|---|---|---|
| STFT buffers | 2–4MB | 4–8MB |
| HPSS | <1MB | 1–2MB |
| NMF dictionaries | 0.1–0.5MB | 0.5–2MB |
| Model optional | 0 | ≤300MB |
| Buffers/other | 5–10MB | 20–50MB |
| **Total** | **≤50MB** | **≤500MB** |

## 7. تجارب

- 8-bit vs float masks: جودة/سرعة.
- 4/6/8-bit NMF: warble.
- INT8 prior: VAD accuracy.
- transient bit allocation: حروف.
- ablation: كل مكوّن على حدة.

## 8. قاعدة

أي تكميم يخفض الجودة >0.2 نقطة من 10 → مرفوض.
