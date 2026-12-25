#!/usr/bin/env bash
# Captures dd-sdk-ios on the iOS Simulator, unattended. Usage: [ONLY=scenario] ios/run.sh [version]
# The simulator is created here and deleted at the end; no other simulator is touched.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
version=${1:-3.24.0} out=${CAPTURE_DIR:-$root/captures}
port=${TAP_PORT:-4700} front_port=${FRONT_PORT:-4690} api_port=${API_PORT:-4790}
work=$root/.build/ios-$version
node scripts/build-tap.mjs

mkdir -p "$work"
rsync -a --delete --exclude .build-info --exclude '*.xcodeproj' ios/App ios/UITests ios/project.yml "$work/"
(cd "$work" && DATADOG_IOS_VERSION=$version xcodegen generate --quiet)
udid=$(xcrun simctl create "datadog-capture-$version" "iPhone 18 Pro" 2>/dev/null) tap='' front='' api='' failed=0
trap 'kill $tap $front $api 2>/dev/null || true; xcrun simctl shutdown "$udid" 2>/dev/null || true; xcrun simctl delete "$udid"' EXIT
xcrun simctl boot "$udid"
build=(-project "$work/DatadogCapture.xcodeproj" -scheme DatadogCapture -destination "id=$udid" -derivedDataPath "$root/.build/ios-derived-$version")
xcodebuild build-for-testing "${build[@]}" -quiet
xcrun simctl bootstatus "$udid" >/dev/null

scenario() { # name, test, tap flags..., then VAR=value for the test runner
  local name=$1 test=$2 dir=$out/ios-$version/$1 host=http://127.0.0.1:$port
  [ "${ONLY:-$name}" = "$name" ] || return 0
  shift 2
  local flags=() vars=()
  for a in "$@"; do case $a in *=*) vars+=("TEST_RUNNER_$a") ;; *) flags+=("$a") ;; esac; done
  rm -rf "$dir"
  xcrun simctl uninstall "$udid" com.example.teashop 2>/dev/null || true
  node ios/shop-api.mjs "$api_port" >"$work/shop-api-$name.log" &
  api=$!
  "$root/.build/datadogtap" -listen "127.0.0.1:$port" -dir "$dir" -sink ${flags[@]+"${flags[@]}"} 2>"$work/tap-$name.log" &
  tap=$!
  if [ -n "${BRIDGE_URL:-}" ]; then # a second tap in front of the bridge, whose upstream is the first
    rm -rf "$out/sdk-side/ios-$version/$name"
    "$root/.build/datadogtap" -listen "127.0.0.1:$front_port" -dir "$out/sdk-side/ios-$version/$name" -forward "$BRIDGE_URL" 2>"$work/front-$name.log" &
    front=$! host=http://127.0.0.1:$front_port
  fi
  env TEST_RUNNER_TAP_HOST="$host" TEST_RUNNER_API_HOST="http://127.0.0.1:$api_port" ${vars[@]+"${vars[@]}"} \
    xcodebuild test-without-building "${build[@]}" -only-testing "UITests/JourneyTests/$test" -collect-test-diagnostics never >"$work/$name.log" 2>&1 \
    || { echo "ios $version $name FAILED, see $work/$name.log"; tail -20 "$work/$name.log"; failed=1; }
  kill $tap $front $api; wait $tap $front $api 2>/dev/null || true; tap='' front='' api=''
  [ -n "$(ls "$dir" 2>/dev/null)" ] || { echo "ios $version $name captured nothing"; failed=1; }
  echo "ios $version $name: $(ls "$dir" 2>/dev/null | wc -l | tr -d ' ') requests"
}
scenario journey testJourney
scenario journey-unmasked testJourney PRIVACY=allow
scenario crash testCrash
scenario hang-fatal testHangFatal
scenario retry-500 testRetry -status 500 -fail-count 4
scenario stop-session testStopSession
exit $failed
