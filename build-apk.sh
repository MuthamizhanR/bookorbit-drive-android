#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ ! -d "$ROOT_DIR/bookorbit-src" ]; then
  git clone --depth 1 https://github.com/bookorbit/bookorbit.git "$ROOT_DIR/bookorbit-src"
fi

echo "==> Applying BookOrbit Google Drive & Android screen-ratio overlay..."
cp -r "$ROOT_DIR/drive-overlay/client/." "$ROOT_DIR/bookorbit-src/client/"

echo "==> Installing @bookorbit/types and client dependencies..."
cd "$ROOT_DIR/bookorbit-src"
pnpm --filter @bookorbit/types --filter client install --no-frozen-lockfile

echo "==> Building @bookorbit/types and BookOrbit Vue 3 client..."
cd "$ROOT_DIR/bookorbit-src/packages/types"
node ../../client/node_modules/typescript/bin/tsc -p tsconfig.json
BOOKORBIT_ANDROID=1 node ../../client/node_modules/vite/bin/vite.js build ../../client

echo "==> Packaging web bundle into Android assets..."
rm -rf "$ROOT_DIR/android-app/app/src/main/assets/www"
mkdir -p "$ROOT_DIR/android-app/app/src/main/assets/www"
cp -r "$ROOT_DIR/bookorbit-src/client/dist/." "$ROOT_DIR/android-app/app/src/main/assets/www/"

echo "==> Compiling Android APK..."
cd "$ROOT_DIR/android-app"
gradle :app:assembleDebug --no-daemon

echo "==> Done! APK: $ROOT_DIR/android-app/app/build/outputs/apk/debug/app-debug.apk"
