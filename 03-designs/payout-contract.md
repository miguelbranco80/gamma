# What does PayoutFlow owe the caller?

**Proposed contract, 13 December 2026.** Read this before choosing a programming language. These are design requirements and hand-derived counterexamples. No model was run and no proof was checked. The [current machine](../04-bench/exp2-payout/payout.gamma) implements a subset. The [five-release comparison](../04-bench/payout-evolution.md) keeps its original scoring rules.

## What a reviewer signs off on

One caller-scoped request `q` names one immutable intent `i` throughout the supported lifetime, including all releases and recovery. In this example the intent contains `q` and a positive amount in a fixed unit. The caller reference, when supported, is also covered. The approval binds that intent, the approver and the authorization epoch. The first eligible approval in arrival order wins. One provider operation `o` fixes that approval, provider namespace, key and absolute cutoff.

The following is illustrative temporal notation. `always` covers every prefix, including failures. `P ~> Q` means whenever P holds, Q holds then or eventually. Each line applies separately to each request. Names below describe facts reconstructed by an independent observer.

```text
always  accepted(q, i) and accepted(q, j)     implies i = j
always  opened(q, o) and opened(q, p)         implies o = p
always  send(o) implies opened(q, o) and bothPassed(i) and authorized(i, o)
always  send(o) implies exactArguments(o) and sendTime < o.cutoff
always  payoutCalls(q) <= 5
always  ledgerEntries(q).count <= 1
always  each posting for q agrees with its opened and authorized operation
always  reportedPaid(q, r) implies matchingPosting(q, r)
always  reportedNegative(q) implies noLiveJobs(q) and noPosting(q)
always  handedOff(q) implies durableCase(q) and noFurtherAutomaticPayment(q)

acceptedRequest(q)  ~>  paid(q) or rejected(q) or cancelled(q) or handedOff(q)
acceptedCancel(q)   ~>  cancelled(q)
healthyRun(q)       implies eventually paid(q) with the matching receipt
```

### What those words commit us to

- **Check identity.** `bothPassed(i)` requires evidence that each service received the request and amount in `i` and returned success for that job. Two success tags alone are insufficient. The [compliance experiment](../04-bench/safety-attribution.md) demonstrates the difference.

- **Admission.** Identical submissions join the existing outcome, including an unresolved case. A conflict fails admission before starting work. Reuse after the retention horizon requires an explicit new identity. The experiment never recycles `q`. Distinct requests with identical amounts can both succeed.
- **Order and time.** The observer orders accepted inputs by durable sequence. Both successful check results must arrive before the original 30-second deadline. During checking, approvals queue FIFO. On success, replay them before newer events. An invalid one consumes no approval opportunity and extends no deadline. Approval expires 24 hours after both checks pass. At equality, expiry wins. This strict time policy is a proposed choice. A timer that merely fires eventually is weaker.
- **Cancellation.** An accepted cancel wins before payment authority is committed, while checking or awaiting approval. An earlier failure already being drained retains its outcome. After payment starts, a cancel is too late. Distinguish the business decision from transport acknowledgment. No public negative outcome may be followed by a posting or a revived check. Negative outcomes and handoffs are sticky in this automated protocol.
- **Attempts.** Count actual mutating calls by the adapter, including hidden transport retries it initiates. Also cap durable payout reservations at five. A crash can spend a reservation without making a call. Network duplication is modeled separately. Lookups are read-only. Record issuance at the last controlled transport boundary. The six-day cutoff starts once, when the operation opens. Every retry carries the original key, payload and cutoff. Scheduling a retry at or after expiry is also forbidden.
- **Outcome.** A paid receipt identifies this exact posting. Negative means rejected or cancelled. A manual case transfers unresolved responsibility to a durable owner with the original evidence. It promises no automatic resubmission. A delayed earlier payment may still be discovered. Final manual resolution lies outside the automated promise.

### Assumptions by claim

