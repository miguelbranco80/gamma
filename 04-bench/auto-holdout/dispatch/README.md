# Print desk dispatch

> To reproduce the commands including `answer-timer.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/dispatch/README.md) at `374f09b4`. The rebuild retired those review scripts.

An editor asks two shops to quote for the same print run. The editor can revise the order or change the budget while the answers arrive. After ten seconds, the desk chooses one offer and submits the booking. See the [requirements](requirements.md) for the decision rules and public statuses.

Use Node 24.3 or later in the 24 series, npm and Rust. Run from the repository root.

```sh
npm ci
npm run build:compiler
app=04-bench/auto-holdout/dispatch
compiler/bin/gamma check "$app/dispatch.gamma"
node --test "$app/dispatch.test.mjs"
```

The tests build a fresh TypeScript client and use SQLite with a controlled clock. They cover overlapping calls, revisions, a failed queue insert, arithmetic rollback and a restart after an invalid receipt. A fake shop can return a matching receipt without recording the job. The caller cannot observe that omission. The tests use synthetic data and make no network calls.

## Blind release exercise

Choose an unused output directory. Run

```sh
out=$(mktemp -d)/release
node "$app/releases.mjs" "$out"
```

Give the reviewer `$out/blind/` and the [requirements](requirements.md). Compare `original.gamma` with each of the 22 files named by SHA-256. Record the printed key digest and predictions before opening `releases.mjs` or `$out/answers.json`. The answer key distinguishes intended refactors, mistakes and policy changes. The intended reason for a change comes from its author.

Afterward, replay the independent examples with

```sh
node "$app/exercise.mjs" "$out"
```

This checks file digests and runs the same tests on each generated client. Every deliberate change or mistake has a named failing case. Passing the examples gives evidence for a refactor. It cannot establish equivalence on all inputs. Set `GAMMA` to use a different compiler binary.

## First reading at 2e4b974

The author had access to the language, generated TypeScript and SQLite. They fixed the key before seeing any verifier output. Its SHA-256 was `a8def0fb18cffad8a60fd3a48e5da8739ac5ed77702de6753b0c68ce5bafc399`. The [review driver](../blind-review.mjs) saw just source. With [Z3 and TLC](../../../scripts/README.md#tools) installed, continue from the commands above.

```sh
work=$(mktemp -d)
for phase in single recover pair results
do
  node 04-bench/auto-holdout/blind-review.mjs "$phase" "$out/blind" "$work" > "$work/$phase.json.log"
