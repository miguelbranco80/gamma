# Which robot won?

A robot runs twice. Missing a gate adds 2,500 milliseconds. When the totals tie, fewer misses win, then the earlier attempt. A second result that reaches the desk exactly 90 seconds after opening is too late.

[Read the club's rules](packet/BRIEF.md) and the [whole program](packet/baseline.gamma). The app declares its input ranges. It has no separate verification policy.

```gamma
fn adjusted(run: Run) -> Nat { run.elapsed + run.misses * 2500 }

fn preferSecond(first: Run, second: Run) -> Bool {
  let a = adjusted(first)
  let b = adjusted(second)
  b < a || (b == a && second.misses < first.misses)
}
```

Try a first time of 39,502 ms with two misses and a second of 42,002 with one. Both total 44,502. The desk must send the second score and display that attempt only after an exact echo from the board.

## Replay the original experiment

Use Node 24, npm, Rust and a filesystem supporting SQLite. From the repository root run

```sh
npm ci
npm run build:compiler
node 04-bench/sprint/replay.mjs
compiler/bin/gamma review 04-bench/sprint/packet/baseline.gamma --brief
```

[The runner](replay.mjs) reconstructs the author's 31 inputs, including the anonymous programs, from one baseline and [the edits](edits.mjs). It checks [every digest](SHA256SUMS) before running the [original harness](trial.mjs) in a temporary directory. [The author's original instructions](author.txt) are an input to that checksum. Use the commands above with this checkout.

[The plan](plan.md) and [27 hand-scored examples](examples.mjs) were fixed before exercising any edit. Each example has fresh desk and scoreboard SQLite files. The [adapter](host.mjs) records the actual call. In one case [a child process](interrupt.mjs) exits immediately after that commit. A new worker must show **Check desk** and leave the number of board calls at one. The timeout test supplies a scripted reply. It does not measure the wall clock.

## Observations

The [ledger](results.json) keeps the name and error type of every failed example. Replaying the 621 cases checks them all, including the first example the author predicted would expose each fault.

| Version | Examples that disagreed |
| --- | ---: |
| Baseline | 0 of 27 |
| Six alternative formulations | 0 of 162 |
| Fourteen other Gamma edits | 86 of 378 |
| Host rounds down to whole seconds | 24 of 27 |
| Host opens a new database each boot | 5 of 27 |

Every source built. Every predicted departure had its named witness. Both host mistakes use the unchanged program. Agreement here covers the specified examples with a single owner, fresh starts and no upgrades. The scoreboard runs locally.

## First reading at 435acb8

We froze [the reports and votes](435acb8.json) before looking at the author's key. Gamma received just the anonymous source in a new directory for each invocation. In pair mode it also received the original source. Two independent AI readers each saw the brief and the twenty single-file reports in filename order. They could compare the reports with one another. They saw neither the sources nor the test results.

| Evidence | 14 edits that broke an example | 6 matching edits |
| --- | --- | --- |
| One file | 14 analyzed | 6 analyzed |
| Each reader | 6 violations, 8 unknown | 6 unknown |
| With recovery | 14 analyzed | 6 analyzed |
| With the original | 13 changed, 1 incompatible | 6 preserved |

Both readers flagged the alarm skipping its penalty, the alarm restarting on an unrelated report, an excluded upper limit, a lost acknowledgment called a refusal, a wrong heat on an accepted receipt and a receipt for attempt two accepted despite sending attempt one. Neither inferred that a whole program met all requirements.

**Eight departures and five matching edits printed the same report**, down to the last byte. This held even with recovery. Hidden differences included both tie rules, the penalty, using a raw reading, the exact cutoff, requiring both identifiers to be wrong before ignoring a report, a fixed attempt and hiding the sending stage. There were eight distinct reports in each one-file mode.

The pair check found the exact cutoff difference by delivering a second result at 90 seconds. For a cheaper penalty, an alarm alone sufficed. One displayed example changed from 2,600 to 2,100 ms. The six preserved results concern fresh starts in the [comparison's scope](../../compiler/README.md#checking-equivalent-decisions). The incompatible result flags an input declaration change. Neither classification says what the club wanted. Fourteen distinct pair reports included no identical report for a departure and a matching edit.

## Second reading at 1877d99

The [same programs with fresh readers](1877d99.json) now expose the winning calculation, both deadlines, the board request, the reply comparisons and the displayed result. See [how the statements are checked](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#from-the-first-input-to-the-posted-number). Each AI reader saw the original brief and 20 anonymous short reports with no original implementation, key or paired results.

| Short reports | Each reader found | False alarms | Matching edits left undecided | Reports shared by both classes |
| --- | ---: | ---: | ---: | ---: |
| First reading | 6 of 14 | 0 | 6 | 1 |
| Second reading | 14 of 14 | 0 | 6 | 0 |

One reader gave a clean 2,000 ms run followed by a clean 1,000 ms run. The faulty program saved the second and asked the board to post the first. An echo of the actual request can then disagree with what the desk considers correct.

All 20 verdicts remained `analyzed`. There were 17 distinct short reports, both with and without recovery. Paired classifications were unchanged. Both readers asked what happens to a score in the queue after a crash and whether the original timer and finished results survive reopening. A call limit alone cannot answer those questions. The [restart experiment](../automatic/handoff/README.md#did-the-score-leave-the-worker) checks pending work, an abandoned claim and a lost reply independently.

We designed these changes with the race examples visible and permitted extra lines for distinct records and concrete discrepancies. This measures recovery of known distinctions on one task. It gives no human timing data or estimate for unfamiliar applications.

## Repeat a reading

With Python 3 and Node 24, check the seals and rescore from the repository root. The first two commands check the two archives. For new reviews, build the compiler above and install the [review prerequisites](../../compiler/README.md).

```sh
python3 -B 04-bench/sprint/review.py
python3 -B 04-bench/sprint/review.py 04-bench/sprint/1877d99.json
dir=$(mktemp -d)
for mode in brief pair recover; do
  python3 -B 04-bench/sprint/review.py "$mode" "$dir/$mode"
done
python3 -B 04-bench/sprint/review.py "$dir/brief" "$dir/pair" "$dir/recover"
```

For another reading give new readers only `$dir/brief/packet`. Ask for `violates` on concrete evidence of a departure, `meets` only if all requirements are established, and `unknown` otherwise. Freeze votes and reasons before opening the key. A repeat here measures improvements on known cases. Neither reading measures human review time.
