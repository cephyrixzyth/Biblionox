#!/usr/bin/env bash
# Prints APP_VERSION and APP_BUILD for a phone app build (read by app.config.ts), and APP_LABEL
# for the names of the files.
# "1.2.3" gives build 1002003, so a later release always installs over an earlier one.
# With no version, or one that isn't three numbers, the build is a test build: version 0.0.0
# and build 1, which any release installs over.
set -euo pipefail
version="${1#v}"
if [[ "$version" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
  echo "APP_VERSION=$version"
  echo "APP_LABEL=$version"
  echo "APP_BUILD=$(( BASH_REMATCH[1] * 1000000 + BASH_REMATCH[2] * 1000 + BASH_REMATCH[3] ))"
else
  echo "APP_VERSION=0.0.0"
  echo "APP_LABEL=test-$(git rev-parse --short HEAD 2>/dev/null || echo build)"
  echo "APP_BUILD=1"
fi
