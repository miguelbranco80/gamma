# Which answers could change while the contract stays true?

The [shipment experiment](review.md#2-a-shipment-that-restocks-the-shelf) found two implementations that satisfy the same promises but disagree on an outcome. Is there a way to look for that problem before writing a faulty implementation?

I tried it on the [proposed warehouse contract at 83d161bb](https://github.com/miguelbranco80/gamma/blob/83d161bb/03-designs/writing-gamma.md#what-the-warehouse-owner-writes). I used the [eight existing warehouse scenarios](../exp16-transfer/stock/cases.mjs) to get 37 actual transitions after creation. Every scenario passed in the unchanged implementation.

## Ask for a second answer

Keep one observed pre-state and input fixed. Take the observed post-state and allow one group of fields to vary. Does any other well-typed completion satisfy every stated rule? Use **only** the contract in that query. Including the implementation's assignments would usually force the original answer.

For each transition I asked three questions.

- Can the available and fulfilled counts be split differently with both tickets and the answer fixed?
- Can the answer string change with all other fields fixed?
- Can the order number at the other desk change with all other fields fixed?

| Event | Transitions | Different split possible | Different reply possible | Other order can change |
| --- | ---: | ---: | ---: | ---: |
| Reserve | 20 | 18 | 19 | 20 |
| Cancel | 9 | 8 | 7 | 7 |
| Fulfil | 8 | 7 | 8 | 8 |
| **Total** | **37** | **33** | **34** | **35** |

I encoded the conditions by hand for Z3. The observed outcome itself passed in every case. A separate direct evaluation found the same counts by trying alternative answers, incrementing the other desk's order number and enumerating every possible split of the remaining units. All the example quantities are small. [Run both checks and the proofs below](reproduce.md#which-answers-can-change).

There is a simple explanation for the 33. Once the tickets are fixed, the stock equation fixes the sum of the two counts. When both are zero there is only one split. In every other case another split is possible. Only Busy and cancellation of a different order fix the reply in these traces. The two stale or unmatched cancellation cases also keep both tickets intact.

These are **permissions of the written rules**, not counts of bugs or untested rows. The tested fields need not be independent. The same transition can appear in several columns. For arbitrary other answers we have no evidence of a whole implementation that produces them. The earlier shipment change supplies one such implementation. Conversely, a fixed answer in one of these tests says nothing about coordinated changes to several fields or later calls.

## How expensive is a tighter promise?

| Add to the original proposal | Different split | Different reply | Different other order |
| --- | ---: | ---: | ---: |
| Fulfilled increases exactly by the units shipped on this event | 0 | 34 | 35 |
| Also preserve the unaddressed ticket | 0 | 34 | 0 |

The first rule is about a movement. The second is a **frame condition**, which says what must stay unchanged. Both work across all three events. The remaining ambiguity is a business choice. Which words are customers allowed to rely on?

For comparison I wrote an independent description from the [documented caller rules](../exp16-transfer/stock/README.md#caller-rules). It selects an answer, derives the addressed ticket from the answer, preserves the other desk, accounts for shipments and conserves stock. Those facts determine the remaining count. There is no duplicate implementation of the subtraction or refund.

Dafny checked three claims on the mathematical model.

1. The initial public record has the required fields.
2. For every typed input and book whose total fits, the translated handler produces a record permitted by the description.
3. Any two records permitted for the same book and input are equal. The uniqueness proof uses only the relation, independently of the implementation.

The second claim supplies existence on that domain. The third alone would also hold for an impossible relation. This is a one-step result over the entire inventory record. A system with hidden state or external choices needs additional reasoning about later observations and which choices are held equal.

**Cost in this example.** Counting nonblank, non-comment lines, the owner description took 52 lines of Dafny. That includes 3 for desk selection, 4 for stock, 8 for shipment and 37 for the remaining rules and initial condition. It excludes proof plumbing and the translator. The two Gamma helpers, machine and view took 65 lines, excluding declarations. These counts depend on formatting and vocabulary. They expose how much of the business decision we restated. Neither count measures human review time.

## A unique answer can still be wrong

For a repeated order with a different quantity, replace Conflict with Duplicate. With the owner description frozen, Dafny rejected the edit. Make the same edit to the owner's answer table, and both conformance and uniqueness verified. The independent SQLite scenario for a busy desk still failed on the third event. The caller's reference expectation had stayed unchanged.

A verified implementation, a specification that determines an answer and an answer the customer wants are three distinct achievements. This is a reason to show the owner an intelligible difference, keep a reference example or prior release, and leave legitimate choices open when a customer does not need them pinned down.

The [comparison with prior work](../../02-studies/specification-strength.md) distinguishes method-level uniqueness from a choice of externally observable fields. The study is retrospective and uses one deterministic application. The actual Gamma compiler does not perform these queries.

## Can we fix stock without specifying every answer?

The zero in the last row of the split column depended on holding both tickets fixed. I tried changing a count and a ticket together. I replaced the final line of successful cancellation with the following.

```diff
- stay Open(record(next, e.desk, old with { status: "Cancelled" }))
+ stay Open(book with { result: "Cancelled" })
```

The new version computes the refund and then saves the old book. Both implementations verified the original requirements plus the shipment rule, initialization and protection of the other desk. The cancelled order can still be Held.

| After starting with one unit | Original | Changed |
| --- | --- | --- |
| Desk one reserves one | Held, none available | Held, none available |
| Desk one cancels | Cancelled, one available, ticket Cancelled | Cancelled, none available, ticket Held |
| Desk two requests one | Held | Short |

The SQLite run reopened the store between each request. Four of the eight existing scenarios caught the change. Two-file review replayed a difference of one available unit.

I tried a middle ground. Keep the equation, shipment and other-desk rules. Add an independent description of which **ticket** changes are legal.

- A newer reserve on a desk without a hold replaces the ticket with the requested order and quantity. It is Held if that quantity fits, otherwise Short.
- A matching Cancel or Fulfil on a held ticket changes its status to Cancelled or Fulfilled respectively.
- All other inputs leave the addressed ticket unchanged.

These rules never mention `result`. I asked whether deciding that field differently could ever change the inventory later. [Run the proofs and SQLite controls](reproduce.md#when-a-count-and-a-ticket-change-together).

**Proved in the Dafny model.** Take any two starting books that agree on available, fulfilled and both tickets. Their last answers may differ. For **any finite sequence of the same typed events**, every pair of histories permitted by these rules agrees on those four fields after every step. The proof first fixes both next tickets and the next fulfilled count. Conservation then fixes available. Induction repeats this argument, allowing the replies to differ again at each step. The proof compares arbitrary allowed outcomes. It never calls the implementation.

A separate check links the translated implementation to that relation on every typed book with a representable total. The original and the Conflict-to-Duplicate edit both passed, including the previous Busy and Unknown checks. The false cancellation failed on its ticket. This is stronger than varying fields one at a time. It covers coordinated changes and later events. A client choosing its next request in response to the wording could still send **different events**. The theorem deliberately holds the requests fixed.

The data rules took 41 nonblank lines of Dafny by the earlier convention, counting selection, total, shipment, target desk, creation, ticket changes and the relation. Describing the four fields to compare took four more. Separate reply checks cost extra. The main gain was the ability to state exactly what could vary and what that variation could never affect. This trial gives little evidence of a large saving in author effort.
