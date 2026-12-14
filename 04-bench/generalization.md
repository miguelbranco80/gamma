# Can the same guarantees survive a different application?

**14 December 2026 · Results from executable programs.** Keep standalone Gamma. A sequential task and an explicit state machine work well together for code that must remember obligations across a crash. Use a task when a caller waits for one result at a time and a machine when a worker must track several callers. Put the decision about what must remain true in a separately reviewed contract.

The most important result is a counterexample. **A ticket can say `Cancelled` while its command is still on its way.** We reproduced it with a bank simulator and a real Git repository. At the moment of cancellation the external service correctly reported that nothing had happened. The old command arrived later. A local type, however precise, needs an external guarantee to rule out this history.

| Question | Verdict | Remaining dependency |
|---|---|---|
| Can Gamma keep an operation attached to the right request? | **Yes, for declared checks** at request creation, recovery, dispatch and reply. | The initial order, identity of the owner and truth of the receipt need independent evidence. |
| Can an owner constrain a rewrite without freezing private states? | **Yes, for selected observations.** The same policy survives refactors and catches omitted work. | People still have to specify the right observations. Concrete examples miss other inputs. |
| Can CI check cooperating programs without a bespoke simulator for every app? | **Partly.** One generator, scheduler, queue model and SQLite replayer serve both. | Each recipient still needs a behavioral model. Results depend on deployment and progress assumptions. |

## Two different jobs

[Parallel payout](exp2-payout/payout.gamma) starts two checks and must drain unfinished work. [The payment service](exp4-payments/payout-v2.gamma) posts an order and waits for [a Writer](exp4-payments/writer.gamma) to record it. Two valid orders can both succeed.

[The file publisher](exp5-publish/README.md) stores actual bytes in a private bare Git repository. Two editors can submit different files against the same revision. At most one can win. [Publish](exp5-publish/publish.gamma) reads as a task. [Indexer](exp5-publish/indexer.gamma) is a machine responsible for the queued edits, a moving branch and uncertain commit results. Both use the [same compiler](../compiler/README.md), generated decisions and SQLite runner as payments.

The [file tests](exp5-publish/file.test.ts) change A → B → A and reject an edit based on the first A. Content equality would miss this. A new revision distinguishes the histories. The [process tests](exp5-publish/recovery.test.ts) stop execution on both sides of the Git update. A repeated request recovers its original result. These are local tests with short histories, trusted directories and a test bank. They say little about software without durable commands or about the cost of running a large service.

## 1. What a handle buys

At `9a8524d` a [one-line change](../journal/2026-12-14-wrong-cancellation.md) sent the request ID instead of the compliance job ID. The type checker accepted it, the generated TLA+ stayed byte-for-byte identical and all 65 original checks passed. The payout finished `Cancelled` with the compliance job still running.

The [program](exp2-payout/payout.gamma) now states the required relationship directly.

```gamma
enforce compliance_target on Checks.cancel_compliance(owner, job) =>
  owner == req && job == req + ":compliance"
```

The compiler checks the predicate's types. The runtime evaluates it against actual values. A violation rolls back the transition. A changed stored command is also rejected on reopening. Linear checking still accounts for the handle. A named rule now checks *whose job* it is. The ordinary single-machine TLC report labels such rules `runtimeOnly`.

The same idea transferred to a worker. A [changed destination](../journal/2026-12-14-the-next-caller.md) had already published into the wrong channel by the time the caller could check the reply. The worker now checks against the queue before sending.

```gamma
enforce write_queued on Repository.apply(edit, observed, accept) from Catalog.publish(first) => edit == first
```

This still leaves two independent questions. [One approval](authority.test.mjs) fit amounts 100 and 200 in different instances of the original example. The newer payment service checks against a separately stored order. In [a second experiment](../journal/2026-12-14-same-bytes.md), two editors supplied identical bytes. Even a reply naming the correct file, revision and operation could lie about who won. The Git decision log settled that question.

## 2. What a reviewer can own

