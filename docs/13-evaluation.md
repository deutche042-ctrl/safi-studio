# 13 — تقييم الجودة الحقيقي (WP1)

## ليه؟

اختبارات `engine/tests` نغمات اصطناعية، فبتنجح رغم ضعف الفصل على محتوى واقعي.
هذه الوثيقة تعرّف **حزمة قياس** مستقلة تشتغل على CI فقط، بأرقام قبل/بعد، عشان
نقدر نثبت أي تحسّن بدل ما ندّعي.

## الوظيفة

فحص جديد في `.github/workflows/ci.yml` اسمه **`quality`**:
ينتظر `wasm`، ويتشغّل على `ubuntu-24.04`، ومن غير أي بناء محلي.

```
node ci/eval/corpus.mjs ci/eval/out              # توليد الكوربوس + stems
node ci/eval/separate.mjs build-wasm/safi_dsp.mjs ci/eval/out   # تشغيل نفس WASM
python3 ci/eval/metrics.py ci/eval/out ci/eval/baseline.json    # مقاييس + بوابة
```

## الكوربوس

مولَّد بالكامل بـ`ci/eval/corpus.mjs` (deterministic، بذرة ثابتة، بلا أي محتوى
محمي أو تنزيل). 16 حالة، لكل حالة `mix.wav` + `speech.wav` + `music.wav`
(stems مرجعية) + `meta.json`:

| النوع | أمثلة |
|---|---|
| كلام + موسيقى جانبية/مركزية/كاملة | speech_center_music_side, speech_with_center_music |
| موسيقى فقط (مركزية/جانبية/كاملة) | music_only_center/side/full |
| كلام فقط | speech_only |
| كلام مفلتر/EQ/مضغوط/بضجيج | speech_eq/compressed/noisy_with_music |
| غناء + موسيقى | speech_singing_music |
| مستويات مختلفة | speech_quiet_music_loud, speech_loud_music_quiet |
| مونو / 44.1k | speech_music_mono, speech_music_44k |
| كلام بوقفات + باد مستمر | speech_pauses_sustained_pad |

الموسيقى: تقدّم كوردات + باص + كيك/سنير/هاي-هات + ليد (مركزي وجانبي).
الكلام: مبدّل فورمنت بـ consonants (fric/plos/nasal) وانزلاقات حركات ووقفات.

## المقاييس

تُحسب في `ci/eval/metrics.py` (numpy فقط، مع محاولة أفضل للمحاذاة عبر
زمن المحرك = 1024 frame، مع تجاهل أول 0.6s):

- **music_suppression_db** — نسبة كتم الموسيقى في 100Hz–6kHz (للحالات موسيقى فقط). أعلى = أحسن.
- **speech_delta_db** — كسب مكوّن الكلام داخل الخرج عبر إسقاط المربعات الصغرى على الـstem في 300Hz–3.4kHz. الهدف ±3dB.
- **hf_delta_db** — نفس الإسقاط في 4–8kHz (كشف الكتم/الوضوح).
- **holes** — نسبة خلايا TF يغلب فيها الكلام ولا الموسيقى، لكن المحرك شال منها الطاقة (كتم زائد/ثقوب). أقل = أحسن.
- **clicks_per_s** — كاشف نقرات (الفرق التربيعي الثاني).
- **sdr_lite_db / sir_lite_db / sar_lite_db** — BSS-Eval (فلتر الهوية) من الـstems: الكلام هدف، الموسيقى تشويش.

> ملاحظة: كل الأرقام proxy موضوعية؛ الحكم النهائي perceptually يحتاج A/B بشري
> (G1)، والـartifacts بتحضّره.

## الأهداف والبوابة

في `ci/eval/targets.json`:

- **حدود إجبارية (`hard`) تفشل الفحص:** كتم موسيقى ≥ **9dB**، |Δ كلام| ≤ **3dB**،
  holes ≤ 0.15، clicks ≤ 2/s.
- **أهداف طموحة (`goals`) تُطبع/تُبلّغ:** موسيقى ≤ −12dB، holes ≤ 0.10.
- **عدم تراجع إضافي** للسكّلات الأخرى (SIR/SDR) مقابل `baseline.json` بهامش 2dB.

> درس: البوابة القديمة كانت بس «عدم تراجع» عن baseline ضعيف (2.4dB)، فمحرك
> ضعيف عدّى أخضر والهدف −12dB كان بيتطبع بس مش بيتفرض. الحدود الإجبارية دلوقتي
> بتمنع تكرار ده.

## الأدلة (artifacts)

`quality-report`: `metrics.json`، `corpus.json`، ولكل حالة `mix.wav` و
`wet.wav` (قبل/بعد) و`spectrogram.png`. تُسمع وتُقارن قبل أي ادعاء.

## حدود

- الكوربوس مولَّد — ممثل لكنه ليس أغاني حقيقية.
- DSP-only لا يفصل المركزي تمامًا؛ الموديل الاختياري خارج نطاق WP1/WP2 الحاليين.
- لا تغيير في الـABI في هذه الحزمة.
