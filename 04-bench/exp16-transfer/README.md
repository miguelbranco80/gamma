# Three applications on a frozen verifier

Freeze Gamma at `e46e4720`. Can it find consequential mistakes on programs its implementer has never seen? The earlier [warehouse](../auto-holdout/fresh/warehouse/README.md) counted stock. Here two desks compete to reserve it. The other briefs cover a metered charging session and a coordinator for dependent builds. These are new implementations of chosen problems, with simulated external services. The sample is small and deliberately selected.

A [later experiment](../exp17-computation/README.md#back-to-the-two-desks) checks conservation and ticket handling on the unchanged warehouse with claims written after reading these results. The measurements below remain frozen.

## What earned its place?

**Keep both the older two-file review and the core.** The comparison was the strongest way to find unexpected behavior in a change. Arithmetic safety was the clearest gain from the new core. The comparison needs a reference. Arithmetic safety alone cannot tell us whether a bill is correct.

The agents wrote 417 lines of Gamma and 20 lines of separate policies, counting comments and blank lines. Three other agents designed the edits and independent scenarios without reading those policies. All 24 programs passed ordinary checking and built. The independent drivers ran 216 scenarios across the variants. Each fault had an observed failure. The three originals and six intended rewrites passed every applicable scenario. No candidate was discarded. These are deliberately type-correct edits. This design gives the type system no opportunity to catch a syntax, ownership or type error.

| Information available | Finding on the 15 faults | What it means |
| --- | --- | --- |
| One program, older review | All 15 returned analyzed | Some reports give direct evidence a reader can use. There is no automatic rejection here. |
| One program, core without a policy | One edit stopped with a reproduced arithmetic error | Faulty stock refund. The calculation failed in the runner even though the exact site was ambiguous. |
| Original policy, ordinary TLC | One new failure with a passing original policy | Second debit. The original stock and build policies already failed to clear the gate. |
| Original policy, core | One newly failing complete policy, three concrete invariant refutations | Second debit, third assembly, ignored cancellation. The original build already lacked full source correspondence. |
| Original executable as reference, no policy | All 15 edits changed an observed result on replay | A concrete difference is evidence for review. A requirement or a person decides whether the change was intended. |

The rows overlap. Of six harmless rewrites, the two-file review proved both stock rewrites equivalent, left four unresolved and showed no spurious behavioral difference. Even swapping the factors of a bounded multiplication left the charger comparison open. A green calculation, a possible loop, an observed difference and an incorrect bill are four different statements. See the [per-edit results](results.md) and [what readers could infer](reading.md).

### Arithmetic is useful even when the policy cannot see the result

The earlier review established 150 of 156 listed calculations on the stock original. The core established all 156. Its inferred relationships discharged six obligations around two additions and the checks on their results. Of the 156 sites, 144 check validators. Counting them as independent business properties would badly overstate coverage. On the original charger both paths proved 60 of 62, with two clock conditions. On the original build both proved 145 of 153 and eight remained unresolved.

The important stock test starts with ten units. Desk one asks for eleven and is refused. Desk two reserves one, then cancels. The refund edit uses the first desk's requested quantity. I ran this separately in SQLite. The stock count became **20**. With a first request of `Number.MAX_SAFE_INTEGER` the same mistake threw and left nine available and the second hold intact. The original restored ten both times. Gamma independently found overflowing executions. It supplied no conservation theorem. The policy's live result field was outside both supported projections.

The other stock errors illustrate the limit. Discarding earlier fulfilled units makes the running total easier to keep in range. An exact arithmetic proof can coexist with missing inventory.

### What the comparison actually buys

For the stale cancellation edit the generated run changed an answer from Unknown to Closed. The [independent stock test](stock/cases.mjs) showed the more serious effect of cancelling a newer reservation. Both observations matter. For the charging tariff the comparison generated a 100 Wh example that changed the invoice from 4 cents to 3. Both complete policies still passed. For unequal build depths it showed packaging while a code stage was outstanding.

A real release usually changes some behavior deliberately. The [combined edit](#a-correct-change-and-a-mistake-in-the-same-patch) is the strongest caution against interpreting the 15 replays as 15 recognizable regressions in ordinary development.

### Decision

Keep the old comparison and its independent execution evidence. Keep the core's arithmetic proofs and replay. Defer retiring either verifier. Prioritize making separate observable differences visible even after an expected change, reporting independent obligations separately, and validating the translation of the record comparisons the authors naturally wrote. The evidence for those three changes is stronger than the evidence for a new type system. This study cannot settle arbitrary dynamic fan-out, outcomes in a real payment provider, or how long humans take to review changes.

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

The [edits and driver](https://github.com/miguelbranco80/gamma/commit/842f747e) were committed before running the verifiers. The compiler, runtime and verification machinery remained at `e46e4720`. I used Node 24.22.1, Z3 4.16.0 and OpenJDK 25.0.1 locally. All 144 primary invocations returned reports within the two-minute limit. Median core times across the eight versions of each app were 0.7 seconds on stock, 1.1 on charging and 52 on builds. Two-version review medians were 3.6, 5.3 and 6.8 seconds respectively. The three applications ran concurrently, so treat these as rough timings.

Run `npm ci` once at the root if dependencies are absent. With the CLI built and the tools above available, run

```sh
for app in stock charge build; do
  node 04-bench/exp16-transfer/run.mjs "$app" test
done
```

Replace `test` with `study` to add the six CLI profiles in [the driver](run.mjs). Each invocation prints a fresh output path. Inspect `oracle.json` for the source fingerprints and first disagreement in each failing scenario. Each variant directory holds its executable and, in study mode, the raw reports, invocation arguments and exit codes. Even the original gets a two-file comparison against itself. The temporal profile assumes a nondecreasing clock. The other core call asks the default questions without temporal exploration.

The independent tests cover [stock](stock/cases.mjs), [charging](charge/cases.mjs) and [builds](build/oracle.mjs) with [edits to job handling](build/cases.mjs). The stock test reopens the database after every event. The other two use simulated external services. A lost reply in a simulation is not a process kill.

To regenerate the [table](results.md), pass the three printed study directories in order. The [table generator](table.mjs) checks the program and policy files before reporting the results.

```sh
node 04-bench/exp16-transfer/table.mjs "$STOCK_RUN" "$CHARGE_RUN" "$BUILD_RUN"
```

## Follow-up checks

The [blinded charging exercise](reading.md) compares three reports. The [build policy experiment](alone.mjs) separates the author's claims without changing any of their terms. Set `BUILD_RUN` to the fresh directory printed for build and run once per directory.

```sh
node 04-bench/exp16-transfer/alone.mjs "$BUILD_RUN"
```

The original full policy stopped in the ordinary model at `both_tracks`. Its trace went from initialization to packaging on the first code completion. The executable checks that the asset count equals the required depth. At this point it is zero and the minimum depth is one. The trace cannot occur. SQLite did not reproduce it.

Checked individually, the assembly limit and cancellation rule both passed on the original bounded model. Each produced a counterexample for its respective edit. The ordinary checker did not replay those two paths. The independent tests observed the third request and the assembly after cancellation. Keep these two detections separate from the complete policy score. The split diagnoses which claims the first counterexample obscured.

### A correct change and a mistake in the same patch

Would the good results from comparing two versions survive a release with a deliberate behavior change? We asked for one change to the charger. Allow 20 seconds instead of 10 for the station's stop acknowledgement. The session still lasts one hour. The [combined experiment](combined.mjs) applies that edit to all four stop sites in the original and each faulty program. All nine original charging scenarios still pass on the timeout change alone. All five faults still fail at least one scenario.

Run `node 04-bench/exp16-transfer/combined.mjs`. Each candidate gets two comparisons. First compare with the previous release, then with a reference containing just the intended timeout change. Inspect the generated `old.txt` and `original.txt` and their JSON counterparts.

| Additional mistake | First replay against the previous release | First replay against the timeout change alone |
| --- | --- | --- |
| None | Stop timeout changed | Preserved |
| Restore extends charging alarm | Stop timeout changed | Alarm due at 7,199,999 ms instead of 3,600,000 |
| Accept stale meter | Stop timeout changed | NeedMeter became Free |
| Truncate cents | Stop timeout changed | 4 cents became 3 |
| Reissue debit | Stop timeout changed | Lookup became debit |
| Check session alone | Stop timeout changed | Disputed became Paid |

Four faulty releases had **byte-identical brief reports** to the intended change alone. The debit case retained a separate warning about two commands. Every full JSON report contained additional differences. Seeing a correct first example gives the reviewer no assurance that the rest of a release is correct.

Using the intended change as a reference exposed all five differences. This is a controlled experiment. It assumes someone can supply and review that intermediate version. A practical use is to isolate a small intentional change, then compare subsequent refactoring against it.

### What blocks the build check?

Run `node 04-bench/exp16-transfer/fields.mjs`. This [diagnostic](fields.mjs) holds the policy and verification options fixed. It asks for `peak/Farm.assemble/2` on the nondecreasing-clock schedule. In a disposable copy it replaces two comparisons against a constructed stage and one against the package inputs with comparisons of every scalar field. The records are flat and those helpers only assemble fields. The original and expanded versions passed all ten scenarios. The retry edit failed its scenario.

| Version | Branches checked against source | Assignments checked | Scheduled assembly count | Inductive policy result for at most two |
| --- | --- | --- | --- | --- |
| Original | 9/12 | 211/295 | Model refused | Open |
| Explicit fields | 12/12 | 295/295 | Upper bound 2, SQLite reached 2 | Open |
| Explicit fields and lost retry flag | 12/12 | 295/295 | Loop in model, SQLite reached 3 | Refuted |

Two distinct problems remain. The source comparison depends on how the author writes an equality. Even after full comparison, the inductive proof and the scheduled count use different assumptions and methods. A reviewer should see which narrower claim was established when the broader one remains open. Copying the result between them requires justification.

This is a diagnostic after the freeze. It gives no credit to the original score and proposes no coding convention for users.
