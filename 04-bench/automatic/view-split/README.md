# Can one locker state become two?

The [original pickup service](../../auto-holdout/field/pickup/app.gamma) enters `Tracing` if the locker times out or the worker loses the answer. It reads the locker history in both cases. A maintainer wants operators to see which recovery route an instance took. The [edit](pickup.gamma) splits that state into `AfterTimeout` and `AfterCrash`.

**A customer watching the declared view sees the same behavior. An operator reading the worker state sees the change.** On both histories SQLite records the same three calls in order and the customer sees `Working` until the receipt arrives. The tests also cancel during the history read. The acknowledgment exposes the new state name even though the displayed answer stays the same.

## Reproduce

From the root with Rust, Cargo, npm and Node 24.3 or later in the 24 series, run `npm ci` and then

```sh
npm run build:compiler
bench=04-bench/automatic/view-split
old=04-bench/auto-holdout/field/pickup/app.gamma
node "$bench/probe.mjs" "$old" "$bench/pickup.gamma"
node --test "$bench/replay.test.mjs" "$bench/machines.test.mjs"
```

The [probe](probe.mjs) reports `freshViewEquivalence` with five nonterminal pairs, including both partners for `Tracing`. It also proves the reverse merge. This is an opt-in experiment. It does not participate in `refine`, `compat` or `review`.

| Observation | Original | Split |
| --- | --- | --- |
| Public view during a history read | `Working` | `Working` |
| Worker state after timeout | `Tracing` | `AfterTimeout` |
| Worker state after a lost answer | `Tracing` | `AfterCrash` |
| Terminal result on a matching receipt | `Opened(slip)` | `Opened(slip)` |
| Can this program read a saved v1 `Tracing` row? | Yes | No |

The [runtime API](../../../runtime/src/types.ts) exposes raw state in `DurableAcceptance.state` and `MachineSnapshot.state`. A caller can also inspect `runner.getState()`. The [SQLite controls](replay.test.mjs) read all three. They reproduce `ProtocolError` when `db.upgrade` tries to open a saved `Tracing` row under the new program. [Ordinary decision equivalence](../../../compiler/README.md#checking-equivalent-decisions) remains unverified and `compat` rejects this deployment.

## What the proof covers

Start fresh with the same valid inputs, clock readings, deliveries and attempt IDs. The [compiler experiment](../../../compiler/src/refine/normalize/projected.rs) pairs the destinations of the same branch in each program, starting at initialization. For each pair it follows every corresponding event and both continuations of each test. Even a branch that never runs must match. A loop back to a known pair needs no further expansion.

Each pair gets one common tag in two proof copies. The compiler copies the payload declaration, handler and every view arm for that pair. The two copies of `Tracing` retain the original behavior on both routes. The compiler then rechecks and lowers both complete programs, including executable guards. It requires identical generated code after these substitutions and diagnostic location cleanup. The probe binds each original to a separate ordinary build by digest.

This establishes a step-by-step argument. Both initial decisions produce matching work and reach paired states with equal data. From any such pair the same next input again yields matching work and a paired state, or the same terminal tag and payload. Ordered sends, cancellation, emissions, entry versus stay, timers, deferral and every declared view remain in the comparison. A hidden terminal field still has to agree.

An incorrect cancellation handler illustrates why matching a display once is insufficient. Returning to `Releasing` still shows `Working`. That entry retires the history call, so its answer never opens the locker record. The runner is stuck. Another mutation delays the wake by one second despite matching displays. Both fail the proof.

The [small machine test](machines.test.mjs) checks the compiler plan directly. It compares a fixed two-state machine with every fully reachable three-state transition table on two inputs under two ways of labeling the views. Six state pairs are possible. A shortest input that distinguishes the views visits no pair twice, so checking all prefixes through length five suffices. On these 864 comparisons the independent answers agreed with all 444 proofs and 420 refusals. A separate pair of cycles used 110 pairs. A concealed terminal value change blocked that comparison.

This first check accepts explicit v1 machines with views. It excludes tasks, keyed services, imports and local ports. Missing partners, more than 128 pairs, unsupported dispatch groups and unmatched code leave the comparison unverified. A failed proof can reflect a conservative restriction. The argument trusts the compiler and these transformations. It makes no claim about raw nonterminal tags, migrations, traces, direct helper callers, static contracts, eventual progress or what an external recipient actually did.

## What if the view hides a terminal note?

A desk records a reference and a private note. The receipt shows the reference. Replacing the note with a constant leaves both declared views and the emitted notice unchanged. The acknowledgment, `client.get()`, `runner.getState()` and the SQLite row all expose the new note.

With [Java, TLC and Z3](../../../scripts/README.md#tools) available, run from the root after building the compiler.

```sh
bench=04-bench/automatic/view-split
node --test "$bench/displays.test.mjs" "$bench/display-review.test.mjs"
compiler/bin/gamma review 04-bench/auto-holdout/field/pickup/app.gamma "$bench/pickup.gamma" --brief
```

The locker comparison still exits 1 with `INCOMPATIBLE`. The [review tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-split/display-review.test.mjs) also check that changing just a hidden note leaves the stronger decision comparison `UNVERIFIED`. Look for `freshDisplayEquivalence` in `evidence.displayProof`. This [separate result](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/display-proof.mjs) cannot authorize an upgrade or earn `PRESERVED`.

The [additional rule](../../../compiler/src/refine/normalize/projected/display.rs) applies only to explicit v1 machines. Terminal states have no handlers. Every view must ignore a value before the proof can omit it. A view may read other fields directly. Passing the whole record to a helper blocks the rule. Only safe literals and direct reads of validated inputs or state qualify, with a plain `Bool`, `String`, `Int` or `Nat` destination. Arithmetic and refinements can prevent a commit even when the screen hides the result.

The two checked copies must still agree on completion status, terminal tags, all declared views, ordered work, timers, cancellation, deferral and executable guards. Assume identical valid inputs, deliveries, clocks and attempt IDs, with enough resources to serialize and store the values. Both programs can fail. No path or eventual completion is established.

The [SQLite controls](displays.test.mjs) vary the sources of two fields and an emission, then choose which fields to display. Across 108 pairs with nine inputs per pair, all 16 proofs agreed with the observations. Each of the 92 refusals had a concrete difference in this matrix.

## Does entering the same state change the answer?

The [radio station](../../aircheck/README.md#reconstructing-the-order) rejects the producer's own signature in `Open`. One version stays in `Open`. The other enters `Open` again. The generated `StepResult.entered` flag differs. The station still shows the same answer and queues the same work.

This [display proof](../../../compiler/src/refine/normalize/projected.rs) handles a narrow case. Both machines must have no timers or deferrals. The transition targets its own state with no payload. The compiler collects sends reaching each state, including at startup and in `stay` handlers. If either version can enter or stay there while issuing a request, the proof declines. On a fresh run, entering a state retires earlier work. Without a new send, there can be no pending request for reentry to cancel.

Read `evidence.displayProof.omittedEntryFlags`. The difference remains visible to direct callers. [The controls](displays.test.mjs) also exercise the rejected cases in SQLite. Reentry can move a wake from 2,000 to 2,500 ms or cancel a real request. [The CLI](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-split/display-review.test.mjs) keeps `REVIEW` for the radio-style edit. A proof about the screen cannot certify identical internal decisions.
