# Podcast caption desk

The [producer's expectations](expectations.md) describe the public behavior of
[one Gamma service](app.gamma). It checks two caption files concurrently and
submits their signed timing adjustment to a synthetic podcast feed.

## Reproduce

Use Node 24.3 or later in the 24 series, npm and a built Gamma CLI. From the
checkout root, run `npm ci --no-audit --no-fund` if dependencies are missing.
Use `npm run build:compiler` with Rust and Cargo to build the default CLI, or
set `GAMMA` to the absolute path of an existing binary.

```sh
app=04-bench/auto-holdout/field/subtitle
out="$(mktemp -d ./.caption-test.XXXXXXXX)/programs"
node "$app/prepare.mjs" "$out"
node "$app/exercise.mjs" "$out"
cat "$out/truth.json"
```

[prepare.mjs](prepare.mjs) needs a new directory name. It writes 16 standalone
programs and `cases.json`. Every edit starts from the same base. For a blind
comparison, freeze the comparison tool before opening the generator, manifest,
results or table below.

[exercise.mjs](exercise.mjs) runs only ordinary `check` and `build` commands.
It points each generated module at the current checkout's runtime, including
when the binary was built elsewhere. For every example the driver opens a
fresh in-memory SQLite store and uses the generated machine, its public view
and the normal runner. The mock adapters record outbound requests and hold
independent promises open so either read can finish first.

Clock changes are explicit. For the lost-answer examples the mock transport
rejects after recording the request. Advancing past the local lease lets the
runner recover the abandoned claim. This exercises recovery in one process.
It does not test a physical restart, a real network, or a remote provider.
Timeout replies are supplied directly. The runner itself delivers timer
events, expired updates and recovery events.

## Recorded observations

There are 82 examples per program. The table gives counts of differences
from the original expectations, measured on Node 24.22.1 with Gamma at
`e29a6ff`. Each example records its first failed comparison. The script
also runs both intentional changes against their own revised expectations.
Those two runs had zero differences. A type error or driver error stops the
run. A disagreement with the expected classification sets a failing exit
status. The complete list of differences is in the generated `truth.json`.

| ID | Kind | Differences | Example or reason for agreement |
| --- | --- | ---: | --- |
| base | Baseline | 0 | Original caption desk |
| s01 | Fault | 78 | The French request carries the English file |
| s02 | Equivalent | 0 | Both routes call the same subtraction helper |
| s03 | Fault | 4 | The right file for an older edit passes |
| s04 | Intentional | 12 | Publication closes at 10 seconds |
| s05 | Fault | 33 | The second answer vanishes when English finishes first |
| s06 | Equivalent | 0 | The new record preserves the original deadline |
| s07 | Fault | 18 | The feed gets +70 instead of −70 in one order |
| s08 | Fault | 4 | A shift of 121 ms slips through |
| s09 | Equivalent | 0 | Squaring is exact through the largest possible distance of one day |
| s10 | Fault | 4 | A delayed worker starts an update after the original cutoff |
| s11 | Intentional | 4 | The French track can move earlier by at most 80 ms |
| s12 | Fault | 2 | An English answer exactly at cutoff leaves the desk checking or queued |
| s13 | Equivalent | 0 | The identity test and separate failure arms give the same answers |
| s14 | Fault | 2 | A lost feed response shows a hold instead of an audit |
| s15 | Fault | 4 | Withdrawing while an update is in flight hides its success |

The examples establish concrete differences. Agreement on this finite set
cannot establish general equivalence. In s09 the largest squared distance
is 7,464,960,000,000,000, below the largest safe integer, because both cues
lie within one day.
