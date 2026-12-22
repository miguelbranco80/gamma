# Gamma prototype acceptance

[One frozen evaluation](results.md) records the failed source audit and the absence of human measurements. These are the executable controls for the [criteria](../../03-designs/prototype-criteria.md). The programs do not need handwritten TLA+, Lean or Dafny.

From the repository root use Node 24, npm, Rust with Cargo and Z3 on `PATH`. Install the workspace once with `npm ci`. Build and run with the following commands.

```sh
npm run build:compiler
compiler/bin/gamma verify 04-bench/exp18-prototype/warehouse.gamma --core --require check/stock
node 04-bench/exp18-prototype/warehouse.mjs
compiler/bin/gamma verify 04-bench/exp18-prototype/search.gamma --core
node 04-bench/exp18-prototype/search.mjs
node 04-bench/exp18-prototype/payout.mjs
```

Each run prints a fresh directory in `gamma-reports/prototype`. The [test helper](run.mjs) builds executable TypeScript, asks the public verifier for named evidence and rechecks the archive.

## Architecture audit

For the original 686 modules, run the [path audit](inventory.mjs) from the root of [the frozen checkout](https://github.com/miguelbranco80/gamma/tree/374f09b4) with Git history. The [rebuild](../exp19-rebuild/README.md) has a different module set. [The ledger](inventory.md) assigns a primary role to each old and new module. The detailed output names the commands that reach each file, including worker URLs and calls from the Rust verifier.

```sh
node 04-bench/exp18-prototype/inventory.mjs
node 04-bench/exp18-prototype/inventory.mjs --paths
node 04-bench/exp18-prototype/names.mjs
```

The audit rejects unlisted, duplicate or unreachable files, retired command names, the selected application identifiers and a second direct Z3 invocation in the JavaScript modules. Source scanning is a regression check for known names. It cannot show that a future algorithm works on an unseen workflow. See [how verdicts are reached](../../03-designs/verification-core/adoption.md#decision-authority-21-december-2026).

[The renaming test](names.mjs) changes module, operation, state, field, function and claim names in four examples. It checks both a good version and a version with the same fault in the new vocabulary. Only a possibility or refutation on the targeted question counts. One additional case deliberately breaks the [local queue's fixed input record](../../runtime/src/local.ts) and must fail at inventory. This distinguishes a required protocol field from a convention in a benchmark.

## Release regression

Use the [CI prerequisites](../../scripts/README.md) for TLC, Lean and Z3. Use one clean checkout and record `git rev-parse HEAD` before and after. Each command below prints its own evidence directory. Use the first one as `MODELS_DIR`.

```sh
npm run verify -- --group models
node 04-bench/exp18-prototype/release.mjs "$MODELS_DIR"
npm run verify -- --group applications
npm run verify -- --group inference
npm run verify -- --group reviews
npm run verify -- --group recovery
```

[The reader](release.mjs) enumerates the original [required jobs](../../scripts/core-checks.mjs) without launching a second evaluation. It checks the presence of each named requirement, its gate result and the corresponding recheck in that models run. Payout has three additional deadline checks implied by the fixed-window option. These cannot replace any of the eleven specified ones. A summary alone is never a proof. Retain the original archives and command logs.

## Frozen edit transfer

Run `node 04-bench/exp18-prototype/transfer.mjs` with Git history available. [The runner](transfer.mjs) refuses changes to the original [corpus](../exp16-transfer/results.md) or [38 required questions](../../scripts/core-checks.mjs) against `abd20a5f`. It runs the 216 independent SQLite histories and `gamma review OLD NEW --json` on all 24 programs. No policy or expected answer is supplied to the comparison. The three originals also have to compare equal to themselves.

An edit only earns detection credit when the independent suite fails on it and a replay reports a concrete disagreement. There can be different witnesses. The comparison alone establishes a change, not its desirability. Safe rewrites are counted separately as proved, accused, unresolved or incomplete. Both original stock proofs must survive. The first directory printed contains `results.json` with paths to the individual comparisons and independent expectations.

## Independent applications

[Three agents working from documentation alone](independent/README.md) supplied a charity auction, a cistern controller and an episode player after the candidate freeze. Their programs, tests and drivers are archived separately from the compiler and the original transfer inputs.

## Human comparison

[The facilitator guide](readers/README.md) gives setup, timing, scoring and twelve matched edits. `node 04-bench/exp18-prototype/readers/trial.mjs check` runs both implementations on those edits and checks the six assignments. This validates the material only. It supplies zero human observations.

## Binary search

[Search](search.gamma) returns the first position where a key can be inserted in sorted order. [The executable test](search.mjs) compares it with an independent linear scan for 21,021 short inputs, then checks maximum keys, a 100,000-element array, invalid inputs, invalid bindings and a bad index. Entry validates and copies the list and checks sortedness. Only the loop itself has logarithmic search cost.

[The proof](../../compiler/README.md#local-loop-proofs) covers all admitted inputs. The invariant partitions the array into a known smaller prefix, an undecided interval and a known greater-or-equal suffix. Its preservation and the shrinking interval prove the result including duplicate keys. It uses no unrolling bound. The runner pins seven obligations, checks the archive again and exercises eleven edits. For example, stepping to `mid` loses progress, `<=` loses the strict prefix and `xs[hi]` loses bounds. An unproved obligation stops the gate. A symbolic possibility alone does not establish a concrete failure. Two additional functions exercise sequential assignments, empty inputs and negative division.

## Warehouse

[The program](warehouse.gamma) keeps the [original source](../exp16-transfer/stock/app.gamma) unchanged as an exact prefix. Its `checks` cover creation, every saved stock total, changes to the selected ticket, protection of the other desk, movement of units and the result of each request. A successful transition has to satisfy the whole set of applicable conditions.

[The runner](warehouse.mjs) pins all 16 names. Z3 established them and all 156 listed calculations on the original across fresh executions, under the scalar translation and runtime assumptions in the [compiler guide](../../compiler/README.md#commit-checks). Eight independent histories per version reopen SQLite and check the public view. The proof covers the saved fields. A deliberately wrong host display still needs those independent observations.

Both harmless rewrites passed. Each of the five stock defects left at least one promise unproved. In two additional controls, conservation still held. Returning a shipment to the shelf broke `ship_units`. Saving the old hold while displaying Cancelled broke `cancel_units` and `cancel_ticket`. These examples are why the owner has to describe some intended changes.

## Payout

[The runner](payout.mjs) copies the [existing program](../exp2-payout/payout.gamma), [validator](../exp2-payout/approval.gamma) and [policy](../exp2-payout/payout.policy) into a fresh directory. It requires a proof of at most five payment requests and a concrete example of the fifth. It rechecks both from the archive. The [full CI profile](../../scripts/core-checks.mjs) separately checks the adapter call and settlement ceilings.

A caller submits A, a valid approval for one order. B and C are correlated passes from the two checks. The test runs all six permutations at a fixed time in SQLite, drains the runner, advances a day and drains again. It checks the submitted identity, outgoing amount, payment key, token, call count and terminal receipt. This is finite evidence under [the original assumptions](../exp17-computation/review.md#3-payout-can-succeed-and-still-lose-an-approval). The fixture's validator and simulated bank are trusted for this experiment.

| Version | Accepted approvals | Paid once | Ceiling and fifth request |
| --- | --- | --- | --- |
| Original | 6 | 6 | Both checked |
| Ignore during checks | 6 | 2 | Both checked |
| Host submits epoch zero | 6 | 0 | Original program unchanged |

All six approvals can be accepted even when every one expires. No promise about the number of bank requests implies that a particular approval reaches payment. The six schedules are explicit application tests and require no handwritten formal model.
