#!/bin/bash
# Builds what a computer run needs of macOS to dist/native, both architectures
# in one binary each, as build-window-cut.sh builds the corner cut: the
# person's hands (native/hands.m, src/main/computerRuns/hands.ts) and the
# desktops agents work on (native/desktops.m, src/main/computerRuns/desktops.ts).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
headers="$(dirname "$(dirname "$(node -p 'process.execPath')")")/include/node"

mkdir -p "$root/dist/native"
build() {
  local out="$root/dist/native/$1.node"
  shift
  xcrun clang -O2 -fobjc-arc -fvisibility=hidden -Wall -Werror \
    -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 \
    -isystem "$headers" -bundle -undefined dynamic_lookup "$@" -o "$out"
  echo "built $out ($(lipo -archs "$out"))"
}
build hands -framework AppKit -framework ImageIO -framework Vision "$root/native/hands.m"
build desktops -framework AppKit -framework ApplicationServices -framework IOKit "$root/native/desktops.m"
