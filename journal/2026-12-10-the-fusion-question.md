# 2026-12-10 — The fusion question (and four real collisions)

Reading across the twelve systems in [02-studies/systems-and-languages.md](../02-studies/systems-and-languages.md), the core design question of `gamma` sharpens:

**Do these ideas fuse into a small new verification-oriented language, evolve on top of an existing substrate (Rust + Verus/Aeneas, or OxCaml), or live as an extension layer over a mainstream host?**

A literal kitchen-sink fusion of Erlang + Rust + OCaml + Koka + Lean + Unison almost certainly collapses under its own weight, because their core design bets actively pull against each other. Finding the right architecture means testing **four concrete collisions** hands-on rather than debating them in the abstract:

1. **Ownership & linearity vs. ergonomics.** Rust’s *affine* ownership solved aliasing — making mutable code isomorphic to pure math and frame conditions free — while still letting futures and handles be silently dropped at `.await`. Strict *linearity* (Austral, Idris 2, Nulang’s `lineariso`) forbids dropping obligations, at the cost of friction on every error and cancel path. *Can ordinary values stay ergonomic while protocol handles (`ChildTask`, `UnsettledEffect`, `Future`) are strictly linear?*
2. **Static invariants vs. operational isolation & live upgrades.** Erlang’s supervision trees and `code_change/3` make failure isolation and hot upgrades feel natural partly because Erlang skips static global proofs. Static provers (Verus, Lean) excel inside one code version and struggle at the `v1 → v2` boundary. *Can explicit versioned state frames plus static migration checks bridge both?*
3. **Pure proved core vs. effectful async/I/O shell.** Marc Brooker’s Part II post-mortem and our own `sloppy-pi-proofs` Experiment 02 showed that proving the pure core still leaves timeouts, cancellation, error translation, and `wake()` liveness exposed in the shell. *Can static algebraic effects with mandatory timeout/failure branches (Koka / ETAS style) plus automatic deterministic simulation shrink that shell almost to zero?*
4. **Local transparency vs. distributed reality.** Once execution spans multiple nodes — partitions, split-brain, stale leaders, crash-after-send-before-commit — hiding distribution behind "looks like a local call" becomes dangerous. *How do you keep clean local reasoning while forcing distributed boundaries (fencing tokens, idempotency keys, uncertain timeouts, consensus/leases) to stay explicit in the types and protocols?*

## Working approach

Start with two maximally opposite hands-on studies (**Erlang/OTP** and **Rust + Verus**, reading **OxCaml**, **ETAS**, and **Nulang** closely alongside a daily **Lean 4** foundations track) and push them through the shared benchmark in [03-bench/](../03-bench/README.md) — including both single-node crash recovery and multi-node distributed failure scenarios (partitions, duplicate delivery, stale owners). Let the real friction decide whether the answer is a substrate, an extension layer, or a small 3-primitive core language.
