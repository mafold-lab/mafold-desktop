#!/bin/bash
# Builds what a computer run needs of macOS (native/hands.m,
# src/main/computerRuns/hands.ts) to dist/native/hands.node, both architectures
# in one binary, as build-window-cut.sh builds the corner cut.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/dist/native/hands.node"
headers="$(dirname "$(dirname "$(node -p 'process.execPath')")")/include/node"

mkdir -p "$(dirname "$out")"
xcrun clang -O2 -fobjc-arc -fvisibility=hidden -Wall -Werror \
  -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 \
  -isystem "$headers" \
  -bundle -undefined dynamic_lookup -framework AppKit -framework ImageIO -framework Vision \
  "$root/native/hands.m" -o "$out"
echo "built $out ($(lipo -archs "$out"))"