done
node "$app/score.mjs" "$out" "$work/results.json.log"
node "$app/score.mjs" "$out" "$app/first.json" "$app"
```

`GAMMA_ROOT` can name another checkout with a built compiler. The [first run](first.json) used 23 single reviews, 23 recovery reviews and 22 comparisons. The independent driver ran 35 cases on each version. An aborted database transaction left the selection timer due, and a shop that issued a matching receipt without recording the job was indistinguishable at the caller.

| Author classification | Single and recovery, each | With original | Inspect, short / full |
| --- | --- | --- | --- |
| Original | 1 analyzed | — | 0 / 0 |
| 6 refactors | 6 analyzed | 1 preserved, 5 unverified | 0 / 0 |
| 11 mistakes | 10 analyzed, 1 failed | 2 changed, 1 failed, 6 review, 2 unverified | 3 / 6 |
| 5 policy changes | 5 analyzed | 1 changed, 4 unverified | 2 / 2 |

Two separate agents saw just the requirements and the combined single-file reports, in a different order from the key. The [short](reader-short.json) and [full](reader-full.json) readers marked **inspect** for a specific behavior at odds with the brief. They could mark **matches** if all critical requirements followed, and otherwise **unclear**. They could compare entries. Neither marked any as matches. The largest group of identical texts had 16 members for short reports and 11 for full. These are agent observations. They give no human timing or comprehension data.

A confirmed overflow accounts for the single failure. A review flag indicates a changed fact and can deserve attention. We counted it separately from an executed difference. The original ran 6,014 sampled decisions without reaching Reserved or CheckWithPress. The first problem to investigate was already visible in the same report. A cutoff check had reached the missing booking with a deadline that extended past selection.

## Reaching the booking

The first ordinary deadlines were so short that no quote could be collected for ten seconds and still be eligible. Asking about the missing receipt paths separately gives the solver room to choose a later pickup. In the original, an offer before Select, the alarm itself and a reply to the resulting booking reach both Reserved and CheckWithPress over two executions. That takes eight more decisions including initialization. The version requiring **both** offers takes five decisions per execution. Neither test supplies a deadline or a valid offer to the solver.

```sh
node --test 04-bench/automatic/answer-timer.test.mjs
node 04-bench/automatic/reply-paths.mjs --refill "$work"
```

The [counter](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-paths.mjs) reuses the saved graphs from the single run above. With `--refill` it regenerates reply inputs, checks that every earlier witnessed source, event and destination still has a witness outside restart tests, and compares execution coverage on the programs with additional or timed examples. Across all 23 versions, the first follow-up found 46 new endings. Seeing the same two endings in two releases tells us little about whether they require the same receipt.

## Which edits preserve every fresh decision?

After generating the release directory, run

```sh
node "$app/refine.mjs" "$out"
```

The [driver](refine.mjs) checks the original and each edited source against the frozen key and passes just programs to the compiler. It checks both directions with enforcement on and runs Z3 again on every successful solver obligation. Use a fresh directory for a new run.

One edit separated two grouped loss handlers. Three edits changed a pure helper, including how a quote is compared and how ties are decided. Two rewrote decisions in a handler. All six preserved fresh decisions in both directions. Ten archived queries each returned `sat` then `unsat`. None of the 32 directions for the other edits produced a proof. Failure to prove something leaves the question of a reachable difference open. Replay the independent examples with `exercise.mjs` as well.

## The alarm and the handoff

After generating the release directory, run `node "$app/clock-oracle.mjs" "$out"`. [This test](clock-oracle.mjs) reads the pinned answers, compiles the three sources separately and runs actual generated clients on SQLite. Its expected outcomes come from explicit comparisons in the test. It imports neither a verifier nor a search procedure.

The shop can answer just before, exactly at or just after the ten second alarm. At and after the boundary, try both orders. The database clock can then advance when the worker has claimed the booking but has yet to call the adapter. Across seven handoff instants, both date orderings and two prices, the results are

| Source | Reserved | Expired | Never queued |
| --- | ---: | ---: | ---: |
| Original | 8 | 20 | 112 |
| `65e2f` accepts Hill at the alarm | 16 | 40 | 84 |
| `99ed7` checks expiry only | 14 | 14 | 112 |

With pickup at twelve seconds and expiry at fifteen, the last edit books at pickup where the original emits Expired. [Clock comparisons](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-reply-wins-at-the-alarm) and [cutoff checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-date-stops-dispatch) find those two edits without the grid. These tests supply replies from a simulated shop.

## What changed between releases?

The [first comparison](#first-reading-at-2e4b974) was blind. After seeing its results we used these programs for development. Repeating the `pair` phase on the same files gave six preserved, 15 changed and one failed. The five intentional policy changes are among the 15. A different policy can be a perfectly good reason to ship a new release.

A [timed decision](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/after-handoff.test.mjs) gave eight new differences. For example, put a cheaper but later offer against a more expensive, earlier one. The booking changes shops. A changed copy count, budget increase and offer exactly at the alarm also separate two versions.

Four more differences took one step past handoff. Supply a different order number with the same shop and ticket. One desk says “Check”, the other “Reserved”. After a timeout another edit queues a second booking. Withdraw after selection and a third desk hides the outstanding work. A fourth changes the editor's instruction from “Check” to “Call”. These comparisons need no user-authored invariants. The requirements say which answers are acceptable.

## The right shop and ticket on the wrong order

A single-file review of `9b1fde4` originally reached `Reserved` with a correct receipt. A second search can now hold the shop and ticket fixed and try a different order. The code sends order `Hill`, shop `Pier` and ticket `input-3`. A receipt naming order `Pier` still reaches `Reserved`.

[This test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/answer-timer.test.mjs) uses the found history against both releases with both replies. It checks the actual adapter call on each run. The original enters `CheckWithPress` with a different order. The edited desk still reserves. Both reserve with a matching order. Another edit sends the ticket in place of the order. That one can also reach `Reserved` with two different order numbers. The example alone cannot tell which side of the exchange used the wrong value.

Run `node --test 04-bench/automatic/answer-timer.test.mjs`. These are synthetic names and service replies. The search uses field names to prioritize examples. The [conditional equalities](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-this-reply-match-its-own-request) come from the program.

## Did the desk book again?

The original goes to `CheckWithPress` when the booking answer is lost. The edit `8000853` queues another booking. The [runner](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/retry-handoffs.test.mjs) can distinguish three histories after a first call at 10 seconds.

| What the worker sees | Dispatch cutoff | What the adapter sees |
| --- | ---: | --- |
| Replacement at 10 seconds | 10.001 s | Another booking at 10 seconds |
| Timeout at 13 seconds | 10.001 s | No second call. The retry expires |
| Timeout at 13 seconds | 13.001 s | Another booking at 13 seconds |

The first two histories start with identical inputs. The third is a fresh execution with later dates in the inputs. The event times stay fixed. Within each run the second booking has the same arguments as the first one and a new attempt number. The experiment leaves the effect of a second request up to the shop.

```sh
node --test 04-bench/automatic/retry-handoffs.test.mjs
```

[The replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-the-retry-reach-the-adapter) also tests the exact cutoff, a different order number in a retry and a change to request data between the generated decision and the store.

## Can a restarting worker reach the booking?

Generate `$out` with [the release exercise](#blind-release-exercise). Then run

```sh
for id in 80008537 b1e7688e; do
  compiler/bin/gamma recover "$out/blind/"$id*.gamma --out "$out/recovery-$id"
