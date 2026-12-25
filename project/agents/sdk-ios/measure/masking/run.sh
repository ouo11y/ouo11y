#!/bin/sh
# Builds the masking gallery (Debug, it reads internals) and reads its pictures with OCR.
#   run.sh <build dir> build            then            run.sh <build dir> <udid> <out dir>
set -eu
W=$(cd "$(dirname "$0")" && pwd); IOS=$(cd "$W/../../../../../sdk/ios" && pwd); PLIST="$W/../../../sdk-state/measure/ios/app/Info.plist"
B=$1; APP="$B/old/Masking.app"; ID=dev.ouo.masking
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
  rm -rf "$B/new"; mkdir -p "$B/new"; cp -R "$APP" "$B/new/"; sh "$W/../stamp.sh" "$B/new/Masking.app"
  exit 0
fi
U=$2; OUT=$3; rm -rf "$OUT"; mkdir -p "$OUT"; BAD=0
# SwiftUI draws in layers in an app of the iOS 26 SDK or later, and in views in an older one: both, on the same iOS.
for FORM in new old; do
  xcrun simctl uninstall "$U" $ID || true
  xcrun simctl install "$U" "$B/$FORM/Masking.app"
  xcrun simctl launch "$U" $ID >/dev/null
  D="$(xcrun simctl get_app_container "$U" $ID data)/Documents"
  i=0; while [ ! -e "$D/log.txt" ] && [ $i -lt 600 ]; do sleep 1; i=$((i + 1)); done
  [ -e "$D/log.txt" ] || { echo "the gallery did not finish ($FORM)"; exit 1; }
  cp -R "$D" "$OUT/$FORM"; xcrun simctl uninstall "$U" $ID
  grep -q "^14-.* mask video" "$OUT/$FORM/log.txt" || { echo "no video ($FORM)"; exit 1; }
  echo "SwiftUI drawing: $FORM, an app of the iOS $(vtool -show-build "$B/$FORM/Masking.app/Bench" | awk '$1 == "sdk" { print $2 }') SDK"
  awk '{print $2}' "$OUT/$FORM/log.txt" | sort | uniq -c
  swift "$W/ocr.swift" "$OUT/$FORM" || BAD=1
done
exit $BAD
