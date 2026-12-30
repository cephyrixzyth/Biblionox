#!/usr/bin/env bash
# Runs the device flows on a booted iOS simulator against the sample server on this Mac.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
app="$1"
out="${2:-$here/../maestro-results}"
mkdir -p "$out"
export PATH="$HOME/.maestro/bin:$PATH"
# A busy Mac in CI can take longer than the usual two minutes to start the test runner.
export MAESTRO_DRIVER_STARTUP_TIMEOUT="${MAESTRO_DRIVER_STARTUP_TIMEOUT:-360000}"

# On a failed flow, print what was on screen: CI can't show screenshots.
on_fail() {
  # First of all, what the app is busy with: now and then it has stood still for a minute.
  local pid
  pid="$(pgrep -x Biblionox | head -1 || true)"
  if [ -n "$pid" ]; then
    sample "$pid" 5 -file "$out/app-sample.txt" > /dev/null 2>&1 || true
    ps -o %cpu,time,rss -p "$pid" || true
  fi
  uptime || true
  xcrun simctl spawn booted log show --last 4m --style compact --predicate 'process == "Biblionox"' > "$out/app.log" 2>/dev/null || true
  echo "::group::Screen when the flow failed"
  maestro hierarchy 2>/dev/null | grep -oE '"(text|accessibilityText|resource-id|hintText)" *: *"[^"]+"' | head -120 || true
  echo "::endgroup::"
}
trap on_fail ERR

# Runs one flow. The test runner's own link to the simulator sometimes dies halfway ("Failed to
# connect to /127.0.0.1"), which says nothing about the app, so then, and only then, it runs again.
flow() {
  local name="$1" log
  shift
  log="$(mktemp -d)"
  if maestro test "$@" --debug-output "$log" --format junit --output "$out/$name.xml" "$here/$name.yaml"; then return 0; fi
  mkdir -p "$out/$name-log" && cp -R "$log/.maestro/tests/." "$out/$name-log/" || true
  # The link is always refused at first while the runner starts, so look for one lost after the flow began.
  grep -rhs "" "$log" --include=maestro.log | sed -n '/Running flow/,$p' | grep "ConnectException: Failed to connect" > /dev/null || return 1
  echo "::warning::The simulator's test runner stopped answering during $name; running it once more"
  maestro test "$@" --format junit --output "$out/$name.xml" "$here/$name.yaml"
}

xcrun simctl install booted "$app"
flow sign-in -e SERVER=http://localhost:4319
flow listen-start
flow listen-finish
node "$here/check-server.mjs" http://localhost:4319 150
flow read
flow scan-and-request
