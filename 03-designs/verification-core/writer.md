# Writer, two waiting callers and one storage call

[Design overview](README.md) · Worked design for the **running** [payments example](../../04-bench/exp4-payments/README.md). Its caller is a task. Its Writer is an explicit state machine. [Pi's session Writer](pi-writer.md) has a larger contract.

The question is whether each caller can safely believe its own result. A worker can drain a queue in order, resume the correct two tasks and give one of them a ledger entry for a different payment.

## 1. What the programmers write

The [task](../../04-bench/exp4-payments/payout-v2.gamma) already has a bank posting. It asks the local ledger service to record it. This is a different payment program from [PayoutFlow](payout.md).

```gamma
let receipt: Evidence = await Ledger.record(Entry {
    payment: payment(operation, payee, currency, gross), posting: posting
}) as Recording {
  ignore Cancel
  Recorded(proof) => resume proof
}
return Paid(receipt)
```

The [protocol](../../04-bench/exp4-payments/protocol.gamma) defines a payment, an entry containing that payment and its posting, and evidence containing `operation`, `posting` and `entry`. The actual [Writer](../../04-bench/exp4-payments/writer.gamma) gets a head and an optional second entry. It proposes one `Storage.write` on initialization. All three write outcomes, including `UncertainCrash`, cause it to watch for the first item. Here is its confirmation branch.

```gamma
on Storage.watch::Confirmed(receipt) =>
  if matches(s.head, receipt) {
    reply Ledger.record(s.head, receipt)
    match s.tail {
      Some(next) => {
        send Storage.watch(batch, next, timeout: 5s)
        enter Watching { head: next, tail: None }
      }
      None => enter Complete
    }
  } else {
    send Storage.watch(batch, s.head, timeout: 5s)
    enter Watching(s)
  }
```

`matches` compares operation and posting. The caller's `own_receipt` checks those fields again against its own inputs and request. The [provider's verifier](../../04-bench/exp4-payments/providers.ts) separately compares the entire original entry and evidence with an authoritative row. This last check is why changing only `receipt.entry` matters even if the Gamma comparisons both succeed.

## 2. The same decision and transaction rules

For each local call, name a logical ticket `t = (store, caller, attempt)`. Store the immutable submitted subject `S(t)`, waiting checkpoint and queue position. The actual [local queue](../../runtime/src/local.ts) has a unique caller/attempt pair and at most one unanswered wait for a caller. A batch name generated using its first local sequence number is scoped to the store. It is inadequate as a cross-store recipient identity.

Use three independently maintained descriptions.

- `Q` is the ordered sequence of unresolved tickets in the store, including any assigned ones. `B` is the unresolved assigned prefix. The [flush rule](../../runtime/src/local.ts) takes the oldest one or two unassigned entries when no batch is active.
- `C` is the sequence of subjects reconstructed from Writer's current head and tail. It comes from the Gamma decisions, independently of the queue.
- `A` is the history of published answers. `EvidenceAt(t,r)` records the basis for accepting receipt `r` for ticket `t` **at publication**, with the identity of the authority. If truth can change after the check, require a stable receipt or a transactional relation to that authority.

