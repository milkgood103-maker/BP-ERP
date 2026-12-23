#!/bin/bash
# 서명 전 APK 만들기: ANDROID_JAR=/path/android.jar FRAMEWORK=/path/framework-res.apk android/build.sh <나올 파일>
# 필요한 것: aapt2, zipalign, dalvik-exchange(dx), JDK, 안드로이드 15 android.jar(Maven 의 org.robolectric:android-all), framework-res.apk(apt android-framework-res). 서명은 키가 있는 PC 에서 함 (android/README.md)
set -euo pipefail
cd "$(dirname "$0")"
out=$(realpath -m "$1"); w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
CODE=1; NAME=1.0 # 고칠 때마다 CODE 를 1씩 올림 (낮거나 같으면 덮어 설치되지 않음)
FRAMEWORK=${FRAMEWORK:-/usr/share/android-framework-res/framework-res.apk}
aapt2 compile --dir res -o "$w/res.zip"
aapt2 link -I "$FRAMEWORK" --manifest AndroidManifest.xml --min-sdk-version 26 --target-sdk-version 34 --version-code $CODE --version-name $NAME --java "$w/gen" -o "$w/app.apk" "$w/res.zip"
mkdir "$w/cls"
javac -nowarn --release 8 -encoding UTF-8 -cp "$ANDROID_JAR" -d "$w/cls" $(find src -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output="$w/classes.dex" "$w/cls"
(cd "$w" && zip -q app.apk classes.dex)
zipalign -f 4 "$w/app.apk" "$out"
echo "$out"
