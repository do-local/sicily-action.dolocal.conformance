#!/usr/bin/env bash
# Dolocal's nightly run of the suite against the sandbox, with the reference
# integration running alongside. Used by .github/workflows/nightly.yml and, with
# --allow-local, against the local Compose of the sandbox.
#
#   DOLOCAL_SANDBOX_CLIENT_ID=… DOLOCAL_SANDBOX_CLIENT_SECRET=… ci/notturna.sh [out dir] [--allow-local]
#   DOLOCAL_SANDBOX_BASE_URL (default https://ext-sandbox.dolocal.dev), SECONDS_BEHAVIOUR (default 150)
#
# Passes when no contract check failed AND the verdict is not "failed".
# "incomplete" is expected while the OAuth and app-webhook checks are not
# measured yet; it becomes an error once they are (EXPECT_VERDICT=passed).
set -uo pipefail
OUT=${1:-conformance-nightly}; shift || true
LOCALE=${1:-}
QUI=$(cd "$(dirname "$0")/.." && pwd)
BASE=${DOLOCAL_SANDBOX_BASE_URL:-https://ext-sandbox.dolocal.dev}
SECONDI=${SECONDS_BEHAVIOUR:-300}
mkdir -p "$OUT"

# The reference integration watches the sandbox for the whole run (contract + behaviour).
DOLOCAL_SANDBOX_BASE_URL=$BASE node "$QUI/reference-client/integrazione.js" --mode "${REFERENCE_MODE:-good}" --seconds $((SECONDI + 600)) $LOCALE > "$OUT/reference.log" 2>&1 &
RIF=$!
trap 'kill $RIF 2>/dev/null || true' EXIT
sleep 5

node "$QUI/bin/dolocal-conformance.js" run --suite full --capabilities bookings \
  --behaviour-seconds "$SECONDI" --out "$OUT" --base-url "$BASE" $LOCALE 2>&1 | tee "$OUT/suite.log"
CODICE=${PIPESTATUS[0]}

if grep -q '^  contract FAILED' "$OUT/suite.log"; then echo "nightly: contract checks failed"; exit 1; fi
case "$CODICE" in
  0) echo "nightly: passed" ;;
  2) if [ "${EXPECT_VERDICT:-incomplete}" = passed ]; then echo "nightly: incomplete, expected passed"; exit 1; fi; echo "nightly: incomplete (expected while OAuth and webhook checks are placeholders)" ;;
  *) echo "nightly: verdict failed or run error (exit $CODICE)"; exit 1 ;;
esac
