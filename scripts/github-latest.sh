#!/usr/bin/env bash
# This repo's "Latest" release = the build stable is on.
#
#   GH_TOKEN=<may write releases here> GITHUB_REPOSITORY=<this repo> scripts/github-latest.sh
#
# Stable moves by a promote, which copies files on the CDN and has no token for
# this repo; so each release here catches "Latest" up. In between it is behind:
# older, never a build nobody promoted.
set -euo pipefail

stable=$(curl -fsS -m 20 "https://cdn.mafold.com/desktop/stable/latest.yml?cb=${GITHUB_RUN_ID:-$$}" | awk '/^version:/ {print $2; exit}')
[[ "$stable" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "::error::latest.yml names no stable version ('$stable')"; exit 1; }
gh release edit "v$stable" --repo "$GITHUB_REPOSITORY" --prerelease=false --latest
echo "Latest is v$stable, stable's build"
