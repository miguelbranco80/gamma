# A recount while the studio looks for the slip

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

[Compare four decisions](../../../../compiler/bin/model/receipt-intervention-proof.mjs)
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
[Controls](proof.test.mjs) add a missing condition, allow two rejection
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

The [replay](../../../../compiler/bin/model/receipt-intervention-run.mjs)
holds the live read at its adapter. It checks the saved state,
arguments, request, receipt, times and claim through the inserted
decision. The [comparison](../../../../compiler/bin/model/receipt-interventions.mjs)
requires a prior proof that the direct and immediate displays agree.
In the short example the machine packed one piece and the caller
reports two. The lookup still returns one. Filed changes to Check.

Both the timeout and interrupted-owner versions are in
`evidence.receiptInterventions`. The brief picks a single changed
example and keeps the scope of the proof beside it. Additional
programs in [the tests](review.test.mjs) can require more than one
condition, allow several public answers or cancel a lookup by
reentering a state. A disagreement between a proof and the simulated
execution fails review.
