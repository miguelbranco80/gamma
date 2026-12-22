# Which worker target reaches the controller?

> To reproduce the commands including `inference.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/worker-pool/RESULTS.md) at `374f09b4`. The rebuild retired those review scripts.

Read [the seven programs](README.md) before opening [the owner's tests](key/README.md) for a blind pass. The order, replacements, occupancy and expected results were fixed before running review. Gamma received one standalone program per invocation. Each version covers a single pool.

## What the reader can tell

When the caller changes the target from 2 to 1 to 0 and the pool is idle, b4 still queues 1. It treats zero as missing. At `1e5d41fe`, `--decisions` showed the local exception, and a saved exchange example exposed it. At `c549160b` the short correction example itself shows the final 1 next to two zeros. It also proves the queued target covers occupied workers. The exact quantity remains open.

At `c549160b` the original and the helper rewrite b3 both queue the larger of the latest target and occupancy. The brief for b3 states precisely when to investigate a mismatch, while the original states when to record success. Both terminal conditions are available in full review.

Two useful examples were absent from the short results at both revisions.

- **An unnecessary-looking write.** In b1 the proof says to queue only when the order and occupancy differ. A target of 9 with 9 busy workers goes straight to Recorded. The controller is still configured for 42. Occupancy alone cannot tell us its target.
- **An overly generous confirmation.** In b2 the rule says `≥` in place of `=`. With 4 queued, all four displayed acknowledgment values (1 through 4) give the same answers as the original. A separate SQLite run with a reply of 5 produced Recorded in b2 and Check in the original. The frozen test also exercises this mistake with 6 queued and 8 returned.

## Counts on the frozen set

Five owner questions apply to each of seven programs. Does every successful occupancy decision queue the write? Does its quantity meet the latest target and occupancy separately? Does it equal one of them? Does a positive response lead to Recorded exactly when it matches that command? The last four questions apply only when the relevant command or reply exists. The examples demonstrate five failures. The other thirty conditions hold by inspection of these tiny programs.

| Measure | `1e5d41fe` | `c549160b` |
| --- | ---: | ---: |
| Programs with a correction proof | 6 | 7 |
| True conditions entailed by these proofs | 26/30 | 29/30 |
| Solver answers replayed for these proofs | 692 | 842 |
| SQLite histories in the correction evidence | 30 | 49 |
| Distinct failures visible in those histories | 2/5 | 3/5 |
| Including remote decision and exchange examples | 4/5 | 4/5 |

The proof count includes only `evidence.corrections`. Other checked local facts may let a reader derive more. Witness counts use the owner's expectations after review. Gamma never chose the desired business rule. A proof identifying the changed acknowledgment rule still earns no witness credit without an example exhibiting the discrepancy.

At `c549160b` the remaining true property was b4's lower bound against the latest request. Accepting every positive update sets the stored value exactly. Ignoring zero retains a nonnegative value. Either way the stored number is at least the latest request. In this case `atLeastLatest: false` records an unsuccessful proof attempt. The row's `exact: true` concerns when the write is queued.

## After reading the key

A new [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/worker-pool/key/inference.test.mjs) keeps an inequality between
the saved target and the latest correction. It proves b4's bound.
Ignoring one or 511 instead of zero defeats the proof. Receipt
examples also try one above and one below the issued number even
when the caller asked for a different amount. On a command of four,
a reply of five reaches Check in the original and Recorded in b2.
An equivalent rewrite and the original show the same comparison
first in the short review.

The first rerun on these known programs replayed 847 solver answers
and 55 histories. It established all 30 true conditions. Four of
the five mistakes appeared directly in the correction examples.
A separate remote reply example supplied the missing case where
b1 skips the command on equality. No business policy was passed
to review. Run `node --test 04-bench/automatic/worker-pool/key/inference.test.mjs`
for the targeted checks.

## What if the reply queues nothing?

Run `node --test 04-bench/automatic/worker-pool/key/brief.test.mjs`.
The [report test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/worker-pool/key/brief.test.mjs) checks the complete short
comparison for the original and b3. It replays the proof files and
checks that all five distinct failures are represented directly in
the correction evidence. The [independent scoring key](key/expected.mjs)
remains the one used in the blind experiment.

In b1, changing only the busy count from four to three leaves a
settled read, no resize request and a Recorded result. The test
changes the recorded queue to invalidate the example. A second control
moves the skipped request to a count of 511. The search can still
find it. A guard that rejects 511 prevents that example.
An empty search establishes nothing about the existence of such a run.

## Independent recipient

On each compiler revision, all 70 inputs ran uninterrupted and again across process exit during the read. Each group had 16 cases with a different attempted command, stored target or visible status. Ten had the wrong controller target, eleven the wrong status, and five both. All 70 abandoned reads recovered.

The owner rejects unsafe shrink attempts. The hypothetical positive responses in b6 for 3 requested with 4 occupied therefore cannot occur at this controller. Conversely, an adapter can acknowledge 24 and actually install 25. The public answer stays Recorded in both the honest and dishonest control. The example uses a fixed occupancy per run. A production controller needs to recheck changing leases on application.

## Reproduce

From the built repository root with the [review prerequisites](README.md), run the independent tests, then generate fresh reports. The [scorer](score.mjs) checks the saved correction equations against the independently specified commands and replies, reruns the correction proof files in Z3, and counts examples by program and broken condition.

```sh
here=04-bench/automatic/worker-pool
node --test --test-concurrency=1 "$here/key/worker-pool.test.mjs"
work=$(mktemp -d)
node "$here/variants.mjs" "$work/src"
for file in "$work"/src/*.gamma; do
  name=$(basename "$file" .gamma)
  compiler/bin/gamma review "$file" --brief --out "$work/$name-brief"
done
node "$here/score.mjs" "$work"
```

Keep the generated sources alongside the reports until scoring completes. To compare compiler revisions, use the same fixture directory in both checkouts and a fresh output directory per run. Generated examples can vary with the solver.
