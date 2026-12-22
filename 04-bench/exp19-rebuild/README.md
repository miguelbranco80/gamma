# Executable checks for the verification rebuild

[Results](results.md) · [Goals](../../03-designs/rebuild-goals.md) · [Language guide](../../QUICKSTART.md) · [Independent applications](independent/README.md)

From the repository root use Node 24, Rust with Cargo, npm and Z3 on `PATH`. Install the workspace once with `npm ci`.

```sh
npm run build:compiler
compiler/bin/gamma test 04-bench/exp19-rebuild/payout.test.gamma
compiler/bin/gamma test 04-bench/exp19-rebuild/writer.test.gamma
node --test 04-bench/exp19-rebuild/*.test.mjs
```

The [companion test](spec.test.mjs) uses the independently written [cistern controller](../exp18-prototype/independent/cistern.gamma). Moving the checks into a required companion must preserve the five verdicts, including rejection of a changed shutoff threshold. Changing only the companion must invalidate an existing archive. The test also exercises mixed origins and malformed owner files. For the small payment example it compares the generated TLA+ and configuration byte for byte, checks that the invariant is present, and confirms an attached `enforce` clause vetoes the wrong order ID in SQLite. The same misplaced ID passes when the clause is left unattached. The runtime still prints the line in the combined input for a companion guard.

The [Payout scenarios](payout.test.gamma) exercise the original program, including the millisecond before a retry and an abandoned handoff. The [Writer scenario](writer.test.gamma) uses the shipping v2 caller and two independent receipt records. The [negative controls](scenarios.test.mjs) change the retry time and authority and attempt to inject a stale result. These examples exercise generated decisions and storage. They do not establish that an external bank or ledger implements the assumed behavior.

To check the linked programs and their examples together, install Java and run `npm run tools:tlc` first.

```sh
compiler/bin/gamma ci 04-bench/exp4-payments/writer.gamma \
  --peer 04-bench/exp4-payments/payout-v2.gamma --joint \
  --test 04-bench/exp19-rebuild/writer.test.gamma
```

The [CI tests](spec.test.mjs) invalidate an archived scenario after a single input changes. They also distinguish a failing example from a false invariant and reject a test aimed at a different file, even with the same program text.

For Payout the bank retains each key for seven days. Gamma checks the six-day issue window under an explicit nondecreasing clock. The cancellation and approval requirements depend on declared service and timing assumptions. With Lean 4.22 on `PATH`, run the full owner check and independently demand the settlement result even without the two promised cancellation replies.

```sh
compiler/bin/gamma ci 04-bench/exp2-payout/payout.gamma \
  --test 04-bench/exp19-rebuild/payout.test.gamma \
  --policy 04-bench/exp2-payout/payout.policy --lean --monotone-time \
  --fixed-window Bank.bank_payout=6d --require model/Live_settling_eventually_finishes
```

The [temporal controls](../automatic/core-temporal.test.mjs) keep the unconstrained timeout cycles. The nondecreasing clock cannot force a remote cancellation service to return `Drained`.

## Source inventory

From a checkout with history, including the [frozen baseline](https://github.com/miguelbranco80/gamma/tree/374f09b4), run

```sh
node 04-bench/exp19-rebuild/inventory.mjs
node 04-bench/exp19-rebuild/inventory.mjs --paths
node 04-bench/exp18-prototype/names.mjs
```

The [ledger](inventory.mjs) counts tracked text lines, including comments and blanks, separately for Rust, both verification directories, command drivers, templates, the runtime, bench programs and scripts. The second form lists each module, its disposition and its callers. A test importing a module cannot make it count as reachable. This static check follows literal imports and worker URLs from named entry points. It cannot detect every unused function inside a live file.

The [renaming control](../exp18-prototype/names.mjs) changes identifiers in binary search, the warehouse, Payout and Writer and checks one faulty version of each. A fifth edit breaks the runtime's fixed assignment schema. The [transfer trial](../exp18-prototype/transfer.mjs) checks the original histories with separate expectations. Literal scans for selected identifiers and retired routes only guard against specific regressions.

## Adopting a proposal

Run `node --test 04-bench/exp19-rebuild/adoption.test.mjs`. The [two examples](adoption.test.mjs) use fixed author choices, written after inspecting the [Advisor](../../advisor/README.md) prompt. No hosted provider was called or scored. The tests first require the claim while leaving the companion unattached. Both programs must refuse that check. The test author then links the approved statement and runs the verifier and the example independently.

| Decision | Source fault | Core answer on the edit | Independent SQLite observation |
| --- | --- | --- | --- |
| A first definitive refusal closes the order as rejected | Treat the first attempt as a retry | Refuted | The view was not `Rejected` |
| A receipt timeout triggers another read | Resubmit the batch | Possible, proof blocked | A second `Storage.write` reached the outbox |

An issued command and a physical write are separate observations. These examples do not establish how many writes reached storage.

## Release checks

From the root with the [CI tools](../../scripts/README.md#tools) including TLC and Lean, run

```sh
node 04-bench/exp19-rebuild/owners.mjs
```

The [driver](owners.mjs) takes the 38 pinned names and options directly from the [original release list](../../scripts/core-checks.mjs). It runs `gamma ci` with the owner declarations, the pinned requirements and the SQLite examples together. It then reruns each command with `--recheck`. The fresh output directory is printed first. Evidence includes the verification report, generated Lean, solver inputs, examples and a manifest. Only the verification inputs chosen by the caller can select a requirement.

| Program | Pinned requirements | Total after combining | SQLite orders |
| --- | ---: | ---: | ---: |
| Payout with owner policy and monotone time | 11 | 38 | 7 |
| Writer with both callers and a joint schedule | 21 | 27 | 1 |
| Upgrade of Payout caller with the same Writer | 6 | 15 | 1 |

The totals include the pinned requirements, which overlap with declared ones. The caller upgrade runs the same two-caller scenario as Writer. The saved-job continuation and partially processed batch checks use finite restart samples. For just that upgrade, run

```sh
compiler/bin/gamma ci 04-bench/exp4-payments/payout-v2.gamma \
  --peer 04-bench/exp4-payments/writer.gamma \
  --upgrade-from 04-bench/exp4-payments/payout.gamma \
  --test 04-bench/exp19-rebuild/writer.test.gamma
```
