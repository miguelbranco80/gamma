# Can a model witness actually run?

A policy asks whether a tie is possible. TLC can find a path by choosing an open data branch. Gamma now tries that path with real inputs, commits the decisions to SQLite, then reads the saved result and evaluates the original requirement.

From a built checkout with Node 24, Java, Z3 and `TLC_JAR` set, run

```sh
gamma=compiler/bin/gamma
"$gamma" verify 04-bench/automatic/timing/safe.gamma --policy 04-bench/automatic/timing/board.policy
"$gamma" verify 04-bench/exp2-payout/payout.gamma --policy 04-bench/exp2-payout/payout.policy --json
```

The ordinary `review` command does this for embedded witnesses. `verify` also includes witnesses in the selected policy. Neither command needs owner examples, replay scripts or a new flag. Existing outcome checks still use their own files. Programs with no model-reached witness skip the worker.

| Evidence in `witnesses[]` | Meaning |
|---|---|
| `execution.status = replayed` | A committed execution matched the model's event order, action kinds, state tags and projected public answers. The original formula holds. |
| `execution.status = other-execution` | A different committed execution satisfied the original formula. The proposed path remains unconfirmed. |
| `execution.status = unreplayed` | A bounded search supplied no example. Reachability remains open. |
| `execution.status = unsupported` | The required driver or observation was outside this experiment. |
| `execution.status = unavailable` | The worker could not run or its evidence did not match this build. |
| `status = refuted` | A source proof excluded every matching endpoint. The model trace remains available. There is no positive sample. |

`execution.inputs` contains the actual deliveries, including persistent timer IDs. [The CI archive reader](../../../scripts/witness-evidence.mjs) compares them with the recorded inputs for each required policy example. `observed` records the committed steps, saved public answers and requests. `proof.atoms` reports each observation that made the formula true or false. Both operands of a disjunction are checked. A queued or ignored event contributes no handled occurrence. The endpoint follows all immediate replays.

## Require the example in CI

```sh
compiler/bin/gamma verify 04-bench/exp2-payout/payout.gamma \
  --policy 04-bench/exp2-payout/payout.policy --require Example_retry_after_crash
node --test 04-bench/automatic/witness-replay/required.test.mjs
```

The named witness has to exist and hold in both the model and an actual committed example. Another path satisfying the full formula is sufficient. Check `exampleRequired` in the JSON. `E0828` means an example was required and none was supplied. A source proof ruling out every candidate gives `E0827`. If execution contradicts a recorded exclusion, `E0829` blocks the ordinary check too. These [controls](required.test.mjs) include a missing worker, a rejected send, a renamed promise and a changed exclusion.

## Finding a permitted reply

The [ordinary search](../../../compiler/bin/model/witness-search.mjs)
can try many well-typed replies and miss the only permitted one.
After those attempts, a [joint query](../../../compiler/bin/model/witness-admission-inputs.mjs)
can select startup and reply values for a short model trace. It
considers each candidate request origin. When the last event is a
guarded reply, the remaining budget can also cover other paths to that
event. Only the actual claim in a fresh store can supply the attempt
and accept the response. A different history has to satisfy the entire
witness. It appears as `other-execution`.

Inspect `execution.admission`. The general search covers up to six
steps. A [repeated event](../../../compiler/bin/model/witness-repeat.mjs)
can extend a selected path to the 32-step replay bound. Both searches
share twelve paths, eight assignments and 256 additional decisions.
Their replays share the existing allowance of sixteen SQLite runs.
See `execution.admission.other` for different paths and `repeated` for
the attempt to vary one loop count. After a final answer is refused,
[one further check](../../../compiler/bin/model/witness-issued-inputs.mjs)
can bind the proposed receipt to calls on that particular history. Its
counts appear under `issued` and use the remaining allowance. The
runner still has to dispatch and settle the matching attempt.

Run `node --test 04-bench/automatic/witness-replay/scan-claims.test.mjs`.
In the [warehouse](scan-claims.test.mjs), a preloaded manifest starts
one scan ahead and sends batch 6071. An empty one sends 2000071.
Gamma reconstructed 0, 3, 12 and 30 consecutive scans on the empty
branch, each with the required sequence number and timestamp. A
receipt from the other branch fails. Even three scans can need this
search if other branches filled the short path budget.

Unsupported control paths, local peers, omitted predicates or inconsistent
assignments can leave the example unresolved.

Run `node 04-bench/automatic/witness-replay/permit-matrix.mjs`.
The [matrix](permit-matrix.mjs) changes the issuing branch, the branch
allowed to open and whether the selection flag is saved. Independent
SQLite checks on all 24 programs cover 576 histories. The earlier
compiler at `1e5d41fe` left all 24 unresolved. With reply admission
and joint search, the first run reproduced all 14 possible openings
and excluded eight of ten impossible ones. Linking the flag and
request chosen by the same initial branch now excludes all ten.
Use `--observe` to record results with a different compiler.

