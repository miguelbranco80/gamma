# A recount while the studio looks for the slip

> To reproduce the command for `proof.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/intervening/README.md) at `374f09b4`. The rebuild retired that script.

The studio stored three pieces from batch Clay-7. After the desk loses
the reply it asks the studio for its record. Someone counts again and
reports four while that read is already in progress.

[The desk](kiln.gamma) ignores a recount before a loss. While checking
the record it remembers a new count for the same batch. Which count must
agree with the receipt?

## Run the independent control

Use Node 24 and Rust from the repository root. Install TLC and Z3 as
described in [the compiler instructions](../../../../compiler/README.md)
for the review.

```sh
npm ci
npm run build:compiler
b=04-bench/automatic/receipt-study/intervening
node --test "$b/kiln.test.mjs"
compiler/bin/gamma review "$b/kiln.gamma" --out "$(mktemp -d)"
```

[Predictions](predictions.json) and source were frozen before the
original review at `bd0cb5d2`. The [test](kiln.test.mjs) checks both
digests. It uses a separate SQLite database for the actual studio,
checks the request and the stored count, then controls what the adapter
returns. Each row fixes the receipt for the entire comparison.

| Slip | Direct | Lookup | Recount 4 | Recount 3 | Other batch | Compare with original |
| --- | --- | --- | --- | --- | --- | --- |
| Truthful 3 | Filed | Filed | Check | Filed | Filed | Filed |
| Altered 4 | Check | Check | Filed | Check | Check | Check |

There were 32 histories. For each slip we tried one direct reply and
five lookup variants after each of three losses. One waited for a
timeout. One also reopened the desk before lookup. One interrupted
the adapter after the studio committed and recovered with a fresh
owner. The runner checks that it still owns the lookup through the
recount. The final column changes the program to check the slip against
the original load, keeping the same live correction.

The original review proved that the two immediate paths agreed. It
explicitly excluded other decisions. It found a surprising count and a
change in how the desk handles Recount. Those findings left open what a
single intervention could change with the exact same slip. The desk
owner has to decide whether Filed certifies what was packed or what
someone last counted.

## Can a single input change the decision?

[Compare four decisions](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-intervention-proof.mjs)
with one shared receipt. The direct answer and the loss see identical
initial data. The loss supplies a state for the caller. The caller
supplies the state that finally sees the receipt. No second link can
force the read to see the old state. Four independent clocks allow the
recount to matter even one millisecond later.

For this program any difference needs the same batch and a different
count. When the direct answer would show Filed, those two conditions
force the recovered answer to show Check. Other programs can have
additional requirements, or a choice between several different
answers. The conclusion concerns two committed paths and successful
reads. It assumes the same receipt on both paths.

Run `node --test 04-bench/automatic/receipt-study/intervening/proof.test.mjs`.
[Controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/intervening/proof.test.mjs) add a missing condition, allow two rejection
labels, reenter the same state and change the decision clock. This
check requires every route of the caller to stay in the waiting state
without a new command, state entry or cancellation.

### See the actual change

```sh
d=$(mktemp -d)
b=04-bench/automatic/receipt-study/intervening
compiler/bin/gamma review "$b/kiln.gamma" --brief --out "$d/report"
z3 "$d/report/current/receipt-intervention-0.smt2"
node --test "$b/review.test.mjs"
```

The [replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-intervention-run.mjs)
holds the live read at its adapter. It checks the saved state,
arguments, request, receipt, times and claim through the inserted
decision. The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-interventions.mjs)
requires a prior proof that the direct and immediate displays agree.
In the short example the machine packed one piece and the caller
reports two. The lookup still returns one. Filed changes to Check.

Both the timeout and interrupted-owner versions are in
`evidence.receiptInterventions`. The brief picks a single changed
example and keeps the scope of the proof beside it. Additional
programs in [the tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/intervening/review.test.mjs) can require more than one
condition, allow several public answers or cancel a lookup by
reentering a state. A disagreement between a proof and the simulated
execution fails review.

## What if the original receipt never shows the difference?

The desk may care about a recount only when the original load
exceeded one. Starting at one then trying more recounts will never
expose the change. [The search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-intervention-search.mjs)
can propose a new launch, receipt and caller. Each candidate has to
make the write, look up the same key and reproduce the difference
in SQLite. The receipt remains the same across the new direct,
recovered and edited histories. The search uses a write from startup,
up to 48 scalar fields and the original short time window. It can
miss feasible examples.

[New conditions](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-intervention-conditions.mjs)
are guesses until a separate solver check rules out disagreement
without them. Up to eight comparisons can enter the final proof.
Changing one field in every saved example does not make that field
necessary.

```sh
b=04-bench/automatic/receipt-study/intervening
node --test "$b/search.test.mjs"
node "$b/matrix.mjs"
```

The [four switches](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/intervening/matrix.mjs) vary the batch check, a minimum
opening count, a recount of exactly 37 and a rack named night. Each
of 16 programs has a timeout path and an owner-loss path. Ordinary
inputs exposed a change on four of those 32 comparisons. Guided
search exposed the other 28. All 32 had a sufficient condition for
a specific change given the original public result.

A separate finite table evaluated 96,000 combinations of inputs and
paths. It found 3,096 differences and no violation of a reported
necessary or sufficient condition. The table also rejects two false
claims deliberately inserted into the audit. It cannot replace the
solver's wider check or confirm what any outside studio stored.
