# تجربة Safi Studio

## 1. نزّل الحزمة

- **Release (مستحسن):** افتح <https://github.com/deutche042-ctrl/safi-studio/releases> ونزّل
  `safi-studio-extension.zip` + `safi-studio-extension.zip.sha256`.
- **أو من Actions:** افتح آخر run ناجح → Artifacts → `safi-studio-extension`.

تحقق من الملف (اختياري):

```bash
sha256sum -c safi-studio-extension.zip.sha256
```

## 2. ثبّتها في Chrome/Edge

1. فك ضغط `safi-studio-extension.zip` — هيطلع فولدر `safi-studio-extension`.
2. افتح `chrome://extensions` (أو `edge://extensions`).
3. شغّل **Developer mode**.
4. اضغط **Load unpacked** واختار فولدر `safi-studio-extension` (اللي جواه `manifest.json`).
5. ثبّت الأيقونة على الشريط.

> Chrome ≥116. الإضافة تشتغل على أي تاب غير محمي بـDRM.

## 3. الاستخدام

1. افتح فيديو/تاب فيه كلام + موسيقى.
2. اضغط أيقونة Safi Studio → **تشغيل**.
3. الحالة:
   - **شغال** = المعالجة تعمل.
   - **وضع آمن — الصوت الأصلي** = فشل ما، رجع الصوت الأصلي بدون كتم.
4. **إيقاف** يرجع كل حاجة.

## 4. حدود النسخة الحالية

- T1 Q-DSP فقط: بدون FastEnhancer وبدون موديل MRX (اختياري، لاحقًا).
- الصوت بيتم عبر offscreen؛ التاب نفسه بيبقى مكتوم أثناء الالتقاط (طبيعي).
- مواقع DRM (Netflix/Prime/Disney/Spotify…) مرفوضة برسالة واضحة.
- أول ~40ms بعد التشغيل صمت/ramp (زمن المحرك 1024 frame).

## 5. تشخيص سريع

| المشكلة | السبب المتوقع |
|---|---|
| «الصوت محمي (DRM)» | تاب DRM؛ الإضافة لا تتجاوزه. |
| «المحرك غير محمّل» | الحزمة ناقصة `engine/safi_dsp.mjs` — نزّل من Release مش من المصدر. |
| «وضع آمن» بعد التشغيل | فشل pipeline؛ الصوت الأصلي شغال. |
| مفيش صوت خالص | جرّب إيقاف/تشغيل، أو أعد تحميل التاب. |
