# Publishing the Thamara browser extension

Browsers do not allow silent installation of arbitrary extensions. Real automatic installation therefore needs two things only the
maintainer can do (developer accounts): **publish to the stores**, then (optionally) let the app/installer force-install from them.

## 1. Build the store packages
```bash
npm run ext:build      # dist/extension/thamara-dm-chrome.zip  and  thamara-dm-firefox.xpi
npx web-ext lint --source-dir dist/extension/firefox   # 0 errors expected
```

## 2. Publish
| Store | What to do |
|---|---|
| Chrome Web Store (also used by Brave) | Create a developer account (one-time fee), upload `thamara-dm-chrome.zip`, paste the text below. |
| Microsoft Edge Add-ons | Upload the same Chrome zip at partner.microsoft.com. |
| Firefox (AMO) | Upload `thamara-dm-firefox.xpi`; or sign it as *unlisted* (self-distributed) with `web-ext sign`. |
| CI | `.github/workflows/publish-extension.yml` does the Chrome upload and the AMO signing when the repository secrets exist: `CHROME_EXTENSION_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN`, `AMO_JWT_ISSUER`, `AMO_JWT_SECRET`. |

## 3. Turn on one-click install in the app
Put the published ids/URLs in `extension/store.json` (`chrome.id`, `edge.id`, `firefox.xpi`, …). The app's
**Options → Browser** page then force-installs the extension through an administrator policy
(Windows registry / Linux managed-policy file / Firefox `distribution/policies.json`). macOS has no unmanaged policy route: the store page is opened instead.
The extension pairs with the app by itself (a one-click approval dialog inside the app), so there is no token to copy.

## Store listing text
**Name:** Thamara Download Manager — ثمرة
**Summary (EN):** Send downloads and videos to Thamara Download Manager: faster multi-connection downloads with resume.
**Summary (AR):** أرسل التنزيلات والفيديوهات إلى مدير تنزيلات ثمرة: تنزيل أسرع متعدد الاتصالات مع الاستئناف.

**Single purpose:** hand downloads and detected media from the browser to the locally installed Thamara Download Manager app.

**Permission justifications**
- `downloads` — detect a browser download and cancel it so the app can download it instead.
- `cookies`, `<all_urls>` — pass the site's own cookies/referrer to the app so authenticated downloads work.
- `webRequest` — detect video/audio streams (m3u8/mpd/mp4) on the current tab to offer them for download.
- `contextMenus`, `tabs` — "Download with Thamara" menu entries and the per-tab media list.
- `storage`, `alarms` — keep the pairing token and retry pairing while the app is not running.

## Privacy policy (publish this text at a public URL)
Thamara Download Manager's extension sends data **only to the Thamara app running on your own computer (127.0.0.1)**: the URL you are
downloading, its referrer, the cookies of that site and your browser's user-agent, so the app can download the same file with your session.
It has no servers, no analytics, no ads and sends nothing over the internet. Pairing uses a random token stored in the extension's local storage.
You can remove all stored data by uninstalling the extension.
