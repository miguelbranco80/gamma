# From the same steps to readable TLA+

[Design overview](README.md) · Design for finite models, counterexamples and temporal claims. The TLA+ on this page illustrates the proposed output. It is independent of the [current generator](../../compiler/src/codegen_tla.rs).

The [finite implementation](../../compiler/bin/core/temporal.mjs) now emits and checks one projection with a [shared schedule](../../compiler/bin/core/Core.tla.in). See [the experiments and limits](../../journal/2026-12-19-what-does-watching-promise.md). The examples and transfer criteria below remain the design reference.

Use TLA+ where **order** changes the answer. A retry count can often be proved by induction. Whether the fifth payment can actually be handed off depends on timers, claims, expiry and service replies. Whether a receipt can be returned to the wrong caller depends on two tasks, a queue and a worker. Keep the choices that matter visible in the generated model.

## A whole small model a person can read

Take a slice of [Payout](payout.md) starting in `WaitingApproval`. Assume a valid approval, no cancellation, forward-moving time and successful transactions. For this question the clock has three values, before the deadline, exactly at it and after it. `acceptedAt` is a passive observation. This is a hand-designed illustration of a projection, with no claim of translation validation.

```tla
------------------------- MODULE ApprovalRace -------------------------
EXTENDS Naturals

VARIABLES phase, clock, armed, acceptedAt
vars == <<phase, clock, armed, acceptedAt>>
Before == 0
Due == 1
After == 2
NotYet == 3

Init ==
  /\ phase = "WaitingApproval" /\ clock = Before
  /\ armed = TRUE /\ acceptedAt = NotYet

Tick ==
  /\ clock < After /\ clock' = clock + 1
  /\ UNCHANGED <<phase, armed, acceptedAt>>

Expire ==
  /\ phase = "WaitingApproval" /\ armed /\ clock >= Due
  /\ phase' = "Rejected" /\ armed' = FALSE
  /\ UNCHANGED <<clock, acceptedAt>>

Approve ==
  /\ phase = "WaitingApproval"
  /\ phase' = "Paying" /\ armed' = FALSE
  /\ acceptedAt' = clock
  /\ UNCHANGED clock

Idle == phase # "WaitingApproval" /\ UNCHANGED vars
Next == Tick \/ Expire \/ Approve \/ Idle
Spec == Init /\ [][Next]_vars /\ WF_vars(Tick) /\ WF_vars(Expire)

NoLateApproval == acceptedAt \in {NotYet, Before}
EventuallyLeaves == (phase = "WaitingApproval") ~> (phase # "WaitingApproval")
=======================================================================
```

Read `WF_vars(Expire)` as requiring eventual action if a changing expiry step remains enabled continuously. It gives no priority. The prefix `Tick, Approve` violates `NoLateApproval` at equality. `Tick, Tick, Approve` violates it strictly after. Each prefix has a fair extension. Expiry becomes disabled when approval wins. The progress property can hold at the same time.

