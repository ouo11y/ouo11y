#!/bin/sh
# Builds App.swift and checks ouo next to Sentry, Firebase Performance and OpenTelemetry, starting ouo first and last,
# and a crash with Sentry's handler installed too.
#   run.sh <build dir> build            then            run.sh <build dir> <udid>
set -eu
W=$(cd "$(dirname "$0")" && pwd); IOS=$(cd "$W/../../../../../sdk/ios" && pwd); PLIST="$W/../../../sdk-state/measure/ios/app/Info.plist"
B=$1; APP="$B/Coexist.app"; ID=dev.ouo.coexist
if [ "$2" = build ]; then
  mkdir -p "$B/pkg/Sources/Bench"; cp "$W/App.swift" "$B/pkg/Sources/Bench/main.swift"
  cat > "$B/pkg/Package.swift" <<PKG
// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "Bench", platforms: [.iOS(.v15)], dependencies: [
    .package(path: "$IOS"),
    .package(url: "https://github.com/getsentry/sentry-cocoa", exact: "9.38.0"),
    .package(url: "https://github.com/firebase/firebase-ios-sdk", exact: "13.3.0"),
    .package(url: "https://github.com/open-telemetry/opentelemetry-swift", exact: "3.0.0"),
], targets: [.executableTarget(name: "Bench", dependencies: [
    .product(name: "OuoSDK", package: "ios"), .product(name: "Sentry", package: "sentry-cocoa"),
    .product(name: "FirebasePerformance", package: "firebase-ios-sdk"),
    .product(name: "OpenTelemetrySdk", package: "opentelemetry-swift"), .product(name: "URLSessionInstrumentation", package: "opentelemetry-swift"),
], linkerSettings: [.unsafeFlags(["-Xlinker", "-ObjC"])])])
PKG
  cd "$B/pkg"
  xcodebuild -quiet -scheme Bench -configuration Release -destination "generic/platform=iOS Simulator" -derivedDataPath "$B/dd" ARCHS=arm64 build
  P="$B/dd/Build/Products/Release-iphonesimulator"
  rm -rf "$APP"; mkdir -p "$APP"; cp "$P/Bench" "$APP/"; cp -R "$P"/*.bundle "$APP/" 2>/dev/null || true
  sed "s/__BUNDLE_ID__/$ID/; s/<string>15.0/<string>15.0/" "$PLIST" > "$APP/Info.plist"
  codesign --force --sign - "$APP"
  exit 0
fi
U=$2
python3 -I "$W/echo.py" 47200 & S=$!
trap 'kill $S' EXIT
sleep 1
go() { SIMCTL_CHILD_ORDER=$1 SIMCTL_CHILD_CRASH=$2 SIMCTL_CHILD_ECHO=http://127.0.0.1:47200 xcrun simctl launch --terminate-running-process "$U" $ID; }
for order in first last; do
  xcrun simctl uninstall "$U" $ID || true
  xcrun simctl install "$U" "$APP"
  P=$(go $order 1 | awk '{print $2}')
  i=0; while kill -0 "$P" 2>/dev/null && [ $i -lt 40 ]; do sleep 1; i=$((i + 1)); done  # it crashes by itself
  go $order 0; sleep 15
  echo "== ouo $order"
  cat "$(xcrun simctl get_app_container "$U" $ID data)/Documents/coexist.json"; echo
done
xcrun simctl uninstall "$U" $ID
