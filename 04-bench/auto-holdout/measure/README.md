# Print desk

A job gets 90 seconds to receive a stock count for its assigned press. Both the job and press must match. An unknown count leaves the original alarm alone. A known count decides immediately, with zero treated as an empty shelf. At exactly 90 seconds the job expires, even if a stock report runs before the alarm. The slip gives the required number of sealed reams on success and zero otherwise.

Each copy starts on a fresh sheet. Seventy-five duplex copies of 13 pages need 525 sheets, so issue two 500-sheet reams. Pooling the pages across copies would give just 488 sheets. A run of exactly 500 sheets takes one ream. The desk accepts up to 2,000 pages and 500 copies per job.

## Run

From the repository root with Node 24, npm and Rust, prepare the checkout once.

```sh
npm ci
npm run build:compiler
```

Run the complete set from the root.

```sh
node 04-bench/auto-holdout/measure/oracle.mjs
```

The runner checks and builds each program, then uses an in-memory SQLite client with a manual clock. It compares the public slip after every report and alarm sweep against handwritten answers. The 15 schedules include both orders at expiry, delayed alarms, wrong job and press, unknown and zero stock, exact fits and rounding boundaries.

The two controls are the original and an equivalent rounding formula for positive page counts. Seven edits are faults. One intentional policy change allows restocking before expiry. In `variants.mjs`, `expected` names the first schedule with a changed slip, or `null` for controls. The runner also checks the specific changed results and every remaining schedule. These examples cover selected runs only.

## What the verifier saw

An independent author used the public guide and ordinary compiler to write the program, edits and observations. The verifier team had the number of cases and their groups. It opened the application, edits and results after saving both sets of review reports. The harness gave each review only an anonymized `app.gamma` and, for comparisons, `previous.gamma`. The same sources and labels have SHA-256 `8a4b3ff13e8532ad9ae25f6a2f1917a4e542a2d32dde1a9d8bf9be90d15dd89a` in both runs. This exercise measures improvements across commits, including changes unrelated to paired search.

| Question | [First run](first.json) at `9cf00b2` | [Paired run](paired.json) at `5dccc07` |
| --- | ---: | ---: |
| Individual programs analyzed with recovery | 10 | 10 |
| Equal controls proved preserved | 2 | 2 |
| Faults showing a behavior difference | 4 of 7 | 6 of 7 |
| Intended behavior changes detected | 1 of 1 | 1 of 1 |
| Unresolved comparisons | 3 | 1 |

A comparison can give a reason to block an edit even before it finds an example. An unresolved comparison exits 2. A concrete difference exits 1. No one-file run classified a wrong policy as a program failure.

The paired search chose 253 copies of a three-page booklet. Rounding per copy uses 506 sheets, or two reams. Rounding only once uses 380 sheets, or one ream. Both releases reported ready. Another input matched the job and changed only the press relative to the start. That exposed the missing check. The remaining miss was exact stock. When `stock < needed` changed to `stock <= needed`, the independent observation said ready versus short. Both scalar analyses allowed either match arm and either comparison result.

### Reproduce the review

Also install the [verification prerequisites](../../../scripts/README.md#tools), including Z3 and TLC. For a historical run set `GAMMA` to the absolute path to the built `compiler/bin/gamma` of that release, retaining its own runtime and CLI files. Run the following from this checkout. Each mode needs its own fresh subdirectory.

```sh
out=$(mktemp -d)
node 04-bench/auto-holdout/measure/run.mjs single "$out"
node 04-bench/auto-holdout/measure/run.mjs pair "$out"
node 04-bench/auto-holdout/measure/run.mjs score "$out"
```

[The scorer](run.mjs) verifies the program digests and the two file sets, then reads the recorded verdicts. The field and replay can depend on search order. A different example is valid when it really reproduces a changed observation.

## Follow-up after seeing the miss

The [next run](after.json) reproduced differences for all seven faults and the restocking change. Both controls still have equivalence proofs. This is a regression result on known examples. The original two runs remain the blind results.

Gamma now keeps the count inside `Some` while checking both releases. The [independent test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/variants.test.mjs) computes the required number of reams for the verifier's chosen arguments and runs both clients at exactly that stock and with one to spare. The versions disagree only at exact stock in those two runs. The print program itself did not acquire a theorem or a contract.
