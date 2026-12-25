#!/bin/sh
# SwiftPM of Xcode 27 writes the deployment target of an executable as its SDK version (Xcode 26 the real one), and iOS picks behaviour by that number: an
# app "of the iOS 16 SDK" gets the SwiftUI drawing of old apps. This writes the SDK of the Xcode in use, as an app has it.
#   stamp.sh <simulator .app with a Bench> [another SDK version]
set -eu
V=${2:-$(xcrun --sdk iphonesimulator --show-sdk-version)}; X="$1/Bench"
MIN=$(vtool -show-build "$X" | awk '/minos/ { print $2 }')
vtool -set-build-version iossim "$MIN" "$V" -replace -output "$X.new" "$X" 2>/dev/null
mv "$X.new" "$X"; chmod +x "$X"; codesign --force --sign - "$1"
[ "$(vtool -show-build "$X" | awk '$1 == "sdk" { print $2 }')" = "$V" ] || { echo "$X is not an app of the iOS $V SDK"; exit 1; }
