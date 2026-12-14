#!/bin/sh
# Builds Clip.java and Dump.java into ../assets/mode-mcp-helper.dex: the small helper Mode MCP copies
# to the phone and runs as the shell user with app_process.
#   Clip  puts text on the clipboard, to type what `input text` can't (accents, other scripts, emoji)
#   Dump  reads the screen's UI tree like `uiautomator dump`, without its one-second wait
#
# Needs a JDK (javac) and the Android SDK (ANDROID_HOME, with a platform and build-tools).
# The dex is committed, so building the MCP server itself never needs Java or the SDK.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
platform=$(ls -d "$sdk"/platforms/android-* | sort -V | tail -1)
tools=$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

javac -source 8 -target 8 -Xlint:-options -cp "$platform/android.jar" -d "$out/classes" "$here/Clip.java" "$here/Dump.java"
"$tools/d8" --min-api 21 --release --output "$out" "$out"/classes/app/heymode/mcp/*.class
mkdir -p "$here/../assets"
cp "$out/classes.dex" "$here/../assets/mode-mcp-helper.dex"
echo "built assets/mode-mcp-helper.dex with $(basename "$platform") and build-tools $(basename "$tools")"
