#!/bin/sh
# Run from gamma-reports/independent-c.
set -eu
mkdir -p tmp
export TMPDIR="$PWD/tmp"
gamma=../../compiler/bin/gamma

check_rules() {
  "$gamma" verify "$1" --core --require check/in_range --require check/at_start \
    --require check/resume_position --require check/record_position
}

for variant in player faulty; do
  "$gamma" check "$variant.gamma"
  "$gamma" build "$variant.gamma" "$variant.ts" --local
done
FAULTY=0 node --test player.test.mjs
check_rules player.gamma

# Keep the faulty case gated on the specific failures.
test_code=0
FAULTY=1 node --test --test-reporter=tap player.test.mjs > faulty.tests.log 2>&1 || test_code=$?
test "$test_code" -eq 1
grep -F 'not ok 2 - a rewind changes the resume point and preserves the record' faulty.tests.log
grep -F '# fail 1' faulty.tests.log
verify_code=0
check_rules faulty.gamma > faulty.verify.log 2>&1 || verify_code=$?
cat faulty.verify.log
test "$verify_code" -eq 1
grep -E 'POSSIBLE +check/record_position' faulty.verify.log
echo 'Original passed. Both checks caught the deliberate edit.'
