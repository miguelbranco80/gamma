# Payout, from a line of code to a defensible claim

[Design overview](README.md) · Uses the actual [PayoutFlow v2](../../04-bench/exp2-payout/payout.gamma), [approval module](../../04-bench/exp2-payout/approval.gamma) and [owner policy](../../04-bench/exp2-payout/payout.policy). This is a worked design. The argument below is by inspection and induction on paper. Only the linked earlier experiments ran.

**I would expect Gamma to establish the five-request limit automatically. I would still ask the bank what happens to a late copy.** Here is exactly where the two questions separate.

## 1. What the author writes

After both checks pass, a valid approval starts the payment. This is the existing approval branch.

```gamma
Ok(token) => {
  let key = "payout:" + req
  let safe_until = now + 6d
  emit Host.log("approval_accepted", req)
  send Bank.bank_payout(token, amount, key, timeout: 10s, safe_until: safe_until)
  enter Paying(PaymentV2 { token: token, key: key, attempts: 1, safe_until: safe_until })
}
```

If the outcome is uncertain, Payout looks up the original key. A negative or timed-out lookup can take the retry branch only before the cutoff and below five attempts. Here is the full retry state.

```gamma
state RetryWait(p) after 5s => RetryNow {
  ignore Cancel, Approve

  on RetryNow =>
    if now >= p.safe_until {
      emit Host.log("payout_past_safe_until", req)
      enter NeedsReconciliation(p.key)
    } else {
      send Bank.bank_payout(p.token, amount, p.key, timeout: 10s, safe_until: p.safe_until)
      emit Host.log("payout_retrying", req)
      enter Paying(p with { attempts: p.attempts + 1 })
    }
}
```

These two declarations come from separate parts of the owner policy. They ask for an independent ceiling and an example that attains it.

```gamma
invariant payment_limit: always (sent(Bank.bank_payout) <= 5)
witness fifth_payment_request: sent(Bank.bank_payout) == 5
```

