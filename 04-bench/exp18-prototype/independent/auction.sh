#!/bin/sh
set -eu
export TMPDIR="$PWD/tmp"
mkdir -p "$TMPDIR"
gamma=../../compiler/bin/gamma
check_rule() {
  "$gamma" verify "$1" --core --require check/no_bid --require check/highest \
    --require check/first_wins_ties --require check/final
}
negative() {
  expected=$1
  shift
  code=0
  "$@" > tmp/negative.log 2>&1 || code=$?
  sed "s|file://$PWD/|./|g" tmp/negative.log
  test "$code" = 1
  grep -Fq "$expected" tmp/negative.log
  unlink tmp/negative.log
}

sed 's/if b.cents > top.cents/if b.cents >= top.cents/' auction.gamma | cmp - late-wins.gamma
"$gamma" check auction.gamma
"$gamma" build auction.gamma generated.ts --local
node --test auction.test.mjs
check_rule auction.gamma

"$gamma" check late-wins.gamma
"$gamma" build late-wins.gamma late-wins.ts --local
negative 'POSSIBLE  check/first_wins_ties' check_rule late-wins.gamma
negative 'views.v1.paddle' "$gamma" compare auction.gamma late-wins.gamma
negative 'actual: { paddle: 27, cents: 4500 }' env LATE_WINS=1 node --test auction.test.mjs

# Host-only mutation. Map each bidder to the next numbered paddle.
sed 's/client.bid(lot, { paddle, cents });/client.bid(lot, { paddle: paddle + 1, cents });/' auction.test.mjs > wrong-host.mjs
negative 'actual: { paddle: 42, cents: 3000 }' node --test wrong-host.mjs
echo "All positive and negative controls behaved as expected."