| Claim | What the environment must supply |
|---|---|
| Local safety across failures | Atomic durable admission and state transitions, unique scoped IDs, no rollback to a stale database, checked evidence and faithful serialization. No clock rollback across workers. A local send deadline requires the transport to enforce it at issuance. |
| Remote uniqueness | The provider atomically checks the same immutable key and intent at acceptance, deduplicates for at least seven days from first acceptance and refuses late copies at or after the original six-day cutoff, even after pruning. Use a common time base or a conservative skew allowance. No independent writer reuses the key. |
| Trustworthy outcomes | A positive answer binds the receipt to the operation. A final negative covers *all* attempts, including delayed ones. A drained job cannot start again on a delayed request. Validation of approval and provider evidence is trusted or separately verified. |
| Eventual automated outcome | After finitely many disruptions, time advances, each outstanding item receives service, attempts get replies or timeouts, repeated cancellation eventually yields final evidence, and a required handoff can commit. No deadline for human action is assumed. |
| Healthy success | Fix an input schedule with a valid approval, no cancellation, timely checks that pass when invoked, available workers, and a bank that accepts and returns the matching receipt on a timely call. Include prompt scheduling well within every deadline. These are input and service policies, independent of whether the application actually issues a call. |

Use a complete domain of eligible submissions for the healthy case. A malformed implementation could reject all valid inputs before recording acceptance. The healthy case starts at submission and requires successful admission. The first progress formula alone would miss this. Require a successful example for every supported version and a second simultaneous request so that serving just one never suffices.

The remote assumptions are deliberately stronger than the current fixture's `A4_bank_retention`. If unavailable, report which guarantees cannot be offered. A shorter local timeout alone gives no bound on how long a packet may be delayed.

## Three ways a locally sensible decision can fail

These are possible histories under weaker assumptions, not observed production incidents.

1. **Sent before expiry, delivered after pruning.** At day zero attempt 1 settles and its response is lost. The read times out. Attempt 2 leaves immediately after the five-second delay but stalls in transport. The caller times out and eventually opens a case. The bank forgets the key after seven days. The old packet arrives on day eight. A retention-only bank may pay again. Both local sends respected the cutoff. Even a perfect request registry and linear checker admit this history. A provider-enforced deadline or a durable uniqueness guarantee can close it. [Reproduction with a late retry](../04-bench/delivery-audit/README.md#one-history-two-ledgers) varies the recipient commit time by one millisecond.
2. **A final answer about the wrong thing.** Attempt 1 has an unknown result. Lookup times out. Attempt 2 gets a permanent error about its own credentials. Reporting rejection is unsound if attempt 1 settled. The [current example](../04-bench/exp2-payout/README.md#when-can-we-report-a-rejection) routes a retry refusal to reconciliation. It trusts an initial refusal to rule out that attempt and all copies. A final negative about the operation must cover every possible posting. The same distinction applies to a cancel acknowledgment racing a delayed job start.
3. **The timer exists, but nobody delivers it yet.** Start approval waiting at noon. The next day at 12:01, an approval reaches the store before the overdue timer is pumped. The current handler checks the signature without comparing the due time. Entering payment retires the timer. Preserving timer identity across releases cannot by itself enforce the strict policy above. Choosing event-delivery order instead would be a different product decision.

## Evidence an independent reviewer needs

Keep the submitted bytes, monotonic input sequence, trusted approval decisions, original job IDs and final confirmations, actual adapter calls and their times, provider ledger **sequence**, client responses and durable case ownership. Preserve the observation history across restarts and upgrades. Bind entries to the submitted intent before comparing projected fields. A log string or a join based only on equal amounts is insufficient.

An observer can distinguish late send from late acceptance only with both timestamps. If the bank exposes no ledger, the external uniqueness result is **inconclusive**. An automated terminal state without a durable case is a failed handoff. A finite run still waiting after a test's scheduled last response fails that schedule. It is not alone a proof of infinite starvation.

Controls for the observer itself include two legitimate equal-amount requests, swapping their receipts, two identical ledger entries, two valid early approvals in opposite orders, and an amount mismatch under the same key. Dropping the amount comparison or collapsing postings into a set must change the corresponding verdict. The [proof study](../02-studies/protocols-recovery-and-progress.md) explains why even a faithful observer covers only part of the argument.
