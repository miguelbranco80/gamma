# Which parts of evolution belong in Gamma?

**Design judgment, 12 December 2026.** The [literature study](../02-studies/evolution-and-identity.md) and [paired payout probe](../04-bench/exp2-payout/README.md#request-identity-across-instances) narrow the bet. The mechanisms have substantial precedent. The open question is whether a small amount of independently maintained information lets a compiler catch changes that a strong library and the same operational tests miss.

> **Follow-up, 13 December 2026.** The [protocol core decision](protocol-core-decision.md) keeps the opaque library as a baseline and explores the full dependent design before deciding what to implement.

## How much should the references change the design?

| Influence | Precedent | Decision for Gamma | What could change the decision |
|---|---|---|---|
| High | Hayden et al. and P monitors | State client promises over an event stream owned outside the reducer. Evaluate a client session spanning an upgrade. | If an internal refactor forces edits to the promises, inspect the public interface and observation layer before adding contract syntax. |
| High | Workflow inheritance, ADEPT and Camunda | Assess each class of suspended work. Provide a way to retain, translate or finish it on the old implementation. | If a smaller compatibility check accepts the valid upgrades and rules out the same failures, prefer it to reconstructing history. |
| High | RIFL, Amazon and Stripe | Separate resource identity, logical operation, attempt and provider evidence. Persist enough information to resolve ambiguous results. | A provider with a stronger atomic completion contract may assume some of this work. Document what the adapter can actually rely on. |
| High | IronSpec and VerifyThisBench | Test the observer and its assumptions independently of application changes. Count edits to all trusted parts. | If specification upkeep approaches implementation effort, narrow the promises or keep the checks in a library. |
| Conditional | Vault and Flux | Try an opaque authorization carrying immutable payload data and a checked receipt before adding indexed types. | Repeated wrong-resource edits that pass the stronger library but admit small static equality checks would justify a targeted type-system experiment. |
| Conditional | Temporal pinning and contextual effects | Compare upgrading in place with letting old work finish under the original rules. | Pinning cannot meet a brief that requires repairing already-running work. Measure how long old workers and dependencies must remain available. |
| Limited | RSM failure transparency and TLA+ trace validation | Reuse the runtime argument within its assumptions and report the observations checked. | A proof about local commits cannot justify a claim about an unobserved provider ledger. A stronger claim needs evidence at that boundary. |

## 1. Define the observation boundary first

The [generated client](../04-bench/exp2-payout/src/generated/payout-flow.ts) exposes a typed machine snapshot through `get`, and dispatch results carry state. A client matching `Checking` can break during the proposed R2 split. Calling a field internal in a document does not make it private.

I compiled a consumer against the generated TypeScript from `b78d6c7` in a disposable directory. Its only decision was `client.get(id)?.state.tag === "Checking"`. The original compiled. I then renamed all occurrences of `Checking` to `Validating` in a copy of the machine and rebuilt it. Gamma accepted the source. The same consumer failed strict TypeScript checking with `TS2367`. This isolates source compatibility, without claiming to test a live upgrade.

For the experiment, keep an old typed client as a compatibility witness. Give both implementations the same application-facing projection for status and receipts. Record which fields callers may depend on. Run the old client against the new build and charge any translation work. If raw snapshots remain supported, changing their tags is a public interface change. Preserve compatibility or classify it as such.

An observer should be able to answer a question using evidence collected independently of the code under review. For example, an application log saying “paid” cannot establish settlement. Correlate the caller's request, authorization, actual provider call, provider ledger entry and reported receipt. A trace missing one of these may be inconclusive. Count inconclusive cases explicitly.

## 2. Separate four identities before choosing a type feature

| Identity | Remains stable across | Required evidence |
|---|---|---|
| Request in a caller's namespace | Duplicate submissions and process restarts | Atomic admission binds the request to immutable intent and a durable outcome or reconciliation record |
| External job | Repeated cancellation attempts | An authoritative reply identifies the job being settled or arrives through a trusted operation-specific correlation |
| Provider operation | Retries, failover and migration | Preserve provider namespace, key, authorized arguments and original cutoff. A provider receipt must correspond to that operation |
| Dispatch attempt | One claim | The existing instance, attempt ID and claim generation fence late replies. A fresh claim may change that generation |

The [approval fixture](../04-bench/exp2-payout/approval.gamma) issues a token containing request, approver and epoch. The [bank call](../04-bench/exp2-payout/payout.gamma) accepts amount separately. Sealing protects the constructor. It does not establish a relation between amount and authorization. Either make the approval cover immutable intent directly or make the request resolve to exactly one immutable record. The experiment's signature string is a fixture.

The probe supplies the same logical request to two instances. A stricter provider catches the amount change while it retains the key. After expiry, both simulated providers settle a fresh submission again. A compiler checking one invocation cannot see another database row. Put atomic uniqueness in the shared admission layer and count it as a library improvement for both sides. Then test whether Gamma can prevent assembling the wrong outbound command from two individually valid handles.

## 3. Treat migration as a question about evidence

Consider an upgrade adding a mandatory payment reference. Two old requests have identical saved inputs and accepted approvals, but the new rule needs a fact that was never collected. No deterministic function of those saved inputs can recover which answer is correct. A legal default, an authoritative lookup, reauthorization or an explicit unresolved result requires a business decision. More exhaustive pattern matching cannot supply it.

For each release, extract the old protocol description from the released artifact. An editable copy of the old schema in the new source can accidentally erase a prior requirement. Compare it with the new decoder and handlers, then exercise actual rows and external replies.

| Suspended work | Compatible example | Counterexample |
|---|---|---|
| Active timer | Translate its name and retain the original due instant | Recreate it at upgrade time with the same duration |
| Queued approvals | Translate both payloads in order and preserve deduplication | Keep just the most recent approval per tag |
| Dispatched payment | Keep the original key and cutoff, then query the provider | Treat a missing reply as proof the bank never acted |
| Old reply in transit | Decode the old representation and check its job and claim | Accept a valid reply for a sibling job of the same type |

Keep distinct verdicts for structural compatibility, an explicit migration policy and observed client behavior. A rename can preserve all three. A change with an identical schema can break the third. This makes flat Bet 1 useful for inspecting suspension points, with no general correctness advantage established over a lowered direct-style frontend.

## 4. What evidence would earn more language?

Run the [paired comparison](../04-bench/payout-evolution.md) with the same observer, host safeguards and provider policies on both sides. Separate defects prevented by the shared library from extra rejections by Gamma. Include a valid edit beside each fault. Track edits to observation code, old-version decoders, model assumptions and test data as part of the cost.

The first useful result would be a small, reproducible pair of changes where one preserves a public promise and the other violates it, the ordinary library accepts both, and Gamma distinguishes them before execution. A historical precedent for each component makes the measured difference more important. A tie favors the library.
