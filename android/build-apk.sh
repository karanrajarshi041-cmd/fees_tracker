#!/bin/bash
# Build the Tuition Tracker APK without Android Studio or Gradle.
# Needs: JDK 11+, Android SDK build-tools 34 + platform 34 (or just `sdkmanager`).
#
#   ANDROID_HOME=~/Android/Sdk ./build-apk.sh
#
# Produces ./TuitionTracker.apk (debug-signed — fine for installing on your own phone).
set -e
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
BT="$SDK/build-tools/34.0.0"
PLATFORM="$SDK/platforms/android-34/android.jar"
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/app/src/main"
OUT="$HERE/build-manual"
KS="${KEYSTORE:-$HERE/debug.keystore}"
PKG=com.tuitiontracker.app

[ -x "$BT/aapt2" ] || { echo "aapt2 not found in $BT — install build-tools;34.0.0"; exit 1; }
[ -f "$PLATFORM" ] || { echo "android.jar not found — install platforms;android-34"; exit 1; }

rm -rf "$OUT" && mkdir -p "$OUT/compiled" "$OUT/gen" "$OUT/classes" "$OUT/dex"

echo "[1/6] compiling resources"
"$BT/aapt2" compile --dir "$SRC/res" -o "$OUT/compiled/res.zip"

echo "[2/6] linking resources"
# AGP keeps the package in build.gradle (namespace); the raw tools want it in the manifest
sed 's|<manifest xmlns:android="http://schemas.android.com/apk/res/android">|<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="'"$PKG"'">|' \
  "$SRC/AndroidManifest.xml" > "$OUT/AndroidManifest.xml"
"$BT/aapt2" link -o "$OUT/base.apk" \
  -I "$PLATFORM" \
  --manifest "$OUT/AndroidManifest.xml" \
  -R "$OUT/compiled/res.zip" \
  --java "$OUT/gen" \
  --min-sdk-version 24 --target-sdk-version 34 \
  --version-code 1 --version-name "1.0" \
  --auto-add-overlay

echo "[3/6] compiling Java"
find "$SRC/java" "$OUT/gen" -name "*.java" > "$OUT/sources.txt"
javac -encoding UTF-8 -source 11 -target 11 -nowarn -classpath "$PLATFORM" -d "$OUT/classes" @"$OUT/sources.txt"

echo "[4/6] dexing"
find "$OUT/classes" -name "*.class" > "$OUT/classes.txt"
"$BT/d8" --lib "$PLATFORM" --min-api 24 --output "$OUT/dex" $(cat "$OUT/classes.txt")
[ -f "$OUT/dex/classes.dex" ] || { echo "no classes.dex produced"; exit 1; }

echo "[5/6] packaging"
(cd "$OUT/dex" && zip -q "$OUT/base.apk" classes.dex)
"$BT/zipalign" -f 4 "$OUT/base.apk" "$OUT/aligned.apk"

echo "[6/6] signing"
if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -storepass android -keypass android \
    -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US"
fi
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias androiddebugkey --out "$HERE/TuitionTracker.apk" "$OUT/aligned.apk"

"$BT/apksigner" verify "$HERE/TuitionTracker.apk" && echo "OK → $HERE/TuitionTracker.apk"
