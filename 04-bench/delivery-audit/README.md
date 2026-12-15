# Did the request that left SQLite match the decision?

One change to the saved date was enough to debit twice after a restart. No change to the Gamma file, request key, amount or policy. The [tests](audit.test.mjs) check where two observations of the same operation first disagree.

From the repository root with Node 24, Rust and Java 21 installed, run

```sh
npm ci
npm run build:compiler
npm run tools:tlc
node --test 04-bench/delivery-audit/audit.test.mjs
```

Use `TLC_JAR` with an absolute path to select an existing jar and skip the install step. This suite is part of `npm run verify`. It uses local, disposable SQLite databases and mock adapters. No remote requests are made by the tests.

## Four observations

1. [Capture](capture.mjs) copies the result of `init` or `step` before serialization.
2. The store reports each committed step through `onTrace`. Keep the observer across reopens.
3. At a quiet checkpoint, read all command and timer rows for this instance, including cancelled and settled rows.
4. The test adapter records each claim, the controlled time when it received it and the answer it returned.

The [offline checker](check.mjs) matches by instance and attempt, reconstructs pending work, follows cancellations, distinguishes automatic expiry from a send and compares each received answer. It checks timer dates against the actual entry time and the declarations in `report.json`. With `--fixed-window` it also checks each issued command against the first issue time. A run can end without paying. `observedWindows` lists the operations actually seen.

## What changed the verdict?

| Single change | Observation |
|---|---|
| Extend a saved retry by two days | The pending row differs before dispatch. If the test continues, the mock bank forgets the key and debits again. |
| Extend the retry inside the generated executable | The command, row and adapter agree with one another. The first issue plus six days disagrees. |
| Move Pi's stored alarm one millisecond earlier | Completion after 29 ms contradicts the date from the 30 ms declaration. |
| Change Pi's executable timer to 29 ms | The decision already differs from the source declaration. |
| Change the review returned by the adapter only in the recorded evidence | Delivery to the handler no longer matches. |

Payout crosses all three timers in separate reopenings one millisecond before, at and after the boundary. Its first run defers approval and replays it when both checks pass. The payment clock starts 47 ms after creation. A clock taken at creation would be wrong. Twenty further changes to copies of the original payment history must all be detected.

## Scope

Use this experiment on successful transactions of one fresh instance, with a deterministic nondecreasing test clock and at most one claim generation for each command. The process can stop with pending work. A pump must finish before sampling. Abandoned claims, concurrent workers, migrations, local transfers, absolute timers and rollback traces are outside this test. A deferred scan that produces no work contributes no decision here.

The test supplies the matching verified report and the compiled machine from the same input. This check does not authenticate either, prove all executions or establish what a recipient committed. [The outcome audit](../../compiler/README.md#checking-an-archived-history) needs a separate statement for that. A changed valid date is detected in these tests. Production dispatch has no access to this observer's original recording. Captured arguments and replies can contain private values and stay in process memory. CI publishes the test verdicts.
