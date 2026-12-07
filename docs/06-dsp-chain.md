# 06 — سلسلة Q-DSP

## الهدف

فصل تقريبي عالي الجودة للموسيقى عن الكلام، بدون موديل، تحت 500MB.
التقييم من 10 فقط. لا dB.

## السلسلة

```
input L/R
→ DC blocker + HPF 90Hz
→ STFT 1024/256 (sqrt-Hann, 75% overlap)
→ per-bin spatial analysis (pan, coherence, phase)
→ center mask C (smoothed)
→ HPSS (median time/freq)
→ modulation mask (magnitude CV over ~165ms)
→ sparse quantized NMF (optional Full)
→ Wiener/MMSE gate (profile floor)
→ harmonic comb (pitch-guided)
→ transient/consonant override
→ voice loudness matching (mid path, cap 3x)
→ reconstruct: C·M·makeup ± g_s(f)·S
→ iSTFT overlap-add
→ limiter → optional safe ducking
→ output
```

## 1. التحليل الستيريو

لكل bin k وframe m:

- `p = (|L|-|R|) / (|L|+|R|+eps)` — pan.
- `c = 2|L||R| / (|L|²+|R|²+eps)` — magnitude coherence.
- `rho = Re(L·conj(R)) / (|L||R|+eps)` — phase coherence.

الماسك المركزي:

`C = exp(-(p/σp)²) · c^γ · ((1+max(0,rho))/2)^η`

القيم: σp=0.30، γ=1.5، η=0.75.

التنعيم: 3–5 bins، attack 8ms، release 80ms.

## 2. gain الجانب

`g_s(f)` خطي:

| النطاق | g_s |
|---|---|
| <120Hz | 0.55 |
| 150Hz–5kHz | 0.12 |
| 6–8kHz | 0.40 |
| >10kHz | 0.80 |

الإخراج: `C·M + g_s·S` و`C·M - g_s·S`.

## 3. HPSS

- `H = median_time(V, 31)`.
- `P = median_freq(V, 31)`.
- `Mh = H² / (H² + (1.5P)² + eps)`.
- `Mp = 1 - Mh`.
- كتم percussion فقط في 120Hz–6kHz.
- transient override: أثناء الهجوم، ارفع gain إلى 0.7 على الأقل في 2–8kHz.

## 4. Sparse NMF مكمّم

- قواميس 4-bit/8-bit.
- `V ≈ W H`، `W` ثابت، `H` warm-started.
- 3 iterations/frame.
- KL divergence.
- mask: `Vs²/(Vs²+Vm²+eps)`.
- اختياري في T1، أساسي في T3 software.

## 5. Harmonic comb

- pitch tracking YIN كل 20ms.
- إذا voiced: احتفظ بالبins حول `k·f0` ±4%.
- فقط <3.5kHz.
- لا تلمس الحروف 4–8kHz.

## 6. Wiener/MMSE

- `N` من minima statistics على 1.5s.
- `G = max(floor, xi/(1+xi))`.
- floor خطي 0.12.
- تنعيم: attack 8ms، release 120ms.

## 7. Transient

- spectral flux.
- إذا attack: قلل الكتم في 2–8kHz لمدة 20–50ms.
- لا تقطع نهايات الكلمات.

## 8. Ducking

- VAD سلبي 1.0s → عمق قابل للضبط (افتراضي متوقف).
- ملاحظة: كاشف «الصوت» مبني على تعديل الاتساع (modulation)، لذلك الموسيقى
  المركزية الإيقاعية قد تُعامَل كصوت ويبقى الـducking متحفظًا (لا يخفض).
- attack 30ms، release 150ms.
- strict: 0.
- hybrid: 0.5.

## 8. Limiter

- سقف 0.89 خطي.
- soft clip.
- makeup على مسار الـmid فقط بسقف 3.0 خطي (+9.5dB تقريبًا) لتعويض الكتم.

## المعاملات

| المعامل | القيمة |
|---|---|
| N_FFT | 1024 |
| HOP | 256 |
| Window | sqrt-Hann |
| σp | 0.30 |
| γ | 1.5 |
| η | 0.75 |
| HPSS Kt | 31 |
| HPSS Kf | 31 |
| HPSS power | 2 |
| HPSS margin | 1.5 |
| NMF rank | 48/64 |
| NMF iters | 3 |
| Wiener floor | 0.22 (balanced) / 0.15 (strong) / 0.30 (natural) |
| Minima window | تقريبي: تتبّع ضوضاء سريع الهبوط/بطيء الصعود |
| Duck depth | 1.0 = متوقف (افتراضي)؛ 0.1–1.0 قابل للضبط من الإعدادات |
| Limiter ceiling | 0.89 |
| Makeup cap | 3.0 (mid فقط) |
| Modulation CV | (cv − 0.05) / 0.20 |

## الجودة المتوقعة

- جانبي: 7.0–8.0/10.
- مركزي: 4.5–7.5/10 (يعتمد على الطبقة).
- طبيعية: 8.0/10.
- وضوح: 8.0–8.8/10.
- أرتيفاكت: 7.5–8.3/10.

## حدود صادقة

- مركز/مونو لا يُفصل بالكامل.
- NMF قد يضيف warble.
- HPSS قد يطمس الحروف لو النافذة طويلة.
- REPET يفشل على الموسيقى غير المتكررة.
- أي ادعاء >8.5/10 بدون موديل مرفوض.
