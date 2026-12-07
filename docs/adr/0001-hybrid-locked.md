# ADR 0001 — قرار Hybrid (P0، موقّع)

- **الحالة:** Accepted / Locked
- **التاريخ:** 2026-12-07
- **المرجع:** `plans/adr/0006-hybrid-locked.md`

## القرار

1. **Shell:** Safi/NoMusic (tabCapture + offscreen + AudioWorklet + popup + fail-open).
2. **المحرك:** C++20 → WASM SIMD (Q-DSP) جديد في `engine/`.
3. **FastEnhancer:** binary جاهز كما هو.
4. **MRX int8:** اختياري، YouTube/MSE فقط، ≤500MB.
5. **الواجهة:** JS/HTML/CSS؛ لا TypeScript للمحرك.

## الثوابت

- سقف 500MB لكل طبقة/موديل؛ ما فوقه مرفوض ولا يُذكر.
- موديلات <6.5/10 مرفوضة.
- لا بناء/اختبار/benchmark محلي؛ كل شيء على GitHub Actions.
- لا remote code، لا تيليمترية، لا backend.
- fail-open دائم: أي فشل يعيد الصوت الأصلي.
- لا لمس `C:\Users\Mahmoud\Desktop\safi`.
- Chrome/Edge فقط الآن.

## المرفوض

fork كامل لـ Sakina/Musicless، البناء من الصفر، أي موديل خارج السقف،
Rust/TypeScript جديد للمحرك، وموديل خطة Claude الأساسي (السقف/الرخصة).

## الأثر

- P1 يبني فقط الأساس: repo + CI + CMake + FFT + اختبارات.
- P2 يبدأ STFT/iSTFT وOverlap-Add على هذا الـABI.
