# Wildlife underpass camera

Can someone reading a change tell which crossings will be photographed?
Start with the survey desk's [brief](BRIEF.md), [program](crossing.gamma)
and [camera adapter](host.mjs). The desk can fail in two directions. It can
waste film on a repeat hit or miss evidence of an animal turning around.

## Run from the Gamma repository root

Use Node 24 with its built-in SQLite driver and a Rust toolchain with Cargo.
The original run used Node 24.22.1 and Gamma at `87bb793`. The compiler
builds offline. The experiment needs no npm install, external service,
solver or proof tool.

```sh
cargo build --offline --locked --release --manifest-path compiler/Cargo.toml
app=04-bench/wildlife
node "$app/run.mjs" test
```

This checks and builds the original plus 20 one-line edits. It executes
17 schedules for each version and checks the results against the frozen
run. Scratch files go in a temporary directory and are removed on exit.

For a blind comparison, export inputs before looking at the evidence.
Use a new output directory each time.

```sh
out=$(mktemp -d)
node "$app/run.mjs" export "$out/inputs"
ls "$out/inputs"
```

Compare `base/crossing.gamma` with each `r*/crossing.gamma` in sorted
ID order. Each directory also has its own `host.mjs`. IDs were sampled
once from random bytes. Record what you expect before opening the
[replacements](edits.json) or [results](frozen.json).

## Inspect the evidence

```sh
node "$app/run.mjs" capture "$out/run"
diff -u "$app/frozen.json" "$out/run/frozen.json"
cat "$out/run/observations.json"
```

[Cases](cases.mjs) lists every input, display and camera call by hand.
Expected answers come from the brief. [The driver](play.mjs) supplies
only the inputs to the generated client, records its public display
after each step and reads an independent SQLite log of shutter calls.
A row with saved = 0 is a refusal. Every successful call appends a new
exposure, even when all fields repeat. A worker in a child process exits
after the camera commits and before returning a receipt. A fresh client
opens the original desk file and pumps the outstanding work.

The [runner](run.mjs) uses only Gamma check and build. Its frozen manifest
records SHA-256 digests of the experiment sources, each pair of input
files and the JSON observations for every version. Each departure lists
its schedules and one concrete difference. Step zero is creation. The
first scheduled input is step one. A display difference takes precedence
over a camera difference for that schedule.

The sample covers a single worker, a monotonic test clock and a fixed
pair of identifiers. A slow receipt advances the test clock. A timeout
is supplied by the adapter. The camera is a local stand-in, with no real
hardware or network. Agreement on these schedules cannot establish
equivalence on every input. Gamma alone cannot see a host-only change.

## First reading at 4f729ec

With Python 3, Z3 and TLC as in the [tool guide](../../scripts/README.md#tools), run from the root after building. The first commands use your installed compiler. The last command scores the [archived reports and votes](4f729ec.json) on their own.

```sh
app=04-bench/wildlife
out=$(mktemp -d)
python3 -B "$app/observe.py" brief "$out/single"
python3 -B "$app/observe.py" pair "$out/pairs"
python3 -B "$app/score.py" "$out/single" "$out/pairs"
python3 -B "$app/score.py"
```

[Collect](observe.py) gives each single-file run a clean directory containing only `main.gamma`. A paired run receives `old.gamma` and `new.gamma`. Neither receives a brief, a host, expected results or an edit ID. Use `full` instead of `brief` to keep detailed single-file reports. Give a new reader only `$out/single/packet`. The [score](score.py) applies stored judgments only to their original reports.

Two independent agent readers saw the brief and all 20 anonymous short reports, with no original program. Each flagged a stop after handoff and an alarm pushed back by a later reading. Each left the other 18 open. The programs and expected outcomes were frozen before the reviews.

| One-line changes | Short reports flagged by each reader | Comparison with original |
|---|---:|---|
| 14 departures in Gamma | 2 | 14 changed |
| 5 that matched the 17 schedules | 0 | 2 preserved, 3 unverified |
| 1 camera adapter edit | 0 | Same Gamma, preserved |

All 20 single-file verdicts were `ANALYZED`. Sixteen reports were byte-identical, including the reversed direction, the wrong frame count and a missing station check. Even a five-second example did not tell the reader whether the alarm was due at four or five seconds. The short text gave the same cutoff line when a second reading renewed the deadline.

The paired runs exposed all 14 Gamma differences. For example, a second reading at 3,999 ms changed the expiry from 6,000 to 9,999 ms. A difference alone cannot decide whether a release is intended. The adapter-only edit stored the station as the episode in ten scenarios. A program comparison with unchanged Gamma input has no evidence about that write.

## Second reading at 830de3c

[Score the second archive](830de3c.json) with `python3 -B 04-bench/wildlife/score.py 04-bench/wildlife/830de3c.json`. The two readers for this round were fresh agents. Each received only the original owner brief and 20 anonymous short reports. A violation needed a concrete conflict with a requirement. Satisfying the whole brief required enough evidence for every requirement. The third choice was unknown.

| Same 20 changes | Reports flagged by each reader | Comparison with original |
|---|---:|---|
| 14 departures in Gamma | 14 | 14 changed |
| 5 matching Gamma rewrites | 0 | 5 preserved |
| 1 host-only departure | 0 | 1 preserved |

The [first screen](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-exactly-triggers-the-camera) now shows complete two-way decisions, including the values saved on the first reading, the strength thresholds and the camera request. The reports formed 15 distinct groups. Both readers left all six reports in the identical group open. Each identified all 14 departures in Gamma. Neither inferred a defect merely from reversing the order of an alarm and a stop. Every one-file verdict was still `ANALYZED`.

We saw the camera edits while improving the verifier and the display. The applications, edit identities, reference and outputs were unchanged. This measures a second reading after tuning. It provides no estimate of human review time or transfer to new work. A separate [recipient observation](../delivery-audit/README.md#which-request-fields-reached-the-recipient) caught the host edit in ten rows.
