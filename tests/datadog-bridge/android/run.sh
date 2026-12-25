#!/usr/bin/env bash
# Captures dd-sdk-android on the Android Emulator, unattended. Usage: [ONLY=scenario] android/run.sh [version ...]
# The emulator is created from an installed system image in .build/avd, with its own name and port, and
# deleted at the end; no other AVD or device is touched. Nothing is downloaded but Gradle dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
out=${CAPTURE_DIR:-$root/captures}
versions=("$@")
[ ${#versions[@]} -gt 0 ] || versions=(3.18.0)
export ANDROID_HOME=${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}
export ANDROID_AVD_HOME=$root/.build/avd
image=${ANDROID_IMAGE:-system-images;android-35;google_apis;arm64-v8a}
port=${EMULATOR_PORT:-5584}
tap_port=${TAP_PORT:-4820}
# With BRIDGE_URL the app talks to a second tap in front of the bridge, whose upstream is the first.
front_port=${FRONT_PORT:-4822}
host=http://127.0.0.1:$([ -n "${BRIDGE_URL:-}" ] && echo "$front_port" || echo "$tap_port")
shop_port=${SHOP_PORT:-4821}
app=com.example.teashop
work=$root/.build/android
mkdir -p "$work" "$ANDROID_AVD_HOME"
adb() { "$ANDROID_HOME/platform-tools/adb" -s "emulator-$port" "$@"; }

node scripts/build-tap.mjs
for v in "${versions[@]}"; do
  (cd android && ./gradlew -q --no-daemon -PdatadogVersion="$v" :app:assembleDebug)
  cp android/app/build/outputs/apk/debug/app-debug.apk "$work/$v.apk"
done

"$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" -s create avd --force -n datadog-capture -k "$image" -d pixel_6 </dev/null >"$work/avd.log" 2>&1
# Small on purpose: the machine is shared.
printf 'disk.dataPartition.size=2G\nhw.ramSize=1536\nhw.cpu.ncore=2\nhw.sdCard=no\n' >>"$ANDROID_AVD_HOME/datadog-capture.avd/config.ini"
"$ANDROID_HOME/emulator/emulator" -avd datadog-capture -port "$port" -memory 1536 -cores 2 -no-window -no-audio -no-boot-anim -no-snapshot \
  -no-metrics -timezone UTC -gpu swiftshader_indirect >"$work/emulator.log" 2>&1 &
emulator=$!
# The shop's own API: 200, or the status asked for.
node -e 'require("http").createServer((q, r) => { r.statusCode = new URL(q.url, "http://x").searchParams.get("status") ?? 200; r.end("{}") }).listen(process.argv[1], "127.0.0.1")' "$shop_port" &
shop=$!
tap= front=
cleanup() {
  [ -z "$tap" ] || kill $tap $front 2>/dev/null || true
  kill "$emulator" "$shop" 2>/dev/null || true
  wait "$emulator" 2>/dev/null || true
  rm -rf "$ANDROID_AVD_HOME"
}
trap cleanup EXIT
deadline=$((SECONDS + 300))
until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do
  [ $SECONDS -lt $deadline ] || { echo "the emulator did not boot, see $work/emulator.log"; exit 1; }
  sleep 2
done

# center <attribute value>: the middle of the first view in screen.xml that has it.
center() {
  tr '>' '\n' <"$work/screen.xml" | grep -F "=\"$1\"" |
    sed -nE 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/p' | head -1 | awk '{print int(($1+$3)/2), int(($2+$4)/2)}' || true
}
# press <text> [times]: taps the view with that text or hint, waiting up to 90 s for it.
press() {
  local xy end=$((SECONDS + 90))
  while :; do
    adb exec-out uiautomator dump /dev/tty >"$work/screen.xml" 2>/dev/null || true
    xy=$(center "$1")
    [ -z "$xy" ] || break
    # On a busy machine one of the system's own apps stops responding, and its dialog covers everything: "Wait".
    xy=$(center android:id/aerr_wait)
    [ -z "$xy" ] || { echo "closing a system dialog"; adb shell input tap $xy; }
    [ $SECONDS -lt $end ] || { echo "no view with text '$1'"; return 1; }
    sleep 1
  done
  adb shell "for i in $(seq -s ' ' "${2:-1}"); do input tap $xy; done"
}
launch() { adb shell am start -W -n "$app/.HomeActivity" >/dev/null; }
home() { adb shell input keyevent HOME; }
scroll() { adb shell "input swipe 540 1800 540 600 300; sleep 1; input swipe 540 700 540 2000 300"; sleep 1; }
back() { adb shell input keyevent BACK; }

journey() {
  launch
  press "Open product"
  press "Add to cart"
  press "Zoom" 5
  press "Refresh stock"
  press "Check stock"
  press "Brew"
  sleep 2
  scroll
  back
  press "Open checkout"
  press "Name"
  adb shell input text Sample
  adb shell input keyevent ESCAPE # hides the keyboard
  press "Gift"
  press "Log in"
  press "Restore cart"
  press "Apply voucher"
  press "Track parcel"
  press "Place order"
  back
  press "Freeze"
  sleep 9
  home
  sleep 5
  adb shell am start -W "$app/.HomeActivity" >/dev/null
  press "Open product"
  sleep 6
  home
  sleep 8
}
crash() {
  launch
  press "Open product"
  press "Add to cart"
  sleep 6
  back
  press "$crash_button"
  sleep 4
  launch
  press "Open product"
  sleep 8
  home
  sleep 4
}
anr() {
  launch
  sleep 5
  press "Freeze"
  sleep 1
  # The system waits 5 s for an unanswered touch, then kills the app.
  local end=$((SECONDS + 50))
  while [ -n "$(adb shell pidof "$app" || true)" ]; do
    [ $SECONDS -lt $end ] || { echo "the system did not end the frozen app"; return 1; }
    adb shell input tap 540 1200
    sleep 2
  done
  sleep 2
  launch
  press "Open product"
  sleep 8
  home
  sleep 4
}
retry() {
  launch
  press "Open product"
  press "Add to cart"
  sleep 40
  home
  sleep 4
}
stop_session() {
  launch
  press "Open product"
  press "Add to cart"
  back
  press "End session"
  sleep 6
  press "Open product"
  press "Add to cart"
  sleep 6
  home
  sleep 6
}

failed=0
scenario() { # version, name, steps, mask, tap flags...
  local version=$1 name=$2 steps=$3 mask=$4 dir=$out/android-$1/$2
  [ "${ONLY:-$name}" = "$name" ] || return 0
  shift 4
  rm -rf "$dir"
  adb uninstall "$app" >/dev/null 2>&1 || true
  adb install "$work/$version.apk" >/dev/null
  # Per scenario: the tunnel is lost when the emulator's adb connection drops, which a busy machine causes.
  adb reverse "tcp:${host##*:}" "tcp:${host##*:}" >/dev/null
  adb reverse "tcp:$shop_port" "tcp:$shop_port" >/dev/null
  adb shell "setprop debug.teashop.host $host; setprop debug.teashop.shop http://127.0.0.1:$shop_port; setprop debug.teashop.mask $mask"
  # The anr scenario freezes for long, and the system then ends the app without asking in a dialog.
  adb shell "setprop debug.teashop.freeze $([ "$name" = anr ] && echo 60000 || echo 6000); settings put global hide_error_dialogs $([ "$name" = anr ] && echo 1 || echo 0)"
  "$root/.build/datadogtap" -listen "127.0.0.1:$tap_port" -dir "$dir" -sink "$@" 2>"$work/tap-$name.log" &
  tap=$!
  if [ -n "${BRIDGE_URL:-}" ]; then
    rm -rf "$out/sdk-side/android-$version/$name"
    "$root/.build/datadogtap" -listen "127.0.0.1:$front_port" -dir "$out/sdk-side/android-$version/$name" -forward "$BRIDGE_URL" 2>"$work/front-$name.log" &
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
  scenario "$v" journey journey yes
  scenario "$v" journey-unmasked journey no
  crash_button=Crash
  scenario "$v" crash crash yes
  crash_button="Native crash"
  scenario "$v" crash-ndk crash yes
  scenario "$v" anr anr yes
  scenario "$v" retry-500 retry yes -status 500 -fail-count 4
  scenario "$v" stop-session stop_session yes
done
exit $failed
