#!/usr/bin/env bash
# Runs the device flows on a booted iOS simulator against the sample server on this Mac.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
app="$1"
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

xcrun simctl install booted "$app"
maestro test -e SERVER=http://localhost:4319 --format junit --output "$out/sign-in.xml" "$here/sign-in.yaml"
maestro test --output "$out/listen-start.xml" --format junit "$here/listen-start.yaml"
maestro test --output "$out/listen-finish.xml" --format junit "$here/listen-finish.yaml"
node "$here/check-server.mjs" http://localhost:4319 150
maestro test --output "$out/read.xml" --format junit "$here/read.yaml"
maestro test --output "$out/scan-and-request.xml" --format junit "$here/scan-and-request.yaml"
