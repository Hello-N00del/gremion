#!/bin/sh
# Build step: bake the Nextcloud apps of apps.lock into <dest> (the image uses
# /usr/src/nextcloud/custom_apps).
#
#   sh bake-apps.sh <lock file> <dest dir>
#
# Per lock line: download the archive, check its sha256, check that every member sits
# under <id>/, extract, and check that appinfo/info.xml declares the pinned version.
# Any failure stops the build with a message naming the app; nothing is left in <dest>
# for the app that failed.
set -eu

LOCK="${1:?usage: bake-apps.sh <lock file> <dest dir>}"
DEST="${2:?usage: bake-apps.sh <lock file> <dest dir>}"

fail() {
  echo "bake-apps: $*" >&2
  exit 1
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Validate the whole lock before the first download.
count=0
while read -r id version sha url extra; do
  case "$id" in ''|'#'*) continue ;; esac
  [ -z "${extra:-}" ] || fail "$id: the lock line has more than four fields"
  printf '%s' "$id" | grep -Eq '^[a-z][a-z_]*$' || fail "$id: not a plain app id"
  printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail "$id: version '$version' is not x.y.z"
  printf '%s' "$sha" | grep -Eq '^[0-9a-f]{64}$' || fail "$id: the sha256 is not 64 lowercase hex characters"
  printf '%s' "$url" | grep -Eq '^https://[^ ]+$' || fail "$id: the URL is not https"
  count=$((count + 1))
done <"$LOCK"
[ "$count" -gt 0 ] || fail "$LOCK lists no app"

mkdir -p "$DEST"
while read -r id version sha url _; do
  case "$id" in ''|'#'*) continue ;; esac
  archive="$TMP/$id.tar.gz"
  curl -fsSL --retry 3 --retry-delay 2 -o "$archive" "$url" || fail "$id $version: download failed ($url)"
  actual="$(sha256sum "$archive" | cut -d' ' -f1)"
  [ "$actual" = "$sha" ] || fail "$id $version: checksum mismatch (pinned $sha, got $actual)"

  # every member is <id> or below it: nothing can land elsewhere in <dest>
  tar -tzf "$archive" >"$TMP/$id.members" || fail "$id $version: not a readable archive"
  if grep -Ev "^(\./)?$id(/|\$)" "$TMP/$id.members" | grep -q .; then
    fail "$id $version: the archive has members outside $id/"
  fi
  if grep -q '\.\./' "$TMP/$id.members"; then
    fail "$id $version: the archive has a parent-directory member"
  fi

  stage="$TMP/stage-$id"
  mkdir -p "$stage"
  tar -xzf "$archive" --no-same-owner -C "$stage" || fail "$id $version: extraction failed"
  [ -f "$stage/$id/appinfo/info.xml" ] || fail "$id $version: no appinfo/info.xml in the archive"
  declared="$(sed -n 's:.*<version>\([^<]*\)</version>.*:\1:p' "$stage/$id/appinfo/info.xml" | head -n 1)"
  [ "$declared" = "$version" ] || fail "$id: the archive declares version '$declared', the lock pins $version"

  rm -rf "${DEST:?}/$id"
  mv "$stage/$id" "$DEST/$id"
  echo "bake-apps: $id $version baked (sha256 $sha)"
done <"$LOCK"
exit 0
