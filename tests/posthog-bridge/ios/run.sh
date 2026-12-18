#!/usr/bin/env bash
# Captures posthog-ios on the iOS Simulator, unattended. Usage: [ONLY=scenario] ios/run.sh [version ...]
# Each SDK version gets its own simulator, one after the other: two at once overload a laptop and the
# recorder then drops frames. The simulators are created here and deleted at the end; no other
# simulator is touched.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
out=${CAPTURE_DIR:-$root/captures}
versions=("$@")
[ ${#versions[@]} -gt 0 ] || versions=(4.5.11 3.98.2)
node scripts/build-tap.mjs

capture() {
  # Not local: the EXIT trap reads them after the function has returned. Each version is its own subshell.
  version=$1 port=$2 major=${1%%.*} udid='' tap='' front='' host='' failed=0
  local work=$root/.build/ios-$version derived=$root/.build/ios-derived-$version
  mkdir -p "$work"
  rsync -a --delete --exclude .build-info --exclude '*.xcodeproj' ios/App ios/UITests ios/project.yml "$work/"
  (cd "$work" && POSTHOG_IOS_VERSION=$version POSTHOG_MAJOR=$major xcodegen generate --quiet)
  udid=$(xcrun simctl create "posthog-capture-$version" "iPhone 18 Pro" 2>/dev/null)
  trap '[ -z "$tap" ] || kill $tap $front 2>/dev/null || true; xcrun simctl shutdown "$udid" 2>/dev/null || true; xcrun simctl delete "$udid"' EXIT
  xcrun simctl boot "$udid"
  local build=(-project "$work/PostHogCapture.xcodeproj" -scheme PostHogCapture -destination "id=$udid" -derivedDataPath "$derived")
  xcodebuild build-for-testing "${build[@]}" -quiet
  xcrun simctl bootstatus "$udid" >/dev/null

  scenario() { # name, test, tap flags..., then VAR=value for the test runner
    local name=$1 test=$2 dir=$out/ios-$version/$1
    [ "${ONLY:-$name}" = "$name" ] || return 0
    shift 2
    local flags=() vars=()
    for a in "$@"; do case $a in *=*) vars+=("TEST_RUNNER_$a") ;; *) flags+=("$a") ;; esac; done
    rm -rf "$dir"
    xcrun simctl uninstall "$udid" com.example.teashop 2>/dev/null || true
    "$root/.build/posthogtap" -listen "127.0.0.1:$port" -dir "$dir" -sink ${flags[@]+"${flags[@]}"} 2>"$work/tap-$name.log" &
    tap=$! host=http://127.0.0.1:$port
    if [ -n "${BRIDGE_URL:-}" ]; then # a second tap in front of the bridge, whose upstream is the first
      rm -rf "$out/sdk-side/ios-$version/$name"
      "$root/.build/posthogtap" -listen "127.0.0.1:${FRONT_PORT:-4490}" -dir "$out/sdk-side/ios-$version/$name" -forward "$BRIDGE_URL" 2>"$work/front-$name.log" &
      front=$! host=http://127.0.0.1:${FRONT_PORT:-4490}
    fi
    env TEST_RUNNER_TAP_HOST="$host" ${vars[@]+"${vars[@]}"} \
      xcodebuild test-without-building "${build[@]}" -only-testing "UITests/JourneyTests/$test" -collect-test-diagnostics never >"$work/$name.log" 2>&1 \
      || { echo "ios $version $name FAILED, see $work/$name.log"; tail -20 "$work/$name.log"; failed=1; }
    kill $tap $front; wait $tap $front 2>/dev/null || true; tap='' front=''
    [ -n "$(ls "$dir" 2>/dev/null)" ] || { echo "ios $version $name captured nothing"; failed=1; }
    echo "ios $version $name: $(ls "$dir" 2>/dev/null | wc -l | tr -d ' ') requests"
  }
  if [ "$major" = 3 ]; then
    scenario wireframe testJourney REPLAY=wireframe
    scenario wireframe-unmasked testJourney REPLAY=wireframe MASK=NO
  fi
  scenario screenshot testJourney REPLAY=screenshot
  scenario crash testCrash
  scenario retry-500 testRetry -status 500 -fail-count 4 -fail-paths /i/v1/,/batch,/s/
  return $failed
}

status=0
for v in "${versions[@]}"; do
  (capture "$v" "${TAP_PORT:-4700}") &
  wait $! || status=1 # in the background, so that set -e holds inside capture
done
exit $status
