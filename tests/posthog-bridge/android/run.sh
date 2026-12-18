#!/usr/bin/env bash
# Captures posthog-android on the Android Emulator, unattended. Usage: [ONLY=scenario] android/run.sh [version ...]
# The emulator is created from an installed system image in .build/avd, with its own name and port, and
# deleted at the end; no other AVD or device is touched. Nothing is downloaded but Gradle dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
out=${CAPTURE_DIR:-$root/captures}
versions=("$@")
[ ${#versions[@]} -gt 0 ] || versions=(4.3.13 3.77.1)
export ANDROID_HOME=${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}
export ANDROID_AVD_HOME=$root/.build/avd
image=${ANDROID_IMAGE:-system-images;android-35;google_apis;arm64-v8a}
port=${EMULATOR_PORT:-5580}
tap_port=${TAP_PORT:-4800}
# With BRIDGE_URL the app talks to a second tap in front of the bridge, whose upstream is the first.
front_port=${FRONT_PORT:-4490}
host=http://127.0.0.1:$([ -n "${BRIDGE_URL:-}" ] && echo "$front_port" || echo "$tap_port")
app=com.example.teashop
work=$root/.build/android
mkdir -p "$work" "$ANDROID_AVD_HOME"
adb() { "$ANDROID_HOME/platform-tools/adb" -s "emulator-$port" "$@"; }

node scripts/build-tap.mjs
for v in "${versions[@]}"; do
  (cd android && ./gradlew -q --no-daemon -PposthogVersion="$v" :app:assembleDebug)
  cp android/app/build/outputs/apk/debug/app-debug.apk "$work/$v.apk"
done

"$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" -s create avd --force -n posthog-capture -k "$image" -d pixel_6 </dev/null >"$work/avd.log" 2>&1
"$ANDROID_HOME/emulator/emulator" -avd posthog-capture -port "$port" -no-window -no-audio -no-boot-anim -no-snapshot \
  -no-metrics -timezone UTC -gpu swiftshader_indirect >"$work/emulator.log" 2>&1 &
emulator=$!
tap= front=
cleanup() {
  [ -z "$tap" ] || kill $tap $front 2>/dev/null || true
  kill "$emulator" 2>/dev/null || true
  wait "$emulator" 2>/dev/null || true
  rm -rf "$ANDROID_AVD_HOME"
}
trap cleanup EXIT
deadline=$((SECONDS + 300))
until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do
  [ $SECONDS -lt $deadline ] || { echo "the emulator did not boot, see $work/emulator.log"; exit 1; }
  sleep 2
done

# press <text> [times]: taps the view with that text or hint, waiting up to 40 s for it.
press() {
  local xy end=$((SECONDS + 40))
  while :; do
    xy=$(adb exec-out uiautomator dump /dev/tty 2>/dev/null | tr '>' '\n' | grep -F "=\"$1\"" |
      sed -nE 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/p' | head -1 | awk '{print int(($1+$3)/2), int(($2+$4)/2)}') || true
    [ -z "$xy" ] || break
    [ $SECONDS -lt $end ] || { echo "no view with text '$1'"; return 1; }
    sleep 1
  done
  adb shell "for i in $(seq -s ' ' "${2:-1}"); do input tap $xy; done"
}
launch() { adb shell am start -W -n "$app/.HomeActivity" >/dev/null; }
home() { adb shell input keyevent HOME; }
back() { adb shell input keyevent BACK; }

journey() {
  launch
  press "Open product"
  press "Add to cart"
  press "Zoom" 5
  press "Refresh stock"
  press "Check stock"
  sleep 3
  back
  press "Open checkout"
  press "Name"
  adb shell input text Sample
  press "Gift"
  press "Log in"
  press "Restore cart"
  press "Place order"
  sleep 6
  home
  sleep 4
  adb shell am start -W "$app/.HomeActivity" >/dev/null
  sleep 6
  home
  sleep 6
}
crash() {
  launch
  press "Open product"
  press "Add to cart"
  sleep 7
  back
  press "Crash"
  sleep 3
  launch
  press "Open product"
  sleep 4
  home # sends the replay queue
  sleep 4
}
retry() {
  launch
  press "Open product"
  press "Add to cart"
  sleep 28
  home # sends the replay queue
  sleep 4
}

failed=0
scenario() { # version, name, steps, replay mode, mask, tap flags...
  local version=$1 name=$2 steps=$3 replay=$4 mask=$5 dir=$out/android-$1/$2
  [ "${ONLY:-$name}" = "$name" ] || return 0
  shift 5
  rm -rf "$dir"
  adb uninstall "$app" >/dev/null 2>&1 || true
  adb install "$work/$version.apk" >/dev/null
  # Per scenario: the tunnel is lost when the emulator's adb connection drops, which a busy machine causes.
  adb reverse "tcp:${host##*:}" "tcp:${host##*:}" >/dev/null
  adb shell "setprop debug.teashop.host $host; setprop debug.teashop.replay $replay; setprop debug.teashop.mask $mask"
  "$root/.build/posthogtap" -listen "127.0.0.1:$tap_port" -dir "$dir" -sink "$@" 2>"$work/tap-$name.log" &
  tap=$!
  if [ -n "${BRIDGE_URL:-}" ]; then
    rm -rf "$out/sdk-side/android-$version/$name"
    "$root/.build/posthogtap" -listen "127.0.0.1:$front_port" -dir "$out/sdk-side/android-$version/$name" -forward "$BRIDGE_URL" 2>"$work/front-$name.log" &
    front=$!
  fi
  adb logcat -c || true
  # Without `|| ...` after the function call, so that set -e still holds inside the steps.
  set +e
  (set -e; "$steps")
  local code=$?
  set -e
  [ $code = 0 ] || { echo "android $version $name FAILED, see $work/$name-$version.logcat"; failed=1; }
  adb logcat -d >"$work/$name-$version.logcat" || true
  kill $tap $front; wait $tap $front 2>/dev/null || true; tap= front=
  [ -n "$(ls "$dir" 2>/dev/null)" ] || { echo "android $version $name captured nothing"; failed=1; }
  echo "android $version $name: $(ls "$dir" 2>/dev/null | wc -l | tr -d ' ') requests"
}
for v in "${versions[@]}"; do
  if [ "${v%%.*}" = 3 ]; then
    scenario "$v" wireframe journey wireframe yes
    scenario "$v" wireframe-unmasked journey wireframe no
  fi
  scenario "$v" screenshot journey screenshot yes
  scenario "$v" crash crash screenshot yes
  scenario "$v" retry-500 retry screenshot yes -status 500 -fail-count 4 -fail-paths /i/v1/,/batch,/s/
done
exit $failed