The lowering of `await` produces a saved caller frame and a local call proposal. It does not run storage. A `reply` proposes transfer of a particular subject and value. The [runtime](runtime.md#b-deferred-input-and-local-calls) resolves its destination from the queue. The worker cannot choose the caller address.

```text
first check   ticket t is the outstanding head of this batch
              the proposed subject equals S(t)
              the caller still waits at the saved checkpoint
              exchange rules and the independent evidence check accept r
stage         answer(t,r), resume caller(t,r), install next worker state
              check a proposed watch against the remaining prefix
commit        expose the group together, or preserve the old group on failure
```

The last line matters when both a reply and a watch occur. The next watch is for the **second** item in the original queue. The [store](../../runtime/src/sqlite-store.ts) requests a prefix advanced by one for that command. The reply is still checked against the original head. Replacing both operands by “current head” in a generic verifier would lose the change of position within the decision.

## 3. A proof for the small queue

Let `H` be the sequence of all admitted ledger tickets in one store, in queue order. Let `tickets(A)` list their answer occurrences in publication order. The claimed invariant is scoped to this particular protocol, with no cancellation of a waiting `Recording` call and no out-of-band removal.

```text
H = tickets(A) ++ Q                       prefix answered exactly once
B is a prefix of Q, length at most 2       one active batch
C = map(S, B)                             worker agrees with the store
each t in Q has one matching saved wait   ownership
for every (t,r) in A:
    r.operation = S(t).payment.operation
    r.posting   = S(t).posting
    EvidenceAt(t,r)
    caller t resumed with exactly r
```

Take `C` and `B` to be empty when there is no active worker. The last lines concern historical resumption and evidence. They do not assume the caller will forever retain all fields.

| Transition | Preservation argument |
| --- | --- |
| Start | Empty histories and queue satisfy all clauses |
| Caller admission | Fresh route appended to `H` and `Q` together. No change to existing batch |
| Flush | Choose the same prefix for assignment and worker initialization. Check the resulting write payload against the original subjects |
| Submitted, timeout or uncertain write | No answer. Move to watching the same head |
| Wrong operation, wrong posting or watch timeout | No answer. Keep the cursor and propose a fresh read for that head |
| Valid head confirmation | Move exactly one ticket from the front of `Q` and `B` to `A`. Check the independent verifier and resumed caller. Advance `C` separately from the Gamma code |
| Veto, rollback, restart or stale claim | Preserve published histories and queue obligations. A restart may change the available worker actions |
| Completion | Require no outstanding assigned ticket. The next flush may now start |

The `H` equality uses **ticket identities**. `C` contains values. If two distinct tickets have equal values, the store can still order and resume them by identity. The equality `C = map(S,B)` alone cannot establish that two physically distinct but equal-looking storage operations were observed. Such a requirement needs distinct externally bound operation IDs. For the current task, order admission and operation scoping are part of the integration.

This is an induction over transitions. It can cover arbitrarily many successive batches if the proof includes admissible counters, new entries, terminal retirement and all applicable restarts. A model containing only two callers is useful for testing this argument. It cannot by itself quantify over every queue length.

## 4. What a readable TLA+ projection would preserve

In this illustration `batch` is the store's remaining ticket sequence. `cursor` is the independent sequence of subjects encoded by the program. `answers` is a sequence of records. `caller` maps tickets to caller states. The helpers `Decision` and `Resume` come from the respective programs. `Accept` represents actual runtime admission, and `Truth` represents the independent owner requirement. Keep them separate even if the intended predicates agree.

```tla
SamePrefix ==
  /\ Len(cursor) = Len(batch)
  /\ \A i \in 1..Len(batch) : cursor[i] = Subject[batch[i]]

AcceptReply(r) ==
  /\ batch # <<>>
  /\ LET t == Head(batch)
         d == Decision(cursor, r)
     IN /\ d.replies
        /\ Accept(t, d.subject, d.value)
        /\ answers' = Append(answers, [ticket |-> t, value |-> d.value])
        /\ caller' = [caller EXCEPT ![t] = Resume(@, d.value)]
        /\ batch' = Tail(batch)
        /\ cursor' = d.nextCursor

AnswersBelong ==
  \A i \in 1..Len(answers) :
    LET a == answers[i] IN Truth(Subject[a.ticket], a.value)
```

This action projects a successful atomic group to four variables. The complete model also needs the queue, phases, failed continuations, vetoes, clocks, active attempts and external evidence. With changing authorities, capture verification evidence at the correct observation point. The invariant above assumes `Truth` is stable. If `cursor'` were assigned `Tail(cursor)` by the **modeler**, an implementation that forgets to advance would be invisible.

The [earlier composition](../../04-bench/exp4-payments/composition.tla.in) already separates the store batch and cursor. Its [policy](../../04-bench/exp4-payments/policy.tla.in) independently checks that required inputs are enabled. Retain both distinctions when replacing hand-built examples with generated relations. The [862-state result](../../04-bench/exp4-payments/README.md#model-the-participants-together) concerns a specific pair of payments, concrete sampled decisions and a particular finite environment.

## 5. Try to falsify each part

Take two payments of the same gross amount. Give Ann and Bob different operations, postings and ledger entries. This table describes expected paths, with earlier [composition](../../04-bench/exp4-payments/README.md#model-the-participants-together) and [delivery controls](../../04-bench/exp4-payments/delivery.test.ts) as references.

| Choice or edit | First useful observation | What a weaker checker misses |
| --- | --- | --- |
| Bob's evidence arrives while watching Ann | `matches` is false. A new watch targets Ann | Correct reply routing alone would pass |
| Ann's operation and posting, wrong ledger entry | Gamma's equality checks can pass. The evidence callback vetoes the transaction | A shape check and even two independent comparisons of the same two fields |
| Weaken `matches` to operation only | The worker can propose an invalid reply. A later check may veto it and roll back the intended retry | “No invalid answer committed” misses the broken recovery decision |
| Keep Ann at the cursor after answering her | Cursor disagrees with the remaining queue, or the next watch is refused by its guard | Counting one answer says nothing about the next owner |
| Throw from Ann's continuation | Neither Ann's answer nor the advance to Bob can commit | Modeling each handler as a separate transaction |
| Restart after Ann's answer commits | Only Bob remains assigned. A replay of Ann's old response cannot resume her twice | Reconstructing the batch from its original membership alone |
| Use the local batch ID as the sole remote deduplication key in two stores | Distinct orders can share that ID | A model with one database cannot see the collision |

A veto is a useful safety mechanism. An unexpected veto is also an attempted behavior to investigate. Record the earliest mismatch, every layer that refused it and what work remains after rollback.

## 6. Why progress is still open

The actual contract `find_receipt` says `Writing ~> Watching`. It says nothing about leaving `Watching`. The assumption that storage can replay each **committed** entry is true even in a history in which no entry was ever committed.

```text
flush Ann → claim write → die before adapter → recover as UncertainCrash
         → watch Ann → TimedOut → watch Ann → TimedOut → …
```

In a model with unbounded fresh attempts this is an infinite execution, even with fair scheduling of every watch. On the actual finite counters, repeatedly taking that path can eventually exhaust a counter and fail instead. Neither behavior supplies a receipt. Each attempted read can be served promptly. The [earlier delivery test](../../04-bench/exp4-payments/delivery.test.ts) holds the original write back for 100 reads. Bob can reach `Posted` and still wait behind Ann. Releasing the original permits progress in that test. The [composition model](../../04-bench/exp4-payments/composition.tla.in) explicitly assumes advancing outcomes through fairness. Removing that premise changes the conclusion.

There are three distinct service contracts worth presenting to the owner.

1. **Storage guarantees eventual terminal evidence** for every admitted operation, including the case in which no bytes reached it. Explain which durable admission makes that possible and how a late original is fenced.
2. **Retry the exact immutable operation** under a documented, durable recipient deduplication protocol. Prove the identity binding and the retention assumptions.
3. **Make unresolved work visible and transfer responsibility.** A terminal human review outcome needs an explicit owner and evidence of handoff. A timer alone does not resolve what storage did.

None follows from an arbitrary timeout. The verifier's first deliverable is the missing implication and a short history. Which contract the product wants remains a human decision.

## Implemented progress checks

[The two local schedules](../../compiler/README.md#temporal-checks-in-the-core) have separate obligations. The caller holds an unanswered ticket. Only a matching local reply can retire it. Reopening leaves it waiting. The worker has an ordered assignment and a count of remaining tickets. The ordinary caller model permits indefinite waiting. The worker model permits an endless succession of timeouts. Both facts matter even when the particular source responses hold.

[One experiment](../../04-bench/automatic/core-callers.test.mjs) altered only an assumption. Removing weak fairness of the local answer from the generated configuration leaves the graph intact, yet the publisher's response no longer holds. The independent graph check must reject that edit. Positive paired evidence still comes from actual publication, a second database connection and reopening. These two schedules alone leave progress across assignment, the host and receipt authority open.

The [combined check](../../04-bench/automatic/core-linked.test.mjs) gives [TLC](../../compiler/bin/core/Linked.tla.in) and an [independent search](../../compiler/bin/core/linked.mjs) the two endpoint schedules as their common input. Each constructs one shared store with up to two tasks. Worker initialization takes the existing queue. Later requests wait for a new assignment. An answer and its matching resume occur together. A rejected publication can recur while the host continues to schedule work.

In this model the head always gets assigned under the scheduler assumptions and can then wait forever. An additional strong fairness premise says that if the model repeatedly offers an atomic publication, publications must recur. Under this premise the payments queue makes progress. The [Git indexer](../../04-bench/exp5-publish/indexer.gamma) can stay in `Reading` before any such opportunity. The [difference](../../journal/2026-12-19-where-fairness-starts.md) survives verification of the full labelled graphs.

The model abstracts receipt values. A `Confirmed` branch can be enabled in its projection on a run where the actual storage has no receipt. Requiring a successful publication whenever the projected opportunity recurs can rule out the lost-write execution above. This premise needs an independent justification before using it to predict a real service.
