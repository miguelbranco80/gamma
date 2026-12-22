# Which request got its answer?

> To reproduce the commands including `replies.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/README.md) at `374f09b4`. The rebuild retired those review scripts.

The desk starts with two live returns `[A, B]`. A timeout always retries A. If A times out first, the outstanding requests become `[B, A]`. If B times out first, they become `[A, A]`. A count of two loses both the order and the code on each request.

## Run it

Use Node 24, Cargo and Java with the [repository's TLC setup](../../scripts/README.md#tools). From the root run

```sh
npm ci
npm run tools:tlc
npm run build:compiler
node --test 04-bench/parallel-replies/replies.test.mjs
```

The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/replies.test.mjs) writes disposable modules and checks the full labelled graph from TLC. It includes cases where TLC **must** find an error. The reference programs are [returns/parallel](../auto-holdout/subjects.mjs) and [crates](../automatic/crates.gamma).

| One launch | Saved program, queue and answered bodies | Choices of slot and reply | TLC states with monitor | Transitions |
| --- | ---: | ---: | ---: | ---: |
| Returns | 7 | 24 | 141 | 1,004 |
| Crates | 19 | 87 | 484 | 5,292 |

## Will the queue finish?

From the root, use a new output directory for each invocation.

```sh
compiler/bin/gamma verify 04-bench/automatic/crates.gamma --automatic --out gamma-reports/ordered
compiler/bin/gamma review 04-bench/automatic/crates.gamma --brief
node --test 04-bench/parallel-replies/ordered-automatic.test.mjs 04-bench/parallel-replies/ordered-fairness.test.mjs
cargo test --manifest-path compiler/Cargo.toml ordered_mutants -- --ignored
```

| Fresh program | TLC states | Reply choices | Peak live | Total writes in one run | Must finish under service? |
| --- | ---: | ---: | ---: | --- | --- |
| Returns | 16 | 72 | 2 | No finite limit | No |
| Crates | 31 | 201 | 3 | No finite limit | No |
| [Terminating example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/ordered-automatic.test.mjs) | 10 | 12 | 2 | At most three | Yes |

Here service means the oldest pending attempt eventually gets a reply or
is cancelled by entry. It can be a timeout. [Lean checks the equivalence](lean/README.md)
between this assumption and eventual retirement of every attempt,
including arbitrarily many fresh retries. Every attempt can leave the
queue and the whole job can still run forever. To see the difference,
inspect `automatic.orderedWrites`, `automatic.fairActiveLoop` and the
request counts. `ANALYZED` means the automatic checks ran. It does not
require the answer to the completion question to be yes.

The [automatic model](../../compiler/src/codegen_tla/batch.rs) covers
a single fresh machine and state version, one remote write operation
with unit replies, and two to four launch writes. Each handler uses
straight-line copies, constants, records and direct moves. It can ignore
a reply. A stay consumes the selected position before appending at most
one write. Entry retires all siblings before appending up to four.
TLA+ numbers positions from one. The last action and a retry bit keep
identical retries visible. This model tracks order and counts. It
cannot identify the remote job represented by each message.

Branches, helpers, timers, caller events, lanes, local operations, bound
IDs, cutoffs, keyed closes and owner checks stay outside this fragment.
Ordinary contract verification still reports `E0804` for these overlaps.
The restriction also applies to automatic review of such a program with
a declared claim, even though automatic review normally omits claims.
The separate decision checks below can still supply evidence.

The first TLC run checks safety and exports a graph. The second checks
whether a terminal state is inevitable under service. Both runs must
exhaust the same numbers of states and edges. A counterexample must
follow the first graph, return to the stated point and satisfy the
fairness rules along its cycle. See `BatchTerminal.log` and the matching
configuration. [The archive reader](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/ordered-writes.mjs)
also checks the generated queue equations and compares every slot with
the [decision graph](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-control.mjs).
The [tests](ordered-fairness.test.mjs) challenge which events count as
service. Removing a retry can leave a nonterminal state with no work,
which is a deadlock independently of any fairness assumption.

## Does every start have the same queue rules?

Run these from the root with the [review tools](../../scripts/README.md#tools). The second command also checks [completion](#will-the-queue-finish).

```sh
node --test 04-bench/parallel-replies/batch-control.test.mjs
compiler/bin/gamma review 04-bench/automatic/crates.gamma --out gamma-reports/crates
```

Every successful crates launch queues three requests. When either timeout or crash commits, the other requests stay in order and one new request goes to the back. Any `Loaded` answer retires all siblings. The next state starts over with one fewer request. There can never be more than three live at once in a fresh run. The total number of sends can keep growing.

The [projection check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/batch-control.test.mjs) accepts the compiler's
map of arithmetic terms to local names. It checks the shape of the map
and ignores the spellings when computing queue actions. The same test
puts two possible exits under a named condition and changes one
entry into a stay. This must still stop the proof.
A handler marked `openGuard: true` admits both outcomes in the
scalar analysis. The queue graph checks every exit anyway. It accepts
that exact marker, rejects malformed values and still fails if the
two exits disagree on queue actions.

Look at `evidence.writeBatches.control` in `report.json`. For a [small class of programs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-requests-received-an-answer), [review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-control.mjs) compares **all** exits from each handler. Their state, entry versus stay, and number of sends have to agree. A stay consumes one live slot and adds at most one. An entry drops all outstanding attempts before queuing up to four. This gives a finite graph even if data values vary without bound. For every reachable tag and queue length it tries each position and reply tag. A node may be idle without being terminal.

Returns has three nodes and nine choices. Crates has four nodes and eighteen choices. Review checks each concrete decision in the sampled graph above against these rules, including the order of surviving commands. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/batch-control.test.mjs) also run SQLite with repeated and distinct arguments. Deleting a branch only exercised on another input must break the proof.

Only successful launches and committed decisions count. The graph allows hypothetical decisions. It supplies an upper bound even if some replies can never arrive. It does not identify the body that was retried, guarantee that a commit succeeds, or say how many writes reached a recipient.

## What happens when both loans have the same code?

Run `node --test 04-bench/parallel-replies/origins.test.mjs`. Call the original loans A and B, or the crate labels amber (A), blue (B) and coral (C). Give the second loan a `Filed` reply first. The machine closes A, cancels the request for A and sends another request using B. Give that one a `Filed` too. Both loans are closed even though only requests from B received ordinary answers.

| Program | Positions and reply choices tried | Which origins can have ordinary answers at completion? |
| --- | ---: | --- |
| Returns | 24 | AB or B |
| Swap the saved loans after timeout or crash | 36 | AB, A or B |
| Crates | 87 | ABC, AB, AC or A |

The [independent test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/origins.test.mjs) follows hand-written rules. It starts a fresh SQLite instance for a shortest path to each situation, followed by each possible slot and reply. It checks payloads, saved values, timeout lengths, attempt settlement, cancellation and the remaining queue. A second ordinary build adds a label when each resource is created and reports that label on sends and closes. These extra fields let us see equal-valued loans separately.

Across the plain and labelled programs, 414 runs agreed with the rules. A deliberate change to the retried loan was invisible with equal codes alone. Distinct codes and the labelled build exposed it. Delivering to the wrong slot instead was visible even with equal codes in the plain build. The replies are injected. The experiment leaves timing, real crashes and recipient outcomes open.

## Which request always gets a reply before completion?

Run `node --test 04-bench/parallel-replies/batch-origins.test.mjs`. In the [review above](#does-every-start-have-the-same-queue-rules), look for this line.

```text
Every fresh run reaching Aboard received Loaded for a request with stamp = "amber".
```

[Review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-origins.mjs) derives all the rows in the table above from the original programs. It needs no extra labels. For returns, every completed fresh run has a `Filed` for a request built from `start.second`, even after arbitrarily many retries. Swapping the saved loans removes that guarantee.

For each field in the generated layout, Gamma follows direct copies of launch inputs and literals through the saved state and every live request. It keeps those sources in order. Each ordinary answer adds the source of that request to a set, even if the handler ignores the answer. Timeout and crash tags leave the set alone. It compares the sets across **all** terminal nodes. Without a terminal node it reports no required answer.

See `evidence.writeBatches.control.origins`. Numbers index the `bodies` table from zero. The entry `required` lists sources seen in every terminal answer set. Review checks the graph against all the choices from the sample, allowing equal values to hide a difference in sources. A computed field, disagreeing branches or a graph beyond the budget can leave this check open.

An input label says which value was copied. Two different resources created with the same argument can still have the same label. The graph covers successful decisions and can include hypothetical paths. It cannot say a run will finish or what happened to a request at the remote service.

## Did the reply close the handle that supplied the request?

Give both loans the same code. Suppose only B gets two `Filed` replies.
The first closes A and the second closes B. We can now say which object
was used even though inspecting the two requests would tell us nothing.

Look under `evidence.writeBatches.control.handles`. Name an allocation by
its initial position in `slots`. The first has index zero. An entry in
`required` means that every completed run contains an ordinary reply to
a request made from a field of that handle. An entry in `matched` means
the handle itself closed on such a reply in every completed run.

| Program | Always answered | Always closed on its own answer |
| --- | --- | --- |
| Two loans | B | B |
| Exchange their places on retry | Neither | Neither |
| Three crates | A | A |
| Send A again as A closes, with no retry in the second state | A | Neither |

Read `endings` for the full sequences of pairs. In the last case the
pairs can be B closing A, then A closing B. If there is no ending, both
lists are empty. A result about completed runs does not imply completion.

[The analysis](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-handles.mjs) follows up to
four launch constructors through direct moves, saved positions, field
reads and unconditional closes. It checks every decision in the sample
against a private build, including copies made by validators. The normal
build still erases unkeyed closes. A branch, rebuilt handle or large graph
can leave the check open. The field, value and attempt may change between
sends. A field may have been read before the handle closed. This cannot
establish what the recipient did or which relationship the application
needs.

Run `node 04-bench/parallel-replies/handle-matrix.mjs` from the repository
root. The [matrix](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/handle-matrix.mjs) checks 128 variants against rules
written separately. Four always answer a particular handle but can close
it on another handle's reply. The [SQLite test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/origins.test.mjs) also
runs 210 paths with explicit identity labels, plus a path with 257 retries.

### Does that still hold on retry?

Try changing `stay First(s)` to `stay First { a: s.b, b: s.a }` in the
[loan example](../auto-holdout/subjects.mjs). If every reply is `Filed`,
the original B must close on a reply to a request made with its code.
Allow `TimedOut` first and a reply for A can close B.

[Review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/handle-answers.mjs) compares the
terminal histories reachable with ordinary replies alone to those
reachable with every reply kind. `withoutFailures.matched` and `lost`
list the original handles with that guarantee and those that lose it.
In 48 of the 128 variants at least one handle loses the guarantee.

Read `example.path` in the JSON or the queue positions in the full text.
The first position in the text means the oldest live request at that step.
After each reply the positions can change. The path explains a lost
guarantee if there is one, then any required answer without a matching
close, then any mismatch. The shortest such path in the graph can
include a hypothetical timeout or recovery.

### Did the worker really close a different handle?

For a lost match, `handles.execution` looks for a timed run. Review tries
the model sequence first, then searches for a path to the same terminal
state where the same original handle closes on another's answer. On each
path it claims the whole group, waits for a timeout or reopens the SQLite
file for a crash. A restart visits the abandoned attempts in order.

In the swap example, attempt 1 times out at three seconds. Attempt 3 uses
A's code, answers and closes B. Attempt 4 closes A. Give the first request
seven seconds instead and attempt 2 times out first. The reported slot
and the attempt ID can differ after a retry.

Of the 48 losses above, SQLite replayed 16 on the model path and 32 on a
different path. See `samePath`. In a [separate control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/origins.test.mjs),
only recovery swaps the saved loans. Abandon two requests and one restart
swaps twice. The model permits a single swap, but the search leaves the
example open. Let a timeout first drain one request and the worker can
replay the loss after a restart.

[Replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-idle.mjs) compares two fresh files.
The ordinary and observed builds must agree on each claim, commit, saved
state, cancellation and ending. The private build also checks which
objects supplied the requests and closed. This uses simulated service
answers and time. An open result neither validates nor rules out a path.

## What can we assume about progress?

A request is retired when it is answered or when re-entry cancels it. TLA+ can mark any pending attempt, then follow its position. The mark never passes to a replacement. If the oldest request is still pending, assume that eventually it gets an answer or some answer causes re-entry. With this assumption, **every marked attempt is eventually retired**. Each time the head answers, the mark disappears or moves one position closer to the front. New requests join at the back.

Let the service keep answering *some* request instead. TLC finds a cycle where the second keeps getting answered and replaced while the first waits forever. The opposite mistake is requiring the oldest to receive an answer even after it has been cancelled. A test with repeated re-entry shows which run that would exclude.

Even with the first assumption, timeouts can go on forever. TLC also finds a completed batch missing an ordinary answer for a distinct starting body. The [SQLite comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-requests-received-an-answer) reproduces two completion paths. Cancellation does not undo work at the recipient.

## What does review check with TLC?

In the [archived checkout](https://github.com/miguelbranco80/gamma/tree/374f09b4), `gamma review` ran a [TLA+ model](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/BatchAttempts.tla.in) derived from the handler rules for [supported queues](#does-every-start-have-the-same-queue-rules). It applies to all successful fresh launches. It retains the tag, queue length and a marked position. An attempt can be marked when it appears. The mark moves with that attempt or disappears when the attempt settles or is cancelled. Changing a bit on each decision distinguishes a repeated retry from inactivity.

`evidence.writeBatches.attempts` records the result. A `checked` result needs every [initial marking and transition](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-attempts-graph.mjs) to agree with the ordered survivors, including which actions count as service. If a younger request can replace itself, the stated assumption requires service of the oldest or cancellation through entry. Otherwise any continued service suffices because answering younger requests without retiring the oldest shrinks the queue.

| All starts | Marked states | Transitions |
| --- | ---: | ---: |
| Returns | 45 | 318 |
| Crates | 112 | 1,238 |

An `idle` result gives a path to a nonterminal queue with no work. It carries no progress guarantee. An `open` result can indicate a tool or graph limit. With `--out`, inspect `current/batch-attempts/` for the module, configuration, number-to-name table, TLC log and graph. Human text and the model count positions from one. JSON slot indices start at zero.

Run `node --test 04-bench/parallel-replies/batch-attempts.test.mjs`. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/batch-attempts.test.mjs) change the assumption, lose a position, require eventual completion and remove a retry. A low-level SQLite runner also holds attempt 1 open while 64 younger requests time out under overlapping pump calls. A 500 ms lease cannot recover a reserved local call. In the generated managed client the three-second deadline retires attempt 1, even with 64 shorter timeouts in the meantime. A late answer has no effect. Both tests use simulated clocks. The managed client still needs timers to run and commits to succeed.

## Can the queue really drain before completion?

Remove the retry in `First` in the returns example. Two timeout answers can leave both loans in the machine with nothing left to wake it. [Review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/batch-idle.mjs) first tries the exact slot and reply sequence found by TLC. If that sequence does not fit the deadlines or the worker recovery order, it searches for another schedule to the same empty nonterminal state.

The replay starts all new calls together and answers at the current time or the exact timeout. A simulated restart closes SQLite with the claims outstanding and reopens it with a new boot ID. The runner processes the old claims in order, including any cancellations caused by earlier replies. Each saved state, settlement, queue and wake decision must agree. Late replies must leave the stop intact.

A confirmed stop changes `review` to `FAILED` (exit 1). For these simple examples the automatic projection reports `E0807`. It can choose a different sequence from the marked-attempt check. Inspect `evidence.writeBatches.attempts.execution`. The `samePath` flag refers to the positions and tags in the TLC path. A different schedule confirms a real stop in the same state and leaves the original path unconfirmed. A search miss within 512 situations and 48 decisions leaves the question open.

Run `node --test 04-bench/parallel-replies/batch-idle.test.mjs`. With equal deadlines both requests time out at three seconds. With the second due earlier, SQLite stops after the reverse order. In a third case one worker replacement settles both requests even though the machine ignores those crash replies.

## Where the single-launch evidence comes from

1. [Build decisions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/parallel-replies/model.mjs) from the ordinary and close-observing builds. Each row gives a saved state, reply tag, destination, entry flag, new commands and observed closes. Commands with the same body can have different timeouts.
2. [TLA+](Replies.tla) chooses a position and applies the row, removes the answered attempt, cancels siblings on entry and appends new requests. The model records the action, changes a bit even on an identical retry and counts sends up to five.
3. [Audit the graph](audit.mjs) against the [separate explorer](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/write-batches.mjs). Check every initial marking and each successor, including the chosen slot when two commands are identical. Both paths use the Gamma compiler. This checks the translation and its relation to execution. It assumes the compiler implements the source correctly.

The input is one sampled start with a complete exploration under the [batch restrictions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-requests-received-an-answer). The monitor covers logical reply decisions. It cannot establish delivery, successful commits, physical crashes, externally applied effects or which real-world object an equal string names. The [automatic projection](#will-the-queue-finish) has its own restrictions.