The [link](../../../compiler/bin/model/request-alternatives.mjs)
needs complete checks on the assignments and guards. Each initial
exit enters the same state and issues exactly one request to the same
operation. No later decision can stay there, return there or send a
replacement. Reclaim keeps the same request. A caller that can change
the flag disables this argument. See [the controls](required.test.mjs)
for that case, another sender, a second claim and a changed proof.

## What can change while waiting for a reply?

An edit arrives after the request for door two. The answer must name the
door on that request. Compare `stay Pending(true)` and
`enter Pending(true)`. The first keeps the request. The second retires
it even when the state name stays the same.

The [live request check](../../../compiler/bin/model/live-reply-exits.mjs)
asks whether a reply branch could run immediately after **any** send.
If every send rules it out, could a `stay` make that branch available?
Keep the future answer and its delivery time fixed for that comparison.
Give the intervening event its own data and time. A new send starts a
new check. This argument can cover any number of intervening edits.

Look under `admissions.sites[].live` in `witness-states.json` for the
issuing paths, intervening steps and blocked branches. The final state
proof rechecks those conditions. Dropping a necessary link or allowing
an edit to enable the branch breaks the proof in the [tests](required.test.mjs).

Run `node 04-bench/automatic/witness-replay/live-matrix.mjs`.
The [32 programs](live-matrix.mjs) try every update of a saved bit from
the prior bit and a caller bit, with either value allowing the exit.
The independent SQLite runs cover zero, one and two edits. Of 2,688
histories, 896 answers were refused, 1,712 ended locked and 80 opened.
Across the programs Gamma reproduced all 24 possible openings and
excluded eight. A missing example alone cannot establish an exclusion.

Repeat the experiment with
`node 04-bench/automatic/witness-replay/live-matrix.mjs --clock`.
Only an edit at 0 ms can change the bit. The answer must arrive at 1 ms.
The shorter model trace omits the edit. The joint search found all 24
possible openings on different histories and retained all eight exclusions.
Adding `!seen(Edit)` to the witness disqualifies the edited history.
A [longer example](required.test.mjs) needs exactly five edits between
launch and reply. The verifier can vary the number of edits, keeping
the same branch and solving for new inputs and clocks on each pass.
SQLite confirms all seven steps. The otherwise identical example with
31 edits takes 33 steps. It works in SQLite but remains `E0828`.
This extra search considers up to four patterns in two seconds of
solver time. It requires a caller update that stays in the same state
and sends nothing.

### Could an older request open the door?

Suppose a badge check comes first and a door check comes second.
Both can have reply predicates. The evidence can now retain the
initial badge proof and independently show which door can open.

The [two-desk controls](required.test.mjs) also reuse one operation
for both checks. A request sent into `Identification` cannot answer
in `Pending`. Entering the new state cancels it. A request issued
*during* the handoff into `Pending` counts, including a second
simultaneous request. See `live.issued` and `live.otherDestinations`.
An adapter that saves the handoff as a stay lets an obsolete request
open the door. The ordinary store rejects that possibility.

### What if the edit restores a second field?

An edit can copy a backup over the selection. An arbitrary backup might
enable opening. If the backup starts equal to the selection and always
stays equal, that predicted opening can disappear. The proof tests the
relation on issue and again after every intervening step. It can restrict
this check to answers capable of taking the branch for some final stored
value. The answer, delivery time and immutable arguments have to be the
same throughout that argument. See `live.blocked[].support` for a useful
relation and `scope` for its condition.

Run `node 04-bench/automatic/witness-replay/backup-matrix.mjs --both`.
The [backup experiment](backup-matrix.mjs) tries a copy, its opposite
and all Boolean updates of the pair. Across 64 programs, 3,840 SQLite
histories included 64 openings, 2,496 locked outcomes and 1,280 refusals.
Verification reproduced all 32 programs with an opening and ruled out
the other 32. A changed update or a stale supporting fact can invalidate
the proof. See the [controls](required.test.mjs).

### What if two backups have to agree?

An edit computes `manual = copy || backup`. Either copy on its own
can leave a spurious opening. Gamma tries the equalities together.
It discards any that an edit can break, then checks again. Losing
one equality can expose a problem with another. The final proof
checks the remaining group at issue and through every edit. Inspect
`live.blocked[].supportingFacts` and `pruningRounds`.

Run `node 04-bench/automatic/witness-replay/cascade-matrix.mjs`.
In [18 variants](cascade-matrix.mjs) additional fields start out equal
and then change one at a time. The independent oracle checked 576
SQLite histories. Gamma found all 12 possible openings, including one
after six edits, and ruled out the other six. Parity across three
independent flags still escapes this search. An exhausted time or
size budget leaves the extra argument unavailable.

### Where did a retry get its argument?

If a person chose a door, a timeout must retry that selection.
The automatic path can use door two every time. The saved door
need only match the requested one on the manual path.

The [retry proof](../../../compiler/bin/model/retry-issuance.mjs)
considers a particular wrong request and its answer. Could a first
entry into the waiting state enable that request? Could any update
enable it later? The stored data can feed the next retry even when
`enter` cancels the previous attempt. Check
`live.blocked[].priorIssues.incoming` for the routes considered.
The [controls](required.test.mjs) change the initial choice, an
intervening edit or the value saved at retry. The first two changes
give a real opening on attempt two. The third needs attempt three.

