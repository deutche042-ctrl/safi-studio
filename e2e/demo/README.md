# e2e/demo — فيديوهات الدعاية (WP4)

تُبنى على CI فقط. `make.mjs`:

1. يرسم كروت عربية (قبل/بعد + إعلان) بالمتصفح (shaping عربي صحيح).
2. يصوّر واجهة الإضافة (رئيسية/إعدادات/A-B).
3. يجمّع MP4 + GIF بـffmpeg، وصوت قبل/بعد من ناتج فحص `quality`
   (`ci/eval/out/speech_with_full_music/{mix,wet}.wav`).

الناتج في `e2e/out/` ويُرفع كـartifact `promo-videos` ويُرفَق مع الـRelease.
التشغيل: `xvfb-run -a node demo/make.mjs` (cwd = e2e).
