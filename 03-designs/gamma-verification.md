# What a green Gamma build would mean

**Proposed verification and release design.** The [standalone Gamma roadmap](standalone-gamma.md#what-ci-must-tell-the-developer) sets the developer experience for the first checks. This describes the checks I would require for the [new language sketch](gamma-from-scratch.md). [The installed CI workflow](../.github/workflows/verify.yml) runs the current [verification command](../scripts/verify.mjs). The broader proof, independent release and production controls below remain proposals. The [Lean payment check](../04-bench/exp4-payments/README.md#prove-the-payment-calculation) now checks one exported pure function, four task argument expressions, the required theorem types and transitive axioms. One small [Dafny, SQLite and TLC experiment](../04-bench/proof-to-outbox.md) was run locally. It demonstrates why the controls are separate.

A reviewer should be able to ask *can this change pay the wrong person?* and trace the answer from the human rule to the proof, observed calls, release artifact and remaining assumptions. A green result with no account of that chain is insufficient.

The [verification core proposal](verification-core/README.md) details how to generate the obligations, check the translations and [present evidence in CI](verification-core/evidence.md) for these goals.

## Start with an independent promise

The application author writes executable Gamma. A domain owner decides which changes require independent approval. For payout, I would keep the [public contract](payout-contract.md) and a compact machine-readable companion outside the application module. Here is illustrative policy notation. It expresses what an observer must be able to see.

```text
On each outbound payment
    match the order to its original caller, payee, amount and currency
    require budget and compliance successes for that exact order
    require a valid approval covering those same facts
    require the operation's original key and a fresh dispatch time
    count this call against the limit of five

For each accepted request
    allow at most one posting
    require any reported receipt to match that posting
    require a successful payment on the healthy schedule
    after accepted cancellation, require no posting and eventual cleanup
```

The observer records what an independently implemented recipient receives. An event named `approved` from the code being checked is insufficient. The policy owns the number five. An implementation can read it from a versioned policy interface, while the evaluator compares against the approved policy revision. An agent changing both the implementation and its local copy of the limit cannot silently authorize fifty.

The application's ordinary tests may evolve with it. A protected evaluation job also runs the previous approved obligations against the candidate. Legitimate policy changes require an explicit change of the approved rule, a reason, an owner and a compatibility decision for existing work.

## Divide the verification work

| Where | Required question | Evidence and failure mode |
|---|---|---|
| Compiler, on every edit | Can this module call the bank? Can a return path lose a live job? Can independently loaded values be treated as matching without checking? | Reject unauthorized operations, missing outcomes, illegal copies and unaccounted transfers. Dynamic inputs need checked decoders. |
| Proof of a critical calculation | For **every** admitted input, does the calculation preserve the declared relationship? | Prove local contracts for things like allocation, caller attribution and reservation. A timeout or missing proof leaves the claim open. |
| TLA+ with TLC | Which orderings of crash, retry, approval, cancellation, upgrade and delayed replies violate the policy? | Explore stated finite domains. Publish bounds, model assumptions, fairness, states reached and witnesses. A counterexample blocks the claim until explained and repaired. |
| Executable integration | Do committed records, messages, client results and recovered instances agree with the promised behavior? | Independently inspect the actual database and the bytes received by a test service. Reopen old snapshots, inject failures and replay model counterexamples. A difference is a failure even if every proof passed. |
| Security and deployment | Can an unauthorized principal or untrusted module reach the operation by another route? What is actually being deployed? | Exercise negative authorization cases, review the effective privileges, test isolation and verify the identity and provenance of the artifact. No credit for a proof of a different binary. |

### Where I would use Lean

First use automatic proofs for local arithmetic and data relationships. The [Writer study](../04-bench/writer-module.md) shows how far a tool such as Dafny can go and the cost of repairing a proof when the implementation changes. Gamma would need a validated translation or a small independently defined semantics before a theorem about another language transfers to Gamma.

At the verification boundary the checker must prove both that the caller establishes each precondition and that the callee delivers its postcondition. For untrusted inputs, decoding and checking occur at runtime before the proof can rely on those facts. The build should reject an unproved requirement instead of silently inserting an assertion whose failure abandons work.

I would spend Lean effort on reusable claims that protect many programs. A first target is **preservation of ownership**. For every accepted step, the set of incoming live job identities plus fresh starts must equal the disjoint union of jobs still owned, jobs transferred to identified new owners and jobs discharged by matching final evidence. Check identities and multiplicity. A proof about counts alone would allow swapping two callers. The theorem must also exclude starting an operation without recording its job.

A second target is **preservation of observable behavior**. Define the small step interpreter precisely. Show that each successful commit corresponds to an allowed step, and that recovery either restores the preceding commit or the next complete one under the storage assumptions. Relate the executable representation to the semantics with an explicit mapping for persisted values and effects. This safety direction permits an implementation which does nothing, so prove or test progress separately. A theorem about an abstract store would still leave the SQLite implementation to validate.

For each required theorem, compare its actual type with an independently owned statement. Rebuild from pinned sources and check the transitive axiom set against an explicit allowlist. Reject placeholders, hidden assumptions and unapproved trusted computation. The Lean reference describes [axiom inspection](https://lean-lang.org/doc/reference/latest/Axioms/) and [independent proof validation](https://lean-lang.org/doc/reference/latest/ValidatingProofs/). An approved proof can be reused against identical checked dependencies. Ordinary application authors should rarely need to open Lean.

### Where I would use TLA+

Use [TLC](https://lamport.azurewebsites.net/tla/tools.html) for interleavings. Have the compiler elaborate syntax, aliases, helper calls, matches and ownership transfers once into typed steps. A step takes committed data and a recorded input and proposes new durable data and an ordered collection of effects. Both the first executable interpreter and the model exporter consume those steps. A separately written monitor interprets observed calls and results against the policy.

The model may replace amounts with a small set of representative values. It must preserve equality and inequality wherever a rule compares two values. Include at least two requests with the same amount, two amounts for one request, repeated identical commands, both sides of every timer boundary and an old suspended version. Track the caller, owner, attempt identity and operation key. Preserve order and multiplicity when observable. Do not let a set collapse two identical payment attempts.

Each required claim declares the fields and events it needs. The exporter reports how they are represented. Unknown predicates, a missing branch, an effect outside the representation or a changed adapter with no observation must produce **unverified** for affected claims. A sound overapproximation may support a safety result if its coverage argument is checked. Progress and fairness need their own argument. Sampling a few values is bounded evidence.

Use refactors as controls. [Extracting a helper](../journal/2026-12-13-extracting-a-helper.md) must preserve the drain destination. [Adding a caller reference](../journal/2026-12-13-the-feature-moved.md) must extend the observable data or explicitly fail coverage. Sharing an intermediate representation reduces drift, but a shared lowering mistake can fool both outputs. Independent traces are still necessary.

The [payout translation experiment](../04-bench/payout-translation.md#the-retry-that-broke-translation) adds three requirements. Compare the source with the lowered program on a refusal after a previous timeout. Check that a live sibling still has its own pending request when one check passes. Change a deadline or attempt limit and require the relevant model or policy check to distinguish the two programs. The first failure happened before the backends, the second needed another invariant and the third needed information the model had erased.

The [bounded core experiment](../04-bench/decision-core.md) adds an input check on the actual `Next` relation. The [complete models](../04-bench/decision-models.md) show how to require a valid acknowledgment or receipt to be possible. The experiment also found that specializing Writer to one ordering erased a bad read after failure. Check the pure function across input shapes separately from exploring schedules on selected shapes.

## Proposed pull request and release gates

**On every pull request** run the compiler, the full required proof set or validated cached results, small finite models, positive and negative schedules, a legacy consumer, database round trips and replay of every prior counterexample. Require a successful example for every supported policy version. Reject missing results, resource exhaustion, stale evidence and unsupported checks. Labels such as *bounded* remain visible even when the required bounded suite passes.

**Before promoting an artifact** run the larger state spaces and fault schedules against that exact build, including process termination around durable commits, late acknowledgments, stale worker generations and every supported source version upgraded to the candidate. Check serialization in both directions. Run the regression mutations on isolated copies, including changes to the evaluator itself. A surviving required mutation is a failure of the evaluation. Nightly jobs can discover additional problems, but a nightly result for a different revision cannot authorize a release.

**Record evidence** against the commit and artifact digests, policy and compiler versions, proof statements and allowed assumptions, model domains, fairness choices, observed traces, migration matrix and remaining trusted components. A failure should include a small human-readable history and a replay input. Here is what a report for the [observed key substitution](../04-bench/proof-to-outbox.md) should communicate.

```text
BLOCKED  One accepted request produced two postings

  1   Bank recorded 100 for request 7 under key 41
  2   Acknowledgment lost
  3   Reservation returned key 41 again
  4   Stored retry carried key 42
  5   Bank recorded another 100

  Reservation proof       passed under its declared inputs
  Stored command          disagrees with reservation
  TLC                     OnePosting violated
  Provider assumption     one posting per key still holds
```

## What security still depends on

This design targets erroneous changes, malformed or unauthorized input, replayed requests, stale workers and failures in untrusted integration code. Separate protection is needed against compromise of a trusted issuer, provider, build environment or administrator.

- **Authority.** Only the issuing service has the credential or network permission to move money. Isolate untrusted code from that service. Bind the authenticated caller and authorization to the exact transaction. Verify scope and freshness at the final controlled boundary. Define what revocation does to an already open operation. If fresh authorization fails, stop issuing and reconcile earlier effects. See [OWASP transaction authorization](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html).
- **Confidentiality.** Restrict secret access and logging. Use synthetic data in counterexamples and exercise cross-tenant and log-redaction tests. An invariant about payment counts proves nothing about disclosure. An explicit confidentiality proof would need its own threat model and observations.
- **Provider guarantees.** A local commit cannot guarantee remote uniqueness on its own. Require atomic deduplication of the same operation throughout the possible acceptance window, matching receipt evidence and enforcement of the remote deadline. If the provider cannot supply those guarantees, narrow the promise and route uncertainty to review.
- **CI integrity.** Keep evaluation logic and release authority separate from candidate code. Run candidate builds without production secrets or write privileges, pin tools and dependencies, and keep proof or policy changes subject to independent approval. Require the trusted job on the exact candidate. GitHub documents [workflow isolation and pinning](https://docs.github.com/en/actions/reference/security/secure-use) and [protected branches with an expected status source](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches). Enforcing these gates on main would change the current direct-push research workflow. That is a deployment decision.

A successful build would mean the listed obligations were discharged at the stated strength, with the listed assumptions. It would never certify that the entire service is secure against every threat.
