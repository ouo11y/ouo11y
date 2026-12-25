#!/bin/sh
# Builds the masking gallery (Debug, it reads internals) and reads its pictures with OCR.
#   run.sh <build dir> build            then            run.sh <build dir> <udid> <out dir>
set -eu
W=$(cd "$(dirname "$0")" && pwd); IOS=$(cd "$W/../../../../../sdk/ios" && pwd); PLIST="$W/../../../sdk-state/measure/ios/app/Info.plist"
B=$1; APP="$B/Masking.app"; ID=dev.ouo.masking
if [ "$2" = build ]; then
  mkdir -p "$B/pkg/Sources/Bench"; cp "$W/App.swift" "$B/pkg/Sources/Bench/main.swift"
  cat > "$B/pkg/Package.swift" <<PKG
// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "Bench", platforms: [.iOS(.v16)], dependencies: [.package(path: "$IOS")],
    targets: [.executableTarget(name: "Bench", dependencies: [.product(name: "OuoReplay", package: "ios")])])
PKG
  cd "$B/pkg"
  xcodebuild -quiet -scheme Bench -configuration Debug -destination "generic/platform=iOS Simulator" -derivedDataPath "$B/dd" ARCHS=arm64 ENABLE_DEBUG_DYLIB=NO build
  rm -rf "$APP"; mkdir -p "$APP"; cp "$B/dd/Build/Products/Debug-iphonesimulator/Bench" "$APP/"
  sed "s/__BUNDLE_ID__/$ID/" "$PLIST" > "$APP/Info.plist"
  codesign --force --sign - "$APP"
  exit 0
fi
U=$2; OUT=$3
xcrun simctl uninstall "$U" $ID || true
xcrun simctl install "$U" "$APP"
xcrun simctl launch "$U" $ID >/dev/null
D="$(xcrun simctl get_app_container "$U" $ID data)/Documents"
i=0; while [ ! -e "$D/log.txt" ] && [ $i -lt 900 ]; do sleep 1; i=$((i + 1)); done
[ -e "$D/log.txt" ] || { echo "the gallery did not finish"; exit 1; }
rm -rf "$OUT"; cp -R "$D" "$OUT"; xcrun simctl uninstall "$U" $ID
grep -q "^14-.* mask video" "$OUT/log.txt" || { echo "no video"; exit 1; }
awk '{print $2}' "$OUT/log.txt" | sort | uniq -c
swift "$W/ocr.swift" "$OUT"
