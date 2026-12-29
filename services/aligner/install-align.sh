#!/bin/sh
# Installs the pinned alignment program into a folder and puts its "align" command in <prefix>/bin.
# Usage: install-align.sh <prefix>
#
# Some of its dependencies are pinned too: @readium/shared 2.10 makes the program read a
# valid EPUB 3 as EPUB 2 and produce no alignment at all, which the CI alignment test catches.
# @huggingface/transformers 4.4 brings a second onnxruntime-node that cannot load beside the first.
set -eu
prefix="${1:?usage: install-align.sh <prefix>}"
version="0.2.19"
mkdir -p "$prefix/bin"
cd "$prefix"
cat > package.json <<JSON
{
  "private": true,
  "dependencies": { "@storyteller/align": "$version" }, `# leak-scan:allow`
  "overrides": { "@readium/shared": "2.6.0", "@readium/helpers": "1.1.1", "@huggingface/transformers": "4.3.2" }
}
JSON
npm install --ignore-scripts --no-audit --no-fund --omit=dev
ln -sf "$prefix/node_modules/.bin/align" "$prefix/bin/align"
