# 2026-12-10 — Starting point

This lab picks up where [`sloppy-pi-proofs`](https://github.com/miguelbranco80/sloppy-pi-proofs) left off.

In that afternoon study on Pi Durable (an existing, well-specified TypeScript durable runtime), four practical observations stood out:

1. **All eight discrepancies lived at seams, not inside isolated algorithms** — deferred edits meeting storage rejection, torn-line truncation meeting monotonic file-size checks, deferred crash-reopen state meeting `wake()` host liveness.
2. **Proving a pure core wasn't enough on its own.** A Dafny-verified sans-IO `Writer` core proved safety and termination for unbounded batch sizes in seconds, yet four realistic bugs planted in the thin async JS shell sailed straight past a 100% green Dafny proof.
3. **Brownfield TypeScript hit translation ceilings fast** (LemmaScript), whereas deterministic fault/crash simulation against clean effect seams found every real discrepancy.
4. **Out-of-band verification rots.** Anything not mechanically enforced by a compiler, type checker, prover, or CI run becomes "one more markdown doc" an agent forgets to update.

## Why start `gamma`

The deeper question isn't just "how do we verify one workflow or one algorithm?" It is: **when AI agents make writing code cheap, what makes a software artifact genuinely maintainable over time?**

Before designing any new DSL, extension layer, or language core, we want real first-principles fluency across the systems and languages that already embody very different answers to software longevity — starting with **Erlang/OTP**, **Rust (+ Verus)**, **OCaml/OxCaml**, and **Lean 4**, grounded in one demanding shared benchmark ([03-bench/](../03-bench/README.md)) rather than abstract opinions.

## Immediate next steps

- Use [02-studies/systems-and-languages.md](../02-studies/systems-and-languages.md) as our living map of the beasts worth studying.
- Start a daily hand-worked math/PL/Lean track in [01-foundations/](../01-foundations/README.md).
- Pick the first two maximally contrasting systems (**Erlang/OTP** and **Rust + Verus**) to study deeply and test against one concrete property that mainstream stacks don't enforce automatically.
