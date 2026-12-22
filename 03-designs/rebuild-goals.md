# Gamma rebuild acceptance

Frozen before implementation on 22 December 2026 at [374f09b4](https://github.com/miguelbranco80/gamma/tree/374f09b4). This is a new prototype decision. The [previous result](../04-bench/exp18-prototype/results.md) stands.

1. **One verification architecture.** Use one authoritative decision representation and common proof rules. No legacy proof fallback. Keep independent backend checks and runtime observations.
2. **Cleanup.** Reduce 686 verification modules under `compiler/bin/core` and `compiler/bin/model` to approximately 280 or fewer. Report lines and modules elsewhere as well. Moving the old code or concatenating files earns nothing.
3. **First-class specifications.** Support inline and external `.spec.gamma` declarations with identical semantics. Bind the effective claims to the evidence.
4. **First-class tests.** Run `.test.gamma` scenarios covering time, failures, retries and event ordering against executable programs.
5. **Independent Advisor.** An optional LLM tool proposes properties. No compiler or verifier dependency on the Advisor, a model or a network.
6. **General verification.** No workflow-specific property discovery in the verifier. Language rules, explicit claims, generic induction, schedule checks and replay remain.
7. **Payout and Writer.** Use both as working applications with executable tests and checked specifications, including their caller and upgrade boundaries.
8. **Preserve guarantees.** Keep the [38 named requirements](https://github.com/miguelbranco80/gamma/blob/374f09b4/scripts/core-checks.mjs) with their assumptions and rechecks. On the [frozen transfer inputs](../04-bench/exp16-transfer/results.md), detect 15/15 seeded faults by replay with independent expectations and make zero false accusations on six safe edits. Report open cases separately.
9. **Generality in use.** Three new applications by independent authors using only public documentation, with zero compiler changes. Identify agent authors explicitly.
10. **One-command CI.** Report proof status, assumptions, concrete counterexamples where available, and any bounds or missing coverage. An open requirement cannot pass.

Stop with a coherent working prototype and publish results against these goals, including losses and any remaining gaps. Exclude production infrastructure and exploratory studies.
