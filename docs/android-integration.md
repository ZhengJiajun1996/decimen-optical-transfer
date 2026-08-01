# Android receiver integration

The lowest-risk Android implementation reuses the tested web receiver and
bundles its production assets inside an APK. A native camera/decoder port can
replace it later without changing protocol V2.

## Recommended WebView wrapper

1. Run `npm run build` and copy the resulting static assets into
   `app/src/main/assets/www/`.
2. Load `receive/index.html` through AndroidX `WebViewAssetLoader` at:

   ```text
   https://appassets.androidplatform.net/assets/www/receive/index.html
   ```

   Do not use `file://`; the synthetic HTTPS origin preserves the same-origin
   and secure-context behavior required by modules, workers, WASM, and camera
   APIs.
3. Declare `android.permission.CAMERA`, request it when the user starts a scan,
   and attach a `WebChromeClient`.
4. In `onPermissionRequest`, verify the request origin and grant only
   `PermissionRequest.RESOURCE_VIDEO_CAPTURE`. Do not grant every requested
   resource blindly.
5. Keep JavaScript, DOM storage, WebAssembly, and Web Worker support enabled.
6. Do not request the Android Internet permission if the APK must be provably
   offline after installation.

## Saving the reconstructed file

The browser receiver currently creates a `blob:` URL and an HTML download
link. WebView download handlers do not reliably persist `blob:` URLs. The APK
should provide a small native save bridge:

1. After SHA-256 verification, ask the user for a destination with
   `ACTION_CREATE_DOCUMENT` using the sanitized filename and MIME type.
2. Transfer bytes from JavaScript to native code in bounded chunks using a
   restricted, origin-checked bridge or WebMessagePort.
3. Write to the returned content URI incrementally.
4. Report completion back to the page and release the in-memory container.

Avoid one giant Base64 string because it adds roughly 33% payload size plus
multiple full-memory copies.

## Production-hardening path

For larger files or lower power consumption, replace the WebView capture loop
with CameraX `ImageAnalysis` and a native ZXing-C++ binding, then port the V2
frame parser and LT decoder to Kotlin or Rust. Cross-language conformance tests
must use captured V2 frames produced by the TypeScript implementation so the
robust-soliton distribution and PRNG remain bit-identical.

This repository does not currently include an Android Gradle project. Add it
only in an environment with a pinned Android SDK/Gradle toolchain so the APK,
camera permission flow, and file-save bridge can be built and device-tested.
