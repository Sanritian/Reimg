#!/usr/bin/env bash
# Writes the compose file attached to a release: the repository's single-
# container compose.yaml without its build section, with the Reimg image
# pinned to the release by tag and digest. The resulting file needs no source
# checkout and pulls exactly the signed image.
#   scripts/release-compose.sh <version> <reimg-image@digest> > compose.yaml
set -Eeuo pipefail
cd "$(dirname "$0")/.."

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <version> <reimg-image@digest>" >&2
  exit 2
fi
version=$1
image=$2
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
  echo "not a semantic version: $version" >&2
  exit 1
}
[[ $image =~ ^[a-z0-9./-]+:[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}$ ]] || {
  echo "not a tag@digest reference: $image" >&2
  exit 1
}
[[ $image == *":$version@"* ]] || {
  echo "image tag does not match version $version: $image" >&2
  exit 1
}

build_count=$(grep -cE '^[[:space:]]*build:' compose.yaml || true)
image_count=$(grep -cE '^[[:space:]]*image:' compose.yaml || true)
[[ $build_count -eq 1 && $image_count -eq 1 ]] || {
  echo "compose.yaml must contain exactly one build and one image field" >&2
  exit 1
}

rendered=$(awk -v version="$version" -v image="$image" '
  BEGIN {
    print "# Reimg " version ": docker compose up -d"
    print "# Generated for the release; the single image is pinned by digest and"
    print "# signed (see the release notes to verify it). The API listens on"
    print "# 127.0.0.1:8080 only; put a TLS reverse proxy in front of it to publish"
    print "# it. Settings: optional .env file next to this one, see"
    print "# https://github.com/benerages/pixsheaf/blob/v" version "/docs/configuration.md"
    header = 1
  }
  # Discard the development file header; the generated header above replaces it.
  header && /^(#|[[:space:]]*$)/ { next }
  { header = 0 }
  # Drop the build field and any more-indented mapping lines below it.
  skip && match($0, /^ */) && RLENGTH > indent { next }
  skip = 0
  /^ *build:/ { match($0, /^ */); indent = RLENGTH; skip = 1; next }
  /^ *image:/ { sub(/image: .*/, "image: " image) }
  { print }
' compose.yaml)

if grep -qE '^[[:space:]]*build:' <<<"$rendered"; then
  echo "build section left in generated compose file" >&2
  exit 1
fi
digest_count=$(grep -c '@sha256:' <<<"$rendered" || true)
[[ $digest_count -eq 1 ]] || {
  echo "generated compose file must contain exactly one pinned image" >&2
  exit 1
}
printf '%s\n' "$rendered"
