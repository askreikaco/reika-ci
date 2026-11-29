#!/usr/bin/env bash
# Self-test for scripts/bricks-json-ratchet.mjs on tests/fixtures/bricks-json: base/ against each case.
# Net CSS gate (owner 2026-11-29): theme CSS dirs are passed as --theme-base-dir / --theme-head-dir where a case names them.
# Needs CSS_GATE_TOOLS (node_modules with stylelint, fast-glob, @projectwallace/css-analyzer), as css-ratchet.mjs does.
set -euo pipefail
cd "$(dirname "$0")/.."
fx=tests/fixtures/bricks-json
gate=scripts/bricks-json-ratchet.mjs
fail=0

# check <name> <head fixture> <expected exit> [failing metric that must appear in the output] [theme base dir] [theme head dir]
# Theme dirs are relative to the fixture root; omit both for cases without theme CSS (theme bytes count as 0).
check() {
  local name=$1 head=$2 want=$3 metric=${4:-} out rc
  out=$(mktemp)
  set +e
  if [ -n "${5:-}" ]; then
    node "$gate" --base "$fx/base" --head "$fx/$head" --theme-base-dir "$fx/$5" --theme-head-dir "$fx/$6" >"$out" 2>&1
  else
    node "$gate" --base "$fx/base" --head "$fx/$head" >"$out" 2>&1
  fi
  rc=$?
  set -e
  if [ "$rc" -ne "$want" ]; then
    echo "FAIL $name: expected exit $want, got $rc"; cat "$out"; fail=1
  elif [ -n "$metric" ] && ! grep -q "ratchet failed: $metric " "$out"; then
    echo "FAIL $name: exit $rc but metric $metric not reported"; cat "$out"; fail=1
  elif [ -z "$metric" ] && grep -q "ratchet failed:" "$out"; then
    echo "FAIL $name: exit $rc but a ratchet failure was reported"; cat "$out"; fail=1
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
# net CSS gate: Bricks custom CSS +200 B and theme CSS change decide net_css_bytes
check "net: bricks +200 B, theme -300 B passes" plus200 0 "" theme/base theme/minus300
check "net: bricks +200 B, theme -100 B fails" plus200 1 net_css_bytes theme/base theme/minus100
# new non-empty global classes are allowed; new empty global classes fail
check "new non-empty global class passes" newclass 0
check "new empty global class fails" emptyclass 1 empty_global_classes
# !important fails even when net CSS bytes fall (theme dir emptied: -1000 B)
check "!important fails even if net bytes fall" important 1 important theme/base theme/none
exit "$fail"
