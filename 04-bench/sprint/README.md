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
