#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export JAVA_HOME="${JAVA_HOME:-$(/usr/libexec/java_home -v 17)}"
export PATH="$ANDROID_HOME/platform-tools:$JAVA_HOME/bin:$PATH"

KEYSTORE="$HOME/.android/raiden-release.keystore"
PASSFILE="$HOME/.android/raiden-release.pass"
KEY_ALIAS="${RAIDEN_KEY_ALIAS:-raiden}"

if [[ -n "${RAIDEN_KEYSTORE_PASS:-}" ]]; then
  KEY_PASS="$RAIDEN_KEYSTORE_PASS"
else
  if [[ ! -f "$PASSFILE" ]]; then
    mkdir -p "$(dirname "$PASSFILE")"
    (umask 077 && openssl rand -base64 24 | tr -d '\n' > "$PASSFILE")
  fi
  KEY_PASS="$(cat "$PASSFILE")"
fi

if [[ ! -f "$KEYSTORE" ]]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  (umask 077 && keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$KEY_PASS" -keypass "$KEY_PASS" \
    -dname "CN=Raiden, OU=Android, O=Raiden, L=, ST=, C=US")
fi

SERIAL="${1:-}"
if [[ -z "$SERIAL" ]]; then
  SERIAL="$(adb devices | awk 'NR>1 && $2 == "device" { print $1; exit }')"
fi
if [[ -z "$SERIAL" ]]; then
  echo "No connected adb device found" >&2
  exit 1
fi
ADB=(adb -s "$SERIAL")

RAIDEN_KEYSTORE="$KEYSTORE" \
RAIDEN_KEYSTORE_PASS="$KEY_PASS" \
RAIDEN_KEY_ALIAS="$KEY_ALIAS" \
RAIDEN_KEY_PASS="$KEY_PASS" \
  ./gradlew assembleRelease

APK="app/build/outputs/apk/release/app-release.apk"
if [[ ! -f "$APK" ]]; then
  APK="$(find app/build/outputs/apk/release -name '*.apk' | head -n1)"
fi
if [[ -z "$APK" || ! -f "$APK" ]]; then
  echo "Release APK not found" >&2
  exit 1
fi

"${ADB[@]}" install -r "$APK"
"${ADB[@]}" shell am start -n dev.raiden.client/.MainActivity
