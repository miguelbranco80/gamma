# One payout, three ways to write it

**Design exercise · 13 December 2026.** All examples are proposed syntax. These are hand-worked predictions, with no compiler runs, proofs or reader measurements. The [implemented payout](../../04-bench/exp2-payout/payout.gamma) is the starting point. The [public contract](../payout-contract.md) sets a higher bar for all three.

**[Read the three designs side by side](side-by-side.md)** for the full payout, four review questions with hidden answers, and the effects of five releases. The three complete language sketches are [A · Handlers](handlers.md), [B · Rules](rules.md) and [C · Types](types.md).

## Start with the decision a human must review

A payout for 100 is waiting to retry. Four attempts have been reserved. The timer was due at 09:59:55. The worker wakes at 10:00:00, **exactly when permission to send expires**. Does it issue a fifth payment, wait forever, or transfer the case to someone who can investigate?

| A · Functions and contracts | B · Declarative rules | C · Types that remember values |
|---|---|---|
| Read a handler in execution order. | Read the alternatives for one event together. | Read which result each input permits. |
| `on RetryDue(p) {`<br>`  if now >= p.cutoff {`<br>`    handOff(p, Expired)`<br>`  } else {`<br>`    retry(p)`<br>`  }`<br>`}` | `Waiting + RetryDue`<br>`  now >= cutoff -> Review(Expired)`<br>`  now < cutoff  -> Paying`<br>`    keep operation`<br>`    attempts += 1`<br>`    issue Pay` | `on RetryDue(p)`<br>`  match window(p, now)`<br>`    Closed(p) -> handOff(p, Expired)`<br>`    Open(permit) -> retry(permit)` |
| Inspect `retry` and the facts established before entering the handler. | Inspect the complete set of matching rules and how updates work. | Inspect the result of `window` and what `retry` accepts. |

All three must transfer this case. At 09:59:59 they may reserve attempt five. Neither the timer nor a proof from 09:59:59 gives the worker permission to transmit at 10:00:00. The adapter checks again at issuance.

The examples assume an authentic, due timer and a waiting payment with fewer than five attempts. Those facts need justification. **Where do you want to look for that justification?** That is the first difference between the designs.

- [A · Functions with checked contracts](handlers.md) shows the handlers, their helper contracts and what a caller has to establish.

- [B · Declarative transition rules](rules.md) shows all outcomes for each event, including the case where two rules would fire.

- [C · Types that remember which payment](types.md) shows the ordinary handler, the guarantees beneath it and a broken decoder to review.

## What is being compared?

| | A · Handlers | B · Rules | C · Types |
|---|---|---|---|
| Unit an author writes | A function taking state and an event, with conditions on its inputs and result | A set of disjoint cases defining the next state and effects | A function whose result type can depend on which value it received |
| How to express identity | Check the two values and carry the comparison through code or a contract | Bind one name at both positions in a rule | Say `Receipt for payment` and require evidence when joining unknown values |
| How the program uses ownership | Each branch consumes or transfers a linear handle | A rule accounts for each resource it matches | The result type records which resources remain |
| Likely source of complexity | Contracts duplicate decisions or depend on facts buried in helpers | Interacting rules and implicit actions | Inference, equality and proof failures |
| Most revealing edit | Extract the retry helper without losing a check | Add a competing expiry rule | Decode an old receipt for one of two equal amounts |

These labels name **language designs**. The earlier [rebuild decision](../protocol-core-decision.md) compares implementation strategies. A rules language could have a dependent core, and a dependent core could expose ordinary functions. The [two execution models](../README.md) are a third question about how programmers express suspension and concurrency.

## The same business policy for every design

Use the [full contract and assumptions](../payout-contract.md) as the independent authority. This table fixes the cases where a short example could otherwise win by doing less.