Deleting both a prerequisite and its handle left all nine original payout properties true. SQLite reached the bank outbox after one pass and an approval. A rule on the omitted command never ran. [The owner file](exp2-payout/payout.policy) asks a different question.

```gamma
invariant payment_needs_both_checks:
  always (pending(Bank.bank_payout) ==>
    seen(Checks.run_budget::Pass) && seen(Checks.run_compliance::Pass) && seen(Approve))

witness can_issue_payment: pending(Bank.bank_payout)
```

Removing either check now fails. Rejecting every approval satisfies the invariant but loses the witness. For a repeated action, [`seen_since`](exp5-publish/indexer.policy) can require a new branch read after a move. The same operator catches a [skipped second lookup](rounds.test.mjs) in payout. The model abstracts the attempt count. SQLite confirmed the actual second attempt.

In five owner-policy runs, TLC reached ten required paths. [The public observer](observations.test.mjs) separately checks what clients see. Renaming private checkpoints in both programs passed unchanged promises. Reporting `Declined` only to the older client after a successful payment escaped the event policy but failed the public check in four events. A fee error starting at 20,001 passed the examples. It returned 201 where 200 was expected.

CI [pins the policy](../scripts/policies.mjs), example and recipient files. Someone with permission to change the pins can still weaken the checks. Assign review responsibility for those changes. Also separate a client's outcome from a mandated integration order where possible. Today's public tables can reject an otherwise harmless internal reordering.

## 3. A result belongs to a deployment

