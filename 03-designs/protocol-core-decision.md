# Should Gamma be rebuilt around dependent types?

**23 December 2026.** The [current plan](contracts-and-identity.md#3-carry-identity-through-interfaces) selects a restricted form of value-dependent typing for interfaces. Its first implementation step is an independent check of outgoing commands. The comparison below records the earlier alternatives.

> **Follow-up.** The [safety review](safe-changes.md) revisits this recommendation after [tests of the compiler, storage and Writer proof](../04-bench/safety-attribution.md). Flat states remain the working example. The case for requiring explicit states or a new type system remains open.

**Design recommendation, 13 December 2026.** Keep the flat statechart as an editing surface and the existing runtime as an experimental baseline. **Change the unit of checking from a handler that returns a state to a transition that preserves a caller's outstanding obligations.** Give protocol authors a small language of value indices and linear resources. Let them state stronger theorems in an existing proof assistant. Defer deciding whether Gamma itself needs unrestricted user-defined type families.

This is a change to the [original thesis](gamma-thesis.md). It is a direction to test, with no new implementation, timing or proof results. The [payout sketch](gamma-payout-protocol.md) deliberately presents the more expressive design first. The [caller contract](payout-contract.md) says what each candidate must achieve.

## What changed the recommendation?

The [earlier study](evolution-decisions.md) put opaque capabilities first. That remains a strong engineering baseline. It was too restrictive as a design method. We can start by expressing the strongest useful relation, then ask how much machinery its clients actually need.

Consider three edits to payout.

1. An agent changes a retry from 100 to 101. An opaque `retry(payment)` interface can eliminate that input entirely. Little reason to build a theorem prover here.
2. An agent swaps the receipts for two independently loaded operations, both for 100. A sealed `Receipt` proves membership in a class. `Receipt(o)` names the operation. The index lets a reviewer see an obligation at every join. A library can also generate a fresh brand, hide the join inside a callback or validate the pair at runtime. Across a restart every candidate still needs a checked decoder.
3. An agent replaces both success branches with rejection. Even a perfectly correlated, leak-free negative response could pass a weak protocol. Require a healthy success behavior independently of the handler. If the transition rules also prohibit that rejection, check that the rule set itself admits the positive schedule.

These three edits give separate reasons for encapsulation, indexed checking and temporal specification. Only the second presents a clear opportunity for extra dependent typing in ordinary payout code. Even there, a general dependent language has yet to beat a narrower index discipline.

## Three competing designs

The letters below identify three implementation strategies. The later [language comparison](payout-languages/README.md) uses the names Handlers, Rules and Types for a different choice about the code a reviewer reads.

| | A · Opaque library | B · Indexed protocol core | C · Proof-oriented rebuild |
|---|---|---|---|
| Program | Strong TypeScript library, opaque constructors, typed callbacks, exhaustive decisions | Bet 1 handlers elaborate to total moves checked for linear use and value relationships | Define protocols, implementations and correctness theorems in a dependently typed host or a new core |
| Reusable abstraction | Sealed operation, checked join, versioned decoders | Families like `Receipt(o)` and `Jobs(J)`, restricted equality, explicit evidence at boundaries | Arbitrary total functions computing types, dependent elimination, induction, quantified simulation relations |
| Where an edit fails | API, runtime validation or observer | Also at an unsupported equality, lost resource or illegal transition | Also at a failed proof of a stated theorem, conditional on actually requiring that proof |
| What humans review | Library, validators, observer, release-specific policy | Also the public protocol rules and any newly trusted primitives | Also definitions, theorem statements, proof dependencies, executable correspondence and extraction |
| Characteristic failure | Repeated checks get bypassed outside the library | A growing list of special cases becomes a second programming language | The theorem is weak or proofs must change each time a helper moves |

Give all three the same storage semantics, provider assumptions, admission, public workload and independent observer. All can use TLA+ and external proofs. Keep today's flat checker as a reference for what B adds. Credit an improvement to a shared validator only once.

### Exactly how much dependency in B?

Allow immutable record projections, symbolic operation names, equality evidence, finite variants, bounded arithmetic and removal of a named member from a finite collection. A branch can introduce a checked fact. A protocol signature can quantify over an intent or a job set. Ordinary edits should reuse those signatures. Expose a failure with the outstanding proposition and the facts in scope. An unknown result from automation is an outstanding obligation.

Keep indices out of runtime data only when they can be reconstructed or are unnecessary for dispatch and audit. Reject unrestricted casts and proof holes. A trusted runtime check belongs at an explicit data boundary. If a theorem is needed about every migration, testing the current row cannot discharge it. For general lemmas, a checked certificate must refer to the same definitions as the running protocol, or the gap must be counted as trusted.

This leaves real design risk. If manipulating `Jobs(J)` demands a primitive for every fold, partition and merge, B may cost more than C. A particularly good challenge is proving that a partial receipt for a dynamically selected subset closes exactly those obligations, independent of order and across duplicate deliveries. Two fixed checks are too friendly to B.

### What a radical rebuild would change

In C, start with a specification of permitted executions. Let the implementation choose its own representation and require it to supply a proof relating that representation to the specification. A release itself becomes a dependent package. Here is illustrative notation using `0` for erased proof fields.

```text
Release(Promise, Old) =
  Σ Representation: Type,
  Σ decide: (1 frame: Representation) → Input → Decision(Representation),
  Σ migrate: (1 previous: Old.Frame) → Migration(Representation, Old.Frame),
  Σ relates: Representation → PublicHistory → Proposition,
    (0 safe: Preserves(relates, decide, Promise),
     0 compatible: Upgrades(Old, migrate, relates, Promise),
     0 progress: Under(Promise.environment,
                       LeadsToOutcome(decide, migrate, relates)))
```

The package is useful only if the theorem definitions quantify over the actual interpreter, store interface and input rules. `compatible` must require success on the release's mandatory migration domain. A function returning `Blocked` everywhere is total and useless. In a serious embedding the usage annotations themselves need a linear calculus or an explicit ownership model. A plain dependent function in Lean does not enforce them.

For R4, let the old reply contain a wire ID and the new decoder produce a normalized operation. The library checks the mapping when reading each reply. B can require evidence that the decoded operation matches the pending owner. C can additionally demand a theorem for **all** authenticated old replies that both decoders preserve the same public result, including unknowns and failures. Proving it may expose a lossy encoding that happens to be collision-free on every saved test case. If that theorem can live independently beside B with a checked link to the decoder, the case for replacing the whole language weakens.

## What a full proof would have to establish

The argument below is a **proof plan**, including two hand derivations. No theorem here has been mechanized.

### Safety through the entire faulty prefix

Let `C` be a configuration containing the store, workers, in-flight packets, clocks, provider ledger and versions. Let `R(C, A)` relate it to an abstract client history A with outstanding duties. Use an independent abstract specification. Its alphabet includes admission, acceptance of a cancel, wire calls, posts, public outcomes and case transfers. An internal crash can be invisible. A wire call cannot.

```text
Initial(c)                         ⇒ ∃ a. Start(a) ∧ R(c, a)
R(c, a) ∧ ConcreteStep(c, e, c')   ⇒ ∃ a'. AbstractSteps(a, visible(e), a') ∧ R(c', a')
AbstractReachable(a)               ⇒ PublicSafety(a)
```

`AbstractSteps` permits a finite sequence with exactly the matching observations, including zero for an invisible action. The second line covers ordinary handlers, retries, time, aborts, worker pauses, network delivery, provider pruning, crashes during recovery and upgrades. A proof of well-typed handlers discharges only some of those cases. Work backwards from a bad ledger entry or a stranded caller to check the simulation hasn't hidden it.

**Example deduction for five calls.** Attach to each committed payout reservation a distinct pair `(o, n)`. Initial entry creates ordinal 1. Every retry creates its immediate successor, guarded by `n < 5`. All other steps, including upgrade, preserve the high-water mark. Induction bounds reservations by five per operation. To conclude at most five adapter calls per request requires two more facts. Admission opens at most one operation for that request, and each call consumes a distinct reservation. Silent adapter retries break the latter. The argument allows unused reservations.

**Example deduction for one posting.** Suppose two accepted copies post for one request. Admission, the move relation and faithful encoding give them the same provider and key. Let `t0` be opening time and `t1` the first acceptance. With a common clock all acceptances lie in `[t0, t0 + 6d)` and `t1 ≥ t0`. The second acceptance is therefore inside `[t1, t1 + 7d)`, contradicting atomic deduplication. Remove provider-side expiry and the [day-eight trace](payout-contract.md#three-ways-a-locally-sensible-decision-can-fail) breaks the first premise about acceptance times. A local proof of the five-call bound survives that change.

### Progress needs a second argument

A forward simulation allowing arbitrarily many invisible steps also permits an implementation that stops making visible progress. A one-step type cannot rule that out. The [proposed promises](gamma-payout-protocol.md#what-the-promise-looks-like-in-gamma) can be split into separate TLA-style obligations.

```text
SafetySpec   == Init /\ [][Next]_vars
ProgressSpec == SafetySpec /\ EventuallyStable /\ FairService /\ ProviderProgress
Progress     == \A q \in Requests : Admitted(q) ~> Outcome(q)
Healthy      == \A i \in Inputs : HealthySubmission(i) ~> PaidFor(i)
```

Prove safety for all allowed crashes. Derive `Progress` under the stated progress assumptions. Prove `Healthy` under the **stronger timely schedule** in the contract. The latter needs explicit physical time bounds. Fairness alone permits a worker to wake up one second too late.

A possible argument for `Progress` follows [Anvil's separation](../02-studies/protocols-recovery-and-progress.md) of eventual stability and progress from any reachable state after stability.

- Check and approval waiting end through responses, accepted cancellation or a fixed absolute deadline. Show that invalid input and a growing inbox cannot starve that deadline. Each transaction sees a finite prefix.
- While draining, each required final confirmation eventually arrives under the service assumption. Show that the handler removes that exact job. A timeout can leave the count unchanged. The count decreases on a confirmation and no new jobs are added.
- After approval, use the lexicographic pair `(5 − n, phase)` with `InFlight = 2`, `Searching = 1`, `Waiting = 0`. Each nonterminal payment move reduces the pair. A retry increases the phase component but decreases the first component. At five, waiting is impossible. Claim, crash, stale message and internal steps require a separate argument that they cannot delay a move forever after stabilization.
- Require service for each pending item, including a due timer and a pending handoff. Weak fairness applies to continuously enabled work. If a competing action can repeatedly disable it, prove eventual continuous enablement, change the scheduler or expose the stronger assumption needed. Never assume the desired client outcome as an environmental action.

Treat release rollout as a step too. Preserving facts at the migration instant leaves open a handler that can no longer consume an old reply. Require refinement of future behavior, including a progress argument for the upgraded pending work. A finite rollout can use eventual stability. Perpetual upgrades require a separate non-starvation argument.

### What to ask of the tools

A useful first finite model has two scoped intents with identical amounts, two job identities per intent, two approvals, an explicit queue, reservations through five, a late packet, a provider cache separate from its ledger, and a deployment while a reply is outstanding. Split cases for tractability. Record which combinations were omitted. Check reachable healthy runs before accepting a successful invariant check. Compare each mutation with a valid edit.

For unbounded evidence, formalize the move relation, the ownership invariant and a migration in a proof assistant. If the executable and TLA+ exporter both consume that relation, separately check the correctness of each translation or state what is trusted. A trace match covers only recorded behavior. Proof of the abstract relation alone leaves the SQLite implementation and adapter outside the theorem.

## What would change this decision?

Keep the [existing paired release comparison](../04-bench/payout-evolution.md) intact. This is a proposed follow-up comparison with the same controls. Use the same defect pairs for each candidate.

| Test | Legal change | Fault the evidence must distinguish |
|---|---|---|
| R2, split checking | Reorder independent checks and keep the old projection | Treat absence of a job as a successful result without evidence |
| R3, change the timer | Translate a stored name and retain its due instant | Re-arm it at upgrade time or admit a late approval |
| R4, replace lookup | Decode an old receipt with checked identity | Swap two equal-amount receipts, or turn a read miss into final refusal |
| R5, extend intent | Omit the optional reference for legacy callers | Add an unapproved reference to an existing operation |
| Beyond payout, Pi Writer | Split a batch, then merge disjoint completions | Drop, duplicate or misassign one receipt in overlapping batches |

Count **human reading** directly. Give reviewers the same policy change and ask which customers can be paid twice, which old work is blocked, and what assumption would make the result false. Include a passing proof with a deliberately weakened premise and measure missed errors, time, files consulted and corrections. Record writing and verification costs separately. A shorter application file that moves the burden to an unreadable protocol counts against the design.

- **Choose A** on a tie under the existing benchmark's rules. A shared admission or provider fix is useful even if Gamma adds nothing.
- **Choose B** if the narrower system meets the existing preservation and review gates and repeated resource joins become easier to audit. Require it to accept valid refactors, including the old-reply translation.
- **Choose C** if reusable proofs over arbitrary sets, transformations or cross-release simulations repeatedly replace trusted code or special compiler rules that B needs, and reviewers preserve or improve their accuracy without extra median time. First try the proof-oriented design embedded in an existing host. A bespoke kernel needs an additional argument about deployment, ergonomics or trust.
- **Reconsider all three** if a small independent promise cannot distinguish the bad outcomes. Better proof automation would only certify the wrong thing faster.

The most informative next design exercise is R4 plus a partial batch receipt. The first tests how much one immutable operation buys. The second tests where the index language runs out. A rewrite based only on two fixed checks would decide the difficult question with the easiest example.
