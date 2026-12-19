# BookOrbit Drive for Android (Phone & Tablet)

Native Android build of [**BookOrbit**](https://github.com/bookorbit/bookorbit) preserving **100% of BookOrbit's authentic Vue 3 UI, themes, fonts, and built-in readers**, while replacing the self-hosted NestJS + PostgreSQL server with a **Local-First IndexedDB + Google Drive Storage Server** — adapted for Android Phone (`9:20`) and Tablet (`16:10` / `4:3`) screen ratios.

## Highlights
- **Zero UI Redesign:** Exact BookOrbit Vue 3 UI, Tailwind v4 themes, Accent/Glow/Surface pickers, Fraunces/Inter typography, and built-in EPUB, PDF (`@embedpdf/vue`), CBZ, and Audiobook (`howler`) readers.
- **Google Drive as Storage Server:**
  - Stores books in `BookOrbit/books/`, covers in `BookOrbit/covers/`, and synced library/progress/bookmarks/annotations in `BookOrbit/bookorbit-library.json`.
  - Resumable uploads for large files (`>5 MB`), Drive Changes API delta sync, and Phone ↔ Tablet reading-position merge.
  - Auto-discovers `.epub`, `.pdf`, `.cbz`, `.m4b`, `.mp3` files dropped directly into `BookOrbit/books/` on Google Drive.
  - 100% offline reading via local IndexedDB cache.
- **Android Phone & Tablet Native Enhancements:**
  - Edge-to-edge `WindowInsetsCompat` CSS inset injection (`--android-inset-*`) and rotation-safe `configChanges`.
  - **Android App Shortcuts** (long-press the BookOrbit icon): *Google Drive* (OAuth2 PKCE / token connect), *Sync Drive*, and *Import Book*.
  - **Open With / Share to BookOrbit** for `.epub`, `.pdf`, `.cbz`, `.m4b`, `.mp3`.
  - **Hardware Volume-Button Page Turns** inside the reader & automatic **Reading WakeLock**.

## Project Structure
- `android-app/` — Native Kotlin Android project (`com.bookorbit.drive`, SDK 35, `WebViewAssetLoader`, Chrome Custom Tabs OAuth2 PKCE).
- `drive-overlay/` — Surgical overlay applied on top of upstream `bookorbit/bookorbit` (`client/src/lib/drive-backend/*`, `client/src/assets/android-ratios.css`, `socket.ts`, `main.ts`, `index.html`, `vite.config.ts`).
- `build-apk.sh` — Reproducible end-to-end build script.
- `docs/NIM_ARCHITECTURE_BLUEPRINT.md` — Full NVIDIA NIM architectural audit & migration blueprint.

## Quick Build
```bash
bash build-apk.sh
```
Output APK: `android-app/app/build/outputs/apk/debug/app-debug.apk`