[`gamma compose`](../compiler/README.md#checking-a-task-and-a-worker-together) samples the compiled participants on supplied values, generates one TLA+ model, explores that finite model with TLC and replays selected histories through SQLite. Both store layouts use the same compiled tables per application. The [controls](pair-controls.mjs) compare their inputs.

| Program | Stores and workers | Distinct TLC states | Required histories | SQLite steps |
|---|---:|---:|---:|---:|
| Payment | 1 | 659 | 4 | 34 |
| Payment | 2 | 679 | 3 | 31 |
| Publisher | 1 | 603 | 5 | 41 |
| Publisher | 2 | 743 | 4 | 40 |

All four reference models passed. **Two real mistakes passed every shared-worker check.** The independent-worker runs exposed both.

- A payment recipient deduplicating by a local batch number lost a ledger entry. [Two fresh stores](exp4-payments/delivery.test.ts) each used the same first batch number. One customer was still waiting after 100 polls. Using the entry's operation ID let both finish.
- Removing the expected old tip in [one Git update](exp5-publish/owners.test.ts) let both editors see `Published`. Each receipt was valid when checked. One decision later disappeared from the branch. With an atomic comparison, the stale editor reread the head and recorded a conflict.

Sharing a worker also has a cost. With both entries already stored, delaying Ann's receipt for 100 polls kept Bob at `Posted`. Separate workers let Bob finish. [Repeated identical replies](../journal/2026-12-14-identical-replies.md) initially looked like an idle worker to TLC. Counting each delivery fixed the false progress result. Removing each of the seven explicit progress groups in turn now breaks completion.

There are 19 composition controls. They also catch a missing reachable winner, reversed queue order and malformed inputs. A successful negative control means the intended check failed for the expected reason. The models cover two distinct tickets with fixed placement, a single local call per client and at most two queued entries. They omit arbitrary clients, owner changes, rollback, physical time and code inside adapters. Replaying a finite prefix checks the actual store on those inputs. TLC supplies the argument about an infinite continuation.

## What the proof adds

The [request proofs](request-proofs/README.md) export the actual command predicates to Lean. Fifteen theorem audits cover eleven projections. Lean and executable predicates agreed on 283 comparisons including altered programs. Pairing the original definition with a changed executable produced six different decisions even though each accepted four of 48 requests.

One induction covers **any finite history on one channel**. A base cannot win twice if the commit compares against the current head, each new revision is fresh and one ordered history is preserved. Dropping either comparison or freshness gives a checked counterexample. [Payment proofs](exp4-payments/README.md#prove-the-payment-calculation) separately check arithmetic and selected outgoing expressions. None of these prove the compiler translation, SQLite, Git or a bank's behavior.

## What still costs too much

I counted nonblank lines excluding full-line `//` and `\*` comments in the checked-in examples. Formatting affects these counts. They measure how much text needs review. No developer timing study was run.

| Files | Payment | Publisher |
|---|---:|---:|
| Current task, worker and `protocol.gamma` | 162 | 125 |
| Separate `.policy` files | 9 | 18 |
| `promises.json` and `examples.json` | 70 | 44 |
| `pair.json`, `public.tla.in` and `recipient.tla.in` | 36 | 52 |
| **External check inputs alone** | **115** | **114** |

This excludes adapters, tests, Lean statements and the older payment upgrade model. On the publisher the external inputs are nearly as long as the program. Generate more of the mechanical request shapes and examples. Keep the owner responsible for success criteria, environmental assumptions and which actions must remain possible. Deriving those from the current implementation would have blessed the missing prerequisite.

## What I would build next

**Make the authority to decide a ticket's outcome explicit.** [Two stores](authority.test.mjs) independently accepted the same ticket and body, then reported cancellation and success across restart. Reserving a stable owner handled ordinary races and an offline owner. Restoring an earlier copy of even the correct owner lost an acknowledged decision.

[An additional test](restore.test.mjs) closed the old owner and delayed its command. The restored service saw an honest negative lookup, cancelled, then the old command took effect. A separate permanent record choosing between execution and cancellation prevented that conflict in both orderings. Rolling that record back reproduced the problem. This is a limited host experiment. It needs a stable request body, repeatable prerequisites, a participating receiver and a surviving decision.

[Across a live payment upgrade](exp4-payments/release.test.ts), 100 negative lookups looked identical for a lost and a delayed command. Replaying the same command after `Paid` created a second simulated debit only when the bank forgot its operation record. Gamma emitted one post in every case.

I would keep one authoritative owner for now. Specify who may make a final promise, how long a decision survives, how a recipient rules out late arrivals and who takes responsibility when the answer is uncertain. Require a recovery test for each promise. Indexed handles could eliminate some local substitutions at compile time. I would revisit a broader dependent type system if it materially reduced the repeated checks while preserving readability. The current failures give no reason to rebuild the language around it.

## Reproduce

Use Node 24, Git, Rust, Java and the [pinned TLC and Lean tools](../scripts/README.md#tools) from the repository root.

```sh
npm ci
npm run verify
```

Read `summary.md` in the printed evidence directory. Inspect `policy-*/` for witnesses, `public-*/` for sampled behavior, `pair-*/` for the four models, `pair-controls/` for the negative controls and `requests/` for the proofs and executable comparisons. Try the [publisher CLI](exp5-publish/README.md#run-it) on a fresh directory. The [journal](../journal/README.md) records the discoveries in order. The criteria below were set in `6009c68`.

## Criteria before building the second application

Use [parallel payout checks](exp2-payout/payout.gamma) and [payment plus ledger](exp4-payments/README.md) as controls. [Publish real file bytes](exp5-publish/README.md) from competing edits to a local Git store as a second application. A stale edit must lose, even when an intervening change restores the original bytes. A retry of an earlier winner must return its own result after another revision has been published.

| Question | Positive control | Failure that must be visible |
| --- | --- | --- |
| Which operation? | Distinct requests with similar data, retry the original | A well-typed command or receipt for the other request |
| Who defines success? | Keep the same public promise through an internal refactor | Change one publicly visible answer or omit required work |
| Can the checks be reused? | Two clients sharing a worker, both arrival orders, both applications | Cross a reply, lose work or assume eventual delivery without saying so |

Keep application-specific recipient behavior explicit. Count separately what a compiler rejects, what execution prevents, what a finite exploration finds and what relies on a trusted service. Exercise the actual storage and restart paths alongside the small models. A second handwritten simulator for just this application would leave the third question open.
