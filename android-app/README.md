# BookOrbit Drive for Android (Phone & Tablet)

Native Android wrapper hosting the **exact, unmodified BookOrbit Vue 3 UI & theme** (`client/`), replacing the self-hosted NestJS/PostgreSQL backend with a **Local-First IndexedDB + Google Drive REST API v3 Storage Server Engine**.

## Key Features
- **100% Original BookOrbit UI & Theme**: Zero UI redesign. Preserves all themes, accents, surface/glow settings, Fraunces/Inter typography, and built-in EPUB, PDF (`@embedpdf/vue`), CBZ, and Audiobook (`howler`) readers.
- **Phone & Tablet Screen-Ratio Adaptation**: Edge-to-edge `WindowInsetsCompat` CSS inset injection (`--android-inset-*`), `100dvh` viewport normalization, and `configChanges` orientation preservation for Phone (9:20 portrait) and Tablet (16:10 / 4:3 landscape & portrait / Samsung DeX).
- **Google Drive Storage Server**:
  - Stores books in `BookOrbit/books/`, covers in `BookOrbit/covers/`, and synced library/progress/bookmarks/annotations in `BookOrbit/bookorbit-library.json`.
  - Resumable uploads for large EPUB/PDF/CBZ/M4B files (>5 MB).
  - Auto-discovers new book files dropped directly into `BookOrbit/books/` on Google Drive.
  - Phone ↔ Tablet reading position merge & Drive Changes API delta sync.
  - 100% offline reading via local IndexedDB blob cache.
- **Native Android Enhancements**:
  - **OAuth2 PKCE** via Chrome Custom Tabs (`com.bookorbit.drive://oauth2redirect`) — accessible via Android App Shortcut **Google Drive** (long-press the BookOrbit app icon).
  - **Open With / Share to BookOrbit** intent filters for `.epub`, `.pdf`, `.cbz`, `.m4b`, `.mp3`.
  - **Hardware Volume-Button Page Turns** when reading.
  - **Automatic Reading WakeLock** (`FLAG_KEEP_SCREEN_ON`) while inside `/reader/*`.

## Build On-Device (Android ARM64)
```bash
GRADLE_USER_HOME=/data/user/0/com.agy/files/.gradle_custom \
JAVA_HOME=/data/user/0/com.agy/files/usr/lib/jvm/java-17-openjdk \
ANDROID_HOME=/data/user/0/com.agy/files/android-sdk \
GRADLE_OPTS="-Djava.io.tmpdir=/data/user/0/com.agy/files/tmp -Dorg.gradle.native=false" \
gradle :app:assembleDebug --no-daemon
```