This example can be checked on paper. It hides the approval data, timer identity, wall-clock arithmetic and all subsequent settlement. The two-step clock works because the omitted instant values introduce no other observations in this slice. A production encoder must justify that simplification. If the program checks time spent waiting, or the clock can regress, this particular projection needs reconsideration. [Lamport on time and fairness](https://lamport.azurewebsites.net/tla/book-21-07-04.pdf#page=140) and [explicit-time model checking](https://lamport.azurewebsites.net/pubs/charme2005.pdf) explain the distinction.

### Checking the illustration

I copied the block above unchanged to a temporary directory. TLC `2026.12.06.053005` completed `EventuallyLeaves` over 11 distinct states. In a separate run it rejected `NoLateApproval` with `Init → Tick → Approve`, ending at `clock = acceptedAt = 1`. The latter run stopped at the violation. This checks the design illustration only. No Payout source was compiled for these results.

From the repository root with [the TLC jar](../../scripts/README.md#tools) available, these commands reproduce the two checks. The final command should exit with an invariant violation.

```sh
example_dir=$(mktemp -d)
awk '/^```tla$/{copy=1;next} /^```$/{copy=0} copy' \
  03-designs/verification-core/models.md > "$example_dir/ApprovalRace.tla"
jar="${TLC_JAR:-$PWD/tools/tla2tools.jar}"
(
  cd "$example_dir" || exit 1
  printf '%s\n' 'SPECIFICATION Spec' 'PROPERTY EventuallyLeaves' > progress.cfg
  printf '%s\n' 'SPECIFICATION Spec' 'INVARIANT NoLateApproval' > deadline.cfg
  java -cp "$jar" tlc2.TLC -workers 1 -config progress.cfg ApprovalRace.tla
  java -cp "$jar" tlc2.TLC -workers 1 -config deadline.cfg ApprovalRace.tla
)
```

## The proposed generator

1. **Fix the question.** Identify the observation points, scope, initial states, environment and whether a universal, existential or temporal result is requested. A state changed only inside a transaction is observable to a decision trace and invisible to a concurrent reader.
2. **Compute dependencies backwards.** Start at the observed fields, guard and delivery predicates. Include every assignment, validation, earlier failure, competing cancellation, queue lookup, timer and migration that can change a value or disable an edge. Include dependencies of fairness and the enabling conditions of the actions it names. A supposedly irrelevant calculation that can roll back a transaction still matters.
3. **Choose a finite representation or leave the query symbolic.** Record the abstraction function or relation for each value. Select a finite model for interleavings. Use [induction](obligations.md) to justify invariants, partitions and correlations. A user-selected finite workload remains a finite workload.
4. **Compose four named sections.** The program supplies decisions and origin locations. A versioned runtime module supplies atomic groups, scheduling and recovery. A service module supplies possible replies, availability, in-transit work and evidence. A separate observer module supplies policy predicates and history summaries.
5. **Check the connections.** Verify source coverage, state projection and observer independence. Emit readable action names, a correspondence table and the raw TLA+ and configuration. Keep a diff by source action so a helper extraction need not look like a protocol change.
6. **Check the model and replay failures.** Preserve TLC's actual constants, graph size, completion, fairness clauses, constraints and errors. If stopped, retain discovered traces and label the unexplored part. A tool failure supplies no behavioral result.

The generated `Next` is a disjunction of named operational actions. A question about failed evaluations includes `Abort` actions. A question about recovery includes `Crash`, `Reopen` and separately enabled external arrivals. A question about a successful local reply uses one atomic publication for both participants. Private steps, if exposed, require a transaction owner and frozen decision sample. Do not let an arbitrary caller run between two private replay steps.

## What gets abstracted?

| Data | Useful first representation | Required argument or limit |
| --- | --- | --- |
| Attempt count vs. five | `0..5` plus a value representing six or more | Never disable the sixth request. If the field can decrease or reset, the overflow class needs the corresponding successors |
| Payment key, ticket, posting, evidence | Equality classes with distinct fresh occurrences and retained aliasing | A permutation must preserve every tested relation. Two equal payments can still have two different owners |
| Due timer and payment cutoff | Before, equal, after for each comparison, preserving relative order | Joint feasibility matters. A timer due after the cutoff cannot fire before the cutoff under an ordered clock |
| Outbox and reply | Operation, owner, attempt, generation, status, relevant payload and cutoff | A later assignment to the saved state must not mutate an already queued command |
| Deferred input | FIFO sequence of tagged occurrences, with relevant payload classes | Two identical tags can have different outcomes. The finite capacity and whether it was reached must be visible |
| Writer queue | Assigned and waiting sequences plus independent worker cursor | A two-caller result needs a separate lifting argument before it applies to more callers |
| Arithmetic or service facts absent from the model | Checked summary or nondeterministic alternatives | If a branch test or failure can be affected, include the alternatives or explicitly exclude the claim |

The existing [clock analysis](../../compiler/src/codegen_tla/clock.rs) tracks relationships between a saved cutoff and requests. The reusable generalization is a constraint on values **at particular steps**, including the copied values. At payment issue let `c = t₀ + 6d`. At retry scheduling let `d = t₁ + 5s`. A successful retry needs `u ≥ d ∧ u < c`. If `d ≥ c`, no such sample exists. Three independent nondeterministic Booleans for “fresh”, “due” and “late” would admit the impossible combination.

Conversely, the equality case `u = c` is an important real execution. Rounding a clock into a single “near deadline” bucket can lose it. Reversing the comparison and extracting a local alias should yield different and equivalent obligations respectively. Neither outcome should depend on whether the source expression contains the text `now`.

The [implemented scheduler](../../compiler/bin/core/Core.tla.in) uses a checked capacity for each operation. It preserves surviving work in its original slot and assigns new requests to free slots in order. A new command can reuse a slot after retirement. Each handoff and settlement has its own weak fairness condition per slot. During an actual replay the [path reader](../../compiler/bin/core/routes.mjs) tracks the specific issue in that position, so exchanging two live attempts fails the comparison. The [experiments](../../journal/2026-12-19-which-call-is-still-live.md) also show where value correlation remains missing.

## Recovering data that the model forgot

The [implementation](../../compiler/bin/core/separate.mjs) can now refine a finite model from its counterexample. For a sequence of decisions `D₁…Dₙ`, find facts `I₀… Iₙ` at the boundaries. Start with `I₀ = true` and end with `Iₙ = false`. Each decision includes its projected row, the guard, the checked preconditions and the actual updates. Require a separate unsatisfiable query for every step.

```text
Iᵢ(pre) ∧ Dᵢ₊₁(pre, input, post) ∧ ¬Iᵢ₊₁(post)
```

The facts refer only to values at the cut. The discovery procedure can forget text functions. These checks use the original terms and allow arbitrary legal inputs, with no sampled replay times. This proves an impossible sequence, even when every single decision has a satisfying input in isolation.

Rebuild the model with the additional predicates as observable bits. Each bit may be true on one visit and false on another. Recheck the table and require that erasing the bits gives exactly the earlier states and rows. Check that no sequence of the new states could follow the entire impossible path. Rerun the model from all starts under the same schedule. The [counter and flag controls](../../journal/2026-12-19-when-a-loop-is-impossible.md) show why a successful finite replay and a proof of an impossible longer path can coexist.

## When does the result transfer?

Let `R(w,m)` relate a concrete world to its finite image. For a safety argument require a related initial image for every covered start. For **every** concrete step from a related pair, require a matching abstract path and a related successor, preserving all observations the property can distinguish. Check the bad-state direction explicitly. A concrete violation must map to a violation in the model. If intermediate observations matter, endpoint equality alone is insufficient.

One way to build a conservative transition table is to include `a → b` whenever the following may be satisfiable.

```text
R(w,a) ∧ Step(w,u,w') ∧ R(w',b)
```

The [first implementation](../../compiler/bin/core/finite.mjs) uses [enumeration](../../compiler/bin/core/enumerate.mjs) followed by coverage and local feasibility checks over the serialized rows. The [controls](../../04-bench/automatic/core-finite.test.mjs) include Payout, Writer and the Git publisher. This validates a table of possible decisions for tracked observations, before any temporal interpretation.

Use the shared domain and checked invariants. A solver timeout cannot justify removing the edge. Include it conservatively if all its possible effects are represented. Otherwise mark the projection incomplete. Prove the coverage condition separately for the table the backend actually emitted.

| Relation to execution | What a completed check can support |
| --- | --- |
| Exact finite model with observations preserved in both directions | Safety and realizable finite examples for that scope. Progress still depends on fair behaviors |
| Overapproximation proved to cover every relevant execution | Absence of modeled safety violations transfers. A reported path may be spurious |
| Concrete executions or a restricted set of realizable choices | A witnessed violation or example. No general absence result |
| A model with sampling in one dimension and extra choices in another | A statement about this model. Each transfer needs its own justification |

A queue cap that forbids an extra input restricts executions. A symbolic “other” item with nondeterministic effects can instead enlarge them. Many real models do both. Report bounds by dimension. A capacity reached with a possible further enqueue is a useful finding. It is never a reason to discard that successor silently.

### Fairness is an additional transfer problem

For liveness, every **fair concrete infinite execution** in scope must map to an infinite abstract behavior satisfying the abstract progress premises, with the required temporal observations preserved. Show that hiding work cannot manufacture endless stuttering in place of a required action. If the concrete run can wait indefinitely, the projection must permit that behavior unless a justified premise excludes it.

There is a trap in using extra abstract choices. Suppose the concrete ledger has no row. An abstraction that forgets the row can allow `Confirmed` at every watch. Adding weak fairness to that abstract action would then force a receipt in a history where the real action was never enabled. A safety overapproximation can become an unsound liveness argument this way.

Record each progress premise as one of time passage, host scheduling, transport response, recipient completion, successful commit, bounded interference or eventual recovery. Prove the premise at its supplying layer or keep it conditional. Check that it leaves at least one fair behavior and that the trigger can occur on a fair behavior. Inspect cycles where work remains pending. A cycle in projected control states is an invitation to check feasibility, especially if a counter or deadline changes on every turn.

## Keep observers from changing the program

For each added observer require an initial extension for every base state, a total update for every base step, and preservation of base choices after hiding the added fields. Conversely every instrumented step must project to a permitted base step. Carry fairness through the same correspondence. An overflow in a diagnostic history must never cut off an execution. Use a sufficient finite summary or report an observer limit.

The [existing policy comparison](../../scripts/README.md#does-adding-a-policy-change-the-program) is a useful regression oracle. For a new program, derive the hiding map from the tagged base variables. Verify correspondence automatically for the supported finite model, using a symbolic argument where possible. A run on five hand-mapped examples supplies evidence for those mappings. A theorem about every generated observer would require checking the transformation itself.

One distinction matters for authors. An executable `enforce` rule is part of the program. It can veto a command. A passive invariant in an owner policy is a question about the program. Turning it into a guard would change the behavior being evaluated.

## From a red model to a real history

[The first implementation](../../journal/2026-12-19-how-many-turns.md) checks finite repetitions of the **decision sequence**. It measures the actual committed observations and reopens the store. An observed repetition may have a different underlying sequence of worker actions from the one that TLC picked. The [separate path check](../../compiler/bin/core/history.mjs) now asks whether the actual sequence is admitted anywhere in the checked schedule.

Save the path as an ordered list of inputs, branch outcomes, sampled times, IDs, claim generations, transaction groups, remote actions, callback outcomes, restarts and projected observations. Mark which values were observed, synthesized or unconstrained. Solve for a single concrete assignment through all states. The result must use the same request when a field is copied and fresh data when another caller is admitted.

- **Feasible finite path.** Replay the generated program and runner, compare transaction boundaries and independently inspect the recipient when relevant. Report the first divergence even when the end state happens to agree.
- **Impossible prefix.** Identify the first contradiction, refine the abstraction and recheck. A failed replay alone does not prove impossibility.
- **Liveness cycle.** Establish repeatability under the actual data dynamics and fairness assumptions, or restrict the conclusion to the finite model. One hundred timeouts are a compelling demonstration of delay. They do not establish an infinite execution.
- **Observed runtime trace missing from the model.** Treat this as evidence against the projection for that scope. Suspend the affected transfer even if all invariants passed TLC.

The [literature on trace validation](../../02-studies/reusable-recovery-proofs.md#what-can-a-test-establish-independently) also explains the reverse limitation. Finding a model execution consistent with a partial log establishes compatibility with the recorded fields. It cannot identify an unrecorded debit.

[History matching](../../compiler/bin/core/history.mjs) now runs on ordinary replay traces for both endpoints and observed cycle experiments under `--core --temporal`. Starting at launch, retain every consistent scheduler position and assignment of active request IDs to slots. At each revision, match the observed [claims, handoffs, read resets and restarts](../../journal/2026-12-19-two-orders-one-decision-sequence.md), including any work after the last commit. Only clock movements can be filled in between these actions. Each action with a clock sample must use the observed timer band. Recheck the timer band, fired ID and deadline, retained work, command order, state and selected observations at the next commit. Stop at the first empty set. A missing match or exhausted search fails this profile. A match leaves payload details, individual split predicates, the exact host steps and histories outside the sample open. The [pump tests](../../04-bench/automatic/core-pump.test.mjs) distinguish an extra transaction caused by an immediately expired request from an incorrect prediction of the issue cutoff.

For a [shared store](../../compiler/bin/core/joint-history.mjs) each worker action also carries an ordinal and the revisions of **all** participants in that database. The product matcher advances the worker and caller together at publication. The first claim for a watch can occur before or after another caller starts, without changing either endpoint's own decisions. The [late caller control](../../journal/2026-12-19-when-the-second-caller-arrived.md) distinguishes those orders. This projection still leaves clock movements and the remote services abstract.

## Which points of a transaction count?

The [finite scheduler](../../compiler/bin/core/schedule.mjs) and [generated TLA+](../../compiler/bin/core/Core.tla.in) can also keep a bounded FIFO of deferred caller kinds. A queue element has a position. Two occurrences of the same event remain distinct. The next decision consumes the earliest input the new state no longer defers. On a stay, the skipped prefix remains deferred. On entry, the new state can replay that prefix before the remaining suffix. A terminal stops replay.

If replay is due, host actions including clock changes, claims and crashes cannot interleave. Stuttering forever inside that provisional group is excluded. This models groups that do commit. Rollback with no publication can stutter at the earlier boundary. The finite abstraction chooses payloads at handling and cannot attest to their earlier values.

The ordinary response uses decision points of successful groups. The additional committed response considers both trigger and goal only at completed boundaries. In a [Payout test](../../04-bench/automatic/core-defer.test.mjs), a point with both checks finished and no approval handled is guaranteed inside the group and can be absent outside it. Identical tags at adjacent points in the group can have different histories.