done
node --test 04-bench/automatic/recovery-timers.test.mjs
```

The three ordinary launches for these two versions supplied deadlines of 100, 100 and 1 ms. The desk chooses a shop at 10,000 ms. No offer can satisfy `now < ready <= due` then. The cutoff search also found no example. [Reusing a confirmed booking reply](../../../compiler/bin/model/recovery-timers.mjs) supplied viable initial deadlines of 10,002 and 10,003 ms, respectively. Replay the read replies in their actual order, advance the timer and compare the resulting claim before supplying a new reply.

Across 23 sources this kept all 21 previously observed booking claims and reached the two missing ones. For each of those two, recovery rose from 11 to 16 process kills and from 11 to 20 rejected duplicate or stale deliveries. In 18 separate reopens we checked both sides of the simulated recipient commit at 10,000, 10,001 and 12,000 ms for these versions and the original. Only `80008537` produced two recipient records, and only after the first commit with a restart at 10,000 ms. One millisecond later the new attempt expired. Exact deduplication stored one record in the immediate retry case.

The sampled times describe this choice of inputs and a simulated service. Other deadlines and delays can change which attempts reach it.

## Second reading at d30432b

We reran the 23 sources with the [same driver](../blind-review.mjs) and original answer key. Both new readers could compare reports and had the owner requirements. Each saw just one report format and no program text. This is a regression exercise after disclosure. The compiler authors knew the examples.

| Cases | Release comparison | [Short reader](reread/reader-short.json) flagged | [Full reader](reread/reader-full.json) flagged |
| --- | --- | ---: | ---: |
| 11 mistakes | 10 changed and one failed | 11 | 11 |
| 5 policy changes | 5 changed | 4 | 5 |
| 6 intended refactors | 6 preserved | 0 | 0 |
| Original | No comparison | 0 | 0 |

Both single-file runs, with and without recovery, reported 22 analyzed and one failed. The comparison classified all 22 edits. The readers cited different order numbers in one receipt, a second booking after timeout, and a withdrawal still accepted after handoff. These are agent readings on related cases. They tell us little about a human facing an unfamiliar program alone.

The short reader missed one change. The state stayed `CheckWithPress`, while the public label went from `Check Pier / input-3` to `Call Pier / input-3`. After recording the readings, I changed [the short text](../../../compiler/bin/model/brief.mjs) to show the public answer when there is a single view. The original counts above still include the miss.

```sh
node "$app/score.mjs" "$out" "$app/second.json" "$app/reread"
node --test 04-bench/automatic/brief.test.mjs
```

[Machine results](second.json) had SHA-256 `7cd11f3102d393d3c097fb6d31cac5537c072f6ff820265338542432eab56829`. The short bundle had `511dcc1908de0fbdedcc09098115dc139cac854132b655fa3e52f9b23580bf6a` and the full one had `59d614bd7f0da81aee5282bd6a374ea8499843617cd4d08fbf2706e863c7fe4d`.
