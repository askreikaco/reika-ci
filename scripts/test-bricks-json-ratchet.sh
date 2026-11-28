#!/usr/bin/env bash
# Self-test for scripts/bricks-json-ratchet.mjs on tests/fixtures/bricks-json: base/ against each case.
# Needs CSS_GATE_TOOLS (node_modules with stylelint, fast-glob, @projectwallace/css-analyzer), as css-ratchet.mjs does.
set -euo pipefail
cd "$(dirname "$0")/.."
fx=tests/fixtures/bricks-json
gate=scripts/bricks-json-ratchet.mjs
fail=0

# check <name> <head fixture> <expected exit> [failing metric that must appear in the output]
check() {
  local name=$1 head=$2 want=$3 metric=${4:-} out rc
  out=$(mktemp)
  set +e
  node "$gate" --base "$fx/base" --head "$fx/$head" >"$out" 2>&1
  rc=$?
  set -e
  if [ "$rc" -ne "$want" ]; then
    echo "FAIL $name: expected exit $want, got $rc"; cat "$out"; fail=1
  elif [ -n "$metric" ] && ! grep -q "ratchet failed: $metric " "$out"; then
    echo "FAIL $name: exit $rc but metric $metric not reported"; cat "$out"; fail=1
  else
    echo "ok   $name (exit $rc)"
  fi
  rm -f "$out"
}

check "unchanged passes" same 0
check "removed custom CSS passes" removed 0
check "!important in class _cssCustom fails" important 1 important
check "#z_ booster in element _cssCustom fails" booster 1 booster_new
check "new raw hex colour in settings fails" rawhex 1 raw_hex
exit "$fail"
