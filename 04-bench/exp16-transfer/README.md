# Three applications on a frozen verifier

Freeze Gamma at `e46e4720`. Can it find consequential mistakes on programs its implementer has never seen? The earlier [warehouse](../auto-holdout/fresh/warehouse/README.md) counted stock. Here two desks compete to reserve it. The other briefs cover a metered charging session and a coordinator for dependent builds. These are new implementations of chosen problems. They are neither production systems nor a random sample.

## Protocol

1. Three independent agent authors get the public docs and the ordinary compiler. Each supplies one executable, the limits of the design and a separate owner policy where expressible. Preserve constraints in executable types. No assertion file in the automatic run.
2. A different agent per application gets its source and brief. Ask for five plausible faults and two equivalent rewrites. Keep edits that type check. Independently drive generated code against expected results, including boundaries. Require a concrete failing execution for every counted fault. Keep original failures, rejected edits and unconfirmed cases visible separately. Passing examples alone do not prove equivalence.
3. Freeze the edits before seeing verifier results. On isolated copies collect single-program `review`, core proof and replay, and the core temporal model. Separately ask the old two-file reviewer about the change. No automatic credit for a different source hash, an unresolved obligation, or a possible abstract path. Count a demonstrated defect only with evidence of the relevant failure. Report change warnings separately, including those on rewrites.
4. Repeat with the author's fixed policy in ordinary verification and the core. Only credit a newly violated requirement that the original met. Separate model counterexamples from executions. Keep translation failures, timeouts, unsupported checks and inherited findings in the denominator. Use a two-minute outer budget per invocation.
5. Compare what a reader can learn from the public reports. Record what the exercise cannot tell us about human effort. Keep all implementation, runtime and verifier code fixed throughout.

Use Node 24, Rust, Z3, Java and [TLC](../../scripts/README.md#tools). From the repository root run `npm run build:compiler` and `compiler/bin/gamma check 04-bench/exp16-transfer/stock/app.gamma`. The study uses disposable sources and databases under the checkout's ignored `gamma-reports` directory.

## Applications

- [Competing stock reservations](stock/README.md) with cancellation, fulfilment and duplicate requests
- [EV charging](charge/README.md) with metering, a one-hour limit and uncertain settlement
- [Distributed builds](build/README.md) with variable chain lengths, retry, cancellation and a join

## Reproduce

Run `npm ci` once at the root if dependencies are absent. With the CLI built and the tools above available, run

```sh
for app in stock charge build; do
  node 04-bench/exp16-transfer/run.mjs "$app" test
done
```

Replace `test` with `study` to add the six CLI profiles in [the driver](run.mjs). Each invocation prints a fresh output path. Inspect `oracle.json` for the source fingerprints and first disagreement in each failing scenario. Each variant directory holds its executable and, in study mode, the raw reports, invocation arguments and exit codes. Even the original gets a two-file comparison against itself. The temporal profile assumes a nondecreasing clock. The other core call asks the default questions without temporal exploration.

The independent tests cover [stock](stock/cases.mjs), [charging](charge/cases.mjs) and [builds](build/oracle.mjs) with [edits to job handling](build/cases.mjs). The stock test reopens the database after every event. The other two use simulated external services. A lost reply in a simulation is not a process kill.

## Follow-up checks

The [blinded charging exercise](reading.md) compares three reports. The [build policy experiment](alone.mjs) separates the author's claims without changing any of their terms. Set `BUILD_RUN` to the fresh directory printed for build and run once per directory.

```sh
node 04-bench/exp16-transfer/alone.mjs "$BUILD_RUN"
```

The original full policy stopped in the ordinary model at `both_tracks`. Its trace went from initialization to packaging on the first code completion. The executable checks that the asset count equals the required depth. At this point it is zero and the minimum depth is one. The trace cannot occur. SQLite did not reproduce it.

Checked individually, the assembly limit and cancellation rule both passed on the original bounded model. Each produced a counterexample for its respective edit. The ordinary checker did not replay those two paths. The independent tests observed the third request and the assembly after cancellation. Keep these two detections separate from the complete policy score. The split diagnoses which claims the first counterexample obscured.
