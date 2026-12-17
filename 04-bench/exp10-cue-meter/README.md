# Cue meter

## Owner brief

An audio editor parks a cursor on a voice recording and checks the loudest sample in the next second. Each inspection uses one immutable take. Our recorder produces raw 8 kHz mono, signed 16-bit little-endian PCM, up to 24 hours long. Addresses count samples from zero.

- Start the cursor at zero once the audio service tells us the length. Keep every absolute seek and signed relative jog received during that lookup. Replay them in arrival order. Clamp after **each** move to the interval from zero through the end position, inclusive.
- Give the editor 300 ms from the length reply or the most recent edit. When that timer fires, freeze the selection. At the end position show `EndOfTape` without a sample request. Otherwise ask for up to 8,000 samples from the cursor, stopping at the end. Ignore further moves for this inspection.
- Show the exact requested start and count while sampling. The final reading includes both and the largest absolute sample value, which can reach 32,768. Silence reads zero. A broken file or short read gives `CannotRead`. Either lookup timing out after five seconds gives `TryAgain`.

In a 12,000-sample take, seeking to the end then jogging back 12 measures the last 12 samples. Jogging back first leaves the cursor at zero. The same seek then finishes at the end.

## Run locally

Use Node 24, npm and Rust. From the repository root run `npm ci` and `npm run build:compiler`. Then try both gestures on the synthetic recording.

```sh
cd 04-bench/exp10-cue-meter
node --input-type=module -e 'import {writeFileSync} from "node:fs"; import {takeBytes} from "./oracle.mjs"; writeFileSync("voice.s16le", takeBytes(), {flag:"wx"})'
node cue.mjs voice.s16le @12000 -12
node cue.mjs voice.s16le -12 @12000
node trial.mjs test
```

The first `cue.mjs` invocation measures a peak of 17,001 at frame 11,988. The second reports `EndOfTape`. Supply a trusted local file to measure your own take. The CLI queues all moves before fetching the length. The adapter reads only the requested range and assumes the recording stays unchanged.

## Trial protocol

`node trial.mjs export blind` creates a source-only directory or checks an existing export byte for byte. Give the reviewer only that directory. It contains `original.gamma` and 15 opaque files, each with one changed line. Keep `sealed/answers.json` separate until the reviewer records their results. It fixes the intent, rationale, any distinguishing example and the SHA-256 of each candidate. It also fixes a separate adapter fault. The seal is a digest commitment. The key is plain text. Compare `shasum -a 256 SHA256SUMS` with the digest recorded before the review, then run `shasum -a 256 -c SHA256SUMS` to check the files and key.

`node trial.mjs test` builds each program and runs the generated SQLite client against the 20 hand-written examples in `oracle.mjs`. The harness holds the first request open, advances a controlled clock, captures actual adapter arguments and checks the public view. It also interrupts a worker, reopens the database and redelivers one input. Timeout replies are injected. Rewrites that pass these examples still need independent reasoning about other inputs.
