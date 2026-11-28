<div dir="rtl">

# مدير تنزيلات ثمرة — Thamara Download Manager

مدير تنزيلات متعدد الاتصالات على غرار IDM، مبني بالكامل بـ **هوية ثمرة البصرية v1.0** (الألوان، الخطوط، الشعار، الأيقونات، الحركة، الصوت التسويقي).
واجهة عربية أولاً (RTL) مع الإنجليزية، ووضعان فاتح وداكن.

> هذا مشروع مستقل: الاسم والشعار والأيقونات والنصوص كلها لثمرة، ولا يستخدم أي أصول من IDM.

## ما الذي يعمل (ومُختبَر آلياً — 39 اختباراً + اختبار الإضافة على Chromium)

**السرعة** — على رابط يحدّ كل اتصال بنحو 1MB/s (يحاكي الخوادم الحقيقية)، 8 اتصالات أسرع **≈9x** من اتصال واحد (قياس `npm test`).
على الـ loopback (بلا حدّ لكل اتصال) لا يوجد مكسب، وهذا متوقّع: المكسب الحقيقي يظهر حين يحدّ الخادم أو الشبكة كل اتصال. `node scripts/bench.js` يقيس الحالتين.
اتصالات keep-alive، وتجميع الكتابة بكتل 1MB، وتقسيم ديناميكي (أي اتصال ينتهي يقتسم أكبر جزء متبقٍّ).

**الاستئناف والمتانة**
- استئناف بعد الإيقاف أو إغلاق/انهيار التطبيق، مع التحقق من `If-Range`/ETag (لا يُدمج ملف تغيّر على الخادم).
- مراقب توقّف: اتصال لا يصل منه شيء يُعاد وصله لجزئه فقط.
- إعادة محاولة تلقائية بتأخير تصاعدي بعد الأخطاء المؤقتة (حالة «إعادة محاولة»)، واستئناف المنقطع عند تشغيل التطبيق.
- «تحديث عنوان التنزيل» عند انتهاء صلاحية الرابط (403/410) مع إبقاء الأجزاء، ويُقبل الرابط الجديد فقط إذا طابق الحجم والبصمة.
- خادم يرفض اتصالات إضافية (403/429/503) → ينخفض العدد تلقائياً ويكتمل التنزيل.
- فحص المساحة قبل الحجز، وخطأ واضح عند امتلاء القرص، والاستئناف ممكن بعد تفريغ المساحة.
- مرايا (Mirrors): عند فشل الرابط الأساسي يُكمل من رابط بديل لنفس الملف.
- إيقاف كل الاتصالات فوراً عند أي خطأ قاتل.

**الميزات**
- HTTP/HTTPS و**FTP** (حتى 32 اتصالاً، REST للاستئناف)، HLS (أفضل جودة، AES‑128، fMP4).
- طوابير متعددة + مجدول (أيام/بدء/إيقاف/إجراء عند الانتهاء مع عدّ تنازلي)، حد سرعة لكل تنزيل ولكل البرنامج.
- حسابات تلقائية لكل موقع، مصادقة Basic، Cookies/Referer/User-Agent، وكيل HTTP/HTTPS.
- تصنيف تلقائي لمجلدات، أسماء فريدة، دفعات `file[01-20].zip`، جامع مواقع، SHA‑256، أمر بعد الاكتمال.
- نافذة Drop Zone عائمة، مراقبة الحافظة، سحب وإفلات، أيقونة الصينية، إشعارات، شاشة البداية.

**إضافة المتصفح (MV3)**: التقاط التنزيلات (أنواع محددة أو **كل التنزيلات**)، استثناء مواقع، **Alt+نقرة** لتجاوز الالتقاط، كشف الفيديو مع تصفية أجزاء المشغّلات، زر عائم، **اختيار جودة HLS**، «تنزيل كل الروابط»، وتغذية «تحديث العنوان» تلقائياً. مُختبَرة على Chromium (Chrome/Edge). Firefox غير مُختبَر.
الجسر المحلي: `127.0.0.1` فقط + رمز اقتران + فحص Host/Origin.

## ما ليس موجوداً (بصراحة)

- **DASH (mpd)** وفيديو DRM؛ أي فيديو بمسارَي صوت وصورة منفصلين يحتاج ffmpeg للدمج (غير مُضمَّن).
- **استخراج الفيديو من مواقع محددة** (مثل يوتيوب): لا يوجد، ويثير مسائل شروط استخدام.
- FTPS/SFTP.
- كلمات مرور الحسابات تُحفظ نصاً في `settings.json` (لا تشفير).
- **حزم Windows/macOS لم تُبنَ ولم تُختبر هنا** (بيئة التطوير Linux)؛ تُبنى في GitHub Actions. نسخة Linux بُنيت وجُرّب تشغيلها.
- الإضافة لم تُرفع إلى المتاجر؛ تُحمَّل يدوياً.

## التشغيل

```bash
npm install
npm start            # تشغيل التطبيق
npm test             # اختبارات المحرك والجسر وHLS وFTP
npm run test:ext     # اختبار الإضافة على Chromium (يحتاج xvfb على Linux وتثبيت متصفح playwright: npx playwright install chromium)
npm run dist:linux   # AppImage + deb
```

## إضافة المتصفح

1. افتح `chrome://extensions` ← فعّل وضع المطوّر ← **Load unpacked** ← اختر مجلد `extension/`.
2. في التطبيق: **الخيارات ← المتصفح** وانسخ رمز الاقتران.
3. في خيارات الإضافة الصق الرمز واضغط «حفظ واختبار الاتصال».

## الهيكل

```
engine/      محرك التنزيل (Node خالص بلا اعتماديات): download, manager, probe, hls, bridge, grabber…
app/         عملية Electron الرئيسية (IPC، الصينية، الحافظة، الجسر)
ui/          الواجهة (HTML/CSS/JS بلا بناء) + الخطوط المحلية IBM Plex / Plus Jakarta
extension/   إضافة المتصفح MV3
assets/      الشعار والأيقونات (png/ico/icns) — مولّدة بـ scripts/build-icons.js
test/        اختبارات node:test مع خادم اختبار (Range، قطع اتصال، تغيّر الملف…)
```

## الهوية

القيم مأخوذة حرفياً من الدليل: الألوان `#143326 / #C85A32 / #A84320 / #F7F5F0 / #121916`، الداكن `#0C1411 / #15221C / #F2EFE9 / #E37850`،
الخطوط IBM Plex Sans Arabic + Plus Jakarta Sans + IBM Plex Mono (للأرقام)، سلّم الأحجام من الجدول، أيقونات 24px بسمك 1.75 ونقطة تيراكوتا واحدة، حركة الشعار 2.0 ثانية بمنحنى `cubic-bezier(0.22, 1, 0.36, 1)`.

</div>

---

## English summary

**Thamara Download Manager** is an IDM-style multi-connection download manager built in the Thamara brand identity (Electron + a dependency-free Node engine + MV3 browser extension).
Implemented and tested: segmented downloads with dynamic segmentation, resume (including after restart, with ETag/If-Range validation), single-connection fallback, speed limits, categories, queue, scheduler, batch patterns, HLS (AES-128), checksum verification, secure localhost bridge with pairing token, browser extension (download capture, media sniffing, context menu).
Not implemented: FTP, DASH/DRM, multiple queues, mirrors, standalone drop-zone window. Windows/macOS installers are configured in CI but were not built here.
