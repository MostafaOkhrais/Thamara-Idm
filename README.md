<div dir="rtl">

# مدير تنزيلات ثمرة — Thamara Download Manager

مدير تنزيلات متعدد الاتصالات على غرار IDM، مبني بالكامل بـ **هوية ثمرة البصرية v1.0** (الألوان، الخطوط، الشعار، الأيقونات، الحركة، الصوت التسويقي).
واجهة عربية أولاً (RTL) مع الإنجليزية، ووضعان فاتح وداكن.

> هذا مشروع مستقل: الاسم والشعار والأيقونات والنصوص كلها لثمرة، ولا يستخدم أي أصول من IDM.

## ما الذي يعمل (ومُختبَر)

| الميزة | الحالة |
|---|---|
| تنزيل متعدد الأجزاء (حتى 32 اتصالاً) مع **تقسيم ديناميكي** عند انتهاء أي اتصال | ✅ اختبارات آلية |
| الاستئناف بعد الإيقاف أو إغلاق/انهيار التطبيق، مع تحقق `If-Range`/ETag (لا يُدمج ملف تغيّر على الخادم) | ✅ |
| الرجوع لاتصال واحد عند غياب دعم Range أو طول مجهول، والتراجع عن عدد الاتصالات عند 429/503 | ✅ |
| إعادة المحاولة مع تأخير تصاعدي، إعادة التوجيه، مصادقة Basic، Cookies/Referer/User-Agent، وكيل HTTP/HTTPS | ✅ (الوكيل عبر الكود، بلا اختبار آلي) |
| حد السرعة لكل تنزيل ولكل البرنامج | ✅ |
| التصنيف التلقائي حسب النوع إلى مجلدات، وأسماء ملفات فريدة، تسمية من `Content-Disposition` (UTF-8) | ✅ |
| الطابور (تنزيلات متزامنة قابلة للضبط)، المجدول (أيام/وقت بدء/إيقاف/إجراء عند الانتهاء: إغلاق، سكون، إيقاف تشغيل مع عدّ تنازلي) | ✅ المنطق مُختبَر؛ أوامر الطاقة غير مُنفَّذة في الاختبار |
| تنزيل دفعات بنمط `file[01-20].zip` و `[a-f]` | ✅ |
| جامع المواقع (زحف بعمق وفلتر امتدادات) | ✅ أساسي |
| فيديو HLS (m3u8): اختيار أفضل جودة، تشفير AES‑128، fMP4 | ✅ أساسي (بلا استئناف) |
| التحقق من SHA‑256 (عند الاكتمال أو عند الطلب) وأمر ما بعد الاكتمال (فحص فيروسات مثلاً) | ✅ |
| إضافة متصفح (MV3): التقاط التنزيلات، قائمة «التنزيل باستخدام ثمرة»، كشف الفيديو، زر عائم | ✅ مُختبَرة آلياً على Chromium فعلي (Chrome/Edge). **Firefox غير مُختبَر** (يتطلب منح أذونات المضيف يدوياً) |
| جسر محلي آمن: `127.0.0.1` فقط + رمز اقتران + فحص Host/Origin | ✅ |
| مراقبة الحافظة، السحب والإفلات، أيقونة الصينية، الإشعارات، شاشة البداية (ثانيتان) | ✅ |

## ما ليس موجوداً بعد (بصراحة)

- بروتوكول **FTP**، وصفحة **DASH (mpd)**، وفك تشفير DRM.
- طوابير متعددة (يوجد طابور واحد)، ومدير كلمات المرور لكل موقع، وروابط المرايا، و«تحديث الرابط».
- نافذة «Drop Zone» العائمة المستقلة (السحب والإفلات يعمل على نافذة البرنامج).
- **حزمة Windows/macOS لم تُبنَ ولم تُختبر هنا** (بيئة التطوير Linux). إعداد البناء جاهز في `.github/workflows/build.yml` ويبني `.exe` و`.dmg` على أجهزة GitHub. نسخة Linux (AppImage) بُنيت وجُرّب تشغيلها.
- الإضافة لم تُرفع إلى متاجر Chrome/Firefox؛ تُحمَّل يدوياً (انظر أدناه).

## التشغيل

```bash
npm install
npm start            # تشغيل التطبيق
npm test             # اختبارات المحرك والجسر وHLS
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
