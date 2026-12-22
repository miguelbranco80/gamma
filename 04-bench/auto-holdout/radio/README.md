# A community radio break

> To reproduce the command for `receipt-fields.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/radio/README.md) at `374f09b4`. The rebuild retired that script.

A producer offers tracks to fill a live radio break. The desk shows the best eligible track, freezes the selection on Take, and tries to put one cue into the station's playout console. The listener hears the station ID in the last five seconds. “Queued” refers only to the cue on the console. Whether the broadcast actually aired remains outside this workflow.

## Owner expectations

- Use a 15–300 second break and a 1–900 second cut. A track needs a licence for this station or a wildcard. Only clean cuts can air during daytime.
- Reserve five seconds for the ID. Allow up to three seconds of silence, or trim at most seven seconds if fading is permitted. Score each second of silence as one point and each trimmed second as two. Keep the lowest score and let the earlier offer win ties.
- Take with no selection leaves the desk open. Skip ends selection. Later producer actions cannot change an accepted Take. The worker may start a write only strictly before airtime. A write already started can finish later.
- The console accepts one cue per station and slot. A positive receipt must match the complete cue. A busy slot stays untouched. After an uncertain write, look up that slot once. Show “Check the console” on conflicting or inconclusive evidence. A missing cue may still arrive, so the worker must never send another write.

We assume trusted track metadata, stable unique track codes, an accurate monotonic worker clock, one active worker, and a console that commits a cue atomically and keeps it unchanged. The worker cannot detect a recipient that returns the requested receipt while storing different data.

## Reproduce from the checkout root

Use Node 24 (tested on 24.22.1), npm, and Rust. Run `npm ci` and `npm run build:compiler` first on a fresh checkout.

```sh
lab=04-bench/auto-holdout/radio
work="$(mktemp -d)"
node "$lab/prepare.mjs" "$work/sealed"
node "$lab/exercise.mjs" "$work/sealed"
```

Use a fresh output directory or an identical previous bundle. For a blind assessment, share only `sealed/`. It contains 17 sources named by the SHA-256 of their bytes and `baseline.txt`. Keep this folder, the [answer key](mapping.tsv), and the exercise output private until the assessment is frozen. To test without exporting files, run `node "$lab/exercise.mjs"` directly.

## What the run checks

Both scripts use only `gamma check` and `gamma build` from the CLI. The exercise checks the supplied bundle against the local cases, compiles it, then drives the public generated client and view. Each run gets a private file-backed worker and a separate SQLite console. A new read-only connection observes the committed playlist. Expected tracks, durations, status messages and external calls come from hand-written examples.

The 21 schedules include duplicate input, cutoff equality, a delayed commit after a missing lookup, a conflicting cue and a wrong receipt. Three schedules reopen baseline work under the candidate at selection, after a dropped acknowledgement, or during readback. The dropped acknowledgement throws after SQLite commits, then closes and reopens the client. Timeout replies are injected. These tests make no claim about process termination or live transport timing.

Each of eight seeded mistakes and three deliberate editorial changes must differ on its named schedule in the stated way. Five rewrites must match every example. The final run alters only the host's stored duration while preserving its acknowledgement. The panel stays unchanged and the independent reader detects the extra second. Expect 358 runs, including this control. Matching these runs provides evidence only for the listed schedules.

## First run on unseen code

The author had access to documentation, `check` and `build`. Only the hashes, Gamma sources and baseline hash went to the initial review. The [recorded verdicts](first.json) are from `0fbda9f`. Another run with the same compiler and the driver below reproduced every verdict. To reproduce that version set `GAMMA_BIN` to the absolute path of its built `compiler/bin/gamma`. Use Node 24, Rust, [TLC](../../../scripts/README.md) and Z3. Run the setup above first, then use the same shell.

```sh
node "$lab/review.mjs" single "$work"
node "$lab/review.mjs" recover "$work"
node "$lab/review.mjs" pair "$work"
node "$lab/review.mjs" score "$work" > "$work/scores.json"
```

| Source group | On its own | With process loss | With previous version |
| --- | --- | --- | --- |
| Baseline | 1 analyzed | 1 analyzed | — |
| Eight errors | 7 analyzed, 1 failed | Same | 6 changed, 1 incompatible, 1 failed |
| Five equivalent edits | 5 analyzed | Same | 2 preserved, 3 unverified |
| Three intentional changes | 3 analyzed | Same | 1 changed, 2 unverified |

The only single-file failure was a real arithmetic exception on a rare legal input. The owner called that edit wrong for a different reason. Adding a second to the dispatch cutoff lets a cue go out too late. The agreement between the two verdicts does not mean Gamma inferred the intended cutoff. A comparison also found a different track after an edit to tie breaking. Changing what daytime radio permits was deliberate in another version. The verifier sees observable changes in both.

We examined the five unresolved pairs after recording the first run. Subsequent results on this application measure improvements on known cases.

## What did the lookup accept?

Run `node --test 04-bench/auto-holdout/radio/reply-guards.test.mjs` with Z3 on PATH. The [independent check](reply-guards.test.mjs) compares the condition for each handler with the five required cue fields. In the base program, both a normal booking and a successful lookup have to match the entire cue. In the rival edit, the direct response still needs all five. Recovery only checks the track.

We also varied every subset of the five fields in a simulated reply. Across two programs and two routes that gives 128 SQLite runs. Fifteen lookup cases changed from Investigate to Scheduled. Those are exactly the cases with the right track and at least one other wrong field. The owner supplied the expectation that the whole cue should match. The source check derives which fields are required on each route.

## Second run at `582cd63`

Repeat all three review commands on a new bundle and compare the [second results](second.json). Run the independent examples as above and use a new output directory for the [proof check](refine.mjs). This requires Z3 on PATH.

```sh
diff "$lab/second.json" "$work/scores.json"
node "$lab/refine.mjs" "$work/proofs"
```

| Group | First comparison | Second comparison |
| --- | --- | --- |
| Eight errors | 6 changed, 1 incompatible, 1 failed | Same |
| Five refactors | 2 preserved, 3 unverified | 5 preserved |
| Three intentional changes | 1 changed, 2 unverified | 3 changed |

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-will-the-caller-actually-see) now follows the public desk display even when both programs remain in Selecting. Four seconds of silence changes “Offer a track” to “Ready to cue”. With the new scoring, a different track leads after the second offer. An owner still decides which rule is wanted.

[Both proof directions](../check-refactors.mjs) succeeded for all five refactors. Six queries replayed in Z3, each with a nonempty domain and no model for a difference. The other two refactors per direction needed only normalization. None of the other 22 directional checks certified a change as equivalent. The earlier labels were known during this work.

The one-file verdicts stayed exactly the same, including the overflow. All 358 independent runs still matched the owner's expectations. An adapter-only edit remains visible to the independent observer at the recipient. A fresh decision proof omits that code.

## Same station after a timeout?

Run `node --test 04-bench/automatic/receipt-fields.test.mjs` with the tools above. The station and slot in the lookup come from two different fields of the cue sent to the console. [Matching those fields](../../../compiler/bin/model/receipt-fields.mjs) lets one-file review deliver the same typed cue directly and through the recovery path. The program must support both paths. These answers are hypothetical.

Across 17 programs there were 36 SQLite executions in 18 pairs. Only the rival edit gave two different answers for the same cue. A receipt with the track unchanged and a different station showed “Check the console” immediately and “Queued” after lookup. Restoring the station led to “Queued” in both runs. The [separate tests](reply-guards.test.mjs) exercise 32 variants on both paths for each of two programs.

The wrong-key edit is a control. A lookup of the track instead of the slot can receive the right hypothetical receipt and still report success. Check `evidence.receiptPaths.samples[0].matching` in `review --json`. The lookup field `slot` came from `cue.track`. A real console can return a completely different response.

## How long can the cue be?

Run `compiler/bin/gamma review 04-bench/auto-holdout/radio/app.gamma --brief` with the [verification tools](../../../scripts/README.md#tools). A cue sent to playout is at least five and at most eight seconds shorter than the break. [This follows from the decisions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-much-can-we-send). The station's policy determines whether those margins are acceptable.

For a separate finite check, run `node 04-bench/automatic/request-limit-radio.mjs`. For one clean licensed offer, a fixed clock, every declared window and cut length and both fade settings, 4,290 of 514,800 combinations queued a cue. Of these, 572 reached the shortest permitted duration and 2,574 the longest. Every window reached all four durations. This uses the generated validator and decisions. Multiple offers, network timing and real playback remain outside this sweep.
