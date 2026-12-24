#!/usr/bin/env bash
# Runs the device flows on a booted Android emulator against the sample server on the host.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
apk="$1"
out="${2:-$here/../maestro-results}"
mkdir -p "$out"
export PATH="$HOME/.maestro/bin:$PATH"

# On a failed flow, print what was on screen: CI can't show screenshots.
on_fail() {
  echo "::group::Screen when the flow failed"
  maestro hierarchy 2>/dev/null | grep -oE '"(text|accessibilityText|resource-id|hintText)" *: *"[^"]+"' | head -120 || true
  echo "::endgroup::"
}
trap on_fail ERR
server=http://10.0.2.2:4319 # leak-scan:allow (the emulator's fixed address for its host)

adb install -r "$apk"
maestro test -e SERVER="$server" --format junit --output "$out/sign-in.xml" "$here/sign-in.yaml"
maestro test --output "$out/listen-start.xml" --format junit "$here/listen-start.yaml"

# Lock screen and notification controls come from the system media session.
session="$(adb shell dumpsys media_session)"
echo "$session" | grep -E "package=com.biblionox.app|description=|state=PlaybackState" | head -20
echo "$session" | grep -q "The Keeper" || { echo "media session has no title"; exit 1; }
echo "$session" | grep -q "state=PLAYING(3)\|state=3" || { echo "media session is not playing"; exit 1; }

maestro test --output "$out/listen-finish.xml" --format junit "$here/listen-finish.yaml"
node "$here/check-server.mjs" http://localhost:4319 150
maestro test --output "$out/read.xml" --format junit "$here/read.yaml"
maestro test --output "$out/read-aloud.xml" --format junit "$here/read-aloud.yaml"
maestro test --output "$out/podcasts.xml" --format junit "$here/podcasts.yaml"
maestro test --output "$out/community.xml" --format junit "$here/community.yaml"
maestro test --output "$out/scan-and-request.xml" --format junit "$here/scan-and-request.yaml"
maestro test --output "$out/offline.xml" --format junit "$here/offline.yaml"
