# Will the next release accept the old exchange?

> To reproduce the commands including `own.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/README.md) at `374f09b4`. The rebuild retired those review scripts.

A room request can still type check and still have a handler, yet a revised `enforce` rule can refuse one value. The [room example](../../exp6-first-use/rooms/main.gamma) requires the location on each lookup to match the room on the ticket. In a test we add a single exception for `X-73125`. Ordinary stored examples keep working. Gamma can generate the exceptional exchange directly.

## Reproduce

Use Node 24.3 or later in the 24 series, npm, Rust and Z3 on PATH. The full CLI tests also use Java 21 and [TLC](../../../scripts/README.md#tools). Skip the download if you have already set `TLC_JAR`. From the repository root run

```sh
npm ci
npm run build:compiler
npm run tools:tlc
node --test 04-bench/automatic/upgrade-guards/*.test.mjs
```

The [controls](admission.test.mjs) change a helper, flip two arguments with compatible types, add an arithmetic failure and change the validation of a record reply. Keeping the predicate while changing the helper can change admission. A changed guard name or reordered total test can preserve admission.

## Can the application pass its own rules?

A payment requests `cents`. A mistaken rule requires the amount on that request to differ from `cents`. The types match. Comparing two identical releases even proves their decisions agree. But neither release can start.

[Inspect one build](../../../compiler/bin/model/guard-at-source.mjs) with `gamma review app.gamma --brief`. For each remote request or reply with an executable guard Gamma asks Z3 three questions. Is the typed domain nonempty? Can any such value pass? Can any fail? It uses equalities established at every send, including retries. An unresolved field may take extra values. For a reply, the request must pass first. For the two-slot Writer, two earlier queries must establish the initial assignment and the relation between saved data and the caller queue.

- `all` means every represented typed value passes. The send might never be reached. Keep the guard for data from elsewhere.
- `none` means every represented typed value fails. A program can legitimately exclude a reply, or choose a different path.
- `open` covers mixed answers, an empty domain, unknown results and unsupported cases. No success by vacuity.

For ordinary starts the checker tries up to 24 valid input candidates at time zero. It compares each completed decision with a second build loaded into a fresh SQLite store. A rejected launch must reproduce the same rule refusal and leave no instance, owner, pending work or deferred data. Review blocks a launch as impossible only when an unconditional send is required on every initial route, no typed request for that operation can pass and SQLite reproduces the refusal. Refusing every sampled start alone is insufficient. A changed release or incompatible declaration still gets its own verdict.

Run the [independent checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/own.test.mjs) or [survey the shipped programs](own.mjs) from the repository root after the setup above.

```sh
node --test 04-bench/automatic/upgrade-guards/own.test.mjs
node 04-bench/automatic/upgrade-guards/own.mjs "$(mktemp -d)/results"
```

Across 22 programs, nine have relevant rules. All 24 guarded requests passed the universal check. Four guarded replies stayed open. Rerunning all 96 solver answers and trying 52 starts gave no contradiction. The [Boolean test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/own.test.mjs) uses a separate truth table and 64 SQLite starts. It covers all 16 predicates on a pair of Booleans and two ways of constructing the message. Eight programs must pass, eight must refuse and sixteen depend on the input. No claim about recipient behavior, imported rows or coverage of all possible programs follows.

## Would today's code pass yesterday's checks?

A change to `fee` alters the calculation and all four payment checks
that call it. They can still agree. Use a previous release whose rules
you trust. Gamma compiles its helpers separately.

```sh
d=$(mktemp -d)
app=04-bench/exp4-payments
cp "$app"/{protocol,writer}.gamma "$d/"
sed 's:gross / 100:gross / 50:' "$app/payout-v2.gamma" > "$d/edit.gamma"
compiler/bin/gamma review "$app/payout-v2.gamma" "$d/edit.gamma" --brief --out "$d/check"
z3 "$d/check/prior-request-0.smt2"
node --test 04-bench/automatic/prior-requests.test.mjs
```

The review should return `CHANGED` and exit 1. See
`evidence.priorRequests` in `check/report.json`. This asks about *new*
requests on a fresh instance. [Testing stored work](#can-the-old-machine-really-send-that-value)
goes in the opposite direction.

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/prior-requests.mjs) asks
three questions at each send. Can the branch issue this request in the
model? Can the earlier validator admit it? Can that validator reject it?
`sat sat unsat` is required at every occurrence for a positive result.
The comparison may use typed inputs, admitted incoming answers where
listed, and equations shared by every construction, including retries.
It gets no credit from the candidate's guard on that outgoing request.
A missing site, an empty domain or a solver limit leaves the question open.

One [SQLite example](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/prior-request-run.mjs)
must also commit a request accepted by the old validator for that operation.
This does not show that every occurrence runs. A refusal needs an actual
candidate request. To report a changed field Gamma additionally requires
the earlier program to commit a different request under the same inputs.
Without this second trace an earlier refusal still warrants review.

In the [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/prior-requests.test.mjs), an extra cent on just
`815223253457` passed all four candidate checks. The four earlier checks
caught it. Renaming the helper and dividing by ten twice still worked.
Seven programs provided 21 direct operations across 61 occurrences.
After removing every candidate contract, 20 operations still satisfied
the old checks. In Publish, `Objects.inspect` could return a different
blob. Restoring just `inspect_result` made the constructed
`Catalog.publish` request meet the old rule again.

The earlier rule can itself be wrong. A changed policy can be deliberate.
This experiment retains a trusted baseline and tests which requirements
already follow from the implementation. It cannot justify removing defenses
around an external service.

## Whose record comes next?

```sh
d=$(mktemp -d)
app=04-bench/exp4-payments
cp "$app"/{protocol,payout-v2}.gamma "$d/"
sed -e '/^contract {/,/^}/d' -e 's/watch(batch, next/watch(batch, s.head/' \
  "$app/writer.gamma" > "$d/writer.gamma"
compiler/bin/gamma review "$app/writer.gamma" "$d/writer.gamma" --brief --out "$d/check"
z3 "$d/check/prior-queue-2.smt2"
node --test 04-bench/automatic/prior-queue.test.mjs
```

Expect `REVIEW` (exit 1). The edited Writer has no contract. The earlier
one still requires the receipt lookup to use the first waiting entry.

> Caller 2 was next. Storage.watch.item still held caller 1’s record. Old rule queued_item rejected it.

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/prior-queue.mjs) assumes the
runtime assigns one or two queued records atomically and advances when a
local reply commits. It relates the saved fields to the assigned records
at initialization, on every retry and when resuming the next caller.
For each operation, require `sat unsat sat sat unsat`. An assignment can
start, no step breaks that relation, a typed request is possible, the
old rule can admit one and no projected construction can violate it.
The edit above changes the final answer to `sat`.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/prior-queue.test.mjs) remove all contracts from the two
Writers and their callers. Six earlier predicates on five operations
still follow across 17 send occurrences. Each operation also has a real
SQLite assignment under simulated replies. A missing caller or broken
assignment proof leaves the positive result open. For a refusal the
request must commit before the earlier validator rejects it. This
doesn't establish what the earlier Writer would have sent.

## Would the older release accept that answer?

```sh
d=$(mktemp -d)
app=04-bench/exp6-first-use/files/main.gamma
sed 's/result == sha256/result == result/g' "$app" > "$d/edit.gamma"
compiler/bin/gamma review "$app" "$d/edit.gamma" --brief --out "$d/check"
z3 "$d/check/prior-reply-1.smt2"
node --test 04-bench/automatic/prior-replies.test.mjs
```

Expect `CHANGED` (exit 1). All three requests still meet the earlier
rules. Both replies can now archive the wrong digest. The first solver
file returns `sat sat sat`. Both versions can agree on a reply. A typed
reply can violate the old rule. The new version can accept such a reply.
The [SQLite replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/prior-reply-run.mjs)
actually archives it on a copy of the candidate's pending work.

[Check each old predicate separately](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/prior-replies.mjs),
even two on the same answer. In `evidence.priorReplies`, read the results
under their shared assumptions. A request must meet the earlier type
and pass the candidate's request checks. See `priorRequests` separately.

| Result | What was checked |
| --- | --- |
| `implied` | There is a reply both admit and none the candidate admits that breaks this predicate, within the supported protocol model. |
| `committed` | Every linked Writer reply expression meets the earlier predicate under the stated assumptions. A real two-caller batch also committed with simulated services. |
| `refused` | A candidate run committed a simulated answer that failed the old predicate on the same request. |
| `open` | For example a gate accepts no replies, the projection is incomplete, the partner is missing or the proposed refusal could not be reproduced. |

The [local comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/prior-reply-local.mjs)
tries the Writer's decisions, then adds its incoming checks and finally
its own outgoing reply check if needed. SQLite matches the original
subject before resuming the caller. For Payout the decisions already
bind the operation and posting to the correct item.

A [separate control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/prior-replies.test.mjs) leaves every check
intact. A simulated receipt names a missing ledger entry. A host
accepting an echo lets the caller return `Paid`. A host looking up the
entry rejects that same reply and both machines roll back. An admitted
answer can still be false.

## What if the next release keeps only five checks?

The [nine-program experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/prior-replies.test.mjs) starts from
earlier code that declares 27 request predicates and eight reply
predicates. Strip all candidate contracts. Restore just these five
reply checks and compare with the original release.

```sh
node --test --test-name-pattern='five|hidden stale' 04-bench/automatic/prior-replies.test.mjs
```

| Check retained in the candidate | Committed failures when just this check is removed |
| --- | --- |
| `inspect_result` | The inspected blob changes. The later publish request can also name the wrong blob. |
| `located_edit` | The repository returns a different change. The Writer and its caller can both accept it. |
| `decision_matches` | A publication decision can contradict the revisions even with the right change. |
| `stored_digest` | The direct answer can archive a different digest. |
| `recovered_digest` | The fallback lookup can do the same. |

With the five present, all 27 earlier request predicates follow under
the stated assumptions. Three earlier reply requirements follow from
the paired programs and SQLite, using incoming checks where indicated.
Five are enforced at admission. Every earlier predicate remains part of
the comparison. This is a result about these nine programs and these
edits. It establishes neither minimality across all rewrites nor that a
first release could have invented these requirements.

One [additional calculation](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/prior-reply-assignment.mjs)
made the difference in publishing. `located_edit` requires an answer
about the edit that was requested. Was that the waiting caller's edit?
Gamma proposes matching fields from the initial assignment and checks
every send, retry and queue advance. Corrupting a saved blob or just one
retry invalidates the proof even with a successful example.

## Can any ordinary reply pass for this request?

A depot searches bin 1. The program requires a held bin numbered at least 1 and strictly below the requested bin. It accepts `Missing` only for requests above 1. Either rule admits answers somewhere, yet neither can accept a reply to this command.

[Inspect a concrete handoff](../../../compiler/bin/model/refused-replies.mjs) as part of the same review. For each ordinary variant, fix the context and request, keep the reply data free, then require a nonempty typed domain and no accepted value. A separate fresh SQLite replay must reject a typed example on the same dispatched claim without changing committed data. One unguarded variant, unsupported query or accepted reply prevents this finding. `TimedOut`, `Expired` and `UncertainCrash` are separate recovery events. A timeout in another run or a concurrent request can still finish the job.

See `evidence.guardDomain.refusedReplies.examples`. A finding can appear in `ANALYZED`. It establishes a property of one call. The checker seeks one example per eligible operation within six steps, 192 decisions, 24 distinct context and request combinations, eight reply variants and three seconds of search. Local queues and joins in rules are outside the check.

```sh
node --test 04-bench/automatic/refused-replies.test.mjs
node 04-bench/automatic/refused-replies-matrix.mjs
```

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/refused-replies.test.mjs) include a changed payout rule `n + n != 146250` on `Posted`. Solver input generation supplied 73,125 cents. A timeout reached `Checking` separately. The [finite grid](../refused-replies-matrix.mjs) checks 128 programs and 1,024 starts. Of 768 ordinary replies, 384 committed and 384 were refused. All 256 timeouts committed. Thirty programs had an affected request, twelve with both global rule checks open. The test rechecks 60 proof files. The 22 shipped programs produced no such examples in the same search.

## Check both directions

The [compiler](../../../compiler/src/compat/guards.rs) starts with two structurally compatible programs. It identifies retained remote operations with rules in either version. For each, it compares command admission first. Then it compares each guarded reply on the same request in the same immutable context, restricting the question to requests both versions admit. A delivery can be impossible because the request itself failed earlier.

The [scalar encoding](../../../compiler/src/refine/scalar/guards.rs) tracks intermediate failures and the actual binding order. The [checker](../../../compiler/bin/model/guard-evidence.mjs) checks the target list again from the generated protocols and replays every satisfiable case on both generated builds. Each query asks three questions in order.

| Question | If satisfiable |
| --- | --- |
| Can both accept this exchange? | Provides a common example |
| Can the previous build alone accept it? | Shows an old value the new rules reject |
| Can the new build alone accept it? | Shows a newly permitted value |

Equality requires a positive example and exclusion of both differences. An empty old domain, an unsupported value, different builds or a solver limit leave the question open. Supported inputs include scalar values, nested records and direct comparisons of optional values. A record comparison needs every field. A `None` has no payload to validate. The targets are remote exchanges, including commands with a `from` rule about an assigned local queue.

The old program might never send a value its own rules permit. Protocol admission by itself cannot establish a failed upgrade. The generated guards also say nothing about which reply the service actually returns.

## Can the old machine really send that value?

Run `node --test 04-bench/automatic/upgrade-guards/history.test.mjs` to exercise the real runner, including a saved command and an answer in flight. Here is the startup failure from the root after the setup above.

```sh
old=04-bench/exp6-first-use/rooms/main.gamma
work="$(mktemp -d)"
sed 's/place == room/place == room \&\& place != "X-73125"/' "$old" > "$work/next.gamma"
compiler/bin/gamma review "$old" "$work/next.gamma" --out "$work/review"
```

The expected outcome is `CHANGED` with exit 1. See `evidence.guardAdmission.checks` for the Z3 answers and replay each script in `guards/` under the output directory. Compare in the order common, lost, added. A typed loss without a saved example calls for review. A change can have another reason, such as a directly observed difference on fresh inputs.

For each lost tuple the [restart check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/guard-history.mjs) tries to produce the exact old command by running the previous build. It closes SQLite, copies the file and reopens one copy with each build. A witness in `evidence.guardHistories` must match the original context, body, clock settings and attempt. A rejected reply must leave the same claim open. Both runs repeat from scratch. Limits include six targets, 16 prefixes per target and a depth of three for a single machine. The search supplies simulated ordinary replies.

For a [task with a local port](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/caller.test.mjs), the original Writer stays bound to both copies. On a wrong digest from `Objects.inspect`, only the previous Publish task queued `Catalog.publish`. The check stopped before the Writer ran. A missing partner leaves this history unverified.

The [separate API test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/history.test.mjs) uses the room service’s supplied local Calendar. Two copies of one saved ticket both reserve the slot for Ada. One reports `Booked`. A new rule refuses the other confirmation and the ticket remains `Reserving`. Adding a guard to an old service that already sends matching rooms illustrates the opposite case. Its old validator allowed a different room. The old code never produces that particular mismatch in the experiment.

## What if a guard constructs a key?

Run `node --test 04-bench/automatic/upgrade-guards/joins.test.mjs`. Moving the bank key calculation into a helper preserves all six guarded Payout requests. Changing the prefix breaks admission for the bank post and lookup. A rewrite that changes grouping can still be inconclusive.

The [lowering](../../../compiler/src/refine/scalar/guards.rs) represents both what a join returns and whether it succeeds. Equal operands give identical results and the same success condition. Two successful joins with equal outputs and the same prefix must have equal suffixes. The converse with a fixed suffix also holds. These implications allow equal completed keys to have different splits. The proof makes no assumption that every concatenation succeeds. The [witness search](../../../compiler/bin/model/guard-joins.mjs) can try specific JavaScript strings to reproduce a possible difference. Those extra equalities stay out of the proof.

## What was the old code capable of sending?

The old room service's external interface permits a request for someone else's room. Its own code always supplies the original room, even on a retry. Turning that equality into a requirement tightens the interface. A stored request from this build continues to pass it.

Run from the checkout root with the same tools as above.

```sh
node --test 04-bench/automatic/upgrade-guards/provenance.test.mjs
node --test 04-bench/automatic/upgrade-guards/issued-matrix.test.mjs
work="$(mktemp -d)"
node 04-bench/automatic/upgrade-guards/survey.mjs "$work/guards"
```

The [source check](../../../compiler/bin/model/guard-provenance.mjs) retains a field equation only if all issuing sites agree and all its inputs are available in the immutable context. The proof first needs at least one admitted old tuple under the equations. It then rules out rejection by the new guard. Inspect `evidence.guardProvenance` and the scripts in `guard-provenance/` under the review output. A reply comparison assumes both releases admit the request. All conclusions assume a fresh start in the earlier version with the original context and command intact. An arbitrary imported or migrated row has no such guarantee. A narrower interface still needs review.

[Independent executions](issued-matrix.test.mjs) varied changes to saved data, replacement requests and the rule being added. All 48 changes rejected some previously legal input. The new proof covered 24 of them. Among 1,152 SQLite upgrades, no rejection contradicted a proof. Each of the remaining 24 changes actually rejected a saved command, 182 rejections in all. In two cases only the initial command exposed the change.

The [payment controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/records.test.mjs) check whole records. The previous Payout code always supplies the same six fields that the restored rules require. Change the fee on a single amount of 73,125 and a saved order with fee 731 and net 72,394 fails on startup.

[Restoring the owner checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/survey.mjs) on 22 stripped programs gave 28 restrictions. The previous code preserves admission for all 24 request routes under the stated assumptions. Each of the other four restrictions rejected a simulated reply on both a pending request and a claimed one. These were `Vault.publish::Stored`, `Vault.lookup::Found`, `Objects.inspect::Present` and `Repository.find::Known`. In `summary.json`, `open` counts the four cases where the equations still permit a difference. `reproduced` counts the four differences observed in SQLite. This leaves no unresolved case in this survey.

## What if the old command came from a Writer?

The [typed comparison](queue.test.mjs) shares the same batch and one or two subjects between both builds. The earlier Writer must accept the assignment. Each applicable `from` rule checks the head and optional tail. That alone permits a command for a different subject.

The [queue proof](../../../compiler/bin/model/guard-queue.mjs) infers which saved fields copy the assignment. It checks those equalities on initialization and every earlier decision, including retries. When an answer advances the queue, the proof compares new requests with the remaining subject. This assumes intact SQLite rows and cancellation of prior requests on entry. A conditional answer or one that could retain earlier requests leaves the proof open. The [controls](queue-proof.test.mjs) repeat each script with Z3. Preservation requires `sat unsat sat unsat` for an initial assignment, a violation of the saved equalities, an admitted old exchange and a possible rejection.

The [restart search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/guard-writer.mjs) runs the previous task to its wait and lets SQLite assign the Writer. It checks each proposed difference again on the actual command and queue. On both copies the previous caller stays fixed. If a proposed reply would fail the original rules, the search can sample replies to the actual request. Both builds still check every reply. A simulated local verifier accepts only an exact echo of a remote reply to a request containing the queued subject. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/writer.test.mjs) exercise a bad receipt that only the previous Writer passes to its caller. If the previous caller also rejects the receipt, there is no successful baseline delivery. Other controls expose a missing second subject and reuse of the old head after the first reply.

This search tries up to two callers at one instant, 48 paths per search of at most eight decisions each and twelve checkpoints. It makes no claim about an actual verifier, transport, service or combined upgrade of both partners.

## What if the first rejected command is impossible?

[One test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/provenance.test.mjs) requires the supplied ID to match the original and forbids one particular ID. The solver can legitimately report two different IDs, even though the old implementation always used the original. A [second search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/guard-history.mjs) uses the earlier field equations to select another tuple. When the first one cannot be produced, the checker tries that alternative under both generated validators and on an actual old execution. See `fromOldEquations` on a successful restart example.

The test also changes a sum that fails only at the highest supported integer, a joined key and one specific reply. Altering the proposed reply to an accepted value removes the example. The search tries one alternative within the original time budget. A miss leaves the question open.
