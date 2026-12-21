#!/bin/sh
# Run from gamma-reports/independent-b.
set -eu
export TMPDIR="$PWD/tmp"
mkdir -p "$TMPDIR"
gamma=../../compiler/bin/gamma
unset APP SENSOR

# Each broken case must differ from the original by exactly the stated edit.
sed 's/reading.percent >= 80/reading.percent > 80/' cistern.gamma | cmp - late-stop.gamma
sed 's/Math.floor/Math.round/' sensor.mjs | cmp - rounded.mjs

"$gamma" check cistern.gamma
"$gamma" check late-stop.gamma
"$gamma" build cistern.gamma generated.ts --local
"$gamma" build late-stop.gamma late-stop.ts --local

verify_rules() {
  "$gamma" verify "$1" --core --require check/starts_off --require check/refill \
    --require check/stop --require check/hold
}
verify_rules cistern.gamma > verify.log
cat verify.log
code=0
verify_rules late-stop.gamma > late-stop.log 2>&1 || code=$?
cat late-stop.log
test "$code" -eq 1
grep -Eq '(POSSIBLE|REFUTED) +check/stop' late-stop.log

exercise() {
  code=0
  result=$(APP=$1 SENSOR=$2 node --test --test-reporter=tap cistern.test.mjs 2>&1) || code=$?
  printf '\nApp %s, sensor %s\n' "$1" "$2"
  printf '%s\n' "$result" | sed -nE '/^(ok |not ok |# (pass|fail)|    .* after [0-9]+ mm|  expected:|  actual:)/p'
  test "$code" -eq "$3"
  printf '%s\n' "$result" | grep -qx "# fail $4"
  shift 4
  for distance do
    printf '%s\n' "$result" | grep -q "after $distance mm"
  done
}
exercise original original 0 0
exercise late original 1 2 800 801
exercise original round 1 1 209
