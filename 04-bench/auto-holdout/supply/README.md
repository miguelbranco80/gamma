# Empty-crate handoffs

> To reproduce the commands including `reply-paths.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/supply/README.md) at `374f09b4`. The rebuild retired those review scripts.

A dispatcher moves stacks of reusable crates between two depots. Can a reader distinguish a harmless edit, a changed operating rule and a mistake from the program alone? This experiment keeps the dispatcher's expectations outside Gamma. All sites, transfers and replies are simulated.

## Run from the checkout root

Use Node 24, npm, Rust and Cargo on macOS or Linux. The offline installation expects a warm npm cache. Omit `--offline` for a first install with network access.

```sh
npm ci --offline --no-audit --no-fund
npm run build:compiler
suite=04-bench/auto-holdout/supply
out=$(mktemp -d)
node "$suite/produce.mjs" "$out"
```

For a blind exercise, give the evaluator **only** `$out/base.gamma` and `$out/sealed/`. Each subdirectory contains one `app.gamma` and is named by the first 12 hexadecimal digits of its source SHA-256. Record predictions before opening the files in this experiment or running the scorer.

```sh
node "$suite/score.mjs"
node "$suite/score.mjs" --json > "$out/observations.json"
```

The scorer regenerates every source in temporary storage, runs `gamma check` and `gamma build --local`, then drives the generated clients. The JSON gives changed schedule names and the expected and actual observations at the first disagreement on each designated example. The scorer never reads a source analysis report.

## What the dispatcher promises

- Distinct depots and a positive minimum no greater than the maximum are required. A stock reading and a space reading must identify the requested sites. Unavailable or crossed readings stop the transfer.
- Leave eight crates at the donor, respect the requested maximum and receiving capacity, and round down to complete stacks of six. A partial load is acceptable down to the inclusive minimum. With 32 crates in stock and room for 56, a request for 12–48 offers 24.
- Only a scan matching both the destination and offered quantity authorizes the move. A bad scan leaves the original countdown running. The offer lasts 90 seconds. Both the scan and dispatch must be strictly before expiry. Cancellation can stop the transfer until a valid scan.
- Include both depot revisions in the move. A definite refusal ends the attempt. An uncertain write requires a lookup by transfer ID. Wait 30 seconds after each inconclusive lookup. A missing entry can still arrive later.
- Report the moved quantity and receipt reference only when the receipt carries the exact approved move and a nonempty reference. A mismatch requires manual review. Public status includes intermediate phases so a caller can tell whether another scan is appropriate.

## How to read the evidence

[app.gamma](app.gamma) is the original. [edits.mjs](edits.mjs) defines five readability changes, four deliberate policies and eighteen mistakes as separate edits of the same source. [schedules.mjs](schedules.mjs) supplies 38 fixed caller and recipient scripts with hand-written observations. Neither the expected quantities nor the request fields come from a generated helper.

| Alternate operating rule | Example distinguishing it from the original |
| --- | --- |
| Leave twelve crates | The 32-crate example offers 18. A scan for 18 now books the load. |
| Require the whole order | Room for only 21 crates no longer permits an 18-crate move on a request for up to 48. |
| Shorten the offer to 45 seconds | A scan just before 45 seconds cannot dispatch at the cutoff. |
| Poll every minute | A late commit stays unresolved at 30 seconds and appears on the next lookup at 60. |

[sqlite.mjs](sqlite.mjs) drives a manual clock and captures the generated public view, every adapter call and the recipient's committed rows. The desk and recipient use separate SQLite databases. Scenarios with a restart close and reopen both files with a new worker identity. Other scenarios use SQLite in memory. Timeouts are scripted replies. In the abandoned-claim case the adapter actually commits, throws, and leaves recovery to the reopened runner. A separate adapter control stores the wrong quantity while returning the right receipt. Only the row check exposes that change.

[score.mjs](score.mjs) requires every unchanged observation for the original and each refactor. A policy must meet the amended observations on the same inputs and differ from the original on its named example. A mistake must disagree on its own named example. A failing schedule stops at the first observable difference. Compilation failures and unexpected exceptions abort the experiment.

[frozen.json](frozen.json) binds the labels, full source hashes, schedule hashes and executable inputs. Both commands check it before use. The original author ran `node "$suite/score.mjs" --freeze` after exercising the cases on Gamma `8a20088`. This mode creates a new file only after the checks pass and refuses to overwrite one.

These runs sample one transfer at a time. They assume unique transfer IDs, trustworthy depot readings after identity checks, and a recipient that checks both revisions atomically. They do not establish equivalence on all inputs, eventual delivery, or coordination among real depots.

## First reading at `b955d14`

The independent author used `check`, `build`, documentation and SQLite. We froze the [machine results](first.json) and [two sets of judgments](readers.json) before inspecting the expected outcomes. The [comparison driver](review.mjs) presents only the source files to the verifier. One new agent read only the short one-file inspections. Another read only the full texts. Both followed [the same instructions](../README.md#what-did-the-short-report-leave-out) with no case labels. Neither saw the previous version or owner schedules.

| Kind | Original or edits | One file | One file and restarts | Comparison | Inspect, short / full |
| --- | ---: | --- | --- | --- | ---: |
| Original | 1 | Analyzed | Analyzed | — | 0 / 0 |
| Refactor | 5 | Analyzed | Analyzed | 3 preserved, 2 unverified | 0 / 0 |
| New policy | 4 | Analyzed | Analyzed | 4 changed | 0 / 0 |
| Fault | 18 | Analyzed | Analyzed | 18 changed | 4 / 7 |

Twenty-one differences came from ordinary paired search. A separate solver-guided replay showed the effect of ignoring the maximum order size. The two inconclusive comparisons extracted functions for checking an order and a scan. The [independent schedules](schedules.mjs) include 1,064 runs across the 28 programs plus a separate recipient mutation. Seeing a difference implies no judgment about whether that change is welcome.

The short reader identified the reset, deadline equality, extended dispatch window and wrong retry key. The full reader also noticed which revision was copied but treated the extended window as an owner question. In the original, ordinary exploration reached only Stopped. Reply checking separately reached Done with six crates. The process-kill test reached neither the move nor its lookup. A single verdict concealed that split.

## Reproduce the reviews

Use the setup above with Java 21, [TLC and Z3](../../../scripts/README.md#tools). To recover the first verdicts, point `GAMMA_ROOT` at a separate built checkout of `b955d14`. Otherwise the commands use the current compiler. Run in the same shell after `produce.mjs`. Each phase writes a new directory.

```sh
mkdir "$out/reviews"
node "$suite/review.mjs" single "$out" "$out/reviews"
node "$suite/review.mjs" recover "$out" "$out/reviews"
node "$suite/review.mjs" pair "$out" "$out/reviews"
node "$suite/review.mjs" results "$out" "$out/reviews" > "$out/results.json"
diff -u "$suite/first.json" "$out/results.json"
node "$suite/tally.mjs"
```

For a fresh blind reading share only `single-short.txt` or `single-full.txt` from the output. The [tally](tally.mjs) checks the archived IDs, source hashes and case counts. We have yet to measure how long people take or how often they reach the same conclusion.

## An accepted scan

In the first review the ordinary model comparison never got past the loaders. The separate answer check already had an accepted history for six crates. [Reusing those inputs](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/crosscheck.mjs) means that the graph comparison can replay the whole sequence and check the actual request. The [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-paths.test.mjs) replaces the model with one where a good receipt ends in Stopped. The original comparison misses the change. Replaying the accepted scan reveals the missing step.

Run `node --test 04-bench/automatic/reply-paths.test.mjs`. The cancellation, abandoned write and weakened receipt cases now each have a pair of runs on one file. Even if one program returns the same answer in both runs, the recipient can have different records.

To compare execution coverage using the same graphs, run `node 04-bench/automatic/reply-paths.mjs "$out/reviews"` after `single` above. The [counter](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-paths.mjs) also accepts output roots from the [locker](../field/README.md), [radio](../radio/README.md) and [22 program](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/after-loss-corpus.mjs) runs. Use `node 04-bench/automatic/after-loss-corpus.mjs "$out/stripped"` for the last group. Keep source, solver results and model graph together. Missing archives abort the run.

Across those 99 programs the check replayed 721 paths and 2,725 more decisions, in addition to 173,156 existing ones. The new pass reached two additional terminal states in each of the 28 depot programs. It added no further endings in the other 71. The program's declared requirements and the service's interpretation of a receipt remain separate questions.

## Interrupting a transfer

Run `compiler/bin/gamma review 04-bench/auto-holdout/supply/app.gamma --recover`. The ordinary nine kills missed the move. [Seven more](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-worker-reach-the-write) include the matching scan, the move on either side of recipient commit and a lookup in progress. On both write interruptions, recovery gets `UncertainCrash` and asks about the original transfer. The recipient has zero records in one case and one record in the other. The interrupted lookup is claimed again at generation two. This only exercises a simulated recipient. A lookup that always reports missing work can still leave the machine waiting.

## Can we name these tests?

The first run left two helper extractions open. One names a valid order by reversing a rejection test. The other accepts a validated count and destination and tests both against a move. [The proof rules](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-helper-change-who-gets-a-seat) now retain known numeric domains and reorder comparisons that cannot fail. The checks also preserve the outcome exactly at a limit. Moving a calculation that could fail across a short circuit still needs a different argument.

After building the compiler with Z3 on `PATH`, run `node 04-bench/auto-holdout/supply/refine.mjs "$(mktemp -d)/proofs"`. [This gate](refine.mjs) checks the frozen sources and both directions of each edit. All five refactors had proofs in both directions, including four scalar obligations replayed with Z3. The 44 comparisons for the changed programs received no proof. That last test alone does not establish a change. The [independent histories](score.mjs) supply distinct observations. The equivalence starts from a fresh instance and assumes unchanged validators and service inputs.

## Which loads can the dispatcher actually offer?

The [later review](../README.md#will-it-offer-every-load-that-fits)
derives the amount at offer time in all 28 versions. A check that the
depot has more than eight crates still permits an offer of twelve from
a stock of twelve in one edit. The subtraction in the original is what
keeps the reserve. Run `node --test 04-bench/automatic/quantity.test.mjs`
to compare both with the edit that rounds 21 available places up to 24.
