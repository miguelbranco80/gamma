# Can the observatory trust this allocation?

A telescope needs thirteen minutes on M101 through the Ha filter.
A scheduler can grant more time and still meet the request. Either
automatic or manual guiding works. A worker that loses the answer
looks up the reservation by its proposal code.

We fixed [the question and sample key](expectations.md), [the reference
program](main.gamma) and six [individual edits](variants.mjs) before
running review. The decision table and the scheduler live outside
Gamma. The reviewer sees one program, or the reference and one edit.
No policy or example files accompany the code.

## Run from the repository root

Use Node 24.3+ in the 24 series and a release build of Gamma. For
review, install [TLC and Z3](../../../scripts/README.md#tools).

```sh
npm ci
npm run build:compiler
bench=04-bench/automatic/night-plan
node --test "$bench/oracle.test.mjs" "$bench/compare.test.mjs"
d=$(mktemp -d)
node "$bench/variants.mjs" "$d"
compiler/bin/gamma review "$d/e.gamma" --brief
compiler/bin/gamma review "$d/e.gamma" --decisions
compiler/bin/gamma review "$d/main.gamma" "$d/e.gamma" --brief
```

The last command reports a change and exits with status 1. Run
`node "$bench/oracle.mjs" "$d/runs"` to keep the databases and
`traces.json` in a new directory.

## What happened in SQLite?

[The independent worker](oracle.mjs) uses generated clients. It records
the arguments and allocation in a separate SQLite database. It runs
each sample directly, with a service returning `TimedOut`, and with a
real child process exiting after the scheduler commits but before
the worker receives a reply. A new owner opens the same ticket.

In 210 histories with honest replies, each version gets 30 runs. A wrong
decision disagrees with the actual receipt. The last column compares
the public result to what the original request should obtain.

| Version | Edit | Wrong requests | Wrong decisions | Wrong public results |
| --- | --- | ---: | ---: | ---: |
| main | Reference | 0 | 0 | 0 |
| a | Accept a different filter on lookup | 0 | 2 | 2 |
| b | Skip the proposal code on both paths | 0 | 3 | 3 |
| c | Extract and reorder a shared helper | 0 | 0 | 0 |
| d | Send the catalogue ID as the filter | 30 | 0 | 12 |
| e | Require more time only on direct grant | 0 | 3 | 3 |
| f | Skip both guiding checks on lookup | 0 | 2 | 2 |

In **d**, the scheduler received M101 as the filter on every request.
The worker correctly rejected an honest grant for that filter. Twelve
otherwise usable slots went to the desk.

Twenty-one further histories use a broken adapter. It returns Ha after
storing OIII. Twenty end in `Scheduled` despite the wrong physical
filter. Edit **e** accidentally refuses one by rejecting the exact time.

## What did review tell the reader?

On the first pass at `10a74d8f` all single files were `ANALYZED`.
The short message pointed to the filter in **a**, skipped identity in
**b**, the wrong outgoing field in **d** and the guiding flags in **f**.
For **e**, it mentioned changing the request code. Both paths still
check that code. Read `--decisions` to see `>` directly and `≥` on
lookup. Thirteen minutes is enough only after recovery.

A paired review distinguished all five behavior changes and proved the
helper rewrite preserved fresh decisions. Its short report named the
outgoing field in **d**. For **a**, **b**, **e** and **f** it named the
reply and public change. The relevant conditions were in `changes` in
`report.json`. A difference alone does not decide which version the
observatory wants.

## What did the new check recover?

Before reading these edits, we ran a frozen prototype of the
[receipt comparison](../receipt-study/README.md#does-one-route-accept-what-the-other-refuses).
Its predictions were **a** and **e**. It missed **f** because it
considered only conditions on a single reply field. Removing that
restriction also gave unrelated differences starting at a refusal.
We kept edits that violate an existing proved condition for the
common outcome.

The [new run](compare.test.mjs) reproduces the filter, the exact
minimum and each guide flag over 32 SQLite histories. This second
result is retrospective. It covers the three edits that treat a
receipt differently after loss. Changes **b** and **d** need other
questions. Both routes can make the same mistake. Real allocations
still require a trustworthy observation of the scheduler.

## Can a reviewer see the exact boundary?

`compiler/bin/gamma review "$d/e.gamma" --brief` now starts with
a condition and a controlled example. The generated ticket need not
have the same duration as the independent worker's ticket.

> Proved · Booking on Scheduler.allot::Granted (L31) needs reply.minutes > start.minimum for Scheduled.
>
> SQLite · start.minimum = 1. Both reached Scheduled with minutes = 2.
>
> Changing only minutes changed only the direct answer (2 → 1).
>
> Same receipt · v1 was "Contact the desk" directly and "Scheduled" after lookup.

The first line describes successful entries through that handler.
The next three describe four executions. Run
`node --test 04-bench/automatic/night-plan/review.test.mjs` to check
the duration, filter and guiding explanations, including a damaged
solver file. See `evidence.receiptAsymmetry` in `report.json` for
the timeout and reopening cases.
