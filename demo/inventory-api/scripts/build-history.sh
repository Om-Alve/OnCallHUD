#!/usr/bin/env bash
# Force-pushes a fixed history of inventory-api to a remote branch:
#   1. "Release 1.7.4"                       the committed tree with every scripts/history patch reversed
#   2. "Let a request reserve several units" 1-reserve-quantity.patch: brings in the reserveStock crash
#   3. "Release 1.8.0"                       2-release-1.8.0.patch: the version bump; the tree as committed
# The bug comes in with the feature that wrote it and the release is its own commit, as in a
# repository where a revert of the feature does not also undo the release.
# The tree comes from this checkout's HEAD, not the working directory, and the
# scripts/ directory is left out, so every run produces the same commit SHAs.
#
# Usage: DEMO_REPO_GUARD=<substring of remote> scripts/build-history.sh <remote-url> <branch>
set -euo pipefail

die() {
  echo "build-history: $*" >&2
  exit 1
}

[ $# -eq 2 ] || die "usage: DEMO_REPO_GUARD=<substring> $0 <remote-url> <branch>"
remote=$1
branch=$2

guard=${DEMO_REPO_GUARD:-}
[ -n "$guard" ] || die "refusing to force-push: set DEMO_REPO_GUARD to a string the remote URL must contain"
case "$remote" in
  *"$guard"*) ;;
  *) die "refusing to force-push: remote '$remote' does not contain DEMO_REPO_GUARD '$guard'" ;;
esac

app_dir=$(cd "$(dirname "$0")/.." && pwd)
top=$(git -C "$app_dir" rev-parse --show-toplevel)
prefix=$(git -C "$app_dir" rev-parse --show-prefix)
source_commit=$(git -C "$app_dir" rev-parse HEAD)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Isolated from user and system config so hooks, signing and templates cannot change the SHAs.
build_git() {
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git -C "$work/repo" "$@"
}

commit() {
  local date=$1 message=$2
  build_git add -A
  GIT_AUTHOR_NAME="Luis Okafor" GIT_AUTHOR_EMAIL="luis.okafor@example.com" \
    GIT_COMMITTER_NAME="Luis Okafor" GIT_COMMITTER_EMAIL="luis.okafor@example.com" \
    GIT_AUTHOR_DATE="$date" GIT_COMMITTER_DATE="$date" \
    build_git commit -q --no-verify -m "$message"
}

mkdir -p "$work/repo"
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git init -q -b "$branch" "$work/repo"

git -C "$top" archive --format=tar "HEAD:$prefix" | tar -xf - -C "$work/repo"
mv "$work/repo/scripts/history" "$work/history"
rm -rf "$work/repo/scripts"

for patch in 2-release-1.8.0 1-reserve-quantity; do
  build_git apply -R "$work/history/$patch.patch"
done
commit "2026-11-17T09:30:00+00:00" "Release 1.7.4"

build_git apply "$work/history/1-reserve-quantity.patch"
commit "2026-11-23T11:20:00+00:00" "Let a request reserve several units

POST /reservations takes a quantity, 1 when the request names none, and
holds that many units of the SKU."

build_git apply "$work/history/2-release-1.8.0.patch"
commit "2026-11-23T11:42:00+00:00" "Release 1.8.0"

new_head=$(build_git rev-parse HEAD)
current=$(git ls-remote "$remote" "refs/heads/$branch" | cut -f1)

echo "source:  $prefix at $source_commit"
echo "remote:  $remote"
echo "branch:  $branch"
echo "current: ${current:-<branch does not exist>}"
echo "new:     $new_head"
build_git log --format='         %h %s'

if [ "$current" = "$new_head" ]; then
  echo "remote branch already at $new_head; nothing to push"
  exit 0
fi
echo "force-pushing; this overwrites ${current:-nothing} on $branch"
git -C "$work/repo" push -q --force "$remote" "HEAD:refs/heads/$branch"
echo "pushed $new_head"