The second line is important. A program that never sends any money meets the first requirement. When the policy is absent, Gamma can still try to derive a bound for every operation. It must label the result as a property of this implementation. The number five becomes a release requirement only if something independent requires it. The [implemented command count check](../../compiler/README.md#counting-commands-on-a-decision-table) can derive this ceiling and replay its maximum even when the entire contract is removed.

## 2. Which work is the verifier counting?

Take one freshly created instance, a fixed version and the [standard runtime profile](runtime.md). Give each payment issued into a committed outbox a distinct occurrence. An observer `q` starts at zero and adds the number of those occurrences in each committed group. A later cancellation or expiry preserves the fact that a request was issued. Claiming, handing off or settling that request does not issue another.

```text
caller order → payment instruction → adapter handoff → arrival(s) → debit(s)
                     q                    h              a           d
```

Each arrow needs a rule. The same instruction can expire before handoff. A transport can copy a request. A bank can deduplicate arrivals. A log message can be lost after commit. Counting any of these as a substitute for another would change the question.

The independent observer is updated from the ordered command record, never by inspecting `p.attempts`. The [repetition check](../../compiler/bin/core/observe.mjs) now requires two committed attempt IDs. The same veto that blocks a second payment can still refute stability of the proposed key. For private steps inside a group, use a tentative count and restore the previous committed count on rollback. Check the count after each publication. A history used for diagnostics can also show individual decisions within that publication.

## 3. How the executable branch lowers

These are proposed [decision rules](decisions.md), with source names retained.

```text
input      RetryNow for this active timer ID, sampled decision time t
context    immutable req and amount, saved PaymentV2 p
test       t >= p.safe_until
true       propose log, enter NeedsReconciliation(p.key)
false      propose payment(p.token, amount, p.key, 10s, p.safe_until)
           propose log
           compute checked n' = p.attempts + 1
           enter Paying(copy p with attempts = n')
finish     check proposed command, destination, counters and transaction
publish    if the group commits, record its instructions in q
```

The send precedes the addition in the source. An overflow later in the decision must discard the proposed payment. A proof of atomicity permits that conclusion. A separate arithmetic proof can show this increment cannot overflow. The earlier calculation `now + 6d` needs its **own** proof. In the current integer profile it requires `now ≤ 2^53 − 1 − 518400000` milliseconds and the corresponding lower-domain conditions. Validity of the instant alone does not establish that margin.

## 4. Prove the bound by induction

Call the saved field `n`. The machine stores it only in the three settlement states. These four statements suffice for the bound.

```text
all published configurations                   0 ≤ q ≤ 5
Checking, Draining, WaitingApproval             q = 0
Paying, Reconciling                            n = q and 1 ≤ q ≤ 5
RetryWait                                      n = q and 1 ≤ q ≤ 4
```

At private positions carry the same facts over tentative work. A terminal can forget its payment record. It still has the last historical count.

| Edge family | Successful update | Why the fact survives |
| --- | --- | --- |
| Fresh start, checks, cancellation, drain, waiting, bad approval | No payment | Starts at zero. No path returns here from settlement |
| Valid approval | `q' = q + 1, n' = 1` | Comes from zero |
| Payment timeout or uncertainty | Lookup only, `n' = n` | Count unchanged |
| Lookup `NotFound` or `TimedOut` entering retry | `n < 5`, no payment | Strengthens the upper bound to four |
| Due retry before cutoff | `q' = q + 1, n' = n + 1` | The strengthened bound gives at most five |
| Positive evidence, refusal, expiry, exhausted count or elapsed cutoff | Finish without an issue | History remains bounded |
| Ignore, stale delivery, claim, recovery bookkeeping or rollback | No new committed payment | Preserves the count. An actual recovery delivery uses the corresponding reply edge above |

This is [ordinary initiation and preservation](obligations.md#2-compile-questions-into-obligations). No bound on harmless intervening steps is needed. Guess equality between a saved scalar and a command count for every applicable pair. Retain it only where the checker proves it. The two inequalities come from guards and assignments. There is no rule about banks in this algorithm.

The proof also gives useful independent consequences. A first `Fatal` can produce `Rejected`. After a previous unresolved attempt, `n ≥ 2` on the next issued request, so `Fatal` leads to `NeedsReconciliation`. Treating a first refusal as evidence of no debit still needs the service guarantee about that attempt and its copies.

### How to break it

Replace `p.attempts + 1` with `1`. The first successful retry gives `(n,q) = (1,2)`. The local statement `n ≤ 5` stays true. Four more successful retry cycles can reach `(1,6)` before the cutoff. For each cycle choose `TimedOut`, then `NotFound`, then a due `RetryNow`. The first failed induction obligation points to a useful explanation **before** the sixth request.

The [existing regression](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-does-the-retry-counter-count) actually produced six adapter calls in 75 simulated seconds with the reset and the contract removed. The redesigned verifier should recover a witness through generic path search, including the cutoff and timer constraints. It should keep reporting the independent upper-bound argument on the original.

## 5. What TLA+ adds

This is an illustrative TLA+ action for a **projection** of the two retry outcomes. The five variables are `phase, n, issued, due, timeAtCutoff`. The time relation takes values `"before"`, `"equal"` and `"after"`. The timing model supplies legal changes to that relation. The terminal retains a ghost copy of `n` for convenience. The action describes successful groups only. The full model also has failed attempts, competing deliveries, expiration and time rules.

```tla
RetryNow ==
  /\ phase = "RetryWait"
  /\ due
  /\ due' = FALSE
  /\ UNCHANGED timeAtCutoff
  /\ IF timeAtCutoff = "before"
        THEN /\ phase' = "Paying"
             /\ n' = n + 1
             /\ issued' = issued + 1
        ELSE /\ phase' = "NeedsReconciliation"
             /\ UNCHANGED <<n, issued>>

RequestLimit == issued <= 5
```

There is deliberately **no** `n < 5` test in this action. That guard occurs earlier, at the lookup. Inserting it again here because the verifier expects a limit would repair a broken implementation in the model. Keep the test where the program actually evaluates it. Likewise, a bounded instance must represent at least the sixth issue or an explicit overflow outcome.

One especially revealing schedule comes from the [two early approvals test](../../04-bench/exp2-payout/tests/torture-and-parity.test.ts). The invalid one arrives first.

```text
before the last check commits    Checking, deferred = [bad, good]
inside its transaction           WaitingApproval
                                 replay bad  → stay WaitingApproval
                                 replay good → enter Paying, propose request 1
after commit                     Paying, deferred = [], q = 1
```

The [existing generated model](../../04-bench/exp2-payout/src/generated/tla/PayoutFlow.tla) has replay steps. The [trace tests](../../04-bench/exp2-payout/tests/verify-tla.test.ts) distinguish a missing replay. The source's `checking_eventually_progresses` names `WaitingApproval`, `Rejected` or `Cancelled`. This history visits `WaitingApproval` in the decision trace. A reader seeing only committed snapshots can observe `Checking → Paying → Paid` and **never** see any of those three states. Both observations are consistent with the same correct implementation.

For an internal liveness check keep the individual decisions of a successful group, with no external interleaving. For a public commitment specify what constitutes passing the checks, rejecting or cancelling in observable terms. Do not silently change observations while carrying the same theorem name across models.

### Progress has a separate argument

In the settlement phase consider `3 × (5 − q) + phaseWeight` with weights 3 for Paying, 2 for Reconciling, 1 for RetryWait and rank zero at exit. Each successful settlement step that consumes the awaited outcome decreases the rank. The retry goes from weight 1 to 3 but increments `q`, reducing the total by one. Ignored events need not decrease it.

To conclude eventual exit, require eventual completion of the relevant waiting step, including time advancing enough for the timer, fair pumping, admissible replies or uncertainty, and eventually successful transactions. Repeated rollback can defeat progress. Draining also needs eventual confirmation from the check services. Settlement can legitimately finish in `NeedsReconciliation`. No theorem here promises that the customer is eventually paid.

## 6. What is still outside that proof?

| Question | Evidence or missing decision |
| --- | --- |
| Could a late approval win? | Yes under the scheduling rules. `after 24h` enables expiry. The current approval handler has no independent cutoff check. For a hard rule decide whether arrival or processing time counts, save the deadline, and test that time explicitly |
| Is every command for the original order? | `enforce authorized_payment` compares token request, context amount and derived key. `lookup_target` checks the lookup key. Prove those guards can pass and the values persist through every retry |
| Did the approver authorize **this amount**? | The example's sealed token carries request, approver and epoch. Its illustrative verifier receives no amount. Require an authoritative immutable request-to-order binding or change what the issuer attests. See [the identity probe](../../04-bench/exp2-payout/README.md#request-identity-across-instances) |
| Was the deadline preserved? | Compare each saved cutoff to the **first** payment's cutoff. Recomputing six days from each retry violates this relation even with a stable key and a five-request ceiling |
| Can the bank debit twice? | Establish the bank's operation identity, atomic deduplication and retention or permanent rejection of stale arrivals. Verify the relevant order at the receiver or explicitly depend on its contract |
| Does this cover v1 rows? | Only after showing the old issue count agrees with the migrated count and the original key, approval, cutoff, timer, pending work and queue still correspond |

Two concrete boundaries prevent an overclaim.

**A deadline on a worker.** The [restart test](../../04-bench/exp2-payout/README.md#can-the-third-request-still-debit-twice) queues a retry on day five. On resuming after the seven-day bank record expires, the original six-day cutoff stops handoff. An eight-day mutation permits another debit. A different history hands off before day six and delivers a delayed copy after day seven. The local gate can be perfect in that history. If the receiver discards the record and accepts that copy as new, the second debit is still possible. [The two-ledger experiment](../../04-bench/delivery-audit/README.md#one-history-two-ledgers) distinguishes these cases.

**An old payment.** `upgrade_payment` reconstructs the key from `req` and copies the old count and cutoff. Imagine two old histories projected to a row with `attempts = 1`. In one it issued one request, in the other a previous bug reset the field after five. The migration function sees the same input. A proof for the new code cannot recover the lost information. Use a validated old invariant, reconstruct from complete durable records, or leave the migrated bound open and prevent another automatic payment where the policy requires it.

## What I would put in the review

```text
PayoutFlow · proposed explanation for a fresh instance
  At most 5 payment instructions. The retry state is entered at counts 1–4.
  The fifth is possible after four unsuccessful payment and lookup cycles.
  The next retry uses the original key and cutoff if the guard and context hold.
  The 24-hour timer alone permits a late approval.
  The token names the request. Amount authorization needs the order record.
  Debits depend on the bank's late-arrival rule. Migrated counts need old evidence.
```

A reviewer should be able to expand each sentence into its premises, source lines, proof or trace and outstanding dependencies. The first sentence cannot be promoted into an answer to the last.

## Observed between transactions

The [executable test](../../04-bench/automatic/core-defer.test.mjs) generated both approvals. In the accepted order the last check and both replays advanced revision 2 to 5 in one commit. A separate connection saw the old version throughout. Reading after notifications saw the final version. One synthetic success then reached `Paid` at revision 6. A second run injected a failure before publishing the last replay. Reopening showed revision 2 and both approvals still queued, with no new bank request.

The earlier attempt at using only the tag `WaitingApproval` as an observation missed a distinction. The first visit still has no handled approval. The second has already processed a bad one. Neither is an independently committed snapshot in that run. The [experiment](../../journal/2026-12-19-between-decisions-and-commits.md) keeps both points.
