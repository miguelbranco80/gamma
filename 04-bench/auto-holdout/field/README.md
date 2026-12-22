# A parcel locker and a podcast feed

Two authors wrote [pickup](pickup/README.md) and [subtitles](subtitle/README.md) from the public guidance with `check` and `build` at `e29a6ff`. Each supplied a separate SQLite driver, expected histories, a baseline, four intended refactors, two deliberate policy changes and nine faulty edits. Each edit starts from the baseline. The authors had no review output. We froze the [first comparison](first.json) at `fd6595e` before using the results to improve the verifier.

## Reproduce

Use Node 24.3 or later in the 24 series, Rust and Cargo, npm, Java 21, TLC and Z3 as in the [tool setup](../../../scripts/README.md#tools). From the root, after `npm ci` and the tool setup, run

```sh
npm run build:compiler
bench=04-bench/auto-holdout/field
out="$(mktemp -d)/field"
node "$bench/run.mjs" prepare "$out"
node "$bench/run.mjs" single "$out"
node "$bench/run.mjs" pair "$out"
node "$bench/run.mjs" score "$out" > "$out/scores.json"
diff -u "$bench/second.json" "$out/scores.json"
```

Use `first.json` to compare with the original scores. For the original run, build a separate checkout of `fd6595e` in place and export `GAMMA` with the absolute path to that checkout's `compiler/bin/gamma` before running this driver. Keep the runtime and the tools available. The [driver](run.mjs) requires a new output directory. `prepare` checks 35 histories per locker program and 82 per subtitle program. Each deliberate change is also checked under its revised policy, giving 630 and 1,476 executions respectively. These driver checks run in CI. The longer reviews run on demand.

The driver checks source hashes and gives the CLI only the source or the two sources, in a directory named for the digest. The text and JSON stay in that directory. The manifest and independent observations stay outside it. No extra contracts, restart search or owner examples are passed to review.

## First reading at `fd6595e`

| Kind | One file | With the previous file |
| --- | --- | --- |
| 2 baselines | 2 analyzed | No comparison |
| 8 intended refactors | 8 analyzed | 7 unverified, 1 review, 0 proved |
| 4 policy changes | 4 analyzed | 4 changed |
| 18 faulty edits | 18 analyzed | 16 changed, 2 review |

A difference is evidence someone needs to interpret. The same verdict covered all four desired changes. `ANALYZED` means the individual checks completed. All eighteen faults had a failing history in the independent drivers. The one-file verdict alone distinguished none of them.

The comparison missed a concrete execution for two podcast changes. One shifted an update's cutoff to the answer time plus twelve seconds (`s10`). The other lost a guard when a read completes at expiry (`s12`). The intended pickup rewrite `p06` received a request for review despite agreeing with all 35 examples. Agreement on examples by itself cannot establish equivalence. Repeat runs on these same sources count as regression tests.

## Can the decisions be identical?

Run `node "$bench/refine.mjs" "$out"` once after `prepare`. [The comparison](refine.mjs) checks both directions, requires a fresh decision proof with enforcement for every intended refactor, rejects any such proof on a known difference, and reruns every saved positive solver obligation. CI retains the queries. The 16 positive comparisons gave eight `sat` then `unsat` results from Z3. None of the other 44 comparisons got a proof. Failing to prove a faulty pair leaves its concrete difference to be established separately.

An important example is [squaring the difference](../../../compiler/README.md#why-can-a-helper-overflow-while-a-refactor-still-passes) between two audio cues. The helper would overflow for some integer inputs. Both branches that actually call it give a small enough argument. A new use on unchecked inputs must reopen the question.

## Second reading

[The rerun](second.json) uses the changes through `523c74b`. In `review` all eight intended refactors now have proofs. All eighteen faulty edits and all four intentional edits have concrete differences. This is a regression result after using the answers. The original scores measure what the authors encountered.

In `s10` the two answers arrived one millisecond apart and the feed deadline shifted by that millisecond. In `s12` the worker started the reads at 4,001 ms. An English cue at 12,000 ms was a legal answer. Only the newer release kept waiting.

One-file review still says `ANALYZED` on all 32. The [new cutoff check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#is-the-request-already-expired) does distinguish four specific changes inside that answer. Pickup and Captions both used to copy the saved date. `p03` and `s10` can extend it. `p12` and `s12` can queue at expiry. Giving the customer 90 seconds in `p11` preserves both relations. The desired duration remains an owner decision.

## Two routes for a single receipt

After the `single` run above, use `node "$bench/receipts.mjs" "$out"`. [This reader](receipts.mjs) checks both histories and the public answers against the owner's examples. Fifteen pickup programs admitted a pair of runs. In `p14` the label stayed Opened and the detail changed from `slip-1` to `lease-1`. A second pair altered only the slip. Only the immediate answer changed. The other fourteen programs agreed in the samples. Together these gave 16 pairs and 32 SQLite runs.

In `p05` the lookup changed the slot, so no pair of matching requests was established. The 16 podcast programs did not issue a matching read immediately after a timeout. See the [search and its limits](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-recovered-receipt-change-the-answer). The reader checks these unpaired programs too.
