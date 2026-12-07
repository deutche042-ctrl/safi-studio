# 06 — سلسلة Q-DSP

## الهدف

فصل تقريبي عالي الجودة للموسيقى عن الكلام، بدون موديل، تحت 500MB. التقييم من 10 فقط.

> **v0.2.4 (WP2b):** الماسك القديم \`keep = 1 − w·mask\` كان بيوصل كتم ~3dB فقط
> (تخفيض مستوى، مش فصل). اتبدّل بماسك **Wiener** لكل bin:
> \`keep = V² / (V² + (γ(f)·B)²)\`، حيث B = خلفية موسيقية طويلة المدى.
> النتيجة المقاسة على الكوربوس: **كتم موسيقى ~11–13dB مع كلام داخل ±3dB**.

## السلسلة

\`\`\`
input L/R
→ DC blocker + HPF 90Hz
→ STFT 1024/256 (sqrt-Hann)
→ per-bin mag: mid (L+R)/2 , side (L-R)/2
→ HPSS (median 31×31) → percussive = (1-H)·percussive_weight(hz)
→ long-window magnitude median (~1.2s) → music bed B_mid, B_side
→ Wiener keep = V² / (V² + (γ(f)·music_scale·B)²)
     · ×(1 − 0.45·percussion)            (الطبول خارج نطاق الحماية)
     · حد أدنى لحماية الكلام: guard = mod_weight·modulation
     · transient <500Hz → ×0.4           (كيك/باس)
     · transient 2–8kHz على نغمات harmonic → ≥0.7 (حماية الحروف)
     · clamp floor → smoothing (8ms/120ms)
→ reconstruct: mid·keep_mid ± side·keep_side·side_scale
→ iSTFT overlap-add → limiter → ducking → output
\`\`\`

## ماسك Wiener (v0.2.4)

- \`B[k]\` = median طويل المدى (~1.2s، خطوة 4 hops) لمقدار الـbin (mid و side).
- \`keep = V²/(V²+(γB)²)\`: يقترب من 1 عندما V≫B (هجوم الكلام)، ويقترب من 0 عندما V≈B (موسيقى).
  لأن كلام حقيقي متقطع لكل bin → B منخفض → الكلام بيفضل؛ الموسيقى المستمرة/شبه المستمرة بتُكتم.
- \`γ(f)\` (music_scale يضاعفه): <120Hz 3.5 · 120–500 3.3 · 500–2k 3.0 · 2–6k 2.5 · 6–9k 2.2 · >12k 1.6.
- makeup انتقائي للكلام فقط (حتى 2.5×) بتنعيم 300ms؛ لا يُطبّق على bins الموسيقى.

## البروفايلات

| Profile | mod_weight (guard) | floor | side_scale | music_scale (γ) |
|---|---|---|---|---|
| balanced (0) | 0.28 | 0.05 | 1.00 | 0.90 |
| strong music (1) | 0.18 | 0.03 | 0.90 | 1.05 |
| natural (2) | 0.42 | 0.08 | 1.10 | 0.70 |

## المعاملات

| المعامل | القيمة |
|---|---|
| N_FFT / HOP | 1024 / 256 |
| نافذة الخلفية | 56 frame × 4 hops (~1.2s) |
| percussive weighting | <300Hz 1.0 · 800Hz 0.75 · 2k 0.5 · >7k 0.28 |
| limiter | 0.89 · wet_gain 1.0 |
| duck depth | 1.0 = متوقف (افتراضي)؛ يبدأ بعد 1s بدون صوت |

## مسار الحفاظ على الموسيقى (اختياري)

`safi_dsp_set_music_preserve(dsp, 0..1)` — الافتراضي 0 = السلوك القديم بدون أي تغيير.

- `music_prob` = دالة منطقية على ميزات موجودة: bed ratio، low-band ratio،
  side ratio، harmonic ratio، وspeech presence.
- **Speech gate + hangover 300ms:** عقوبات percussion والترانزينت تحت 500Hz
  تُطبّق فقط وقت وجود الكلام.
- **Preserve lift:** `target += p·m·(1 − 0.7·gate)·(1 − target)`، وأرضية
  −6dB للموسيقى وقت الكلام.
- في وضع الحفظ فقط: تجميد الخلفية وقت الكلام، percentile 20 بدل median،
  منع ducking من خفض الموسيقى، وتحديد makeup إلى +3dB وإيقافه خارج الكلام.
- التفاصيل الكاملة في [ADR 0005](adr/0005-music-preserve.md).

## حدود صادقة

- الموسيقى المستمرة/المتكررة والطبول بتتحذف بقوة (11–13dB على الكوربوس).
- الأصوات **الغناء/الملحّن** والكلام المستمر قد يُخفَض لأنها تشبه الموسيقى في الثبات.
- إعلان أي تحسّن لازم يكون بقياس من فحص \`quality\`.
