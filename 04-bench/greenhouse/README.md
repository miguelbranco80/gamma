# How many litres are left?

A greenhouse starts with 10 litres. The pump meters 6, then 2. Can a third request for 8 reach the pump? What if the first request asked for 6 but metered only 2? What will a gardener see if they finish while the pump is busy? Try [the implementation](garden.gamma) before reading the results.

[The runner](run.mjs) derives three edits from that file. Every review starts in an empty directory with only `garden.gamma`. No prior release, policy, owner checks or schedules go to Gamma. [The host](oracle.mjs) independently adds the accepted in-range meter readings, reopens SQLite around each request and checks the public display and actual outbox.

## Run from the checkout root

Use Node 24, Rust, Java 21, [TLC and Z3](../../scripts/README.md#tools).

```sh
npm ci
npm run build:compiler
npm run tools:tlc
out=$(mktemp -d)
node 04-bench/greenhouse/run.mjs "$out"
node 04-bench/greenhouse/check.mjs "$out"
cat "$out/garden/brief.txt" "$out/reset/brief.txt" "$out/asked/brief.txt"
cat "$out/summary.json"
```

Each folder retains the exact source, generated machine, SQLite stores, ordinary and short reviews, `explain` output and JSON evidence. `oracle.json` records each independent trace. To rerun the first reading, point `GAMMA_ROOT` at a separate, built checkout of `925df0a8` and use a new output directory. Use only the first command for that earlier version. It predates the proof.

[The separate check](check.mjs) runs [one fixed scenario](garden.test.gamma) against all four programs and binds each result to the reviewed build. The [independent meter](oracle.mjs) checks settled SQLite commands and balances over eight histories per program. A faulty adapter can still report six litres after delivering two.

## The two ways to get it wrong

| Program | Meter 6 then 2, ask for 8 | Ask 6, meter 2, then ask 3 and 5 |
| --- | --- | --- |
| Original and reversed guards | Decline 8. Total 8. | Balance 8 after the first reading. Total 10. |
| Reset from opening allowance | Accept 8. Total 16. | Total 10 but the display still says 5. |
| Charge the requested amount | Decline 8. Total 8. | Balance 4 after the first reading. Decline 5. Total 5. |

The first column ends with 2 on both the original and reset displays. A final read alone misses eight extra litres. The other schedules cover refusal, over-report, timeout, uncertain crash, oversized input and a deferred finish that closes with 8 after the partial delivery. Across four programs there were 32 fresh stores and 120 reopens. A separate adapter control sends the requested amount as the meter reading. Even the original then charges too much.

## What the reports revealed

The old review inferred a formula for each program. Those results below refer to [the previous verifier](https://github.com/miguelbranco80/gamma/tree/374f09b4/04-bench/greenhouse). The current example tests two measured pours and a restart. It supplies no general sum theorem.

At `925df0a8` all four short reports were identical. Original and reset also shared the ordinary report and `explain` output. Their review JSON matched after replacing whole SHA-256 values. The per-request bound held on both. Each review sampled 3,966 decisions.

With [reply totals](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-balance-subtract-every-reading) at `d85dc041`, the first two lines distinguish a running sum of readings, the latest reading and a running sum of requested amounts. With 2 at opening, 1 before the reply and 1 reported, the generated examples leave 0 and 1 respectively for the original and reset. The third example reports 0 but subtracts 1. The two equivalent programs retain identical short reports. `explain` still shows the same control flow for both faults. The independent host saw the same decisions across builds. There were 817 counted replies in the original generated samples, including 172 after an earlier positive reading. The old review already reached the second cycle.

All four reviews exit successfully. They describe the calculation. The owner decides which reading belongs in it. Only committed `Pump.pour::Metered` transitions from `Pouring` to `Open` count. `Inspect` has no known balance. The tests use synthetic replies and clean store reopens. They establish neither physical delivery nor fault tolerance under arbitrary crashes.

## Does the archived proof describe the printed total?

Run this part only in [the previous checkout](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/greenhouse/README.md).

A regenerated JSON checksum alone could previously make the report
describe the latest reading while leaving the solver script for the
sum in place. The [certificate](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-certificate.mjs)
now records which program, state proof, input checks and ordered
calculations the script covers. The arithmetic queries are unchanged.
Old evidence directories must be regenerated with the commands above.

Run `node --test 04-bench/automatic/reply-totals.test.mjs` to check
a real round trip through the files, altered inputs, a transplanted
proof and a program with no source guard to archive. A report without
its directory permits only internal consistency checks. The output
cannot authenticate a replacement of every artifact.
