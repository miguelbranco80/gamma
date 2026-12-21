# How much of Gamma needs rebuilding?

**Decision brief, 21 December 2026.** Keep the machine model. Test a smaller, explicit computational core underneath it before deciding on a rewrite. The [bench](../04-bench/exp17-computation/README.md) ran the current language and an experimental Dafny translation. Nothing on this page changes the language or its CI guarantees.

[Read the proposed source](writing-gamma.md) for binary search, the warehouse and Payout, including what the author and the checker each supply.

## A line worth keeping

```gamma
let next = book with { available: book.available + old.units }
```

This line in the [warehouse](../04-bench/exp16-transfer/stock/app.gamma) has three readers. A developer asks which desk supplied `old`. The compiler must check that the addition fits. The owner wants to know whether there is as much stock after the cancellation as before. Each question can use the same assignment. Each needs different information about its context.

The [current verification design](verification-core/README.md) already separates a decision, the world that commits it and observations of the result. Keep that split. Give ordinary functions and the pure part of a handler one meaning. A call to `sort` or `root` runs inside a decision. Its local iterations should neither commit state nor introduce opportunities for an outside event to intervene.

## The proposed common core

1. **Values and expressions.** Give records, variants, immutable indexed sequences, bindings, tests, calls and checked arithmetic precise evaluation order and failure behavior. Preserve a source location for every operation, including intermediate arithmetic. Decode and snapshot host values at entry. Only reuse internal values after establishing immutability, representation validity and the absence of aliases back to mutable host objects.
2. **Local computation.** A function gives a result or a named failure. The checker establishes argument conditions before using any guarantee about the result. Model a loop by its carried values and a next iteration or return. A recursive call with the same carried values has the same proof obligations. Compile iteration without consuming the host stack. General recursion may remain outside the proved fragment.
3. **Durable computation.** A handler reads a snapshot, an input and any sampled clock, then calculates the proposed state, commands and replies. Keep the existing rules for ownership, timers, deferred events and recovery. Each durable step can use the local function summaries that were proved for its actual inputs. No internal loop may silently cross an external call or sleep.
4. **Observation.** Expose the facts needed to state a claim about a value, a transition or a history. A sum, a multiset, a particular caller's receipt and the exact text of an answer distinguish different programs. Derive which branches to check from execution. Keep the choice of what should agree independently reviewable.

A shared representation is a design target. The prototype borrows the parser and translates a narrow subset separately. Reusing the parser leaves two translations to validate. A production path would need typed bindings, explicit failures, a checked correspondence with execution and a clear unsupported result whenever any necessary feature is missing.

## The same induction, different stopping rules

| Question | Establish at entry | Preserve at a step | What completes the argument |
| --- | --- | --- | --- |
| Where is the lower bound? | Empty excluded regions | All excluded left elements are smaller and all excluded right elements are at least the key | Interval shrinks to zero. Its endpoint is the answer. |
| What is the integer root? | Lower square ≤ input < upper square | The chosen half still brackets the answer | Interval shrinks to width one. Return the lower endpoint. |
| Did the warehouse create units? | Total equals starting stock | Each event preserves total | Every finite history preserves total. The service may run forever. |
| Will Payout settle? | An admitted payment is pending | Track identities and possible outcomes across retries | Requires progress reasoning about time, delivery and provider choices. A shrinking local loop says nothing about a missing reply. |

The first two need a decreasing measure for total correctness. The third requires no such measure. The fourth needs assumptions about the environment, which must appear beside the result. Turning every loop into a machine state would erase the distinction between a local variable and a recoverable point in a protocol.

## What should the author have to supply?

For conservation the owner can define what counts. The following is an illustrative reading of the [actual external specification](../04-bench/exp17-computation/stock.dfy), with no syntax proposal implied.

```text
A held ticket counts for its units. Other tickets count for zero.
Stock is available + fulfilled + both held quantities.
Stock always equals the original batch size.
```

The checker can generate the initial case, event cases, arithmetic obligations and induction over history. It cannot deduce from the assignment alone that a Short ticket is an unsuccessful request, or that stale cancellation must leave a particular ticket alone. Where no business rule exists, the [two-version comparison](../04-bench/exp16-transfer/README.md) can still expose unexpected differences to review.

Ordinary functions are harder. The proof of sorting and search used structural and indexed definitions of order plus a lemma relating them. The square-root argument also needed an arithmetic lemma. The [five worked examples](../02-studies/computation.md) give good reasons to provide standard sequence and arithmetic facts centrally. We have no evidence that arbitrary application proofs will be short. A useful result should list every assumption, including which host paths can bypass it.

## Which tool should own which question?

- **Gamma** owns the meaning of the program, legal inputs, resource use, failed calculations, commits and public observations. Give it responsibility for enumerating obligations and explaining open cases.
- **A deductive backend** can check local contracts and induction. Dafny demonstrated feasibility here. The current arithmetic analysis already proves useful facts without author input. Keep those capabilities until a replacement matches the evidence and cost.
- **TLA+ and TLC** can explore bounded interleavings, competing deliveries, timeouts and cycles. Abstract a local calculation only with an explicit relation to its actual results, including failures. Keep the chosen bounds and fairness assumptions visible.
- **Lean** remains useful for reusable mathematical results and independent checking of exported evidence. This trial did not establish equivalence between generated code and any proof model.
- **Independent execution** still checks observable answers, adapters, recovery and cost. Replaying a witness in SQLite makes a failure inspectable. A clean replay cannot establish correctness for all inputs.

## Decision test for a rebuild

Try one vertical change before replacing the implementation. Have a real handler invoke an indexed search over immutable input. Require the execution path and proof path to agree on bounds, ordering, errors and the chosen occurrence. Check the caller that constructs the input and an external caller with a malformed one. Require stack-safe iteration and count the copies. Reject a changed duplicate policy and a nondecreasing iteration. Keep the warehouse, Payout and Writer regressions unchanged.

If this fits the existing decision representation with a single account of calls and failure, evolve that representation. If execution and verification still need separate definitions of the same operation, replace that layer. The experiment offers no reason to discard explicit machines, adopt general dependent types, or implement a new theorem prover.
