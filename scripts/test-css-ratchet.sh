#!/usr/bin/env bash
# Self-test for css-ratchet.mjs metrics raw_color, raw_px, token_dup_new, token_unused_new.
# Needs CSS_GATE_TOOLS (dir with node_modules: stylelint, fast-glob, @projectwallace/css-analyzer).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$ROOT/scripts/css-ratchet.mjs"
FX="$ROOT/tests/fixtures/css-ratchet"

# run <want-exit> <label> <base-fixture> <head-fixture> [extra gate args...]
run() {
  local want=$1 label=$2 base=$3 head=$4
  shift 4
  local out got
  out=$(node "$GATE" --base "$FX/$base" --head "$FX/$head" --glob '**/*.css' "$@" 2>&1)
  got=$?
  if [ "$got" = "$want" ]; then
    echo "PASS $label (exit $got)"
  else
    echo "FAIL $label (want exit $want, got $got)"
    echo "$out"
    exit 1
  fi
}

# metric <want: zero|pos> <label> <base-fixture> <head-fixture> <metric>
# Asserts on one table row only, so stylelint's own rules cannot change the verdict.
metric() {
  local want=$1 label=$2 base=$3 head=$4 name=$5 out row val
  out=$(node "$GATE" --base "$FX/$base" --head "$FX/$head" --glob '**/*.css' 2>&1)
  row=$(grep -E "^\| $name \|" <<<"$out")
  val=$(awk -F'|' '{gsub(/ /,"",$4); print $4}' <<<"$row")
  if { [ "$want" = zero ] && [ "$val" = 0 ]; } || { [ "$want" = pos ] && [ -n "$val" ] && [ "$val" -gt 0 ]; }; then
    echo "PASS $label ($name head=$val)"
  else
    echo "FAIL $label (want $want, $name head=$val)"
    echo "$out"
    exit 1
  fi
}

# raw_color
run 1 "raw_color worse fails"                 base color-bad
run 0 "raw_color equal passes"                base color-ok
run 0 "raw_color better passes"               base color-better
run 1 "raw_color token-glob off: raw file fails" base tokens-raw
run 0 "raw_color token-glob exempts token file" base tokens-raw --token-glob 'tokens/**'
run 0 "custom property with raw colour is exempt" base custom-prop
run 1 "local custom prop outside token file counts (token-glob set)" base local-prop --token-glob 'tokens/**'
run 0 "local custom prop exempt when no token-glob (legacy)"        base local-prop

# raw_px
run 1 "raw_px worse fails"                    base px-bad
run 0 "raw_px exempt: border width, shadow, @media, 0/1/2px" base px-ok

# token_dup_new (base has pre-existing duplicates; only new ones count)
run 0 "token dup: unchanged duplicates pass"  dup-base dup-base
run 1 "token dup: new duplicates fail"        dup-base dup-bad
run 0 "token dup: new alias of new primitive passes (existing token became alias)" alias-base alias-pair
run 0 "token dup: new alias of existing literal passes" base alias-new
run 1 "token dup: two new literals with same value fail" base literal-pair

# token_unused_new (warn by default, fail with --strict-tokens)
run 0 "token unused new: warn only"           base unused
run 1 "token unused new: strict fails"        base unused --strict-tokens
run 0 "token used new: strict passes"         base used --strict-tokens

# booster_new: bare html/body/:root prefixes count, qualified compounds do not (owner/reviewer 2026-11-28)
metric pos  "booster: html body .a added fails"                     base booster-htmlbody-add booster_new
metric pos  "booster: bare body .a added fails"                     base booster-body-add booster_new
metric zero "booster: html[data-x=\"2\"] .a added passes"          base booster-attr-add booster_new
metric zero "booster: body.page-id-1 .a added passes"               base booster-page-add booster_new
metric zero "booster: exact strip3 line unchanged in base and head passes" booster-exact-base booster-exact-head booster_new
metric zero "booster: :not(a, b) comma list unchanged passes"       booster-notcomma-base booster-notcomma-head booster_new
metric pos  "booster: :not(.a, header *) added to a booster selector fails" booster-notcomma-changed-base booster-notcomma-changed-head booster_new

# booster_new (owner 2026-11-28, boosters never): a new booster fails whatever the totals do
run 1 "booster: adding :is(.x,#z_) .y fails"                    base booster-add-is
run 1 "booster: adding :root:root .x fails"                     base booster-add-root
run 1 "booster: adding .a.a fails"                              base booster-add-dup
run 0 "booster: stripping :is(.x,#z_) .y to .x .y passes"       booster-strip-base booster-strip-head
run 0 "booster: two #z_ reduced to one passes"                  booster-partial-base booster-partial-head
run 0 "booster: unchanged booster moved to another file passes" booster-move-base booster-move-head
run 1 "booster: remove one, add a different new one fails"      booster-swap-base booster-swap-head

# booster_new narrowing (owner 2026-11-30): narrowing an existing :is/:where list is not new; allowance = base boosters, used once
metric zero "narrow: :is list minus .tm-well (booster count same) passes" booster-narrow-base booster-narrow-head booster_new
metric pos  "narrow: :is list gains an arg (widened) fails"             booster-narrow-base booster-widen-head booster_new
metric pos  "narrow: narrowed list plus extra #z_ (heavier) fails"     booster-narrow-base booster-narrow-heavier-head booster_new
metric pos  "narrow: two head selectors narrow one base (pool used once) fails" booster-two-base booster-two-head booster_new

echo "all css-ratchet metric self-tests passed"
