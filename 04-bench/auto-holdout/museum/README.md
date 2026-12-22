# Who has the painting?

An institution lends a work on paper. Its [loan desk](loan.gamma) records approvals, custody and the highest humidity reading. A reminder goes out on day 14. Returning the work transfers custody to the lender and queues a lab lookup. The [office procedure](intent.md) and [nine single edits](variants.mjs) were set before the first review, at `555687e`. The checker sees the Gamma file alone or a pair of files. No procedure, contract, model or example is supplied to it.

## What the desk actually did

[Drive the compiled client](oracle.mjs) with a controlled clock, a simulated lab and real SQLite files. The driver closes and reopens each store, verifies committed cards, checks reminders at the deadline and inspects actual adapter arguments. The [recorded hashes](freeze.json) pin the procedure, all ten program texts and all eleven sets of observations, excluding elapsed test time. Each run includes 20 observations, 58 store openings and 15 lab calls. We also compared the two implementations of `maximum` on all 10,201 pairs of permitted readings.

| Edit | What a caller or adapter could observe | First single-file summary | Comparison to original |
| --- | --- | --- | --- |
| A. Swap approvals | Identical answers for all four combinations | Same highlights | Preserved |
| B. Reverse the maximum test | Same maximum, including ties | Same highlights | Preserved |
| C. Shorter loan | Reminder on day 7 | Different time | Changed timer |
| D. Stricter humidity policy | A peak of 57 now needs staff | Same highlights | Changed excess |
| E. Replace peak with latest | 74 then 45 loses the warning and lets the work return to storage | Peak can decrease | Changed excess |
| F. Restart the alarm | A day 6 reading moves the reminder to day 20 | Repeated readings can reset the alarm | Changed timer |
| G. Omit custody update | The borrower still has custody on the card after check-in | Same highlights | Changed custodian |
| H. Pass accession twice | The lab never receives the receipt | Same highlights | Changed lookup request |
| I. Reverse subtraction | A high reading commits, then viewing the card fails | Failed read | Failed read |

A and B preserve the procedure. C and D deliberately change it. E through I are mistakes. The first summaries gave a useful clue for E and F and a confirmed failure for I. The paired reviews distinguished all five mistakes and both policy changes. **The owner has to decide which changes to keep.** The original comparison also claimed pending work disappeared in I. [Separating failed reads from decisions](../../../journal/2026-12-17-read-failure-after-the-decision.md) fixed that diagnosis at `b0edd79`.

In the last control the Gamma files are identical. The simulated host transposes the two lab arguments after accepting the request. The exact same 15 queries produced six different observations. A source comparison cannot see that host edit.

## After the first reading

We used G and H to improve the summaries, so these are follow-up checks on familiar examples. Repeating the same twenty reviews with the new summaries kept the paired verdicts and exposed both missing facts.

* In G the [custodian](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#who-is-holding-the-item-now) equals the borrower during inspection, in storage and on referral. In the original the borrower holds the work only while it is away. Both summaries give the groups of states. Guarded SQLite replays use different borrower and lender values.
* In H [both lab arguments](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-we-send-the-same-value-twice) equal the accession on fresh requests. An unrelated wrong receipt can escape this check.

These two facts appear under `ANALYZED`. The procedure tells us why they matter. I still fails on the public read.

## Run it

From the repository root use [the verification tools](../../../scripts/README.md#tools) including Node 24, Rust, Z3 and TLC. The SQLite check needs only the build tools and Node.

```sh
npm ci
npm run build:compiler
bench=04-bench/auto-holdout/museum
node "$bench/run.mjs" check
work=$(mktemp -d)
node "$bench/run.mjs" review "$work/loans"
cat "$work/loans/single-G.txt" "$work/loans/pair-G.txt"
```

`check` uses a temporary directory and removes it. `review` runs the same observations first and saves them with the twenty reviews. `GAMMA` can point at a different built CLI. The independent driver uses this checkout's runtime. Summaries can change as checking improves. Only the first reading preceded work on these examples.
