#!/usr/bin/env bash
set -euo pipefail

root=$(git rev-parse --show-toplevel)
cd "$root"
baseline=23eb079b83d44342cd2bf71b0997048905383d4e
out=${1:?Pass an absolute path for an empty output directory}
if [[ "$out" != /* || -e "$out" ]]; then
  printf 'The output must be a new absolute directory.\n' >&2
  exit 2
fi
umask 077
mkdir -p "$out/legacy"
git archive "$baseline" | tar -x -C "$out/legacy"
(
  cd "$out/legacy"
  npm ci
  VERCEL=1 VITE_GOOGLE_PHOTOS_CLIENT_ID='' VERCEL_GIT_COMMIT_SHA="$baseline" npm run build
)

export LEGACY_WORKSPACE_DIST="$out/legacy/dist"
export LEGACY_TRANSFER_FIXTURES="$out/synthetic-fixtures"
export DEDICATED_WORKSPACE_DIST="$out/dedicated-boundary"
export NORMAL_WORKSPACE_DIST="$out/normal"
export WORKSPACE_DIST="$out/portal"
revision=$(git rev-parse HEAD)
node tests/transactional-proof/make-legacy-fixtures.mjs "$LEGACY_WORKSPACE_DIST" "$LEGACY_TRANSFER_FIXTURES"
VERCEL=1 VITE_GOOGLE_PHOTOS_CLIENT_ID='' VERCEL_GIT_COMMIT_SHA="$revision" npm run build -- --outDir "$WORKSPACE_DIST"
VITE_TRANSACTIONAL_WORKSPACE_ORIGIN=http://127.0.0.1:18940 npm run build -- --outDir "$DEDICATED_WORKSPACE_DIST"
node node_modules/@playwright/test/cli.js test -c tests/transactional-proof/origin-boundary.config.ts --reporter=line --output "$out/boundary-tests"
node node_modules/@playwright/test/cli.js test -c tests/transactional-proof/hardening.config.ts --reporter=line --output "$out/hardening-tests"
GITHUB_SHA="$revision" npm run build -- --outDir "$NORMAL_WORKSPACE_DIST"
node node_modules/@playwright/test/cli.js test -c tests/transactional-proof/consultation.config.ts --reporter=line --output "$out/consultation-tests"
VERCEL=1 VITE_GOOGLE_PHOTOS_CLIENT_ID='' VITE_TRANSACTIONAL_PORTAL=0 VERCEL_GIT_COMMIT_SHA="$revision" npm run build -- --outDir "$out/refuge"
REFUGE=1 WORKSPACE_DIST="$out/refuge" node node_modules/@playwright/test/cli.js test -c tests/transactional-proof/consultation.config.ts --project=consultation --reporter=line --output "$out/refuge-tests"
export WORKSPACE_DIST="$out/dedicated-workspace"
VERCEL=1 VITE_GOOGLE_PHOTOS_CLIENT_ID='' VITE_TRANSACTIONAL_PORTAL=0 VITE_TRANSACTIONAL_WORKSPACE_ORIGIN=http://127.0.0.1:16842 VERCEL_GIT_COMMIT_SHA="$revision" npm run build -- --outDir "$WORKSPACE_DIST"
node node_modules/@playwright/test/cli.js test -c tests/transactional-proof/workspace.config.ts --reporter=line --output "$out/workspace-tests"