# Can two correct implementations disagree?

**21 December 2026.** I tried to disprove the design at [83d161bb](https://github.com/miguelbranco80/gamma/blob/83d161bb/03-designs/writing-gamma.md). These are new local controls for that proposal. [Reproduce all three](reproduce.md) with the existing compiler, the existing experiment's Dafny projection, separately written checks and SQLite. The proposed language has no implementation. No external service was contacted.

| Question | Finding | What detected it |
| --- | --- | --- |
| Can a verified search be safely reused after a debit? | A debit that preserves the exact quantities can destroy the order required by the next call. | Proof about the next call and a two-request execution |
| Does the proposed stock contract pin down fulfilment? | Two verified programs disagree about whether a shipped unit can be sold again. | A stock movement rule, three existing scenarios and two-file review |
| Do the Payout guarantees protect an early approval? | An edited program still pays somebody, can reach the fifth request and can finish. It loses four of six timely approvals in the schedules below. | Independent input schedules and two-file review |

## 1. Binary search inside a machine

I gave an anonymous collection of bins two requests. The policy spends each request from the smallest single bin that fits. Empty bins stay in the collection. Initialization sorts the capacities.

| Implementation | Initial | Request 2 | Close and reopen SQLite, then request 1 |
| --- | --- | --- | --- |
| Subtract at the selected index | [1, 2] | [1, 0] | [1, 0] |
| Restore order after subtraction | [1, 2] | [0, 1] | [0, 0] |

Both functions type-check. The first debit is correct. The next binary search inspects zero, moves right and returns the end position even though one unit is available. This is a failure of the caller to maintain the precondition.

I reused the [actual recursive Gamma search and sort](pure.gamma), added a debit and called them from a single-state machine. The proof model translates the pure functions. A separate mathematical client applies their contracts to arbitrary finite request sequences. The SQLite test executes the generated machine and reopens it between actions. These exercise different layers.

- **One call.** For any sorted input of representable length, the first implementation preserves length and makes exactly the specified multiset change. The proof also establishes that the sum falls by the requested quantity if any bin fits and otherwise stays unchanged. Those statements all verified.
- **Next call.** The same proof with a recursive client could not establish the next call's ordering precondition. Requiring ordered output directly failed at the actual debit. The trace above shows it really is false.
- **Restore order.** With a sort after a successful debit, Dafny proved initialization, single-step accounting, preservation of ordering and length, and closure under any finite request sequence in the model. The search partition also determines at most one index. Existence for sorted inputs comes from the verified search. These are distinct facts.

The result justifies checking the facts that cross a commit. Re-sorting is a simple control. It is expensive and loses track of which physical bin moved if identity matters. The proof uses anonymous quantities, checked arithmetic and ideal finite values. It gives no cost, stack, adapter, or recovery guarantee. The existing two-file review returned UNVERIFIED with “Expected a local ordinary record” on this pair.

## 2. A shipment that restocks the shelf

I changed one assignment in the [warehouse](../exp16-transfer/stock/app.gamma) while retaining the existing success response.

```diff
- let next = book with { fulfilled: book.fulfilled + old.units }
+ let next = book with { available: book.available + old.units }
```

The earlier experiment checked conservation and three ticket implications. I added the proposed selector guarantee, Busy rule and stronger Unknown rule. Both the original and edited functions passed all 24 Dafny verification tasks, with zero audit findings. This count includes well-formedness and helper checks. It is not a count of independent business requirements.

Starting with one item, desk one reserves and fulfils it. Both versions answer Fulfilled, and both label that ticket Fulfilled. The original has zero available and one fulfilled. The edit has one available and zero fulfilled. Desk two then requests the same amount. The original says Short. The edited program says Held. Total stock is one throughout.

The stock equation and proposed implications genuinely permit both histories. The new conditions on the selector, Busy and Unknown still hold. Three of the eight [existing scenarios](../exp16-transfer/stock/cases.mjs) failed on the edit and all eight passed on the original. Two-file review independently replayed a change from 99 to 100 available.

A stronger claim checks movement over **every** event. Compute shipped units from the incoming event and the ticket **before** the update. Count its units only for a matching Fulfil of a held order. Otherwise count zero.

```text
after.fulfilled = before.fulfilled + shipped(before, input)
```

That rule verified on the original and failed at Fulfil on the edit. It still leaves room to get another field wrong. In particular, no arithmetic equation alone fixes the words in the public answer. The test concerns the stored count of fulfilled units, not physical delivery.

The [follow-up study](strength.md) asks which fields can change without breaking the contract across the full set of observed warehouse events. It also checks whether a more detailed specification determines the entire answer.

## 3. Payout can succeed and still lose an approval

In the [implemented Payout](../exp2-payout/payout.gamma), I replaced `defer Approve` by `ignore Approve` in Checking. I kept the [same owner policy](../exp2-payout/payout.policy). I also tried a separate host control using the original code and changing the submitted epoch from 1 to 0 between the test caller and the runner. The fixture rejects epoch zero.

Each run started an order of 120 and claimed the two check requests. A is one valid approval as submitted by the caller. B and C are the correlated budget and compliance passes. I kept time fixed, delivered the three inputs in the indicated order, drained the runner, advanced one day plus one millisecond and drained again. The simulated bank would return a matching receipt on every call. None of these runs involved a cancellation or crash.

| Input order | Original | Ignore during checks | Change epoch at host |
| --- | --- | --- | --- |
| ABC, ACB, BAC, CAB | Paid | Rejected at expiry | Rejected at expiry |
| BCA, CBA | Paid | Paid | Rejected at expiry |

Each Paid outcome came with one observed bank call. All rejections had zero. All 18 approval dispatches returned `accepted: true`. That flag alone says nothing about whether the approval was retained, validated or used. For the host control only the caller's copy was valid. The runner correctly rejected the altered input.

| Existing check | Original | Ignore during checks |
| --- | --- | --- |
| Documented bounded policy with fixed window | BOUNDED, 702 distinct states | BOUNDED, 672 distinct states |
| Core gate for the limit and reaching five | MET | MET |
| Core report on the other questions | 12/12 invariants proved, 5/5 witnesses replayed, 6/6 proposal checks proved | Same |
| Comparison against the original | Reference | INCOMPATIBLE, E0413, shows the changed treatment of Approve |

The bounded result keeps the approval value choice abstract. Both core reports leave ten calculation checks conditional and progress open beyond a model. The comparison and the [existing FIFO test](../exp2-payout/tests/torture-and-parity.test.ts) have a different purpose from the selected gates. This experiment does not show that a release with that edit would pass all CI.

The healthy case in the [earlier Payout contract](../../03-designs/payout-contract.md) starts with a submission and an environment that would respond properly if called. That is stronger than reachability of a payment plus eventual termination. The new design had lost that distinction in its sample claims. The six schedules demonstrate one missing obligation. They cover neither arbitrary data nor all possible interleavings.