Sometimes the edit relies on the list of valid doors. If the saved
door can only be one or two, choosing two when it was two and choosing
one otherwise preserves the choice. Add door three and that same
algorithm changes three into one. The checker proves the proposed
range at entry and after each update. It records the source of that
predicate in `priorIssues.validator`. The [wider-range control](required.test.mjs)
opens the wrong door in SQLite on attempt two.

Run `node 04-bench/automatic/witness-replay/retry-matrix.mjs`.
The [32 programs](retry-matrix.mjs) try every Boolean choice between
the doors based on the manual flag and previous selection at two
different points. The independent oracle tracks the saved and sent
doors separately through up to three timeouts. Among 1,024 histories,
24 programs admit a wrong opening. Gamma reproduced all 24 and
proved the other eight impossible.

## Does this state still own a handle?

For an embedded `holds(Moved.right)` or `linear_live` witness, the [reader](../../../compiler/bin/model/witness-handles.mjs) walks the validated SQLite value using its generated wire schema. Type names marked linear in the checked source travel separately because that annotation disappears in TypeScript. The reader never imports the model's occupancy flags.

A `Some(None)` slot can be occupied. Its outer tag contains a linear handle whose own constructor happens to be `None`. An empty slot remains distinct. The [movement tests](../handle-movement.test.mjs) follow a handle into required storage, repack it under a new field and close it. They also remove just the handle from a schema-valid readback. The old answer no longer satisfies the formula. Presence establishes neither identity nor successful delivery.

## One input used more than once

For `x + "/" + x == "red/red"`, changing the left copy alone leaves the old right copy in the way. The [comparison probe](../../../compiler/bin/model/value-probe.mjs) records short appends during search. Holding the other words fixed, the total length determines how long each copy must be. The first copy gives a proposal. Rebuild the full text, then try that value on the ordinary program. Equal observed strings may come from unrelated fields. Only a committed run supplies evidence.

Run `node --test 04-bench/automatic/witness-replay/repeated.test.mjs`. The [controls](repeated.test.mjs) include empty words, combining characters, a three-part Unicode service reply and a test where two fields must change together. The single-substitution pass considers up to 32 pieces and 4,096 UTF-16 code units.

## Two fields in one label

If the ordinary model path has no replay, Gamma can [split a literal](../../../compiler/bin/model/text-splits.mjs) against the compiler's actual appends. For `x + "/" + y + "/" + x` the first and last slices must agree. A split may suggest multiple input fields, including copies saved earlier. Only caller data or reply payloads can change. The runner still supplies the attempt, timeouts and claims. A keyed task keeps its generated ticket ID.

The [test](repeated.test.mjs) compares nine patterns with every binary target of length zero through four. A guarded service reply can still reject the only proposed split. See `execution.text` for limits on a search that ran. It can miss a real violation when a previous handler transformed a field before saving it. A split alone says nothing about reachability or uniqueness.

## What the run establishes

The [compiler](../../../compiler/src/verify/witness_replay.rs) passes the formula from the checked AST and the generated client to the [worker](../../../compiler/bin/model/witness-replay.mjs). A different generated program cannot supply evidence. The [search](../../../compiler/bin/model/witness-search.mjs) uses at most 4,096 guided candidates, 1,024 alternatives, 32 model steps and 16 SQLite runs per witness. It samples the first 64 positive witnesses. By default, an absent example leaves the verifier verdict unchanged.

The [committed run](../../../compiler/bin/model/witness-store.mjs) uses hypothetical external replies and simulated time. A timeout consumes the full interval from adapter handoff. A normal reply must arrive strictly before that deadline. The [two-lane example](../lanes/README.md) needs a second generation. One read rejects, its 1 ms lease expires, the runner reclaims it while the sibling remains live, and success arrives 9,999 ms into that 10,000 ms attempt. The sibling really did time out. The two sends generated three adapter calls.

A lost write can leave a dispatched claim across two boots of the same file. A [local reply](../../../compiler/bin/model/witness-local.mjs) requires actual callers, a queue assignment, a compiled Writer and SQLite resumption. The host assumption accepts only an echo of one external answer on the original subject. The driver follows two requests through at most the first local answer. It cannot establish recipient honesty, durable external effects or survival of a real process kill.

## Reproduce

```sh
bench=04-bench/automatic/witness-replay
node --test "$bench/probe.test.mjs"
work=$(mktemp -d)
node "$bench/corpus.mjs" "$work/reports"
```

This [corpus](corpus.mjs) supplies 35 witnesses across 13 programs. All 35 matched the projected paths and original conditions in the local run. Four required reopening a database, two reclaimed a read, seven involved a local peer. The [tests](probe.test.mjs) also include an impossible state with a shared public label, a valid answer reached by changing a repeated input, a changed view at readback, a missing Writer and a blocked send. Each case illustrates a distinct reason for keeping model, source and execution results separate.
