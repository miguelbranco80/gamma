# Which requests do the checks permit?

Run from the repository root with Node 24, Rust and Lean 4.22.0. Use `npm run tools:lean` for the [local installation](../../README.md), a matching `lean` on PATH or an absolute `LEAN` path.

```sh
npm ci
npm run build:compiler
node 04-bench/request-proofs/verify.mjs
```

The last line gives a fresh evidence directory. Pass `--out NEW_DIR` to keep it in a particular place. Each subdirectory contains the program, its import, the generated Lean file and the axiom audit.

[The command](../../compiler/README.md#checking-request-rules) reads every request-side `enforce` predicate for the selected operation. [The harness](verify.mjs) combines those definitions with [independent statements](claims.mjs). Eleven projections cover every request target in [parallel payout](../exp2-payout/payout.gamma), [the publisher](../exp5-publish/publish.gamma) and [its worker](../exp5-publish/indexer.gamma). Both predicates on `Repository.apply` must hold. A proof uses a separate Lean type check for the required theorem and a `#print axioms` audit. The only allowed axiom for these statements is `propext`.

The [CI evidence check](../../scripts/request-evidence.mjs) pins the statement file and history definition. It requires the original sources and the proof files for every command and negative control. The `requests/` directory in the CI artifact contains 15 theorem audits for the original projections and six audits for the paired controls.

## Compare the executable and the proof

[Concrete cases](cases.mjs) cover all eleven targets. The driver compiles each program, calls its generated `protocol.exchange` and records the result. A normal return means accepted. Only `ContractError` counts as a rejected predicate. Each result becomes a proposition about the same values in `Cases.lean`. Lean checks it with `decide`. The input records, outcomes and diagnostics are in `cases.json`.

On 14 December the two paths agreed in 169 comparisons on the original programs and 114 on altered programs. These are comparisons, including reuse of inputs across variants. They cover shapes that already passed validation. The runner also pairs the original Lean definition with the altered stale-base executable. Each version accepts four of 48 requests. [Six decisions differ](../../journal/2026-12-14-six-disagreements.md). CI requires exactly those refutations at the corresponding lines of `Crossed.lean`. See `crossed.txt`.

## A history of any finite length

[History](History.lean.in) records successful committed edits on a single channel. The head is the current revision. The list contains the bases consumed by accepted edits. The program checks that the edit matches the queued change and that the worker's decision agrees with its observation. Two conditions come from the recipient.

1. At commit time the observation must still equal the current revision.
2. The new revision must differ from the current revision and every previous base in this history.

[Induction](Publisher.lean.in) proves that the head and all used bases remain distinct. No two accepted edits in this history can consume the same base. Removing condition 1 admits two commits against the same initial base. Removing condition 2 admits a return to the initial revision and a third commit using it. Lean checks both concrete histories. The [two-process test](../exp5-publish/owners.test.ts) exercises the first mistake in a real Git directory. [Restoring old bytes](../exp5-publish/file.test.ts) tests why a content identifier alone cannot serve as a revision.

## Limits

This is a theorem about a defined history under explicit hypotheses. We assume one ordered, preserved history per channel. Git, the compiler translation, the runtime calls to predicates, the authority of the inputs, queue ownership and receipt verification remain outside the proof. Numeric refinements widen to integers, and string claims apply to Lean strings.

For each of three altered rules, Lean first proves rejection of a concrete request by the original rules and then proves admission by the changed rules. The requests select a sibling job, another channel and a stale base. The positive bank theorem has a limit too. The same token fits two different amounts if each amount matches its own local context. The [model and its limits](../generalization.md) explain the role of the independent order.
