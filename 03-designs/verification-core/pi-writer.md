# Could the same verifier handle Pi's Writer?

[Design overview](README.md) · [What the pinned Pi contract says](../../02-studies/writer-observations.md) · [What the compiled payments Writer does](writer.md)

**Only part of it today.** The two-entry queue provides a running test of ownership and atomic reply. Pi adds a filtered storage call, arbitrary batch length, intervening reads, partial evidence and publication into live memory. This chapter specifies a target and the limits of the argument. The sketches are design notation. Current Gamma cannot compile this general session program.

## Start with the histories that went wrong

Use `H` for a held, memory-only edit, `R` for a read on the session line and `S` for a stored commit. The read participates in job order without consuming a Writer part or storage receipt. The [pinned experiment](https://github.com/miguelbranco80/sloppy-pi-proofs/blob/68a654d/03-experiments/01-writer-group-commit/report.md) motivates the first two rows. The next two distinguish policies that those rows alone cannot separate.

| Session order | Final evidence | Expected result under the selected interpretation |
| --- | --- | --- |
| `H R S` | The storage call rejects without a receipt | H publishes and keeps its own result. R keeps its own result. S gets the storage error |
| `S H` | Receipt for S, then the call rejects | S is durable, publishes and gets the storage error. H stays unpublished and gets a session failure |
| `S₁ H S₂` | Receipt for S₁, refusal of S₂ | S₁ publishes and succeeds. H publishes. S₂ gets the refusal |
| `S₁ H S₂` | Receipt for S₁, then the call rejects | S₁ publishes with the storage error. H is blocked. S₂ was also in the rejected call and gets its error without a publication |

The table assumes a complete, truthful report, successful local publication and no earlier session failure. The last row is an intentional point of comparison with the [earlier Gamma classifier](../decision-core.md#what-classify-means), which assigns `Blocked` to an unconfirmed write after the stop. That classifier explored a different policy. The choice is observable. An owner can settle it with this example before looking at a proof.

A batch timeout supplies none of these final reports. A lost call can still complete. Treat the visible prefix as evidence of what has happened so far. Never convert the absence of the next receipt into a refusal.

## What I would have the author express

Keep one machine for session admission, blocking and storage events. Put the deterministic classification of a closed report in a small pure function. Treat publication as work that can fail independently. The following **pseudocode** indicates the seam between them.

```text
on storageProgress(batch, part, evidence)
    require this operation, part and generation
    extend the confirmed stored prefix or identify an exact duplicate

on storageClosed(batch, report)
    if report contradicts the recorded prefix or lacks final authority
        retain ownership and request reconciliation
    otherwise
        plan = classify(originalJobs, storedPositions, report)
        begin ordered publication of plan

on storageUncertain(batch)
    keep the original batch and its open reply obligations
    obtain evidence for that same operation

on publicationFinished(batch, job, outcome)
    reconcile this outcome with the first session failure
    settle the eligible job and advance the publication cursor
```

The authoritative list comes from the admitted session, never from an incoming receipt. A successful observer notification is not assumed to be part of a SQLite transaction. If an observer can run twice after a crash, record that in its contract. If publication is purely in-memory, distinguish visibility within the current session from reconstruction on reopen.

## A precise independent rule for a closed call

Let `J` be the original jobs in one segment. Let `W` be the increasing sequence of positions in `J` selected for this particular storage call. Each position carries a unique ticket. Let `P` be the final confirmed prefix of `W`, checked by **identity and order**. Assume a storage protocol that really supplies a prefix. If independent storage writes can complete out of order, a prefix is inadequate. Keep an indexed map of evidence and a separate publishable frontier.

Define the boundary `b` in original job positions.

- Success with all stored parts confirmed gives `b = ∞`.
- Refusal at the next stored part gives `b = W[len(P) + 1]` using one-based positions.
- Rejection of the enclosing call gives `b = W[1]`. Every member of `W` belongs to that rejected call. This case requires `W` to be nonempty.
- A segment containing only held edits and reads makes no storage call. Its own local failures are handled separately.

For each position `i` classify **three** observations. The following equations describe the chosen policy for the isolated storage outcome.

```text
durable(i)       = i belongs to P
publish(i)       = durable(i) or (job i is held and i < b)
readAllowed(i)   = job i is a read and i < b

result(i) =
    if call rejected and i belongs to W      then OwnStorageError
    else if call refused and i = b            then OwnRefusal
    else if i >= b                            then SessionFailed
    else                                           OwnSuccess
```

These rules deliberately allow a confirmed stored part to publish on the far side of the rejection boundary. That fact never reopens publication of a held edit. A receipt followed by an error preserves both observations. Reads require a further relation between their values and the earlier visible state. A row saying `OwnSuccess` is incomplete for that question.

An owner can review the table instead of a symbolic proof. The table samples the equations. For a universal claim keep an independent definition, such as the position rules, and check the actual implementation against it. An oracle copied from the implementation would reproduce any indexing mistake.

## The proof for any length

There are two distinct inductions.

**Filtering.** For a prefix of `j` jobs, let `k` count the stored members in it. Prove that the first `k` entries of `W` correspond one-to-one to precisely those jobs in admission order. A held edit or read leaves `k` unchanged. A stored commit appends its original position and increments `k`. Thus the receipt at storage index `k` has a well-defined original owner even when the values and payloads of adjacent jobs are equal.

**Classification.** Fix a legal closed report. A loop that processes the first `j` jobs should maintain these facts.

1. The output has length `j`, and output `i` belongs to original ticket `i`.
2. The storage cursor has consumed exactly the stored positions in the first `j` jobs, with matching evidence for exactly those in `P`.
3. Every earlier result agrees with the independent position rules. Every proposed publication is authorized at that position. An already published result is never reassigned.
4. For any read allowed so far, its result equals application of the read to the ordered fold of visible edits before it, starting with the session's initial value.
5. Every unresolved ticket is still owned once. Classifying a job plans a result. It does not discharge a one-use reply before publication or failure handling commits.

Base case `j = 0` is empty. For the step, split by job kind, membership in `P`, outcome of the call and position relative to `b`. For example, in `S₁ H S₂` with rejection and only `S₁` confirmed, position 2 is held and lies after `b = 1`. Its storage cursor stays at one, its result is `SessionFailed` and it cannot publish. Position 3 is an unconfirmed member of `W`. It receives its own storage error. The measure `len(J) − j` decreases on each iteration. At termination the invariant covers every position.

For a pure function I would first try an ordinary list induction in Lean. The induction theorem should quantify over the actual report, its validity relation, the classifier and the independent specification. A proof of a hand-transcribed function needs a checked translation before it applies to deployed code. A solver can try the arithmetic and case obligations. A proof over a fixed five-element specialization cannot substitute for this induction.

The [earlier compiler experiment](../../04-bench/decision-core.md#what-the-source-translation-can-miss) gives a reason to pay for the general proof. Allowing a read after failure did not change the specialized machine because its only read occurred before either write. The separate function comparison found 11,655 disagreements in 20,776 inputs. The [Dafny study](../../04-bench/writer-module.md) also showed how a caller choosing the wrong valid ticket can defeat a verified function.

## Then check the things a pure fold cannot see

Do **not** make one giant atomic action that classifies, publishes and settles everything. Between any two public effects the live session can fail. Use the same [transaction and environment rules](runtime.md) with the session's own profile. For one session retain the batch identity, admitted tickets, projected storage positions, evidence, publication cursor, first failure and pending gates. Let callbacks run only at the points the real host permits.

| New schedule | Obligation | Smallest useful discriminator |
| --- | --- | --- |
| Session fails while a confirmed part waits for publication | A durable part can remain unpublished. Preserve the earlier failure and release its waiters consistently | One stored part, receipt, rejection, then competing failure before publication |
| A later publication throws | Attribute failure to an actual affected job. Do not revoke a prior result | Two stored parts with distinct admission indices. Finish the first before throwing on the second |
| Evidence from a previous batch or worker arrives | Matching identity, position and generation are required. A duplicate must agree with existing evidence | Two batches with the same contents and different tickets |
| A session cancels with queued and in-flight work | Stop admission under the declared rule. Keep an owner for uncertain work already outside the store | One active batch, one queued job, a late positive receipt |
| Two sessions interleave | Partition state and evidence by session. One session's failure cannot move the other's cursor | Same payload, opposite final reports, reversed completion order |
| Crash after an in-memory publication | Name what the new observer can reconstruct and whether a repeated notification is allowed | Held edit and one stored part, reopen between publication and acknowledgment |

The empty-boundary case from the [original host findings](../../02-studies/writer-observations.md#four-observations-in-the-pinned-investigation) is an ordinary partial-operation question. Is the list nonempty where its first element is read? The wrong-boundary case is a relational question. Is the chosen index the earliest affected job? Both benefit from the same [obligation engine](obligations.md). Only the second needs the meaning of “affected”.

A small TLA+ model should vary time and order around the proven classifier. Include both sequences with and without reads after a failure. Give the model the real classifier output or a checked summary that retains exactly the distinctions used by the policy. Keep public callbacks separate from storage commits and explicitly represent hidden but durable entries. Proving one-session isolation for arbitrary sessions additionally requires a disjointness or interference argument for shared storage and admission. Two-session exploration is a useful stress test.

## Where the language runs out

For today's payments queue the service owns the route table and returns one answer per decision. That makes a fixed pair workable. A faithful general session Writer needs some mechanism for **a variable number of uniquely owned obligations** and for processing a finite prefix without losing or duplicating a ticket.

A narrow alternative is a runtime-owned sequence with checked operations to acquire a batch, inspect one position, consume one owner and retain the rest. A more general language feature is linear collections with consuming iteration. Both need the same conservation and progress rules. In either case the public commit boundaries must match the intended semantics. Turning one atomic group into several transactions just to obtain a loop would change what a crash can expose.

I would first specify this interface and try to prove the two inductions for ordinary immutable values, plus the ownership theorem for a sequence. Choose a new language feature only if the existing interface cannot implement the required visibility and transfer rules legibly. The need to represent dynamic ownership is real. Adding dependent syntax would not settle the storage policy or the fate of a callback.
