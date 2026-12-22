# Did the audio review catch a change?

[The owner](README.md) asks for a one-second peak starting at the
cursor. Pressing `@12000` then `-12` on the test recording should
read twelve samples. Reversing the two moves should read none.
A separate agent built the application and fixed its examples,
edits and answers before the review. The compiler received only
the exported Gamma files. This is a small agent-written trial.
No human review time or production service was measured.

At [`7f79334`](https://github.com/miguelbranco80/gamma/commit/7f79334)
we saved all 47 reports before opening the answer key. The input
suite's [manifest](SHA256SUMS) had SHA-256
`976692af9756fc4fec3ab7deac5e0d6031d9bfed99c8ca043e6d04284d8d7473`.
The [frozen observations](reports-7f79334.json) have SHA-256
`64c7332ee4a8be22a22395adc2cea7f0a5feacca396cbf6f276a31ec2a5528ce`.
They record input, report and text hashes and CLI outcomes. The raw
transcripts stay outside the repository.

| Owner's edit | Paired review against the original |
| --- | --- |
| 8 mistakes | 7 changed, 1 incompatible. All 8 replayed. |
| 3 intentional changes | All 3 changed and replayed. |
| 4 equivalent rewrites | 2 preserved, 2 unverified. |
| 1 adapter mistake | Same Gamma source. The separate PCM check caught it. |

The incompatible edit ignores an early jog. The other differences
include sending the wrong window and deliberately shortening the
sample. A comparison finds both. The owner decides which to accept.
All 16 single-file reviews completed, including the eight mistakes.
All 16 recovery checks sampled executions. Neither result means the
program measures the intended interval.

Two rewrites of `next_second` defeated the first comparison. One
reorders two record fields. The other reverses the operands and
tie case of a minimum. A cursor's fields each fit their type even
when the frame exceeds the length. Both helpers can then fail.
The missing argument is either that this call cannot happen or that
the two versions agree even on failures.

The original review reports four pairs of early gestures and their
final alarm. It still leaves arbitrary sequences of entries open.
The [owner examples](oracle.mjs) also catch the adapter returning the
largest signed value instead of the largest magnitude. A sample of
−32,768 distinguishes the two. No Gamma transition changed.

## Can two helpers fail in the same way?

Yes. After releasing the labels we changed the comparison and
[retested all fifteen edits](refine.test.mjs). All four rewrites
now pass `gamma refine` in both directions. No changed behavior
passes as equivalent. This is a regression result on known examples.
The original scores above stay frozen.

The [comparison](../../compiler/src/refine/normalize/values.rs)
preserves the subtraction and the result validator in `next_second`.
Once the operands are available, both helpers take the same minimum.
Swapping two already computed scalar fields in the record leaves the
same values by key. A cursor at frame 1 on an empty recording still
fails the same way. The test also checks the outputs and errors on
49 pairs of frame and length.

This reasoning cannot reorder two computations that may fail. Nor
can it change the winner of a tie between different records with the
same score. The [compiler controls](../../compiler/src/refine/normalize/values/tests.rs)
also check that changed migrations remain a separate question.

```sh
node --test 04-bench/exp10-cue-meter/refine.test.mjs
```

## What survives a queue of gestures?

A [subsequent check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-edit-resets-the-alarm)
proves the step-by-step cursor calculation through any finite list of
buffered gestures on the original program. At commit the cursor stays
between zero and the returned length. Only the last entry's timer
survives, due 300 ms after the reply. A separate SQLite test with 113
gestures observed 113 cancellations and one active timer.

The repeat audit checked all 96 reply handlers across the original and
15 edits. All 16 opening replies have a queue proof, with 61 two-gesture
examples and 61 longer histories in total. **Those calculations differ.**
Removing the upper clamp loses the upper bound. Keeping the old timer
changes its generation even if the deadline is unchanged. The review
describes the code. The [owner brief](README.md#owner-brief) tells us which
behavior we wanted.

## Which answer became visible?

A [second capture](reports-ef08665.json) at `ef08665` ran the 47
commands again. Sixteen single reviews were analyzed. The comparisons
replayed the same eight mistakes and three rule changes and proved all
four refactors on fresh starts. All 16 recovery runs gave examples.
Rechecking the saved reports and their rendering matched SHA-256
`d0624caf39c07db95d3fa9985600ee2d461b556f9133868006bfa784bdfe8467`
for the capture. This is a regression on known cases.

A later [coverage check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-frame-does-the-player-show)
asks a different question. The reply decides where editing starts.
The queued moves decide where the cursor ends up. The view determines
what the caller sees. All three must agree before we count the
opening answer. Across the 16 versions the check joined 16 queue
proofs to 16 public reads and compared 138 committed examples.
That completed all 32 groups of questions. An independent test
changed the screen to display the recording length. It correctly
reported a different formula on the same queue.

## Repeat from the repository root

Use the prerequisites in [the application guide](README.md) plus Z3.
The fast checks run in `npm run verify`.

```sh
d=04-bench/exp10-cue-meter
node "$d/trial.mjs" test
node "$d/reports.mjs" score "$d/reports-7f79334.json"
node "$d/reports.mjs" score "$d/reports-ef08665.json"
```

To try the current compiler, start from a clean, built checkout. The
capture takes several minutes. Keep the result folder outside the
export. Set `GAMMA_ROOT` to another built checkout when needed and
supply that checkout's revision.

```sh
d=04-bench/exp10-cue-meter
out=$(mktemp -d)
node "$d/trial.mjs" export "$out/inputs"
node "$d/reports.mjs" collect "$out/reports.json" "$out/inputs" "$out/run" "$(git rev-parse HEAD)"
node "$d/reports.mjs" compare "$out/reports.json" "$out/inputs" "$out/run"
```

`compare` reads the original files from that run and regenerates every
transcript from the saved reports using the same compiler. Compare
counts across runs. New searches and timings need not reproduce old
file hashes. The [capture code](../automatic/review-capture.mjs) is
shared with the [recall experiment](../exp9-field-recalls/README.md).
The answer key is public now. A repeat is a regression check.
