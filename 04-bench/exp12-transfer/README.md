# Can the van take two bikes?

> To reproduce the commands including `reply.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/exp12-transfer/README.md) at `374f09b4`. The rebuild retired those review scripts.

A crew wants four bikes. Nine are available above the dock's minimum
stock and the van has two empty racks. The [crew](owner.txt) wants an
offer for two. One [edit](edits.mjs) offers four. Another says that
nothing fits. The first is a mistake. The second is a deliberate
all-or-nothing rule. Both change the job.

An independent agent wrote this local exercise from the language and
runtime documentation. The [program](original.gamma) starts an inspection,
queues early scans, limits the handoff to 90 seconds and looks up a
possibly committed hold after a lost answer. It contains no verification
clauses. The [fleet](fleet.mjs) reserves bikes and racks in one transaction
in its own SQLite database. The [driver](drive.mjs) can stop before or
after that transaction and reopen the worker. Interruptions and clocks
are scripted. No fleet service or physical equipment is involved.

## Run it

Use Node 24, npm, Rust and [Z3](../../scripts/README.md#tools) from
the repository root. Set `TLC_JAR` for the full review.

```sh
npm ci
npm run build:compiler
d=04-bench/exp12-transfer
node "$d/trial.mjs" test
node "$d/trial.mjs" key
node --test "$d/refine.test.mjs"
node "$d/reading.mjs" score "$d/readers-7e6d9f4.json"
scratch=$(mktemp -d)
node "$d/trial.mjs" export "$scratch/crew"
compiler/bin/gamma review "$d/original.gamma" --decisions
# The next command should exit 1 and show a different offer.
compiler/bin/gamma review "$d/original.gamma" "$scratch/crew/sources/m08.gamma" --brief
```

The [26 trips](cases.mjs) list the expected quantity, calls and outcomes
by hand. A [separate check](oracle.mjs) looks at both inventories, the
permit log, the actual calls and the panel after every step. All 494 runs
gave the expected verdict across 17 programs and two adapter edits. Both
adapter errors survive a source-only check by construction. One reserves
a single rack for a larger load. The other looks for the order in the
wrong column. The original and four equivalent rewrites passed every
trip. Each of the other 12 programs failed at least its named trip.

## First reading at 7e6d9f4

The [plan](../../journal/2026-12-17-before-the-next-key.md) locked the anonymous export before
the review. All ten readers returned their votes before the application,
labels, compiler answers or votes were examined together. No reader got
another reader's answers. Each saw the crew's instructions and just one
of the following formats across 16 edits. The compiler got only source.
In the last row readers knew the older version met the brief.

| Format | Lines for all edits | Distinct texts | Correct out of 16 by reader | Unknown by reader |
| --- | ---: | ---: | ---: | ---: |
| Source | 1,870 | 16 | 16, 16 | 0, 0 |
| Short report | 176 | 11 | 7, 6 | 9, 10 |
| Decisions | 1,010 | 8 | 6, 6 | 10, 10 |
| Full report | 3,720 | 15 | 10, 10 | 6, 6 |
| Short release comparison | 88 | 12 | 16, 16 | 0, 0 |

[All votes and reasons](readers-7e6d9f4.json) are frozen. There were
no wrong definite answers. Policy changes count as violations of the
original brief. Each pair of agent readers saw the same edits. This
measures neither human reading time nor the rate of mistakes in the wild.

Gamma analyzed all 17 versions and sampled recovery on each. Comparing
with the original replayed the eight mistakes and four policy changes.
One of those changes also broke migration by dropping a deferred scan.
The four controls proved equivalent for fresh decisions, views and
executable guards. The [two-way test](refine.test.mjs) repeats the
checks in both directions. Changing the order of the minimum calculation
and reading from an equal permit need solver proofs. A local name and a
negated comparison normalize to the same decision.

The comparison shows *what changed*. Correctness of the original is
extra information. The single-program reports had a different problem.
One short report served both an either-ID scan and four good rewrites.
The decision table omitted the successful inspection and the scan test.
Even the full reports left the exact load and those two exits unclear.
A bound of at most four bikes is consistent with refusing all partial
loads. Read this result before tuning the reports on the exercise.

## Which result can the queued scan change?

No capacity ends the job directly. Otherwise the inspection opens a
90-second window. Any queued scans run at that same instant. They
can start the hold but cannot expire the offer. Excluding expiry
there must leave the direct no-capacity result possible.

The [reply check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/exp12-transfer/reply.test.mjs) now accounts for all eleven handlers
and the three panel fields after every reply in each of the seventeen
programs. It compares the committed panel with independent expectations,
including a restart with scans waiting. A mismatched scan that re-enters
the state replaces the alarm at the original due time during replay.
A later live mismatch can still extend the timer.

```sh
node --test 04-bench/exp12-transfer/reply.test.mjs
```

These checks explain how the versions differ. The frozen results above
use the older compiler.

## Why does the same scan finish differently?

The caller already has both IDs. Send the scan at 90 seconds and it
expires. Send it before the inspection finishes and the worker handles
it right as the offer opens. It can start a hold. The earlier checker
required both trials to take the same exit. It threw away a correct
decision table when those times differed.

The [caller checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/exp12-transfer/caller.test.mjs) keep both decisions at their actual
clocks. All 17 programs have a checked scan rule and an example for each
of the three branches. The tests independently exercise 272 schedules.
They inspect the alarm and write as well as the state. The two edits
below are particularly easy to confuse. On `m07` a scan just before expiry extends the
handoff cutoff. On `m12` a mismatched scan replaces the alarm. The saved
deadline remains the original in both programs.

```sh
node --test 04-bench/exp12-transfer/caller.test.mjs
scratch=$(mktemp -d)
node 04-bench/exp12-transfer/trial.mjs export "$scratch/crew"
for id in original m03 m07 m10 m12
do
  compiler/bin/gamma review "$scratch/crew/sources/$id.gamma" --decisions
