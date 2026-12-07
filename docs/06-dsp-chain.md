# 06 — سلسلة Q-DSP

## الهدف

فصل تقريبي عالي الجودة للموسيقى عن الكلام، بدون موديل، تحت 500MB.
التقييم من 10 فقط. لا dB.

> **WP2 (v0.3):** استُبدل الاعتماد على الماسك المركزي + Wiener gate بماسك
> **خلفية موسيقية طويلة المدى** (median 1.2s) + سياسة باند + كشف percussion.
> الأرقام قبل/بعد تُقاس في فحص \`quality\` (docs/13-evaluation.md).

## السلسلة

\`\`\`
input L/R
→ DC blocker + HPF 90Hz
→ STFT 1024/256 (sqrt-Hann, 75% overlap)
→ per-bin mag: mid (L+R)/2 , side (L-R)/2
→ HPSS (median time 31 / freq 31)         → harmonic H , percussive = 1-H
→ long-window magnitude median (~1.2s)    → music bed B_mid, B_side
→ music mask:
     stationary = min(mag,B) / max(mag,B)        (≈1 for sustained music)
     percussion = (1-H) · percussive_weight(hz)  (drums low/mid)
     musicmask  = max(stationary, percussion) · (1 - mod_weight·modulation)
→ keep = clamp(1 - music_weight(hz,profile)·musicmask , floor, 1)
→ transient/consonant override (2-8kHz attack → keep ≥ 0.7)
→ attack/release smoothing (8ms / 120ms)
→ voice loudness matching (mid only, cap 3x)
→ reconstruct: mid·keep_mid·makeup ± side·keep_side·side_scale
→ iSTFT overlap-add
→ limiter → optional safe ducking → output
\`\`\`

## 1. التحليل الستيريو

- mid = (L+R)/2 ، side = (L-R)/2 لكل bin.

## 2. ماسك الخلفية الموسيقية (WP2)

- \`B[k]\` = **median طويل المدى** لمقدار الـbin على نافذة ~1.2s، يُحدَّث كل 4 hops.
  الموسيقى المستمرة/المتكررة بتقعد عند مستواها؛ الكلام متقطع لكل bin فـmedian بتاعه
  واطي → الفرق ده هو الفاصل.
- \`stationary = min(mag,B)/max(mag,B)\` ∈ [0,1]: ≈1 لما الـbin مستقر (موسيقى)، ≈0 للكلام.
- **percussion = (1 - H)·percussive_weight(hz)**: يكشف الكيك/سنير/هاي-هات (اللي الـmedian
  مش بيمسكها لأنها transients) وبتركّز في الترددات الواطية.
- \`musicmask = max(stationary, percussion)\`، مضروب في حماية مبنية على modulation
  (الكلام المتقطع عنده CV عالي → يقلل الـmusicmask).

## 3. سياسة الباند music_weight(hz)

| النطاق | w |
|---|---|
| <120Hz | 0.95 |
| 120–500Hz | 0.80–0.90 |
| 500–2kHz | 0.58 |
| 2–6kHz | 0.40 (حماية الحروف) |
| 6–9kHz | 0.33 |
| >12kHz | 0.15 (احتفاظ بالهواء) |

- \`keep = clamp(1 - w·music_scale·musicmask, floor, 1)\`.
- **floor** = أرضية الحفاظ (الملفات: balanced 0.10 / strong 0.06 / natural 0.18).

## 4. HPSS

- \`H = median_time(V,31)\`، \`P = median_freq(V,31)\`، \`Mh = H²/(H²+(1.5P)²)\`.
- يُستخدم للكشف عن percussion فقط (لا يُطبّق كـgate على الكلام مباشرة).

## 5. Transient / الحروف

- spectral flux > 0.35 → transient_hold ~30ms.
- أثناء الهجوم في 2–8kHz: keep لا يقل عن 0.7 (حماية الحروف).

## 6. Level matching

- على مسار الـmid فقط: الهدف إرجاع مستوى الكلام لمستوى الدخل، بسقف 3.0، بثابت 300ms.
- يتفعّل فقط لما \`presence > 0.1\` (كلام موجود).

## 7. Ducking

- VAD سلبي 1.0s → العمق القابل للضبط (افتراضي متوقف = 1.0).
- attack 30ms، release 150ms. مبني على تعديل الاتساع (modulation).

## 8. Limiter

- سقف 0.89 خطي + soft clip. wet_gain = duck·1.25.

## البروفايلات

| Profile | mod_weight | floor | side_scale | music_scale |
|---|---|---|---|---|
| balanced (0) | 0.35 | 0.10 | 1.00 | 1.00 |
| strong music (1) | 0.15 | 0.06 | 0.70 | 1.15 |
| natural (2) | 0.75 | 0.18 | 1.50 | 0.75 |

## المعاملات

| المعامل | القيمة |
|---|---|
| N_FFT / HOP | 1024 / 256 |
| نافذة الخلفية | 56 frame × 4 hops (~1.2s) |
| HPSS | 31 frame × 31 bin، margin 1.5 |
| modulation CV | (cv − 0.05) / 0.20 |
| limiter ceiling | 0.89 |
| makeup cap | 3.0 (mid فقط) |
| duck depth | 1.0 = متوقف (افتراضي) |

## حدود صادقة

- الموسيقى **المركزية المستمرة/المتكررة** (باد/باس/لوب) والـpercussion بتتحذف بقوة.
- الموسيقى **اللحنية غير المتكررة والغناء** صعب فصلها بدون موديل (الـmedian بيمسكها
  جزئيًا فقط) — ده حد معروف في T1.
- الكلام المستمر (vowels طويلة/غناء) قد يُخفَّض بسبب طبيعته شبه المستقرة.
- أي ادعاء >8.5/10 بدون موديل مرفوض.
