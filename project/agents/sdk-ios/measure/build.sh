#!/bin/sh
# Builds the overhead app twice, Release, for the simulator and for a device (sizes): without the SDK and with it.
#   build.sh <build dir>      -> <build dir>/<base|ouo>/{sim,dev}/Bench.app and sizes.json
set -eu
W=$(cd "$(dirname "$0")" && pwd); STATE="$W/../../sdk-state/measure/ios"; IOS=$(cd "$W/../../../../sdk/ios" && pwd)
B=$1
gen() { # <variant> <dependency> <products> <settings>
  mkdir -p "$B/$1/pkg/Sources/Bench"
  cp "$W/App.swift" "$B/$1/pkg/Sources/Bench/main.swift"
  cat > "$B/$1/pkg/Package.swift" <<PKG
// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "Bench", platforms: [.iOS(.v15)], dependencies: [$2],
    targets: [.executableTarget(name: "Bench", dependencies: [$3], swiftSettings: [$4])])
PKG
}
gen base "" "" ""
gen ouo ".package(path: \"$IOS\")" '.product(name: "OuoSDK", package: "ios"), .product(name: "OuoReplay", package: "ios")' '.define("OUO")'
wrap() { # <products dir> <app> <bundle id>
  rm -rf "$2"; mkdir -p "$2"
  cp "$1/Bench" "$2/"
  sed "s/__BUNDLE_ID__/$3/" "$STATE/app/Info.plist" > "$2/Info.plist"
  for r in "$1"/*.bundle; do [ -e "$r" ] && cp -R "$r" "$2/"; done
  codesign --force --sign - "$2"
}
for v in base ouo; do
  cd "$B/$v/pkg"
  xcodebuild -quiet -scheme Bench -configuration Release -destination "generic/platform=iOS Simulator" -derivedDataPath "$B/$v/dd" ARCHS=arm64 build
  wrap "$B/$v/dd/Build/Products/Release-iphonesimulator" "$B/$v/sim/Bench.app" "dev.step5.$v"
  sh "$W/stamp.sh" "$B/$v/sim/Bench.app"
  xcodebuild -quiet -scheme Bench -configuration Release -destination "generic/platform=iOS" -derivedDataPath "$B/$v/dd" CODE_SIGNING_ALLOWED=NO build
  wrap "$B/$v/dd/Build/Products/Release-iphoneos" "$B/$v/dev/Bench.app" "dev.step5.$v"
done
python3 -I "$STATE/scripts/size.py" "$B" | tee "$B/sizes.json"
