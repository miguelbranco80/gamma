# One Writer serving two payouts

**Bounded experiment · 14 December 2026.** The [proposed application](../../03-designs/composition-and-embedding.md) is hand-lowered to [13 Rust rules](core.rs). This lab is isolated from the current Gamma compiler and runner. It tests a design choice. It cannot verify the lowering of the proposed source.

## Run

From the repository root, with Rust 2021 edition support, Python 3.9+, JDK 21, the repository's local `tools/tla2tools.jar`, Z3 and Lean 4.22.0 on PATH. Use absolute `TLC_JAR` or `LEAN` overrides if needed. The command builds and runs the experiment in a fresh temporary directory and prints its location.

```sh
sh 04-bench/exp3-embedding/run.sh
```

Inspect `reference/Embedded.tla`, `reference/Embedded.cfg`, `reference/graph.dot` and the individual `tlc.log` files there. The three deliberately broken models must fail for the named reason. `graph` contains the independent Rust traversal in the form `oldA oldB head event caller newA newB nextHead effect`.

## The shared state matters

Each caller starts empty. Submit, authorize or cancel, then acknowledge a posting or lose the reply and recover through lookup. A confirmed posting suspends the task in Writer's queue. Either queued caller can initiate a flush while the Writer is idle. It takes both if available. The selected head determines receipt order. A single flush may also be outstanding while the other caller arrives. Only the head can become uncertain or finish. A watch retains the operation. Confirming the head transfers control to the remaining entry, if any.

For example, a batch ordered B then A takes this path. The last column is the command committed with each step.

```text
Queued  Queued  0  Flush     2  Writing  Writing  2  WriteBoth
Writing Writing 2  Confirm   2  Writing  Paid     1  Answer
Writing Paid    1  Uncertain 1  Watching Paid     1  Watch
Watching Paid   1  Confirm   1  Paid     Paid     0  Answer
```

[The exporter](model.py) reads the declarations. It emits guarded actions with simultaneous updates to the two tasks, Writer head and last input, caller and effect. It never reads the Rust graph to generate the model. [The policy](policy.tla.in) specifies the required choices against the actual `Next` relation, exclusive head ownership, exact peer updates and effects, and eventual closure of both calls. The Rust interpreter independently applies the declared rules and explores from the empty pair. The comparison extends its states with the last event and effect and compares actual TLC DOT nodes and edges, dropping only duplicate edges with identical endpoints.

| Check | Local result |
|---|---|
| Rust execution versus TLC | 155 states and 326 edges in both, zero symmetric differences |
| Remove Ack, leaving Lost enabled | TLC violated Admits |
| Drop the next owner after a partial confirmation | TLC violated Safe |
| Replace lookup with another payment on a lost reply | TLC violated Correct |

Weak fairness of `Next` suffices here because every enabled step advances a finite acyclic computation. It effectively assumes both submissions occur and a matching lookup or storage confirmation eventually arrives. There is no perpetual transport failure or stream of new customers. The finite state includes ownership slots and command kinds. It omits amounts, request IDs, real provider state, serialization, client responses, crash boundaries and version changes. Agreement can survive a shared mistake in the rule declarations.

## What the proofs cover

[Z3](fee.smt2) found no counterexample to positive net, conservation and exact rounding down for positive integer gross amounts through 2^53 − 1. Paying an extra cent admitted a witness. This checks a mathematical definition. The host still has to decode and calculate exactly.

[Lean](Writer.lean) checked three statements about any ordered list of caller entries. Successful receipt processing consumes exactly its original head and preserves the suffix. An unmatched receipt retains the entire list. Lowering a list to a cursor with a separate head and stepping it preserves the emitted entry and residual cursor. The proof audit reported only `propext` for each theorem. The script checks that output.

These statements require a reliable association between receipt and operation. If two callers shared both the same operation and posting IDs, the theorem would still hold while the wrong caller could get credit. No proof connects this small Lean definition to the Rust implementation, storage adapter or generated TLA+. These are local checks, with no CI gate installed.
