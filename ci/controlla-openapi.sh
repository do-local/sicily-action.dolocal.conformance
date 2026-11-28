#!/usr/bin/env bash
# Compares the vendored OpenAPI with the site's copy on a branch (default origin/master).
#   ci/controlla-openapi.sh <checkout of sicily-action.dolocal.web> [ref]
set -euo pipefail
WEB=${1:?checkout of the site}; REF=${2:-origin/master}
QUI=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
git -C "$WEB" show "$REF:src/developers/openapi.json" > "$TMP/openapi.json"
DOLOCAL_WEB_OPENAPI="$TMP/openapi.json" node --test --test-name-pattern 'vendored OpenAPI' "$QUI/test/cli.test.js"