done
```

In the [worker check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-caller-move-the-deadline)
the same scan arrived at 0 and at 89,999 ms. The original set both
cutoffs to 90,000 ms. For `m07` they were 90,000 and 179,999 ms.
At 90,000 ms the second `m07` job still called the adapter. It even
did so at 179,998 ms. Pausing that claim for one millisecond caused
expiry without a call. Only the equation for the queued cutoff is
proved. The worker runs use specific schedules.

## How much must the reader recompute?

The older decision table repeated the complete permit test inside the
quantity on both branches. The [assignment check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-assignments.mjs)
tries the expression selected by an already established condition.
The ordinary decision proof must still check the entire new table.
If either step fails, keep the earlier version. For a valid permit
the original reads `saved.bikes`. The equivalent `m05` reads
`input.order.bikes`. These are equal on that branch. The failure
branch reads zero in both. Verify with `node --test 04-bench/exp12-transfer/reply.test.mjs`.

The [receipt condition](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-makes-a-receipt-count)
asks just when a committed `Issued` or a subsequent lookup's `Found`
produces `Held`. The original needs a nonempty code and equality on
bikes, dock, job, revision and van. In `m04` the job alone and a
nonempty code suffice on either route. In another edit the test stays
the same but the retry looks up the van. The receipt test and the key
requested from the fleet are different parts of the decision.

## What if the inspector gives a different answer on retry?

Run `compiler/bin/gamma review 04-bench/exp12-transfer/original.gamma --recover`.
[Two scans are waiting](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-two-waiting-callers-survive-a-crash)
when the worker is killed. An open inspection can queue a hold on
replay. A closed inspection leaves both scans stored in a terminal
job. Both answers match uninterrupted executions with those answers.
An old worker's reply after the retry starts changes neither result.

## Can a different van get a permit?

[Change one field](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-part-of-the-reply-changed-the-decision)
on either answer in `m04`, the job-only edit. On the direct reply
and on the lookup, each of dock, van, quantity and revision can change
without changing “Held”. Changing the job gives “Call dispatch”.
The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-contrasts.test.mjs) checks all ten
changes and both starting examples. The original has no such mixed
comparison. That absence alone cannot prove it checks every value.

## What fits in two racks?

Later work uses the known edits to improve the review. Keep those
results separate from the first reading. Run
`node --test 04-bench/automatic/quantity.test.mjs`. The
[derived rule](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-it-offer-the-largest-quantity-that-fits)
now distinguishes these four programs. Here the target is four.

| Program | Rule | Nine bikes to spare, two racks | Two bikes to spare, four racks |
| --- | --- | --- | --- |
| Original | Largest load within all three limits | 2 | 2 |
| `m08` | Omits the rack limit | 4 | 2 |
| `m09` | Requires the entire target | No offer | No offer |
| `m15` | Keeps one extra bike at the dock | 2 | 1 |

All four rules also satisfy the old upper bound of four bikes.
The proof covers the choice on inspection. A queued scan can
immediately act on the result. A real fleet can still reject the
reservation.

## What happens between offer and handoff?

All 17 versions preserve all five fields when the hold queues. The
offer itself differs. The [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-worker-send-the-original-offer)
can also find departures after the offer. Run
`node --test 04-bench/automatic/offered-record.test.mjs` for additional
edits kept separate from the original reading.

One rejected scan overwrites just the revision. Two scans can arrive
before inspection finishes. On replay the second scan sends revision
17 after the inspector offered 4. Comparing the request with the saved
state just before the send misses this change. The other tests include
a replacement on cancellation, a special job, a substitution only when
three fit and a second write site that sends zero bikes on timeout.

## Which revision can count as Held?

For every successful entry to `Finished` with `status = "Held"`
in the original, the program queued one `Fleet.hold` and the receipt
matches its job, dock, van, quantity and revision. The [extra controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-origin.test.mjs)
change either the queued order, the saved copy, the copy kept on
loss or the copy kept on a lookup timeout. Every program still tests
the whole saved order. In the last one a lookup can confirm revision
17 after the worker queued 0. It takes two timeouts to see it.

Run `node --test 04-bench/automatic/receipt-origin.test.mjs`.
The [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-request-does-an-accepted-receipt-match)
holds for `m11` as well. That program can poll with the van in place of the job.
A receipt check can protect the final decision while the lookup itself is wrong.

## Reproduce the original evidence

Use the current repository root and [review tools](../../scripts/README.md#tools).
The compiler and report renderers must come from the indicated revision.
Use a new directory each time.

```sh
d=04-bench/exp12-transfer
scratch=$(mktemp -d)
mkdir "$scratch/version"
git archive 7e6d9f4 | tar -x -C "$scratch/version"
(cd "$scratch/version" && npm ci && npm run build:compiler)
export GAMMA_ROOT="$scratch/version"
node "$d/reading.mjs" collect "$scratch/run"
node "$d/reading.mjs" prepare "$scratch/run"
node "$d/reading.mjs" compare "$scratch/run" "$d/readers-7e6d9f4.json"
```

[The driver](reading.mjs) reconstructs the locked manifest. The
[shared scorer](../automatic/reader-trial.mjs) checks the instructions,
rendered texts, proof outcomes and changed traces. To repeat the reading,
give each reader their own copy of just one `reader-<format>` directory.
Collect `votes1.json` and `votes2.json` in each, keyed by edit ID with
`vote` and `reason`. Use `node "$d/reading.mjs" freeze "$scratch/run" 7e6d9f4 "$scratch/new.json"`
to store a separate set of answers.