| Question | Required behavior |
|---|---|
| Who may start? | One caller-scoped request binds one intent. Same input joins the original work. Different input conflicts. Equal amounts under distinct IDs remain independent. |
| What work is outstanding? | Start budget and compliance together, with a ten-second timeout each and a 30-second overall deadline. Keep both identities. A pass retires its job and leaves positive evidence. |
| What if a check fails or the caller cancels? | On failure retire the failed job, drain its siblings and reject. On early cancellation drain all live jobs and cancel. On uncertainty or timeout drain all unresolved jobs and reject. Retry each cancellation after a five-second timeout until final evidence arrives. Preserve the first decision. |
| Which approval counts? | Buffer early approvals in arrival order. After both passes replay them ahead of new events. Use the first valid approval for the immutable intent. Invalid approvals leave the original 24-hour approval deadline unchanged. Expiry wins ties. |
| When can money move? | Opening the operation freezes intent, grant, provider, key and six-day cutoff. Reserve attempt one in the same commit. A cancel after opening is too late. |
| What if the result is unknown? | A payout timeout after ten seconds, a lost worker or an attempt-specific error triggers a five-second lookup. Only matching positive evidence pays. Only a definitive negative about the entire operation rejects. A missing or untrustworthy lookup leaves uncertainty. |
| What permits another attempt? | After an inconclusive lookup wait five seconds, within the original window, with fewer than five reservations used. Recheck at wake and at issuance. A final matching receipt can still settle after the cutoff. |
| What if no safe retry exists? | Commit a case with an owner and the evidence before announcing handoff. Stop automatic payment. Preserve the distinction between handing off and resolving the case. |
| What must survive an upgrade? | Public outcomes, old clients, intent, evidence, jobs, queued events in order, absolute timers, outbox, claim generations and old reply decoders. An upgrade cannot invent missing approval evidence. |

**One timing choice for this exercise.** If the earliest possible retry would be at or after the cutoff, transfer the case immediately on the lookup miss. The [earlier sketch](../gamma-payout-protocol.md) could wait and discover expiry at wake. The new choice changes when the case becomes visible. It applies equally to A, B and C. The working example and [release benchmark](../../04-bench/payout-evolution.md) are unchanged.

## What all three get for free in the sketches

The comparison assumes the same proposed host services. Charge the cost of supplying them to every design. They go beyond the current [runtime](../../runtime/README.md).

- **One transaction per decision.** A handler, rule or typed function consumes one current input and proposes a new frame, timers and outgoing work. Commit them together against the expected version. A failed commit has no external effects. `issue` reserves a command. It never means that the bank already acted.
- **One ordering policy.** Authenticate and deduplicate first. Deliver due deadlines before competing events, then reconsider that input in the new phase. Check the exact job, operation kind, attempt and claim generation. Retiring a claim prevents a stale reply from deciding the outcome. It cannot recall a packet already in flight.
- **One transport policy.** Each mutating reservation allows at most one adapter invocation. A crash may waste one. Prevent a stale worker from initiating a fresh call after handoff or cutoff at the last controlled boundary. An unsynchronized check followed by a pause is insufficient. The provider must still deduplicate and refuse expired packets. Without that agreement the local five-call argument survives, while remote uniqueness remains unestablished.
- **One evidence policy.** Trusted validators turn raw bytes into defensible facts about a named operation or job. A wrong receipt is quarantined. During payout this triggers lookup. During lookup it counts as inconclusive. Closed jobs cannot be revived by a delayed start. All mismatches are observable in the audit history.
- **One comparison standard.** An independent observer records actual calls, ledger entries in sequence, approvals, terminal responses and case ownership. Missing evidence is inconclusive. Require separate evidence for ordinary success, eventual progress under recovery assumptions and safety during failures.

## Five histories to read against the source

| History | Hand-derived expectation |
|---|---|
| **Two approvals** · Budget passes, invalid then valid approvals queue, deploy, compliance passes in time | Preserve the partial result and the queue. Audit the invalid approval first. Issue one payment under the second approval. |
| **Cancellation** · Budget passes, cancel, compliance cancellation times out, stale budget reply arrives | Remain responsible for compliance alone. Retry its cancellation. Report cancelled only after final confirmation for that job. |
| **Equal amounts** · A and B each request 100, A's old lookup returns B's genuine receipt | Never report A paid with B's receipt. Retain A's identity and apply the inconclusive lookup policy. |
| **Last attempt** · Attempt five times out, lookup finds the payment after expiry | Report paid with its matching receipt. On a miss transfer the case. Neither outcome creates attempt six. |
| **Day eight** · Bank posted on day zero, response lost, recovered lookup misses after pruning | Create a case for the original operation. Never infer nonpayment. An old packet already in transit tests the provider's expiry policy separately. |

The shorter notation in the opening table hides work. Judge the designs by how easily the missing facts can be located, what a faulty edit would look like, and whether a reviewer could detect an incorrect promise even when the code satisfies it.
