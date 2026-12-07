# 09 — lookahead والمزامنة

## المشكلة

الفصل الحقيقي يحتاج صوتًا مستقبليًا. `tabCapture` يعطي الصوت الحالي فقط.
إذا أخرنا الصوت، يفقد الفيديو التزامن. الحل يعتمد على الموقع.

## المسارات

### A. MSE lookahead (YouTube/مواقع مشابهة)

- content script في `MAIN` world عند `document_start`.
- اعتراض `MediaSource.prototype.addSourceBuffer` و`SourceBuffer.appendBuffer`.
- نسخ الـchunks قبل تمريرها للأصل.
- فك التشفير بـ WebCodecs `AudioDecoder`.
- إعادة تشكيل 48kHz.
- معالجة 30–100s ahead.
- مزامنة مع ساعة الفيديو بـ cross-correlation كل 5s.
- لا تأخير دائم.
- بداية 1–3s.

**مخاطر:**
- يحتاج host access لمواقع محددة.
- site-specific demuxers.
- YouTube ToS/حقوق.
- قد يتعطل مع تحديث الموقع.
- لا يعمل مع DRM/EME.

### B. tabCapture + pre-roll

- أي موقع.
- نوقف الفيديو عبر content script.
- نعرض أنيميشن 1–3s.
- نعالج أول chunk.
- نكمل.
- بعدها المحرك لازم يواكب الزمن الحقيقي (RTF < 1).
- إذا لم يواكب → listening mode.

### C. Listening mode

- تأخير 2–5s.
- مناسب للبودكاست/الموسيقى/المحاضرات.
- غير مناسب للـ lip-sync.
- يظهر تحذير واضح.

## المزامنة

- مرجع: `video.currentTime`.
- AudioContext `currentTime`.
- cross-correlation كل 5s.
- إعادة تثبيت عند فرق >45ms.
- fade 10–20ms عند الإصلاح.
- لا قطع.

## الأنيميشن

- يظهر فقط عند التجهيز.
- 1–3s في MSE.
- progress حقيقي، لا وهمي.
- قابل للتخطي.
- إذا فشل → الصوت الأصلي.

## القانون

- MSE interception يحتاج مراجعة قانونية.
- لا DRM circumvention.
- لا تحميل.
- blocklist.
- شفافية في الواجهة.

## القرار

- T3 يبدأ بـ MSE lookahead على YouTube.
- باقي المواقع: tabCapture + pre-roll/listening.
- أي فشل → T2/T1.
