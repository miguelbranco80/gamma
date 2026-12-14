#!/bin/sh
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d "${TMPDIR:-/tmp}/gamma-embedded.XXXXXX")
echo "Results in $work"
rustc --edition=2021 -D warnings core.rs -o "$work/core"
"$work/core" > "$work/graph"
python3 model.py "$work"
z3 fee.smt2 > "$work/fee"
test "$(cat "$work/fee")" = "$(printf 'unsat\nsat')"
echo 'Fee checked, extra cent detected'
"${LEAN:-lean}" Writer.lean > "$work/axioms" || { cat "$work/axioms"; exit 1; }
cat "$work/axioms"
for theorem in consume retain translation; do
    grep -Fxq "'$theorem' depends on axioms: [propext]" "$work/axioms"
done
PATH="$(cd ../.. && pwd)/node_modules/.bin:$PATH"
export PATH
tsc -p tsconfig.json
node trial.ts "$work/graph" "$work"
node admission.ts "$work/graph" "$work"
python3 faults.py "$work"
python3 releases.py "$work"
