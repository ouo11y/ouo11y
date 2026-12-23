#!/bin/sh
# Installs one Flutter version from its official repository into $RUNNER_TEMP/flutter and puts it on
# the PATH of the next steps. Usage: install-flutter.sh <version> <commit of the tag>
set -eu
git clone --quiet --depth 1 --branch "$1" https://github.com/flutter/flutter.git "$RUNNER_TEMP/flutter"
actual=$(git -C "$RUNNER_TEMP/flutter" rev-parse HEAD)
[ "$actual" = "$2" ] || { echo "::error::Flutter $1 is $actual, expected $2"; exit 1; }
echo "$RUNNER_TEMP/flutter/bin" >> "$GITHUB_PATH"
"$RUNNER_TEMP/flutter/bin/flutter" --disable-analytics
"$RUNNER_TEMP/flutter/bin/flutter" --version
