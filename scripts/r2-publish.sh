#!/usr/bin/env bash
# Put a built release onto cdn.mafold.com/desktop/stable/ — the moment it goes
# live on NIGHTLY.
#
#   scripts/r2-publish.sh <dir with the release files> <X.Y.Z | X.Y.Z-beta.N>
#
# Called by release.yml's `publish` (a plain tag) or `go-live` (a release the
# monorepo's train held as a draft). One copy of the order, because the order
# is the safety property:
#
#   1. the versioned files — immutable;
#   2. X.Y.Z only: the build's own copy of its feeds, builds/<X.Y.Z>/ — what
#      stable is moved to later;
#   3. the nightly feeds LAST: an app must never be told about a file that is
#      not there yet.
#
# Two release lanes share the folder, told apart by electron-updater's channel
# files (src/main/updateChannel.ts): NIGHTLY reads beta-mac.yml / beta.yml,
# STABLE — everyone else, and the download page — latest-mac.yml / latest.yml
# and the fixed installer names. This script never writes stable's: they move
# when the build is promoted (dash.mafold.app ▸ Releases, the monorepo's
# mafold-api/src/desktop_lanes.rs), by copying what is already here.
#
#   X.Y.Z         a release. The build wrote latest-mac.yml / latest.yml; the
#                 same bytes go up as nightly's.
#   X.Y.Z-beta.N  a trial build, by hand: nightly's too, but not kept, so it
#                 can't be promoted. electron-builder named its feeds
#                 beta-mac.yml / beta.yml itself.
#
# Anything else is refused, and so are feeds announcing another version —
# both before anything is uploaded.
#
# Env: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY (R2, desktop/ only),
#      R2_ACCOUNT_ID, R2_BUCKET.
set -euo pipefail

dir="${1:?usage: r2-publish.sh <dir> <X.Y.Z | X.Y.Z-beta.N>}"
V="${2:?version}"
if [[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  channel=latest
elif [[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+-beta\.[0-9]+$ ]]; then
  channel=beta
else
  echo "::error::$V is neither X.Y.Z nor X.Y.Z-beta.N"; exit 1
fi
[ -n "${AWS_ACCESS_KEY_ID:-}" ] || { echo "::error::R2 secrets are not set on this repo"; exit 1; }
EP="https://${R2_ACCOUNT_ID:?}.r2.cloudflarestorage.com"
DEST="s3://${R2_BUCKET:?}/desktop/stable"
put() { aws s3 cp --endpoint-url "$EP" --only-show-errors --cache-control "$3" "$1" "$DEST/$2"; }

cd "$dir"
for f in "$channel-mac.yml" "$channel.yml"; do
  [ -f "$f" ] || { echo "::error::$f is missing — not a $V build"; exit 1; }
  said=$(awk '/^version:/ {print $2; exit}' "$f")
  [ "$said" = "$V" ] || { echo "::error::$f announces '$said', not $V"; exit 1; }
done

for f in *.dmg *.zip *.blockmap *.exe; do put "$f" "$f" "public, max-age=31536000, immutable"; done
if [ "$channel" = latest ]; then
  put latest-mac.yml "builds/$V/latest-mac.yml" "no-cache"
  put latest.yml     "builds/$V/latest.yml"     "no-cache"
fi
put "$channel-mac.yml" beta-mac.yml "no-cache"
put "$channel.yml"     beta.yml     "no-cache"
echo "cdn.mafold.com/desktop/stable/ now serves $V on nightly; stable is where it was"
