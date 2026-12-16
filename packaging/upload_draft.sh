#!/usr/bin/env bash
# A single build job can be retried with stale draft outputs. Never replace a published
# installer under a signature that existing clients have already downloaded.
set -eu
draft="$(gh release view "$GITHUB_REF_NAME" -R "$FEED" --json isDraft --jq .isDraft)"
if [ "$draft" != true ]; then
  echo "Refusing to replace published release assets. Use a new version for a rebuild." >&2
  exit 1
fi
gh release upload "$GITHUB_REF_NAME" "$@" -R "$FEED" --clobber
