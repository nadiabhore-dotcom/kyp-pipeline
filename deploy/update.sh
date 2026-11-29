#!/bin/sh
# Moves the server to a release, but only one the owner signed.
#
#   /opt/kyp-pipeline/deploy/update.sh release-2026-11-30
#
# The release's signature must match the owner's public signing key in
# /etc/kyp-pipeline/allowed_signers, a file kept on the server and never in
# the repository. A release signed by anyone else, or not signed at all, is
# refused before any of its code is checked out or built. So even someone
# who took over the GitHub account cannot get their code run here.
set -eu

TAG="${1:?usage: update.sh <release-tag>}"
REPO_DIR="${KYP_REPO_DIR:-/opt/kyp-pipeline}"
SIGNERS="${KYP_ALLOWED_SIGNERS:-/etc/kyp-pipeline/allowed_signers}"

case "$TAG" in
  release-*) ;;
  *) echo "refused: releases are named release-..." >&2; exit 1 ;;
esac
[ -s "$SIGNERS" ] || { echo "refused: $SIGNERS is missing or empty" >&2; exit 1; }

cd "$REPO_DIR"
git fetch --quiet origin "refs/tags/$TAG:refs/tags/$TAG"

# The check that matters: a valid signature from the owner's key
if ! git -c gpg.format=ssh -c gpg.ssh.allowedSignersFile="$SIGNERS" verify-tag "$TAG" 2>/dev/null; then
  echo "refused: $TAG is not signed by the owner's key; nothing was changed" >&2
  exit 1
fi

git -c advice.detachedHead=false checkout --quiet "refs/tags/$TAG"
docker compose -f deploy/docker-compose.yml build --quiet
echo "now on $TAG ($(git rev-parse --short HEAD)), signature verified"
