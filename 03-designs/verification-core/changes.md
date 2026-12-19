# Does a change preserve the promise?

[Design overview](README.md) · Proposed use of the same verification rules for refactors, upgrades and changes to the verifier itself.

A Monday order, a Tuesday deployment and a Wednesday reply form one customer interaction. Checking two clean starts misses the most interesting part.

## Name the comparison before running it

| Requested comparison | Required evidence | What can differ |
| --- | --- | --- |
| Same executable decisions | Equal outcomes given related state, input, clock and allocation. Include failure, ignored input, effects and guards | Local names and invisible calculations justified by equivalence |
| Same client contract | Old permitted requests remain admissible. New client-visible behaviors stay inside the old allowed set. Progress promises survive | Private state layout, internal retries and ordering the client was never promised |
| Intentional policy change | Preserve the unchanged requirements. Review examples of newly allowed and forbidden outcomes. Check migration separately | Only the agreed change for the specified clients and versions |
| Safe to resume a particular installation | Check all actual live records against the migration preconditions and remaining obligations | Records outside that installation remain outside this result |

The existing [release comparison](../../compiler/README.md#comparing-releases) checks protocol and schema compatibility. The [fresh decision comparison](../../compiler/README.md#checking-equivalent-decisions) goes further for its supported fragment. Keep their precise names. Neither alone is the second or fourth row.

[Client-oriented dynamic update specifications](https://www.cs.tufts.edu/~jfoster/papers/vstte12.pdf) reason about interactions that cross a change. [Interface automata](https://www.csd.uoc.gr/~hy565/docs/pdfs/papers/interface_automata.pdf) make input assumptions and output guarantees go in opposite directions under refinement. For Gamma the immediate consequence is practical. A worker that refuses every old request produces no wrong answers. It still fails the input side of compatibility.

## One step definition, three arrangements

**One execution.** Apply an owner policy to all behaviors of a release. For example, every published receipt must be for a ticket admitted in that store.

**Two executions.** Relate inputs and allowed choices explicitly. Two runs of the *same* program can test whether changing one source field can ever change a public result. Two versions can test whether an equivalent refactor changed a command. Share earlier service answers where the question requires it. A changed command may invalidate the premise that a service would return the same answer. Model service responses as a relation on actual requests and environment state.

**A single execution across versions.** Add `Upgrade` as a possible step at every supported cut, record the effect on pending work and continue with the new program. Keep the observer's history. This is the arrangement the Monday order requires.

These use the [same transition system](runtime.md#the-abstract-state). A product pairs two such systems with an explicit relation between them.

### Why a comparison needs its quantifiers

Imagine two workers can lawfully finish Ann or Bob first. Running the old release Ann-first and the identical release Bob-first produces different traces. That difference by itself is no regression.

- For deterministic decisions at equal observations, check equality on every matched input. For a claim of schedule independence, compare **all** legal schedules under the stated common inputs.
- For behavioral inclusion under an agreed environment, every new behavior needs **some** matching old behavior. Requiring agreement with every old schedule is too strong. Finding one pair of agreeing schedules is too weak. [RHLE](https://arxiv.org/pdf/2002.02904) studies this distinction for nondeterministic programs.
- For open protocols, a matching execution cannot depend on knowing a future client choice when the interface requires a decision now. Require a forward matching strategy or a suitable alternating simulation, including input readiness. Check liveness separately so endless invisible steps cannot count as service.

An implementable first case is a deterministic product with shared inputs and explicit, checked correspondence of operation IDs. A stronger sufficient test is a simulation that matches each observable action and preserves the relation. If that test fails in a nondeterministic model, there may be another relation. A proposed unmatched trace must exclude every permitted match before it demonstrates a violation of inclusion.

## The upgrade obligation

Write `M(old,new)` for the actual migration and transaction rule. Use the original release's imports, validators, executable guards and runtime profile. Let `R` relate old and new **worlds** with the same obligations to existing clients. Show the following at each supported upgrade point.

1. **Admission.** Every old reachable configuration in scope has a defined migration, or an explicit routing decision keeps it on an old worker. A procedure which rejects all rows is safe against corruption and useless for migration.
2. **Continuity.** Each successful upgrade establishes `R` and the new invariant. Match ownership, operation identity, amount, saved bindings, original clock facts, key lifetime, queue order, completed replies and pending obligations. A terminal answer already shown to a client cannot be revoked by changing the internal tag.
3. **In-flight behavior.** An old reply can still arrive after the new release starts. Retain its original request, expected validator, generation and authorized handler, or supply a checked translator. A previously sent command is outside the migration transaction. Keep its service state and possible late copies.
4. **Future steps.** Continue the original client monitor through the new program, preserving its safety claims and progress assumptions. Test fresh and already buffered inputs. Preserve callback and watcher obligations that occur outside the local store.
5. **Failure to upgrade.** Determine what can be read, delivered or retried after rollback. Distinguish atomic upgrade of one store, coordinated upgrade of both local participants and mixed-version deployment over independent stores. The last needs explicit version overlap and routing rules.

These are sufficient obligations for route coverage, the invariant and preservation of old inputs.

```text
I_old(w) ∧ Cut(w)                     ⇒ has_supported_route(w)
I_old(w) ∧ Cut(w) ∧ M(w,v)            ⇒ R(w,v) ∧ I_new(v)
R(w,v) ∧ oldAccepted(w,input)         ⇒ newAccepts(v,translate(input))
```

A predicate about the old schema can overapproximate the actual reachable states. If a countermodel uses an impossible old row, refine the old invariant or replay the old prefix. If complete old history is unavailable and a row could represent distinct obligations, the migrated result stays conditional. Ghost state in a proof cannot recover a missing bit in a database.

### Payout at three cuts

| Upgrade point | Necessary relation | Small edit that tests it |
| --- | --- | --- |
| One check done, another pending, approval already queued | Same remaining handle, same original 30-second deadline, same FIFO and matching check attempt | Re-arm the timer from deployment time |
| `RetryWait` with four issued payments | Same approval and context, same original key and cutoff, count still four | Reset `attempts` to one or extend the cutoff inside `upgrade_payment` |
| First payment unresolved and original in transit | New lookup still refers to that operation. A later refusal does not erase the earlier uncertainty | Change the lookup key in an imported helper only |

The [existing tests](../../04-bench/exp2-payout/tests/torture-and-parity.test.ts) exercise selected rows. A proof for every v1 record needs a premise about reachable v1 worlds and the source that actually produced them. The version label on its own supplies neither.

### Writer partway through a batch

Start with two `Recording` waits and an assigned batch `[Ann, Bob]`. Commit Ann's valid receipt and crash. The answer history now contains Ann, the queue head is Bob, and the outstanding read concerns Bob. Reopening with the [new caller](../../04-bench/exp4-payments/payout-v2.gamma) changes a saved `permit` field into `authorization`. The original posting must survive. Remapping Bob's checkpoint to `Looking` has the same general shape as resuming a wait yet loses the original local obligation.

The [Writer control](../../04-bench/automatic/core-upgrade-live.test.mjs) changes the worker itself. Rebuilding the optional second entry by matching its tag preserves the whole value. Discarding it passes the restart after Ann's answer. One action earlier, the second ticket remains assigned when Writer tries to finish. The typed check finds a change for `Some` independently of which restart we choose.

Keep the legacy `v1` view and the new `v2` view separate. An existing client can see `Pending` while a new client sees `Posted`. A rule equating all views would reject an intended change. An upgrade comparison that looked only at the newest view would miss a broken old client. The [two-version controls](../../04-bench/exp4-payments/README.md#two-client-versions) give concrete discriminators.

### First implementation of the guard check

[`--upgrade-from`](../../compiler/README.md#checking-an-earlier-release) separates schema compatibility, preservation of saved values, fresh decisions and acceptance of earlier work. The [acceptance check](../../compiler/bin/core/acceptance.mjs) now exercises one part of this obligation on compatible schemas. Could the new rules refuse typed work admitted by the old rules? The first proof ranges over the values on the wire. For requests it can also check every previous proposal against the candidate rules, leaving the old execution and its delivery assumptions intact. For local answers it can check all proposals from the supplied worker on the original queue head. The latter implication requires the request check, since the caller's new answer rule assumes the new request predicate.

The [Payout tests](../../04-bench/automatic/core-acceptance.test.mjs) cover all five additions in v2. Four succeed using the old decisions. The fifth needs the linked Writer. The generated validators disagree on a typed answer with another posting. That answer is ruled out for the checked worker. A change to the previous sender can invalidate the prerequisite while the conditional implication still holds. No result here establishes admission of arbitrary stored rows, continued execution after migration or preservation of the intended fee.

### What the restart comparison now exercises

The [implementation](../../compiler/bin/core/upgrade-live.mjs) selects an earlier execution through a real assignment. For Payout and Writer the two sizes provide 16 upgrade points. The [tests](../../04-bench/automatic/core-upgrade-live.test.mjs) check the original and renamed values, each client's old views and the actual next receipt. Changing the saved posting to the permit changes the public view immediately after reopening. The same machinery also replays a worker migration on the Git publisher. Dropping the tail there fails before the first publication and passes after it. A proof of agreement for arbitrary earlier states and future schedules remains open.

The [standalone comparison](../../compiler/bin/core/restart-standalone.mjs) also runs the first worker round immediately and after a recorded deadline. At a dispatched write this produces a legitimate recovery input that can differ from the next input in the earlier successful script. The [controls](../../04-bench/automatic/core-upgrade-standalone.test.mjs) change just the key in `Paying` and just the cutoff in `RetryWait`. Both leave fresh decisions unchanged. Restarting while idle misses the second change. A wake at the retry deadline exposes the new cutoff in the next command.

Running both programs with `--temporal --monotone-time --fifo 2` reaches all three Payout situations above in SQLite. The old model contributes the repeated-attempt runs and the queued approvals. With an edited migration that resets the counter only at four, a [single continuation](../../journal/2026-12-19-sixth-command-after-migration.md) exposes an extra scheduled wake. The candidate issues a sixth payout at that wake. The earlier program had stopped. Evidence for the new program starting from scratch remains scoped to that entry condition.

The [computed frame check](../../compiler/src/refine/scalar/migration.rs) now asks the shared expression evaluator about a complete declared layout, including imported records. On the same edit it finds `value.attempts` changing from 4 to 1. This second result concerns all admitted old snapshots. It needs no earlier execution, and cannot establish that the bank call occurred.

The [committed frame obligation](../../compiler/bin/core/frames.mjs) is narrower. Take every transition of the earlier build, including creation. Under its checked entry invariant and successful guard, relate its proposed fields and context to the migration's inputs. Prove that the typed failure condition has no solution on that transition. A missing field widens the question. No proposed migration may restrict the old executions used to establish the invariant. For `RetryWait` this rules out a reset at five and leaves a reset at four possible. Preloaded data and rows produced by previous migrations need their own initial condition. The [restart observer](../../compiler/bin/core/frames.mjs) also checks the computed arms on previous SQLite rows. The [signal example](../../04-bench/automatic/core-upgrade-frames.test.mjs) loses a private bit. Its public result is unchanged. The same distinction lets us report which of Writer's entries disappeared before following the remaining suffix.

The [targeted search](../../compiler/bin/core/frame-search.mjs) asks the normal symbolic executor for a fresh history ending at the failed implication. It runs after the earlier program has selected its own examples. On Payout it reaches the fourth wait without the temporal model. Reaching a private difference and showing its impact on later commands are separate goals.

A [two-version search](../../compiler/bin/core/frame-product.mjs) now covers the next part of the execution. The compiler emits the destination fields and success condition from the same terms used in the proof. Before the cut only the earlier build runs. At the cut compute both saved records. After it, carry each independently while giving both programs the same projected inputs. Look for a change of control, terminal value or command. Abstract text identities and a partial model of the candidate's outstanding work can suggest infeasible schedules. Only the SQLite comparison can report a changed execution. On Payout this finds a sixth command without TLC. On a [relay](../../04-bench/automatic/core-upgrade-frames.test.mjs) the same algorithm must produce two later inputs before the changed string reaches a client.

## What can be automated in CI?

Compile old and new source trees separately. Extract all reachable cut locations conservatively from the program and runtime profiles. Generate an obligation for every old state, outstanding operation, saved wait, timer and queue variant. Check deterministic relations symbolically. Use bounded composition and restarts to find mixed-version behavior. Check a particular database against validated entry conditions only when it is available under the release process.

Compare the **questions** as well as the results. Removing an old witness, shrinking an input domain, substituting a weaker observer, raising a bound, strengthening a service assumption or changing a source of truth can make a previous failure disappear. Evaluate the new release against the prior policy first. Then evaluate the agreed change under its new policy. A report should say which old promises still hold, which changed deliberately and which could no longer be checked.

The hard boundary is intent. Changing a helper from a one-percent to a two-percent fee can be type-correct and internally consistent in both releases. Gamma can show the smallest order whose amount changes, identify the old policy it violates and prove consistency under a new policy. The business still has to authorize that new fee.
