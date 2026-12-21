# What can Gamma check on its own?

[One program, three answers](../../03-designs/verification-evidence.md) explains what comes from the control model, an inductive proof and a running worker. [Try equivalent rewrites](#does-an-unused-line-change-the-answer).

How much can a maintainer learn about an unfamiliar program with just the executable source? The reference point is `5a59ac6`. Four kinds of information have different costs.

| Input | Question | Example of a limit |
| --- | --- | --- |
| Implementation alone | Can a reply be ignored, a timer disappear, a resource leak or work stall? How many sends can one run request? | Counting requests tells us nothing about what the recipient applied. |
| Language semantics | Which request owns this reply? Which value did we authorize? | Equal strings can stand for unrelated resources. |
| A service's reusable promises | What follows if that recipient remembers an operation key? | A declaration cannot make a remote write atomic. |
| Previous implementation | Can a client tell the two versions apart? | An intentional change is also a difference. |

Track restart and redelivery separately. Test the host and recipient as well as the decision code. An independent example that observes two durable writes is stronger evidence than two outgoing calls. Report observed changes separately from violations. An inconclusive check and an unsupported program both need visible results. A successful run over a finite model only covers that model.

For each proposed check, use controls that should succeed, edits with known consequences, and examples withheld while writing the analysis. Keep the first result before tuning. A useful result tells the reader where to look, which assumptions mattered and how to reproduce it. Check independent owner files in the ordinary verification job.

[Three stock counts](../depot/README.md#which-vote-did-four-readers-miss) exposed a wrong witness. Both short readers flagged two of fourteen faulty versions. With full reports both new readers flagged thirteen. Even the full report gave the same bytes for a false witness and four matching rewrites. [A repeat on the checked vote rules](../depot/README.md#could-two-new-readers-identify-the-witness) separated all fourteen. Both new AI readers still had to search through 166–177 lines per report.

[Which lane finished first?](timing/README.md) compares a first review of a sprint timing service with a review against its previous version. It also shows why [excluding every matching state](witness-source.test.mjs) is stronger than eliminating one bounded trace.

[Can a state split preserve the public view?](view-split/README.md) tests a refactor where two different recovery states still show the same answer. See the failed upgrade of a saved row before drawing a release conclusion.

[Seven original examples](answers.md) exercise the executable code independently, including the extra millisecond that changed a recipient's answer to a repeated debit.

[The volunteer coordinator](../litter/README.md#first-reading-at-0aa5f9a) tested the checks after [the second grain reading](../grain/README.md#second-reading-at-0aa5f9a). Both new readers flagged three of ten changes against the organiser's brief. Comparing with the original exposed all ten. A phone service that saved one extra team had identical Gamma source. After improving the checks, [both fresh readers](../litter/README.md#second-reading-at-8e06e09) found all ten on the same problem. Neither could certify a match.

[The wildlife camera](../wildlife/README.md#first-reading-at-4f729ec) gave two fresh readers just two of fourteen Gamma departures. Comparing with the original exposed all fourteen. The host saved the wrong episode in a separate control with identical Gamma input.

[The radio station](../aircheck/README.md#first-reading-at-830de3c) tested the reviewer that exposed every Gamma departure on the second camera reading. Here both readers found four of eleven. Six mistakes shared the very same report with five matching edits. Comparing releases exposed all eleven. [Two new readers](../aircheck/README.md#second-reading-at-2aff719) flagged eleven each after tuning. At that revision adding recovery still hid the same six mistakes.

At `2aff719` [the tint bench](../tint/reading.md) exposed six mistakes that produced exactly the same review as six matching edits. Both new readers found seven of thirteen. The full evidence already included the exact threshold and release conditions. A comparison marked eleven changes and two incompatibilities. [Checking the inner decision](../tint/reading.md#two-unchanged-results) now proves six of seven matches, up from four.

[The robot desk](../sprint/README.md#second-reading-at-1877d99) went from six to fourteen of fourteen known departures per reader with no false alarms. Both readers still asked what happens when the worker loses ownership of a score before it reaches the board.

## Reading a review

[The observatory](night-plan/README.md) runs seven programs against the scheduler's own SQLite ledger. Requiring one extra minute only on a direct grant sends three good allocations to the desk. Putting the catalogue identifier in the filter field loses twelve slots even though the worker judges every honest receipt correctly. [Comparing to the earlier program](night-plan/README.md#what-if-both-routes-lose-the-same-check) exposes a missing proposal check shared by both paths.

[Can Gamma guess which receipt checks you meant?](receipt-study/README.md) In the second trial, the two suggestions were both wrong. The one missing guard was left out. The ranking experiment runs separately from `gamma review`. Even a good example of two different identifiers needs an explanation of what those identifiers represent. A separate [four-run comparison](receipt-study/README.md#does-one-route-accept-what-the-other-refuses) isolates an existing requirement on only one path. [Every pair of decisions on two flags](receipt-study/README.md#two-flags-and-every-pair-of-rules) tests whether the approach can find every such distinction in a finite family. [Three sensors](receipt-study/README.md#can-two-flags-at-a-time-explain-three) show why checking the fields in pairs can miss an entire condition. The [public comparison](receipt-study/README.md#what-if-the-two-answers-never-agree) can also rule out any shared display.

Try the [parcel desk edit](../../FIRST_15_MINUTES.md#minutes-610--make-a-mistake) with `--brief`. A fresh comparison can prove two decisions equal even if both reject the caller. The comparison leaves external policy and outcome files to `verify`. A guarded SQLite failure names the step that failed. The line that suggested the test can be a different expression in that step. A sampled decision can also fail with guards omitted, before any SQLite check.

For two files, read the comparison first. A line marked `source` can signal a lost proof. A line marked `model` is about modeled paths. An example under “Within the candidate alone” varies inputs or timing in **one** version. It can appear when comparing a file to itself. Run `gamma review` on that file alone to see the example, or inspect `--json`. With `--recover` the short report prioritizes repeated writes where a missing reply can prompt a read.

After building the CLI with the [verification tools](../../scripts/README.md#tools), run from the root.

```sh
compiler/bin/gamma review 04-bench/exp4-payments/payout-v2.gamma
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --recover
node --test 04-bench/automatic/review.test.mjs
```

In the first report, the approval and the bank receive the same order, the permit comes from `Granted` and `Bank.lookup::NotFound` can repeat forever. In the second, a bank call requires approval and both checks. The retry limit and the distinct body limit answer different questions. Neither report judges the business policy.

Use [two releases](../../compiler/README.md#reviewing-a-program) to see which of these facts changed. The [controls](review.test.mjs) omit a prerequisite, change a payment field, invert a guard, change a deadline, remove a bound, swap two saved fields and exercise an equivalent calculation. A sample without a difference cannot pass as proof. See the receipts and declared limits in `--json`.

[Two later readers](../exp9-field-recalls/README.md#what-was-hidden-on-the-screen)
could tell when the screen hid a saved ticket. The [reader trial](reader-trial.mjs)
compares exact report text, instructions and votes for each version.
The compiler received only the application, or two applications for
a release comparison.

### What happened to the second notice?

In the [equipment recall trial](../exp9-field-recalls/README.md#what-a-reader-could-tell-at-b61e3e2),
the older release deferred a notice. The new release stopped deferring.
The important question is whether it handled the notice immediately or
ignored it. To see both, compare `65c1` and `8db1` with the original.

```sh
tmp=$(mktemp -d)
node 04-bench/exp9-field-recalls/recipe.mjs export "$tmp/app"
for id in 65c1 8db1 a43e; do
  compiler/bin/gamma review "$tmp/app/original.gamma" "$tmp/app/$id.gamma" --brief || test "$?" = 1
done
node --test 04-bench/automatic/paired-brief.test.mjs
```

For a replayed difference in deferral, `--brief` names what the first
decision did with the public event on each side. The comparison checks
the generated handler table at the previous state. The short trace can
show small caller payloads. If the sequence does not fit, only the event
names appear. This is a fresh decision comparison with simulated replies.
The [tests](paired-brief.test.mjs) run the histories separately through
SQLite, including the reply that releases the queue.

In `65c1` the first difference used notice 100 twice. A second replay
shows that the shop also ignores 101 while searching for 100. In
`a43e` the first example uses zero, which is valid Gamma data. A
second replay starts with 1, supplies a crew response and repeats 1.
Only the new version has a second pending order.

The [search](../../compiler/bin/model/compare.mjs) retains the first
difference. It can spend one remaining revisit and up to five more paired
decisions on a nearby number. It tries splitting a repeat while waiting
or repeating a nonzero value after a reply when the first change was at
zero. A fresh build must reproduce the second difference independently.
An omitted example says nothing about whether such an input exists.
Neither replay decides which numbers a shop actually accepts.

### Which decision produced that answer?

From the repository root with the [review tools](../../scripts/README.md#tools), try the parts counter.

```sh
compiler/bin/gamma review 04-bench/depot/packet/baseline.gamma --decisions
node --test 04-bench/automatic/decisions.test.mjs
node 04-bench/automatic/decision-audit.mjs "$(mktemp -d)/reviews"
```

Start at `Recount`. A repeated badge leaves the count alone. If a third count agrees with the second one, look at `sent.witness`. The request must name the second counter as witness. A test changes that field to always use the first counter. It then compares each rule with what SQLite queued for counts 41, 43 and 43. A separate adapter returns an unrelated ticket. The same correct decision copies the wrong ticket onto the screen.

The [decision view](../../compiler/bin/model/decisions.mjs) puts the public read next to its state. `start` means the opening arguments, `input` the current event or reply, `saved` the old state payload, `next` its replacement and `sent` the queued request. Read an `else if` chain in order. Independent `if` rows carry their own full conditions. An ignored caller needs separate evidence. A reply marked `Outcome only` can establish a destination or read while leaving other effects open.

This mode shows one file on fresh committed steps and successful reads. Guards can reject an entire step. Replayed inputs can change the result again within one transaction. A queue entry does not guarantee delivery. For a migration, recovery trial, failed review, detailed assumptions or all uncovered cases, use the ordinary report. Add `--out NEW_DIR` to retain the evidence.

On 52 existing programs at `5d383be`, the [audit](decision-audit.mjs) compared the original reports and the new formatter against the same JSON. It checked the generated program digest again on reload. The full reviews totalled 6,164 lines, the new view 1,582 (median 27) and `--brief` 492. The checked evidence included 52 starts, 124 complete caller or alarm rules and 39 read versions. Some programs have no public read. A total for explicit handlers excludes ignores, deferrals and service replies. Run the audit on a new directory or append `--saved` to rerender an existing one.

In a [blind census trial](../field-trial/README.md#could-a-reader-spot-the-wrong-count), each of two AI readers using this view flagged all fourteen departures from a written brief. Each reader with just `--brief` flagged six. The reports supplied the checked decisions. The brief supplied which count the atlas should keep.

### What happens if I call while it waits?

```sh
compiler/bin/gamma review 04-bench/exp9-field-recalls/main.gamma --decisions
node --test 04-bench/automatic/caller-deferrals.test.mjs
```

In `Sending` and `Checking` both `Move` and `Notice` wait for the next
entry. In [edit 65c1](../exp9-field-recalls/README.md) a notice in
`Checking` disappears. Both deliveries can return `accepted` with the
same state. An ignored input advances the revision. A deferred input
joins the queue without advancing the revision. An explicit handler
that stays in place gets its own decision rule.

For standalone machines the [direct input check](../../compiler/bin/model/caller-deferrals.mjs)
compares the source inventory with the generated dispatch switch and
its metadata. It recognizes the current generated form only. A credited
cell also needs a fresh SQLite history with a new caller ID, committed
response, receipt, inbox, work and a duplicate delivery. Unreached
cells stay open. This covers valid, committed direct calls in a live
state. Entry can defer a buffered input again, and terminal entry
stops replay. It says nothing about eventual service.

### What exactly happened on a remote reply?

A [census](../field-trial/packet/baseline.gamma) submits a bird count. After an interrupted write the field desk looks up the original survey and species. Does the lookup get a new five-second timeout? In the [reading trial](../field-trial/README.md#could-a-reader-spot-the-wrong-count) the long report showed the submission timeout alone. Both readers withheld judgment.

```sh
npm run build:compiler
compiler/bin/gamma review 04-bench/field-trial/packet/baseline.gamma --decisions
node --test 04-bench/automatic/remote-rules.test.mjs 04-bench/automatic/remote-review.test.mjs
node 04-bench/automatic/remote-audit.mjs "$(mktemp -d)/audit"
```

Find `Atlas.submit::TimedOut` and `Atlas.submit::UncertainCrash`. Both queue `Atlas.find` with a new five seconds. The [client test](remote-review.test.mjs) changes only the lookup timeout to four. It checks both reports and what the [atlas adapter](../field-trial/atlas.mjs) actually receives, including after a lost reply and reopening.

The [inventory](../../compiler/bin/model/remote-rules.mjs) compares every explicit remote reply handler against the generated dispatch, even when the application has no public view. `evidence.remoteRules` counts each handler once. A complete rule checks the partition, every live destination, the stored fields, the ordered requests with timing and any newly armed timer. The [replay](../../compiler/bin/model/remote-replay.mjs) requires a real SQLite commit for each proposed case with the matching request and attempt. The example also checks the view. These claims describe successful decisions, with simulated external services. They leave the caller's intent, delivery and admission separate.

A [fresh-only rule](../../compiler/bin/model/remote-domain.mjs) uses an extra induction over the incoming transitions. For example, a pending budget check requires a live handle in payout. Starting from a saved image written by another version could break that implication. Otherwise an untried case stays open.

The [first audit](remote-audit.mjs) checked 320 of 359 handlers on 53 programs, including 86 without a public view. All 320 archived solver files reproduced their answers. The 389 SQLite histories include 47 reopens and four recoveries of one abandoned write with siblings still running. Thirty-five handlers needed a local peer. Four could run an earlier deferred approval before commit. The audit also accepts a [decision audit](decision-audit.mjs) directory followed by `--saved`.

### Which reply questions are still open in the historical programs?

At `7e6d9f4` the audit covered **2,893 of 2,899** questions on the
189 programs that compiled in [eight historical suites](../auto-holdout/README.md#run-all-eight-historical-suites).
Five were in states without a path from init on this release.
The other reply was explicitly ignored. All six remain open. Even
a program that gets stuck can return a perfectly predictable value
from its current state.

These are conditional field equations. The audit includes impossible
handlers and programs that fail other checks. A literal can answer
a field question without any proof of how a handler is reached.
Across these programs the 189 whole reads covered 1,194 state arms.
There are two more programs with deliberate compile errors.

After `history.mjs single` with `out` set as in the linked instructions, run

```sh
node 04-bench/automatic/reply-coverage-audit.mjs $(find "$out/single" -name app.gamma | grep -vE '/root/(776b5d|31e35e)/' | sort)
```

### What can a live reply tell us about the state?

Imagine two [map requests](remote-pending.test.mjs) arriving at
the same state. The first reply goes to `enter Loading(true)`.
That entry cancels the other request. Either request can win,
but no matching second reply can observe `true`. Change just
`enter` to `stay`. The other request can still arrive and finish
the work.

For each relevant Boolean or optional field, the [induction](../../compiler/bin/model/reply-outstanding.mjs)
asks whether any transition can leave a request live with the wrong
value. The first attempt allows any number of siblings, including
identical operations. If an argument depends on the reply consuming
the last live attempt, we must also prove that there can be at most
one such attempt. A second lane can have its own live request.
Only use the result when it eliminates a source possibility. Check
the surviving paths in SQLite with the actual attempts. Fresh
instances exclude state imported, migrated, restored or replaced
from another execution.

### Can the clock advance while the inbox drains?

A [gate](remote-same-clock.test.mjs) assigns a code and gives the
visitor seven seconds to use it. Earlier punches can be waiting.
If the reply commits at 75 ms the code runs out at 7,075 ms. A
punch replayed during that commit cannot already be late.
A new punch at 7,075 ms can be.

[The proof](../../compiler/bin/model/remote-same-clock.mjs) connects
the exact clock, start values and saved fields of the two decisions.
A stay cannot queue work. A timed re-entry can consume an input and
re-arm the timer at the same due time without cancelling outstanding
work. After a change of state the remaining inputs can only be ignored
or deferred. The check needs a single buffered kind and complete
scalar rules. It exercises every remaining caller exit in SQLite.
Removing the clock equality lets the solver exhibit an expiry.

First try preserving the entire saved record. If that fails, compare
two copies of the caller. One sees the reply's original record. The
other sees arbitrary values for every field that could be rewritten.
Keep the clock, start, caller input and preserved fields fixed. Check
every route for a different choice. Recheck safety, exclusion of the
missing destinations and preservation of the stable fields on every
step. When this works, read assignments against the latest data.
An [inspection revision](remote-clock-updates.test.mjs) can change
before a later scan sends it. A gate that replaces the very code
used for admission fails the second proof too.

```sh
node --test 04-bench/automatic/remote-pending.test.mjs 04-bench/automatic/remote-same-clock.test.mjs
node --test 04-bench/automatic/remote-clock-branches.test.mjs 04-bench/exp12-transfer/reply.test.mjs
node --test 04-bench/automatic/remote-clock-updates.test.mjs
```

An [inspection](../exp12-transfer/README.md#which-result-can-the-queued-scan-change)
can finish immediately when the van is full. An early scan replayed
on the other branch cannot finish by expiry at that instant.
[Exclusions](../../compiler/bin/model/remote-fifo-exclusions.mjs)
now attach to one branch of the reply. A third branch could even
allow another caller to reach that same state. The
[test](remote-clock-branches.test.mjs) checks all three possibilities.

### Why could the review miss a reachable reply?

A [print desk](../auto-holdout/dispatch/README.md#reaching-the-booking)
can be changed to require quotes from *both* shops. By the time
a booking receipt arrives it can be hard to see that dependence.
The original search used its 1,600 decisions without reaching all
the receipt cases. A [second search](../../compiler/bin/model/event-witnesses.mjs)
followed the saved fields backwards through the earlier conditions
and reached all 11 handlers in 43 decisions. A stay can also send
a request without changing the saved fields. Keep that candidate too.
All proposed histories still have to reproduce the outstanding
request, its settlement and the visible result in SQLite.

A different problem has the same initial symptom. Some handlers
cannot run from a fresh start. The review keeps the original count
of questions and explains two kinds of missing answer in
`evidence.replyCoverage.answers`.

* `disconnected` means the handler state has no path from init
  even allowing every source exit. A declared alarm in that state
  need never be armed. This says nothing about an imported state.
* `ignored` means the state ignores that reply. The runtime can
  settle the attempt while the workflow remains stuck. The report
  also says when the state has no path from init.

Both remain open. A possible path alone establishes neither
reachability nor an answer. A failed search alone establishes
neither disconnection nor a defect.

```sh
node --test 04-bench/automatic/remote-witnesses.test.mjs
```

### Who gets the receipt when another caller is waiting?

A [Writer](../exp4-payments/writer.gamma) handles `Storage.watch::Confirmed` for a batch of up to two payments. When it accepts the first receipt, it answers `Ledger.record` for the first payment. With another entry waiting, the new watch must mention that second payment. Looking only at the new queue would tell us nothing about who received the receipt.

```sh
npm run build:compiler
compiler/bin/gamma review 04-bench/exp4-payments/writer.gamma --decisions
node --test 04-bench/automatic/remote-peer.test.mjs
node 04-bench/automatic/remote-peer-audit.mjs
```

Look for `reply to Ledger.record`. `subject` is the original item and `answer` is the value passed back. The [field proof](../../compiler/bin/model/remote-peer-proof.mjs) checks both values and the position of the reply among outgoing calls. With the ordinary source the reply comes first. The test moves it after the new request and checks the new order. The [client and Writer](../../compiler/bin/model/remote-peer-writer.mjs) run together in SQLite. Checking includes the assigned callers, waiting items, actual local delivery and resumed state.

The [audit](remote-peer-audit.mjs) covers 35 explicit remote handlers in two versions of the payment task, the ledger Writer, the publisher and its indexer. Across 39 histories it observed five new local calls, four nested answers and four reopens. This brought the full 53-source count to 355 of 359. Each pair needs compatible builds. The external service and host validator are simulated. A production verifier could veto the same receipt. The [separate control](remote-peer.test.mjs) does so and checks rollback.

A Writer often reacts identically to a submission, a timeout and an interrupted attempt. The [formatter](../../compiler/bin/model/remote-rule-text.mjs) prints three or more consecutive replies together only for the same operation and complete checked effect at the same source line. Each reply keeps its own schedule, example and solver query. Emissions and buffered examples stay separate. For a large record the report lists the exact fields copied from one place. A change of source, a rename or an arithmetic operation interrupts that list.

Run `node --test 04-bench/automatic/remote-peer.test.mjs`. The [controls](remote-peer.test.mjs) split out a four-second watch on timeout and display a changed fee source on its own. The full JSON keeps the individual assignments.

### Does the reply state survive commit?

In [Payout](../exp2-payout/payout.gamma), both checks pass. The second reply enters `WaitingApproval`. If two approvals arrived while the checks ran, the first can fail validation and the second can release a bank payment in that same transaction. The public read still says `Pending`.

```sh
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --decisions
node --test 04-bench/automatic/remote-fifo*.test.mjs 04-bench/automatic/remote-commit*.test.mjs
node 04-bench/automatic/remote-audit.mjs "$(mktemp -d)/audit"
```

Read `before caller replay` as the immediate decision checked for every matching reply that commits. Read the indented SQLite lines as examples of the final commit. In the JSON, `claim.fifo.closure` lists possible destinations conservatively. [The replay](../../compiler/bin/model/remote-fifo-run.mjs) keeps the direct example, then inserts two distinct callers in a fresh store. It checks their order, the reply before replay, committed data, inbox, requests and alarms. A missing required example keeps the rule open. The [scheduler](remote-fifo.test.mjs) can finish with one approval still buffered. In [a third application](remote-fifo-controls.test.mjs) a confirmation cancels a quote before a worker can hand it off.

With these four additional rules the [audit](remote-audit.mjs) checked 359 of 359 explicit remote handlers across 53 programs, 102 without a public read. Rechecking the 359 solver files gave the same answers. Across 428 source exits, seven were excluded and the remainder split into 430 cases. The audit ran 434 direct histories plus eight with an earlier pair. Fifteen handlers depend on fresh creation. These figures say nothing about how often a handler runs in production. The values of individual fields at commit remain examples.

The [separate proof](../../compiler/bin/model/remote-commit-proof.mjs) in `commit` handles **any finite number** of earlier approvals on those four replies. For each, Z3 checks the initial result, every possible next caller and the stopping condition. It tracks the final state name, which earlier caller first entered a state, new requests that survive and which alarm is active.

- A payout check that stays in `Checking` leaves the inbox alone. Entering `WaitingApproval` starts a scan. If nobody enters `Paying`, the timer stays active. Otherwise the first approval that enters `Paying` queues the only new bank request. The timer is cancelled and later approvals are ignored.
- In the scheduler, `Done` and `Found` also start the scan. The first approval completes the instance and **leaves the rest buffered**. An empty inbox leaves the approval timer active.

This assumes a successful transaction, ordinary first-in first-out replay and cancellation of earlier work on entry. It says nothing about which signatures the verifier accepts or whether a bank executes a request. [Longer SQLite trials](remote-commit.test.mjs) go up to 67 callers. The audit repeats four extra solver files and runs two four-caller histories. [Changing the program](remote-commit-controls.test.mjs) to issue a request on a stay leaves final effects open. A disagreement with the store on the longer replay fails the check.

### Did we send the order we just saved?

The [recall program](../exp9-field-recalls/main.gamma) stores an
`Order` and sends an `Order` to the crew. Both can pass the type
checker while disagreeing about where the crew should go.

```sh
out=$(mktemp -d)
node 04-bench/exp9-field-recalls/recipe.mjs export "$out/src"
compiler/bin/gamma review "$out/src/7b01.gamma" --brief
node --test 04-bench/automatic/record-agreement.test.mjs
node 04-bench/automatic/record-agreement-audit.mjs "$out/edits" "$out"/src/*.gamma
node 04-bench/automatic/record-agreement-audit.mjs "$out/apps" $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

```text
Ready + Notice · Order values differed in one SQLite history.
Start → Move → Notice → Sending · request #1 at L37
next.yard = "yard-1" · Crew.dispatch.order.yard = "firstYard-1"
```

The [comparison](../../compiler/bin/model/record-agreement-proof.mjs)
uses a single occurrence of a declared record type on each side.
Every scalar leaf needs a checked equation. Different expressions
can still agree whenever this exit runs. A possible difference
must [replay](../../compiler/bin/model/record-agreement-run.mjs) on
a guarded build before the review shows it. The result concerns the
two outputs of a single decision before any further caller runs.
Ambiguous pairings, optional records and records assembled from
loose scalars can fall outside the check.

Across 55 repository programs, 34 of 179 outgoing sites in explicit
caller and reply handlers shared such a record. All 34 agreed.
The 23 recall variants contributed a separate 47 comparisons. Of
those, 45 agreed and two differed. `78f4` disagreed only on retry.
An [archive example](record-agreement.test.mjs) sends the previous
price on purpose. A difference leaves the review verdict alone.

### Which yard gets the next order?

In [equipment recalls](../exp9-field-recalls/main.gamma) a crew can issue
a ticket directly or report one after a search. Both replies put the
ticket into `Ready`. What happens before the caller gets control back?

```sh
compiler/bin/gamma review 04-bench/exp9-field-recalls/main.gamma --decisions
node --test 04-bench/automatic/remote-mixed.test.mjs
```

| Inputs waiting for the ticket | Yard of the new order | Inbox after commit |
| --- | --- | --- |
| Move to Hill, newer notice | Hill | Empty |
| Newer notice, move to Hill | Previous yard | Move to Hill |
| Move to Hill, old notice | No new order | Empty, the current yard is Hill |

These are [SQLite examples](remote-mixed.test.mjs). For each successful
reply, check two moves, two notices and both mixed orders against every
destination allowed by the [caller routes](../../compiler/bin/model/remote-mixed.mjs).
This takes seven histories per reply in addition to the empty queue.
A retained item must have its original payload and position. An event
deferred a second time is visible at the step call even when it drops
out of the public trace. For repeat inputs the two payloads can be equal.
Mixed orders must be tried both ways.

The 54-program [audit](remote-audit.mjs) checked 365 of 365 explicit
remote decisions, 440 direct histories and 22 with earlier pairs. All 365
decision certificates ran again in Z3. The two new rules establish the
reply assignments **before** the queue runs. They need a successful
commit, two payload-bearing caller kinds and at most one visit per item.
A missing destination example leaves the row open unless a separate
proof rules out that destination. A replay can encounter a rejected
request or a restart. These ordinary mixed trials exclude such prefixes.

### Which values survive a long queue?

On a successful crew reply the first notice with a number greater
than the completed order starts the next one. For example, given
order 5 and the following queue,

```text
Move(East)   Notice(4)   Move(Hill)   Notice(7)   Move(Lake)
```

the new order is 7 at Hill. The move to Lake is still buffered.
If no notice qualifies, all the moves take effect and no new order
is sent. The [decision view](../../compiler/bin/model/remote-prefix-text.mjs)
shows the calculation for an arbitrary queue.

```sh
compiler/bin/gamma review 04-bench/exp9-field-recalls/main.gamma --decisions
node --test 04-bench/automatic/remote-prefix.test.mjs
out=$(mktemp -d)
node 04-bench/exp9-field-recalls/recipe.mjs export "$out/src"
node 04-bench/automatic/remote-audit.mjs "$out/check" --files "$out"/src/*.gamma
```

The [position proof](../../compiler/bin/model/remote-commit-proof.mjs)
tells us which inputs remain. A [second proof](../../compiler/bin/model/remote-prefix-proof.mjs)
compares the saved values before the next input against the reply
and the most recent replacement. It checks that another replacement
restores that relation, a skipped notice preserves it, and the first
matching notice queues exactly the displayed arguments and timeout.
After the entry only deferral and ignoring are possible on these inputs.

Across 23 versions all 46 replies returning to `Ready` had this
calculation. For 38 we could also try two distinct moves before the
qualifying notice and repeat the first move afterward. The two
[other commits](remote-restart.test.mjs) in this audit enter a
different state on timeout or recovery.

The check assumes a successful transaction. It needs direct scalar
assignments and at most one replacement kind and one entering kind.
The same proof shape works in a meter that records the first level
**below** a threshold. If a skipped input changes a value, the
position proof can still stand while the value calculation stays
open. This says nothing about a later dispatch or service response.

### Why did no second order appear?

In [edit 7f9c](../exp9-field-recalls/README.md) the crew takes a new
order only while the recorded notice is zero. Every dispatched notice
is positive. Both successful replies store it. Earlier callers may
move the crew but they cannot reset that number, so none can queue a
second dispatch while replaying.

The [fresh proof](../../compiler/bin/model/remote-fifo-exclusions.mjs)
checks every route before the selected reply, including any earlier
copy of that reply, then allows any finite sequence of the deferred
caller kinds. A destination excluded in this second phase can be
omitted from the requested examples. Every ordered pair still needs
a committed SQLite example. The original conditional branches remain
in the report. See `fifoExclusions` and the extra solver block in
`remote-rule-*.smt2`. This applies only to fresh starts with this
program. Migrated, restored or replaced snapshots need separate checks.

```sh
node --test 04-bench/automatic/remote-fifo-exclusions.test.mjs
```

### What stays in a mixed inbox?

The [commit proof](../../compiler/bin/model/remote-commit-proof.mjs)
handles any finite interleaving of moves and notices in the recall shop.
It covers a receiver that handles each queued kind until an entry.
After that entry no handler for those kinds can run. The new state can
ignore one kind and defer another. Terminal entry stops the scan.

- With no entry, the shop finishes in `Ready`. It has consumed the
  whole queue and created no new request.
- The first notice that enters `Sending` queues the only new
  `Crew.dispatch`. Every later move and notice stays buffered in order.
- Change `Sending` to ignore moves, and the retained suffix contains
  only the later notices. Which positions survive is part of the proof.

Pick any one position in the original queue and its input kind.
The induction checks its membership before the scan, across each
possible step and at each exit. This treats repeated identical notices
as different positions. The order of surviving positions follows the
runtime's FIFO rule. The proof also tracks the first entry, the new
request and alarm ownership. It assumes one successful transaction,
with no intervening worker. These statements concern the state tag
and new work. Field values still need separate reasoning.

```sh
node --test 04-bench/automatic/remote-commit-mixed.test.mjs
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp9-field-recalls/main.gamma --out "$out/recall"
for f in "$out"/recall/current/remote-commit-*.smt2; do z3 "$f"; done
```

The [controls](remote-commit-mixed.test.mjs) change the solver step to
lose one item without changing the state or request. An induction
obligation fails. A store that drops or edits the retained suffix only
on four-input histories also fails. Independent histories up to 147
earlier inputs check the actual outgoing arguments and saved tickets.
The audit of 54 programs now includes six commit proofs and eight
extended histories.

### Can two waiting callers survive a crash?

```sh
compiler/bin/gamma review 04-bench/exp12-transfer/original.gamma --recover
compiler/bin/gamma review 04-bench/exp10-cue-meter/original.gamma --recover
node --test 04-bench/automatic/recovery-fifo.test.mjs
```

While the first read is outstanding, commit two different inputs in
order and kill the worker. [Restart](../../compiler/bin/model/recovery-fifo.mjs)
from a cold database. Reclaim the read, try the stale reply and use
the new worker's answer. A second cold copy can try a different answer.
Each must agree with its own uninterrupted run down to the order
seen by the generated handler, the saved state, views, caller receipts,
remaining inbox, timers and outbox. The expected claim generation
changes from one to two.

The original bike transfer used two interruptions and four cold runs.
An open inspection consumed the scans and could queue a hold. A closed
inspection left both scans stored. The [audio worker](../exp10-cue-meter/RESULTS.md#what-survives-a-queue-of-gestures)
used four interruptions and eight runs. Reversing the seek and jog
can change the final cursor. The check uses up to four spare slots
within the usual twenty interruptions. It needs a single initial
read and two callers deferred at time zero. It compares the first
retry with at most two simulated answers. It does not exercise
another interruption or simultaneous owners of the store.

### Which work survived a restart?

In [edit 8db1](../exp9-field-recalls/README.md) a lookup handles a
move but holds on to every notice. The [position proof](remote-commit-passive.test.mjs)
shows that this works on a queue of any finite length. A move is
consumed, a notice stays buffered, and neither starts work.

The [value proof](../../compiler/bin/model/remote-prefix-proof.mjs)
checks what stays fixed. The lookup carries the original serial
and notice. The display reads the last move in the queue, or the
yard before the reply when no move came in. One control also sends
the yard with the lookup. The pending request keeps its old yard
even while the new location appears on screen. A second control
handles channel changes while ignoring labels and keeping a poll
and an alarm live. For an alarm the due time must be representable.
SQLite commits at the last valid instant and rolls back one ms later.

This additional case allows a single direct request and a caller
that replaces fields without entering or sending. A second input
may be deferred or ignored. The check assumes a successful transaction.
A conditional update can still leave the saved value open.

A worker can die after sending an order and before the answer.
The [restart check](../../compiler/bin/model/remote-restart.mjs)
reopens a file-backed SQLite database. It checks the caller replay
and newly pending lookup at commit, then lets the new worker claim
the lookup. `trial.outbox` is the image before that claim.
`trial.recovery.after` records what followed. Work cancelled by an
earlier caller must never reach the second worker. This schedule
covers a single abandoned write. Several ambiguous requests require
other schedules.

```sh
node --test 04-bench/automatic/remote-{restart,commit-passive}.test.mjs
out=$(mktemp -d)
node 04-bench/exp9-field-recalls/recipe.mjs export "$out/src"
node 04-bench/automatic/remote-audit.mjs "$out/audit" --files "$out"/src/*.gamma
```

All 23 recall programs together had 138 checked reply handlers,
302 earlier caller pairs including four recoveries, 48 final commit
proofs and 122 longer histories. Six missing destinations were
[excluded by proof](#why-did-no-second-order-appear). The counts reuse
many similar programs. They measure coverage of these edits.

### Which edit resets the alarm?

Suppose two gestures arrive while the player is still loading the
[recording](../exp10-cue-meter/original.gamma). Seeking to frame 9
and moving back 2 frames leaves the cursor at 7 on a ten-frame
recording. In the other order the cursor ends at 9. A count of
processed gestures or a list of destination states loses this fact.

```sh
compiler/bin/gamma review 04-bench/exp10-cue-meter/original.gamma --decisions
node --test 04-bench/automatic/remote-fold.test.mjs
```

Read the new values from the previous step. The reply gives a
fixed length and starts the cursor at zero. Seek replaces the
position, Jog adds to it, and each clamps the result. These
[equations](../../compiler/bin/model/remote-fold-proof.mjs) hold
after **every finite prefix**. Only the most recent entry owns the
alarm. A stay keeps the previous generation. The transaction uses
the reply clock for every replayed edit.

This check needs one unconditional timed destination, numeric
values, unconditional callers that stay or reenter, and no new
requests. It assumes a successful transaction with a representable
alarm deadline. It makes no promise about when a worker fires it.
`commit.fold` contains the calculation. The proof script checks an
arbitrary position, each field and the last timer. The longer
[SQLite histories](remote-fold.test.mjs) compare intermediate
values too, including values that a later seek overwrites.

### Which frame does the player show?

`Cue(saved.frame)` refers to the **final** cursor after all the
buffered gestures have run. The [check](../../compiler/bin/model/reply-fold.mjs)
needs both the queue proof and the complete public read on that state,
from the same build. It also compares the formula and a fresh generated
reader with the actual SQLite results for empty, short and long queues.
A single observed frame cannot establish this rule.

On the [16 audio programs](../exp10-cue-meter/RESULTS.md#which-answer-became-visible),
the whole-variant check explained 80 of 96 field and reply pairs.
This additional step explained the other 16, even on edits that
ignore a gesture. `evidence.replyCoverage.totals.composed` credits
only previously open questions. These examples concern fresh starts.

```sh
node --test 04-bench/automatic/reply-fold.test.mjs
dir=$(mktemp -d)
node 04-bench/exp10-cue-meter/trial.mjs export "$dir/sources"
node 04-bench/automatic/reply-coverage-audit.mjs "$dir"/sources/*.gamma
```

### What does a caller see when a reply commits?

A [radio booking](../exp11-encore/original.gamma) returns a record.
On a matching receipt the board shows `Booked` and `Some(pick)`.
With another song on the receipt, it shows `Investigate` and `None`.
An optional value counts as one field, including everything inside it.

In [equipment recall](../exp9-field-recalls/main.gamma) the receipt can
save a ticket that nobody ever sees. A qualifying earlier notice can
start a new job in the same transaction. The answer then says `Sending
to ` followed by the yard at that notice. A move *after* the notice
can still be waiting. The ticket and the yard are different answers
to the same question. A check of the first state alone would miss one.

[Composition](../../compiler/bin/model/reply-committed-read.mjs) needs a
complete decision including the saved fields and a checked public read
for every possible destination. For an ordinary reply it checks that
no deferred handler can run. Otherwise it requires a proof of the
values after replay. Knowing just the state name is insufficient.
Each stored example must also match the formula and the generated
reader. No extra specification is needed. A different display can be
equally well explained.

`evidence.replyCoverage.commits` ties the two proofs together. In
the full report `At commit` uses `saved` for that final state's
payload. In the decision listing use the rule on the receiving state
to see the same read. These are conditional statements about a
matching reply committing on a fresh instance. They do not ensure
that a reply arrives, that a particular state is reachable, or that
the business wanted this answer.

On 56 source files at `dee0938`, 41 declared at least one view.
The audit accounted for 531 of 531 field and reply questions across
300 reads. The composition step explained the last nine. This counts
the programs as checked in. Some edits of these programs still leave
questions open.

```sh
node --test 04-bench/automatic/reply-committed-read.test.mjs
node 04-bench/automatic/reply-coverage-audit.mjs $(git grep -lE '^(machine|task) ' dee0938 -- '04-bench/*.gamma' 'compiler/starter/*.gamma' | sed 's/^dee0938://')
compiler/bin/gamma review 04-bench/exp9-field-recalls/main.gamma
compiler/bin/gamma review 04-bench/exp11-encore/original.gamma
```

### Was the failing input accepted?

The ordinary graph deliberately sets aside executable rules. A [sensor example](failure-guards.test.mjs) divides by the reported count. Zero breaks that calculation during rule-free exploration. The service rejects zero before the handler runs. `gamma review` reports `REVIEW` and names the rule. The exit code remains 1. A rejected reply can still prevent progress.

The [recheck](../../compiler/bin/model/failure-guards.mjs) keeps the original execution failure in `currentExecutions.firstFailure`. To distinguish it from an admitted error, `withGuards` must account for **every** failing sample. Each different prefix up to refusal must hit the same rule in an ordinary generated decision and SQLite. Histories agreeing up to the refusal share that evidence. The store must keep the old state. For a refused reply, the matching call must remain dispatched. A later admitted failure keeps `FAILED`, as do incomplete rechecks and a proven inability to launch.

Run `node --test 04-bench/automatic/failure-guards.test.mjs`. The controls check both one- and two-file reports, an accepted failure after a refusal, repeated inputs, a different build and the budget. Limits are 96 failing histories, 512 steps and 24 distinct SQLite refusals. Local queues require separate evidence.

### What if the code stays the same and the contract changes?

Run `node --test 04-bench/automatic/declared.test.mjs`. One control adds the false claim `always (in Paid ==> in Paying)` to [intro payout](../exp2-payout/intro/payout.gamma). The executable proof still passes. TLC reports a counterexample after `Bank.pay::Posted`. The overall review fails.

The [comparison](../../compiler/bin/model/declared.mjs) keeps the automatic graph unchanged and checks the last file's claims separately. `--out` saves `currentContract/report.json` when present. The first file provides a [structural inventory](../../compiler/src/verify/declared.rs) only. Changing a formula under its existing name, dropping a witness or editing an assumption can require review even when every remaining claim passes. Whitespace between tokens, clause order and locations can change freely. Whitespace inside a quoted assumption matters. Enforceable predicates still participate in the executable comparison. A prose assumption remains an assumption.

On the 22 original programs, 15 had bounded checks covering 30 properties and five witnesses. Seven had no such claims. Across the programs we counted 21 assumptions or fairness declarations and 35 runtime rules. Four sibling outcome files stayed outside this check. `gamma verify` still reads those files.

### Can the instance actually get stuck?

Run `node --test 04-bench/automatic/deadlock-replay.test.mjs 04-bench/automatic/deadlock-path.test.mjs` with the compiler built, Node 24, TLC and Z3 available. The [tests](deadlock-replay.test.mjs) leave a timer spent, settle a reply that was ignored, skip a retry and cancel a concurrent call. In each case a new SQLite instance got stuck on the indicated path. The check uses the real runner to claim work, fire timers, replay deferred events and settle answers. It tests for pending obligations in the store and consults `wake()` and the caller declarations.

A stopped model can mean different things. A doubled integer can never equal one, so [source induction](../../compiler/bin/model/induction.mjs) excludes the stalled state on every fresh start. A timer due at a stored deadline can never fire before that deadline. The state is reachable there, but the [specific path](../../compiler/bin/model/deadlock-path.mjs) is impossible. Re-entering the same state can also arm a fresh timer, leaving work at the end of the proposed path. These explanations leave review blocked. None establishes progress on other paths.

When sampling misses, the checker follows every branch consistent with the reported events and state tags. It connects saved data across decisions and tracks the active timer through stays and re-entry. Timer delivery may be late. A solver assignment only suggests inputs for another guarded SQLite run. [Independent tests](deadlock-path.test.mjs) reproduce a 31-day stop, a 2 ms alarm that only stalls at 20 ms, and two successive caller values that must jointly satisfy two equations. In JSON, look for `deadlock.pathCheck`. With `--out`, rerun the indicated certificate in `current/` using Z3. The three answers in `deadlock-path.smt2` check the header, the path, then whether it can also finish without an active timer or a new send. Earlier outstanding work and executable guards can still rule out a candidate.

The [search](../../compiler/bin/model/deadlock-replay.mjs) shares 32 model steps, 4,096 candidate inputs and 32 database runs. Sampling covers 30 simulated days. A source-guided attempt can use a later safe integer clock. It handles ordinary decisions and leaves ignored or deferred paths to ordinary replay. Crashes, abstract clock advances, local peers and additional assumptions remain outside this check. A bounded FIFO filled by callers can appear stuck while the real store still accepts calls.

### Can a false model path conceal a real stop?

In [Parcel](parcel-case.mjs) the model reports a deadlock after `init → Dispatch`. On that path the program still has two labels, so it issues two requests. Drop both labels first and either `Dispatch` or the three-second `LastCall` now enters `Busy` with no requests. There are no timers left. `Busy` ignores every caller.

```sh
node --test 04-bench/automatic/event-stops.test.mjs
```

After the single-file model replay misses, a [separate search](../../compiler/bin/model/event-stops.mjs) can reuse inputs from previously checked caller and timer examples. It tries at most 128 histories of up to 16 inputs in up to eight fresh stores. It checks generated decisions and committed SQLite work again, including any buffered inputs and retired replies. It skips peers, keyed replies, complex pump schedules, migration and extra model assumptions.

Here `deadlock.pathCheck` excludes the short path. The new `eventStops` records the two other runs. Each independently warrants `FAILED`. Keep one label and they disappear. An adapter may already be handling the surviving request even when `wake()` says `Blocked`. The [test](event-stops.test.mjs) lets it finish. Missing a stop gives no guarantee of eventual progress.

### Can a cancelled call still start?

Run `node --test --test-name-pattern='one expiry' 04-bench/automatic/recovery.test.mjs`. This [compiled control](recovery.test.mjs) queues a read expiring immediately and a write. Both are already claimed when the read expires. The handler stops the program and cancels the write. The runner used to send that write while the machine was already stopped. The [runtime controls](../../runtime/tests/siblings.test.ts) check the new handoff guard, including a clock or adapter dispatching another event synchronously.

We reversed the order. The write was already in the adapter before the expiry. Both programs stopped with a cancelled write row, but only this second one had an effect. The test also kills the process after creation and compares both recipient histories on restart.

### Can the same answer mean two different things?

An upload screen offers a `Close` button. In `Open` it returns
`"View closed"` before any upload. In `Sending` it returns exactly
that string after the adapter has started `Shelf.add`. Both answers
meet a promise to close the view. A promise to prevent the upload
would be false.

Run `node --test 04-bench/automatic/stop-contrast.test.mjs`.
[This check](../../compiler/bin/model/stop-contrast.mjs)
takes a caller that finishes in the same terminal state before and
after one write. It tries the identical event, including its ID,
payload and time, on both paths. Both must have the same public
answer, including every view and any public task result.

[Four fresh SQLite runs](../../compiler/bin/model/stop-contrast-replay.mjs)
check the early answer, the queue, and two handoffs. A separate test
database records the payload once or stays empty. In both handoffs the
stop must retire the live write or a single read following a timeout.
A [separate test](stop-contrast.test.mjs) also releases a late reply
and checks the resulting view. Altering SQLite's payload or retirement
status breaks the comparison.

This samples up to eight histories of at most twelve inputs spanning
one simulated day. There must be no earlier write, restart, alarm
firing or deferred replay in the common history. The alarm itself
can trigger the write. Silence leaves the question open. See
[the retrospective count](../auto-holdout/README.md#can-we-observe-a-difference-without-the-earlier-program).

### Can a caller finish while a write is unresolved?

Run `node --test 04-bench/automatic/write-outcomes.test.mjs`. The [controls](write-outcomes.test.mjs) move a caller handler into each of two payout states. In `Paying` the caller retires a write that already reached the adapter. In `Reconciling` it retires a read after losing the write reply. Either handler can give the same terminal answer with zero or one payment recorded at a test recipient. Original payout ignores that caller in both states.

Ordinary `gamma review` [samples](../../compiler/bin/model/write-outcomes.mjs) up to three short histories in each of six operation and state pairs. It tries 48 inputs and up to twelve [fresh SQLite runs](../../compiler/bin/model/write-observer.mjs) with executable guards. Each pair checks the handoff, payload, persisted claim and retirement. The simulation can reopen the worker file under a new owner or deliver a timeout. A separate SQLite file receives the write once or stays empty. No follow-up answer is invented. Look for `evidence.writeOutcomes.callers` in JSON.

The check needs one live write, no prior handoff to that method and at most one following read. The caller must finish immediately. The examples assign no meaning to event names or terminal labels. If the search finds no example the question stays open.

A second comparison in `evidence.writeOutcomes.answers` holds the write and starting history fixed. Can a normal reply with an empty test table and a lost reply after a recorded write lead to the same terminal tag and public result? The ordinary reply is a hypothesis. Whether a provider actually permits that history needs separate evidence. Check both emission lists before comparing other effects.

### Does this reply match its own request?

Run these commands from the root with Node 24, the release compiler, TLC and Z3.

```sh
node --test 04-bench/automatic/answer-fields.test.mjs 04-bench/automatic/answer-oracle.test.mjs
compiler/bin/gamma review 04-bench/auto-holdout/field/pickup/app.gamma --out locker
z3 locker/current/answer-fields.smt2
```

For `Locker.release::Released` to take the machine from `Releasing` to `Opened`, the parcel, station, bay and lease must agree with the request. A failed confirmation can go to `Refer` with different values. A result belongs to a specific transition. The [inference](../../compiler/bin/model/answer-fields.mjs) marks any one request at issuance and carries its arguments through every possible stay until entry retires it. This includes stays that may already have settled it, so it can miss a relation. No earlier release or owner file is needed.

See `evidence.currentAnswers`. Each row compares projected request and answer fields of compatible scalar types. Search includes differently named fields. An empty answer path denotes the whole payload. `equal` and `different` are conditional source results. Z3 should answer `sat` and `unsat` for the independent final checks. An `open` result establishes neither. The [replay](../../compiler/bin/model/answer-replay.mjs) checks actual committed states, stored requests, claims, deliveries and guards. Index zero in `examples` is a valid index into `traces`. A row without an example can be unreachable. Local ports need a real partner.

An early reply with many fields can use the whole search budget. A second pass tries the remaining destinations and prioritizes replies that update stored data. When some selected fields must match and one can still differ, it also [tries a mismatch](../auto-holdout/dispatch/README.md#the-right-shop-and-ticket-on-the-wrong-order) even at a destination already reached. Each pass has at most 80 paths, 28 proposed assignments, 512 decisions and 24 SQLite runs. See `explored.additional` and the `additional` marker on a confirmed trace. [These tests](answer-timer.test.mjs) include a two-quote decision and two successive timers that both occupy the first active slot.

```sh
node --test 04-bench/automatic/answer-timer.test.mjs
```

The short message favors a field that must differ, or a changing field alongside a required agreement. Names guide presentation only. On the [32 locker and caption programs](../auto-holdout/field/README.md), this highlighted `p01`, `p05`, `p07`, `s01` and `s03`. For `s01` a French reply that leads to `Queued` must name a different file. We knew the edits before developing this question. Of 208 transitions with comparisons, 192 had an example. Of 280 conditional field relations, 278 had a matching replay. Both missing examples involved a French request retired before it could finish in `s05`. These are facts about program behavior. Deciding which values the service should echo requires independent intent.

[Independent trials](answer-oracle.test.mjs) reverse simultaneous deliveries of the same method, change state through stay and re-entry and alter an earlier request in a script. Each actual handoff has to match its own attempt. These runs use one fresh worker with bounded steps and no migration or deferred remote replies.

### Which lab replies can lead to a booking?

```sh
compiler/bin/gamma review 04-bench/grain/main.gamma --brief --out intake
z3 intake/current/reply-regions-0.smt2
```

One mismatched lot going to Hold tells a dispatcher little about other lots. [This decision table](../../compiler/bin/model/reply-regions.mjs) describes every successful commit of a supported reply handler. For [North Yard](../grain/README.md#lab-results) it says a mismatch always stops at Hold. A match can queue a reservation up to 120 tenths for seed and 140 for other grain. A higher reading stops at Dry.

The search tries a comparison between two strings, a Boolean flag and a single integer reading. It finds the first value on each branch and merges cases that give the same answer. A separate query asks whether any scalar input could match zero or several rows, miss every source branch or take a branch with a different result. The last answer must be `unsat`. The earlier `sat` answers check each case against the input types. They cannot establish reachability.

Only the new request's operation or the terminal tag is covered. A rejected step, request contents, delivery and the public display require separate evidence. The [tests](reply-regions.test.mjs) change thresholds, skip a comparison and interfere with the proposed table. See `evidence.replyRegions` for the tables, proof files, search limits and open checks. A short review includes a table only when all its rows fit.

### Which file did the program ask for?

```sh
d=$(mktemp -d)
sed 's/locate.french(cut, french,/locate.french(cut, english,/' \
  04-bench/auto-holdout/field/subtitle/app.gamma > "$d/captions.gamma"
compiler/bin/gamma review "$d/captions.gamma" --out "$d/result" --brief
z3 "$d/result/current/request-echoes.smt2"
node --test 04-bench/automatic/request-echoes.test.mjs
```

The subtitle editor now asks the French catalogue for the English file. To queue the job, the reply must name the French one. The brief review can give both source names beside the exit. It needs an observed mismatch and a proof for every way to that destination on this reply. Otherwise it keeps the example values. The program can still pass review. Only an independent rule can say whether the catalogue is meant to return the requested file.

See `evidence.requestEchoes`. [The check](../../compiler/bin/model/request-echoes.mjs) selects any one fresh read and follows it across stays. A successful reply to the same operation consumes one attempt. Keeping the selected one in that case needs a second attempt. Re-entry retires both. Bounds on outstanding attempts, relationships between values and saved tags all need to hold initially and survive every step. The service is free to return any typed answer.

The same path and scalar type on both sides suggest a question per source exit. `same` and `different` say what any such decision requires. `onlyIfEqual` identifies two values that must coincide for a match. `unreachable` excludes the exit. `open` leaves both possibilities. Names in the explanation establish equality of values, without identifying which copy was used. `admission` separately applies a supported compiled reply guard. `exitChange: "excluded"` fixes the other inputs and rules out a change of exit from varying just this field. Either decision can still store or send different data.

The [tests](request-echoes.test.mjs) run Z3 again, reverse service order, try two calls to the same operation and check the actual SQLite outcomes. See `proof.expected` for the solver answers, starting with `sat` and `unsat` for the induction. A satisfiable symbolic case alone cannot show that the exit runs. Local peers, keyed replies, upgrades, incomplete records and exhausted budgets require separate checks.

### Can a quote change the booking without changing the screen?

Run `node --test 04-bench/automatic/reply-influence.test.mjs`. Give
two copies of the program identical saved data, inputs and clocks,
except for one scalar in one read reply. Both take the same first exit.
Follow corresponding successful decisions with common inputs from there.
[Comparing executions](../../02-studies/automatic-verification.md#two-executions-of-the-same-program)
is useful even when there is only one version of the source.

The [paired proof](../../compiler/bin/model/reply-influence.mjs) tries
equalities and some inequalities between saved values, then checks
each surviving fact on every entry and pair of continuations. It
distinguishes whether a write occurs, its individual arguments, timing
and the public result. If two paths diverge to different states, it
checks that step and conservatively leaves later effects open whenever
they can still happen. `excluded` rules out that difference on the
specified paired steps. `open` makes no prediction of reachability.

The [search](../../compiler/bin/model/reply-influence-run.mjs) tries
an initial read and one subsequent event or timer. It can precede the
read with one competing answer or hold an additional mismatch fixed
on both sides. It tests at most 80 goals and 20 models. [SQLite controls](reply-influence.test.mjs)
exercise all 16 Boolean functions of a reply bit and a common input bit.
Four ignore the reply. For each of the other twelve, at least one input
exposes the difference in the issued argument. Another test needs an
extra intervening update. The proof leaves a difference possible and
the short search finds none. Independent longer runs deliver it.

This check compares queued writes and public reads on supported standalone
decisions. Tasks, deferred events, keyed replies and several writes from
one exit need other checks. Unrelated timers, emissions, failed decisions,
service truth, actual remote effects and progress are outside the claim.

### Can I see the two print orders?

```sh
d=$(mktemp -d)
sed 's/q.run == round.run/q.run.artwork == round.run.artwork/' \
  04-bench/auto-holdout/dispatch/dispatch.gamma > "$d/app.gamma"
compiler/bin/gamma review "$d/app.gamma" --brief --out "$d/review"
z3 "$d/review/current/reply-influence.smt2"
node --test 04-bench/automatic/reply-influence-review.test.mjs
```

This edit keeps the artwork check and drops the quantity comparison.
For the same order the press can quote one or two copies. Changing just
that answer changes the eventual booking from one copy to two. In the
[original](../auto-holdout/dispatch/dispatch.gamma), a changed answer
can instead remove a booking altogether. With the edited quantity,
every public view on matched successful steps can stay the same even
though the press gets a different order.

See `evidence.replyInfluence` in `report.json`. Each row refers to one
read reply, exit and field selected by [the earlier question](#which-file-did-the-program-ask-for).
Compare Z3's answers with `analysis.proof.expected`. The actual adapter
calls, including the absent call on a one-sided booking, are in
`examples.results[].writes`. [The review](../../compiler/bin/model/reply-influence-review.mjs)
checks the same source digest, decisions, public views, read inventory,
requests and saved results. The [short report](../../compiler/bin/model/reply-influence-text.mjs)
omits examples requiring another simultaneous mismatch. A missing
example cannot establish that the quantity is irrelevant.

### Can the press increase the order?

Compare the number **sent** with the number **saved at the decision**.
An order can be revised after launch. On the edited PrintDesk below, two
copies are still saved when the press quotes one or three. Both quotes
can reach the booking adapter as given.

```sh
d=$(mktemp -d)
sed 's/q.run == round.run/q.run.artwork == round.run.artwork/' \
  04-bench/auto-holdout/dispatch/dispatch.gamma > "$d/app.gamma"
compiler/bin/gamma review "$d/app.gamma" --brief --out "$d/review"
node 04-bench/automatic/inspect-direction.mjs "$d/app.gamma" "$d/audit"
z3 "$d/audit/request-direction.smt2"
node --test 04-bench/automatic/request-direction.test.mjs
```

The first command prints one of the controlled comparisons.

> SQLite · With saved.run.copies = 2, the adapter received Press.book.quote.run.copies = 1, 2 or 3.

`report.json` stores the matched replies and calls under
`evidence.requestDirections.trials`. The proof in `analysis` also works
when the program has no read replies. The [ordinary report](../../compiler/bin/model/request-direction-review.mjs)
checks the field inventory and the saved proof files again before printing.
The research command below it runs just this experiment.

[The proof](../../compiler/bin/model/request-direction.mjs) asks about
the mathematical difference between the sent and saved values. The
same named record suggests a question. The proof includes every
issuing site for this handler. The [trials](../../compiler/bin/model/request-direction-run.mjs)
change one quoted amount at a time, require a matching read and
commit, and inspect the actual write or its absence in SQLite. Read
`direction.json` for the candidates, the solver transcript and each
attempt. `open` permits a difference in the model. A validated handoff
establishes the example.

[Seven variations](request-direction.test.mjs) give these bounds.
`M` is the largest Gamma natural number, 9,007,199,254,740,991.

| Required of the offered quantity | Sent minus saved | Offers of 1, 2 and 3 for a saved order of 2 |
| --- | --- | --- |
| Same run | 0 | Only 2 books |
| Same artwork only | −M through M | All three book |
| At most the saved quantity | −M through 0 | 1 and 2 book |
| At least the saved quantity | 0 through M | 2 and 3 book |
| Strictly fewer | −M through −1 | Only 1 books |
| Strictly more | 1 through M | Only 3 books |
| At most the saved quantity plus 4 | 4 − M through 4 | All three book |

For the last row, six books and seven does not. To reach this comparison
the evaluator has to compute the saved quantity plus four. Saving M − 3
causes overflow before a write. An earlier successful branch of `||` can
skip this calculation. The [control](request-direction.test.mjs) then
books zero with M saved. This is why evaluation conditions matter.

Bounds cover well-typed successful issues. Unreachable states can
weaken them. Neither the bounds nor the examples describe a physical
print run. [The historical recheck](../auto-holdout/README.md#how-far-can-the-quantity-move)
separates the question from matching two actual bookings.

### Which part of the reply changed the decision?

```sh
node --test 04-bench/automatic/reply-contrasts.test.mjs
```

Consider the [transfer](../exp12-transfer/README.md). One edit checks
only the job on a permit. Keep a successful call, payload, earlier
history and clock. Change one value in the response. Another job
leads to “Call dispatch”. Another van still gives “Held”.

[Choosing values](../../compiler/bin/model/reply-contrasts.mjs)
starts with a shared record type, an explicit comparison with a
text field, or a single additional string alongside a comparison.
In that last case, vary a starting value and require a corresponding
change in the actual request first. A field name alone cannot establish
that correspondence. The search tries at most 24 handlers, eight
seeds per suggestion and 16 fields within 96 fresh stores.

[Replaying the changes](../../compiler/bin/model/reply-contrasts-run.mjs)
can include a timeout or one following alarm. For a record, a retained
exit needs a control where changing a peer field changes the decision.
Same exit means the same checked branch, destination tag and kinds
of queued work. Saved values may differ. Read `evidence.replyContrasts`
for the two records. A different revision can quite legitimately be
accepted. No requirement about revisions follows from the experiment.

### What makes a receipt count?

In the [crew example](../exp12-transfer/README.md#how-much-must-the-reader-recompute)
a direct permit and a lookup can both make the screen show `Held`.
When does that happen? Run `review --decisions` and look for
`exactly when` after the receipt names.

```sh
node --test 04-bench/automatic/receipt-criteria.test.mjs
compiler/bin/gamma review 04-bench/exp12-transfer/original.gamma --decisions
```

The [summary](../../compiler/bin/model/receipt-criteria.mjs) uses
the checked cases of each named, committed reply. It picks a final
state or constant result of exactly one case. Every other case must
give a different result. It retains all comparisons in the guard.
An omitted field is absent from this test. Other outputs may use it.

The two routes can share a line only for identical tests with the same
result. On the second route the loss handler must queue the specified
read and preserve all compared saved fields. Assume consecutive
decisions, with repeated read timeouts allowed only when shown to
reissue the read and preserve those fields. A retry can still change
the key it requests. The test excludes peer, guarded, fresh-only
and replay-dependent decisions. It does not establish which reply
the service returns, or that the lookup ever finishes.

### Did the correction reach the command?

The desk receives 1 tern, then 8 from the same observer. After a
restart that observer corrects the count to 2. Another person reports
19 owls. A second observer confirms 3 terns. Later the desk sees
a report of 7 while submission is already pending.

| Version | Rule proved at every successful submission | Queued | Atlas row | Display after lookup |
| --- | --- | ---: | ---: | ---: |
| Original | Lower of previous and current matching counts | 2 | 2 | 2 |
| Drop the correction | Lower of first and current matching counts | 1 | 1 | 1 |
| Reverse the comparison | Higher of previous and current matching counts | 3 | 3 | 3 |

All three versions agree with their own receipts. The
[proof](../../compiler/bin/model/caller-amount-proof.mjs) records the
first and previous handled events in a separate model. A candidate can
use all submissions or just those where one string equals a startup
value. Here, only the requested species counts. The current submission
must match, and the two observer strings must differ. Nothing here
authenticates an observer. These results apply on successful queues
from fresh starts. Reopening preserves the same history.

The [independent test](caller-amount-proof.test.mjs) checks all three
outcomes in the desk and Atlas databases. It also tries a warehouse
where matching the first reading is deliberate. An unchanged badge
cannot confirm the count. One variant accepts a second scan by the
same badge. Another selects the larger number.

```sh
node --test 04-bench/automatic/caller-amount-proof.test.mjs 04-bench/automatic/caller-amounts.test.mjs
node 04-bench/automatic/caller-amount-history.mjs
node --test 04-bench/automatic/caller-amount-review.test.mjs
d=$(mktemp -d)
sed 's/stay Waiting(first with { birds: c.birds })/stay Waiting(first)/' \
  04-bench/field-trial/packet/baseline.gamma > "$d/app.gamma"
compiler/bin/gamma review "$d/app.gamma" --out "$d/report" --brief
z3 "$d/report/current/caller-amounts-0.smt2"
```

The [short report](caller-amount-review.test.mjs) inserts a new
submission while holding the earlier inputs fixed. For 0 then 1,
both versions queue 0. Insert 1 from the first observer just before
the final report. The original now queues 1. The edited version
still queues 0. The test also checks both this mistake and a
subtraction in the display in the same file.

The [historical run](caller-amount-history.mjs) reconstructs 21 Census
and 13 Stocktake files. A fresh analysis of each file produced a rule
on 20 and 11 respectively, with 1,395 solver answers and 61 additional
SQLite histories. Relative to the two originals, five of 20 and four of
12 edits changed the rule or lost it. This is a count of changed numeric
relationships. Edits to timing or acknowledgement can preserve every
one of them.

### How many seats went to the depot?

A teacher asks for 14, corrects to 18, and receives an offer of
20 seats. [The shuttle](shuttle/README.md) can keep all three numbers
straight. The independent trial records 37 mismatches in five edits,
11 invisible on the final school display. Run
`node --test 04-bench/automatic/shuttle/shuttle.test.mjs`.

The [single-file review](shuttle/README.md#read-a-single-program)
checks the initial count, the latest handled correction, the number
on the order and what is required to announce Ready. All five edits
produce different rules. Reversing the operands and comparator keeps
the same rules. Try
`compiler/bin/gamma review 04-bench/automatic/shuttle/trip.gamma --brief`.

A [second blind trial](cold-store/README.md) started with a grower's
revision while a warehouse was checking space. Nine programs, five
schedules and an independently scored recipient make 405 histories.
Run `node --test 04-bench/automatic/cold-store/key/cold-store.test.mjs`.
The [separate comparisons](cold-store/key/README.md#compare-the-amounts-separately) check both limits and the choice of quantity even when an equation remains open. In [the new reports](cold-store/key/README.md#reading-the-new-reports), changing only the space from four to three makes a booking fall from three to two. The owner can decide if that is a mistake.

The [worker pool](worker-pool/README.md) needs at least as many
workers as active leases. The [blind comparison](worker-pool/RESULTS.md)
checks a missed request for zero, a skipped resize and a response
larger than the queued amount. [Additional examples](worker-pool/RESULTS.md#what-if-the-reply-queues-nothing)
can show a successful reply that queues nothing. Run
`node --test 04-bench/automatic/worker-pool/key/worker-pool.test.mjs`.

### What if both routes show the wrong number?

[Compare the two paths](receipt-study/README.md#is-a-missing-count-the-same-as-zero)
even when the count is optional. An absent count differs from zero.
The public comparison and the comparison to the submission answer
different questions. Run `node --test 04-bench/automatic/receipt-study/optional.test.mjs`.

A birdwatcher corrects 17 terns to 2. After a second observer confirms
the sighting, the desk submits 2. Atlas records 2 and returns 2. The
display shows **1**, even when the desk has to recover the receipt.

A [separate adapter test](terminal-amount-atlas.test.mjs) reads the row in
Atlas's own database. It covers the original, an edit to the display
and an edit confined to lookup. It tries 0, 2 and 100,000 birds with an
immediate reply, timeout after writing, and reopening after writing.
Three more runs deliberately store 3 while returning 2. They preserve
the command and the screen.

The [numeric comparison](../../compiler/bin/model/terminal-amount-proof.mjs)
starts from the actual queued command. A matched pair of SQLite
histories selects a write and a shared terminal state. Induction checks
that every successful entry follows exactly one earlier queue of that
operation, including indirect paths and repeated events. The view must
return a number, including a present optional number. The comparison asks
for equality, upper and lower bounds and offsets suggested by samples,
with or without a floor at zero.

In [Cargo](terminal-amounts.test.mjs), both displays show 35 for a queue
of 42. One version subtracts seven with a floor at zero. Another shows
35 only for 42. Only the first has the subtraction proof. A bypass,
an extra attempt or a hidden count also prevents the blanket claim.

```sh
node --test 04-bench/automatic/terminal-amounts.test.mjs 04-bench/automatic/terminal-amount-atlas.test.mjs
node --test 04-bench/automatic/terminal-amount-review.test.mjs

d=$(mktemp -d)
sed 's/Some(s.entry.birds)/Some(if s.entry.birds > 0 { s.entry.birds - 1 } else { 0 })/' \
  04-bench/field-trial/packet/baseline.gamma > "$d/app.gamma"
compiler/bin/gamma review "$d/app.gamma" --brief --out "$d/report"
z3 "$d/report/current/terminal-amounts-0.smt2"
```

The [one-file test](terminal-amount-review.test.mjs) has no policy,
expected answer or prior source. The review chose 100 and showed
99 on both paths. The proved formula was
`v1.birds.value = max(0, Atlas.submit.entry.birds − 1)`.
When only lookup has the subtraction, the full report shows a
different equation for each reply and an upper bound across both.
All these conclusions concern successful reads on a fresh run.
The choice of the right number stays with the reviewer.

### Which request does an accepted receipt match?

The fleet can receive revision 0, while the program stores 17.
A check against the stored order will accept a receipt for 17. This
holds even if every field is compared and the direct reply and
recovery paths agree.

```sh
node --test 04-bench/automatic/receipt-origin-proof.test.mjs 04-bench/automatic/receipt-origin.test.mjs
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp12-transfer/original.gamma --decisions --out "$out/report"
z3 "$out/report/current/receipt-origin-1.smt2"
```

The [receipt condition](#what-makes-a-receipt-count) suggests a
terminal state and sometimes a distinguishing constant such as
`Finished` with `status = "Held"`. The [new proof](../../compiler/bin/model/receipt-origin-proof.mjs)
checks every entry into that result, starting at initialization.
It asks four separate questions.

1. Can a decision outside the listed handlers produce that result?
2. On each listed route, did at least one request of the named
   operation queue before the reply decision?
3. Was there exactly one earlier request with none added by this decision?
4. Which reply fields must agree with **every** earlier request?

A shared type, common name or relation to another field can suggest a
comparison. [Remember the queued values](../../compiler/bin/model/receipt-origin-model.mjs)
even if a later decision overwrites the saved copy. Start the count
at zero. Record the first write, then allow any one queue position to
replace that record. All its fields come from the same position. A
skipped send never advances the count. If a retry returns to the starting
state, check the field relation there only once a write exists.

An equality earns credit only when the proof establishes that an earlier
request exists. Choosing an arbitrary position checks every earlier write,
including the middle of three. Read `sent` as a field of that write, even
when `input` is a lookup reply. Identical data need not identify an attempt.
A write queued during the reply cannot count as a previous one.

[Sequential controls](receipt-origin.test.mjs) exercise retries through
the public command. Overlapping sends still face `E0804`. The batch controls
check the analysis and the outbox directly. The compiler rejects a terminal
send with `E0609`, so a [synthetic observation](receipt-origin.test.mjs)
also checks the exclusion of new writes on the reply itself.

[Search for different inputs](../../compiler/bin/model/receipt-origin-search.mjs)
over at most nine decisions. Use the [fresh SQLite outbox](../../compiler/bin/model/receipt-origin-runs.mjs)
to confirm or discard examples. The induction has no nine-step limit.
`evidence.receiptOrigins` includes the proof, inputs, stored commands
and limits. A disagreement between a proved equality and a replay
fails review. A **difference between the two values in the program**
is a fact for its owner to judge.

The scope is successful decisions on fresh instances, including
replayed callers. An accepted receipt can follow a lookup using a
different key. An external system can also return matching data for
an operation it never performed. This check establishes neither the
caller-visible rendering of the result nor the behavior of that system.

### Can a recovered receipt change the answer?

Run `node --test 04-bench/automatic/receipt-paths.test.mjs` after building the compiler, with Node 24, Z3 and TLC. For a complete example, [prepare the locker programs](../auto-holdout/field/README.md#reproduce) and run `compiler/bin/gamma review "$out/pickup/p14.gamma"` from the root.

Two [independent SQLite runs](../../compiler/bin/model/receipt-run.mjs) must agree on the prefix, recorded request and typed reply payload. Deliver it immediately. Then try a timeout at the adapter deadline followed by a single read on the same service. Each lookup argument must match a distinct whole write argument by type and value. Alternatively, [a projection](../../compiler/bin/model/receipt-fields.mjs) can match scalar arguments to distinct inner fields. Each needs a single source equation for the direct read after loss and an exact match in the sampled arguments. The analysis follows up to four record levels. A shared field name is insufficient. One reply tag on each route must carry the shared type. Observe the inputs that reached generated code. Compare published views or the terminal result exposed in their absence. Returned task results are included as well.

The [locker](../auto-holdout/field/README.md#two-routes-for-a-single-receipt) says Opened on both paths. One version shows the slip number on a direct reply and the lease number after recovery. Changing only the slip changes only the first answer. Both routes use a simulated reply. A separate [recipient](receipt-paths.test.mjs) stores and retrieves a real receipt in a small desk application.

When a receipt follows an alarm, the decision model refers to the
alarm by its position among active timers. SQLite assigns a permanent
ID at every entry. [Rebuild the timer history](../../compiler/bin/model/timer-history.mjs)
from the decisions, including repeated entries into the same state.
The runner compares all rows, even cancelled ones, after every
commit. It also checks the input that reached the generated function.
Two generations can have the same name and deadline.

For a receipt that wraps a whole request alongside another field,
try changing one scalar inside that request too. For example, keep
the reference and the rest of the move and change only its origin.
Compare both routes again. The [nested receipt test](receipt-contrast.test.mjs)
includes a separate SQLite recipient and a real change of worker.
The first visible difference follows field declaration order.
There is room for one additional record wrapper in this search,
and the same eight candidate limit. A tried field can displace
another. An untried field stays open.

```sh
node --test 04-bench/automatic/receipt-contrast.test.mjs
```

See `evidence.receiptPaths`. The [search](../../compiler/bin/model/receipt-paths.mjs) considers up to 18 prefixes of 12 inputs, 32 candidate reply tags per operation, eight payloads per type, 128 proposals and 12 replays. It varies a field independently when the same type could fill several slots. Clocks differ between paths. No claim that the recipient owes that answer, that the lookup uses the right business key, or that matching samples establish general equivalence.

Run `node --test 04-bench/automatic/receipt-fields.test.mjs 04-bench/auto-holdout/radio/reply-guards.test.mjs`. The [radio comparison](../auto-holdout/radio/README.md#same-station-after-a-timeout) varies one scalar at a time starting with the record the caller sent. A guard that rejects the reply prevents using that path. A wrong retrieval key can still receive a matching synthetic answer. Inspect `matching` even when there is no reported difference.

### What if the choice arrives too soon?

Run `node --test 04-bench/automatic/early-inputs.test.mjs 04-bench/automatic/early-input-review.test.mjs`. In [the cleanup](../litter/README.md#choosing-too-soon), submit a route just before or just after the desk answers. One edit can turn a discarded input into a write queued in the very commit that handles the desk reply. The same change can be intentional at [a parcel locker](early-inputs.test.mjs).

The [search](../../compiler/bin/model/early-inputs.mjs) looks for adjacent decisions on a fresh execution. A caller event ignored or deferred in one state has a handler in the next. Both orderings must be legal. The [paired runs](../../compiler/bin/model/early-input-run.mjs) keep the same prefix and handoff, check the order of decisions and compare the SQLite inbox, timers, emitted values, requests and public reads. The outcome can be a pending write with no adapter call yet. Look for `evidence.earlyInputs`. A missing example leaves the question open. A disagreement with the generated decisions fails the review. This search samples ordinary callers and replies. Enabling the input by a timer or worker replacement remains outside it.

### Which integers can I give the program?

Run at the checkout root with the usual verification tools and a fresh output directory.

```sh
node --test 04-bench/automatic/launch-intervals.test.mjs
compiler/bin/gamma review 04-bench/tint/tint.gamma --brief --out launch
z3 launch/current/launch-intervals-1.smt2
```

The [paint counter](../tint/README.md) accepts tolerance 1 through 300. Replacing `<= 300` with `< 301` preserves this set. Replacing it with `< 300` drops one order. The review needs no examples or contract to find each set. The owner decides whether 300 should count.

See `evidence.launchIntervals` for selected integer arguments at creation, including required members of plain records. A [compiler query](../../compiler/src/refine/scalar/induction/launch.rs) checks the base type and the chain of predicates, including arithmetic failures. [Search](../../compiler/bin/model/launch-interval-proof.mjs) proposes up to six intervals per type. The saved query checks that some integer passes, that none passing lie outside the list and that none listed are refused. Expect `sat`, `unsat`, `unsat`. The [independent replay](../../compiler/bin/model/launch-intervals.mjs) tests endpoints and neighbors against the generated assertion and the whole argument validator on a valid tuple. A disagreement fails review.

These are launch **argument** checks. All other fields must be valid. Initialization, guards, storage and subsequent commands can still fail. A restricted parent record, optional payload, unsupported test, empty type or exhausted budget can leave a range open or absent. A short report selects at most one full row.

### Which numbers can a caller submit?

```sh
compiler/bin/gamma review 04-bench/auto-holdout/museum/loan.gamma --out /tmp/museum-inputs
node --test 04-bench/automatic/input-ranges.test.mjs
node 04-bench/automatic/input-ranges-audit.mjs $(git grep -lE '^(machine|task) ' 7c2652e -- '04-bench/*.gamma' 'compiler/starter/*.gamma' | sed 's/^7c2652e://')
```

Look for `event.Reading.humidity`. The museum accepts 0 through 100 inclusive. Whether it acts on that reading depends on the state. In a different program an optional measurement admits −2, −1, 1, 2 and 4 through 7. The program explicitly excludes zero. Evaluating the predicate at 3 divides by zero. Both values are refused for different reasons. The bounds apply to `Some`. A valid `None` proves nothing about the contents of `Some`.

The [wire inventory](../../compiler/bin/model/input-range-schema.mjs) starts from every declared caller and the launch arguments even if the program ignores the message. For each integer path the [check](../../compiler/bin/model/input-ranges.mjs) needs the exact scalar predicate, independently validated siblings and a complete record containing the selected payload. Try each boundary and its neighbours plus a fractional number and a string. Use `evidence.inputRanges` and `current/input-ranges-*.smt2`. All other fields must be valid. There is no dispatch or commit guarantee.

The [audit](input-ranges-audit.mjs) covered all 42 numeric fields in 50 launches and 65 caller event types, split into 29 launch fields and 13 caller fields. Five require a selected payload. It reran 30 archived solver checks and 168 validator probes. Compared with launch intervals and the timed opening this adds 20 paths across 12 programs. Dependent records, collections and omitted types stay open.

### Can one field vary independently?

For each valid record, hold its other fields fixed. Substitute a new
number for one member. Can a single list of intervals tell you exactly
which substitutions the whole validator accepts, for every valid starting
record? This [check](../../compiler/bin/model/input-range-records.mjs)
first needs a valid record. The final query uses arbitrary valid records.
An example chosen by the solver also has to pass the generated protocol.

A ticket can admit seats 2 through 9 except 5 and fees 1 through 3.
A pair with `low <= high` has no single independent range for either
number. A third member can still have one. The current proof accepts
scalar members under a translated record predicate, including inherited
predicates. A nested record inside that refined parent, an omitted check,
an empty type or an inconclusive solver leaves the corresponding row open.

The [tests](input-ranges.test.mjs) enumerate all 16 relations on two
bits. Exactly the nine nonempty products of independent sets earn two
ranges. One forbidden pair among thousands of combinations also suffices
to prevent independent ranges. To rerun the broader check on the inputs
at `dd53d5f` with the current compiler, run from the repository root.

```sh
node --test 04-bench/automatic/input-ranges.test.mjs
node 04-bench/automatic/input-ranges-audit.mjs $(git grep -lE '^(machine|task) ' dd53d5f -- '04-bench/*.gamma' 'compiler/starter/*.gamma' | sed 's/^dd53d5f://')
```

The audit found 81 numeric fields in 58 programs, 35 on launch and 46
on callers. All 81 had independent ranges, checked with 46 solver scripts
and 324 fresh protocol probes. The correlated controls above are separate.

### Can the recording open?

A radio producer supplies a start, stop and budget. [Aircheck](../aircheck/desk.gamma) opens only for a positive duration with room for two extra seconds. A ten-second cut with a budget of twelve fits. With eleven, it goes straight to `Rejected`. Both choices follow from the code, including the call to `fits`. Deciding how much room the station *should* reserve still needs someone who knows the station.

```sh
compiler/bin/gamma review 04-bench/aircheck/desk.gamma
node --test 04-bench/automatic/start-rules.test.mjs
node 04-bench/automatic/start-rules-audit.mjs $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

Look for `evidence.startRules`. The [startup check](../../compiler/bin/model/start-rule.mjs) covers branching starts that commit. It checks which arguments lead to each state, the timer and up to four unconditional remote requests per case, in order. `start` includes arguments available only during initialization. Each case has to be possible, the cases must be exhaustive and disjoint on the checked domain, and each claimed assignment has to match the exact exit. Fields marked unresolved are outside that claim. [Another build](../../compiler/bin/model/start-replay.mjs) has to create a fresh SQLite instance for each case. Guard refusal, arithmetic errors and later delivery remain separate questions.

The [audit](start-rules-audit.mjs) found four branching starts in 48 programs at `db7eb13`. All eight cases had SQLite examples. They queued four requests across the examples, including two separate subtitle lanes. The scheduler's saved deadline and outgoing cutoff are now [checked calculations](#what-value-did-the-calculation-save). The [controls](start-rules.test.mjs) check 440 creations against a separate station rule, change the boundary and the second request, and alter the saved context, timer and outbox.

### What is visible when creation commits?

Run a one-file review of the [oral history gallery](../gallery/packet/baseline.gamma). Before anyone suggests an excerpt we can establish the state, the lack of an alarm or request, and the public status and link.

```text
Enter Choosing. Arm no timer. Queue no request.
Initial v1 = { status = "Choose excerpt", link = "" }.
```

The [start proof](../../compiler/bin/model/start-rule.mjs) compares a direct initial transition with its assignments and requests, including order and deadlines. To obtain a public answer we [substitute those assignments](../../compiler/bin/model/start-read.mjs) into an independently checked view for the same build. Each case needs a fresh [SQLite execution](../../compiler/bin/model/start-replay.mjs). A displayed value in an example cannot fill an unresolved equation.

```sh
compiler/bin/gamma review 04-bench/gallery/packet/baseline.gamma
node --test 04-bench/automatic/start-direct.test.mjs
node 04-bench/automatic/start-direct-audit.mjs --graph $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

On the 51 programs at `7fc4793` the [audit](start-direct-audit.mjs) found four branching starts and 47 direct ones. All four branch tables and 45 direct rules passed. For the direct cases TLC agreed with all 45 initial examples on the projected graph. We resolved 37 saved assignments and 95 fields of 38 queued requests. Seven creations armed an alarm. The checker derived initial formulas for all 35 available public views in that group.

The proof assumes creation commits. A caller can fail validation, an executable guard can veto a write, and the host chooses which instances to start. Three task examples used an actual Writer binding before handoff. The two Writers require a queue assignment, tested separately below. The [controls](start-direct.test.mjs) also change saved values, timers, caller bindings and reads.

### Who supplied the second item?

The [payment Writer](../exp4-payments/writer.gamma) can publish a batch of two items while remembering only the first. The [test](start-assigned.test.mjs) changes one assignment to `tail: None`. The original request still passes its guard. The new report shows that one and two callers produced the same Writer state, even though the request contains both items. The durable queue still has both callers.

The [startup check](../../compiler/bin/model/start-assigned.mjs) runs the generated task until its local call suspends it. The real SQLite queue chooses the batch ID and inputs. Repeat with two distinct callers in both orders. Close the store, reopen the file and compare the waiting subjects, owners, saved state, deadline and first request. A second mutant drops the item from the payment request. Its guard rejects the pair before the Writer can start. Neither example needs a handwritten start record.

```sh
compiler/bin/gamma review 04-bench/exp4-payments/writer.gamma --brief
compiler/bin/gamma review 04-bench/exp4-payments/writer.gamma --recover --peer 04-bench/exp4-payments/payout.gamma
node --test 04-bench/automatic/start-assigned.test.mjs
```

On the same 51 programs, four branching and all 47 direct starts now have checked rules. The 47 direct starts include 50 saved assignments, 110 fields of 40 requests, seven alarms and 35 initial views. Graph comparison replayed all 51 direct examples, including three for each Writer. Inspect `evidence.startRules.claim.assignment` for the selected task build and `examples[].assignment` for the actual caller histories. With both payout versions present, review selects v2 unless a peer is specified for recovery.

The rule covers every valid start that commits. An exact copy of the optional second item is a statement about the assignment. The examples use scripted replies and short queues. The graph abstracts fields and omits executable guards. Eventual completion still depends on future decisions and the outside world.

### Did the Writer answer the last caller?

SQLite requires two things to happen in the same decision. A Writer must finish when it answers the last item and continue while a caller is still waiting. That rule follows from the local queue protocol.

In the payment [Writer](../exp4-payments/writer.gamma), change the initial state assignment to `tail: None` and leave the outgoing write alone. The write still contains both items. The store accepts the batch. On the first matching confirmation the Writer tries to finish. The second caller is still waiting, so SQLite rolls back the whole reply, including the first caller’s answer. Both remain suspended. The test ledger has two durable entries. The same mistake in the [Indexer](../exp5-publish/indexer.gamma) leaves one repository change in place.

```sh
compiler/bin/gamma review 04-bench/exp4-payments/writer.gamma
compiler/bin/gamma review 04-bench/exp5-publish/indexer.gamma
node --test 04-bench/automatic/writer-completion.test.mjs
```

For a single file with an [assigned start](#who-supplied-the-second-item), [review](../../compiler/bin/model/writer-completion.mjs) tries one caller and two in both orders. It uses ordinary replies at the starting clock, a single pending request at each step, up to ten rounds, 48 positions and eight replies per position. The verifier accepts evidence returned by a request that contains the assigned subject. The [replay](../../compiler/bin/model/writer-completion-run.mjs) checks the claim, nested answer and every stored row after rejection and again on reopening. Separate tests use a stateful ledger and repository.

`evidence.writerCompletion` says `blocked` for a confirmed protocol veto and the review exits 1. The request was already dispatched. `sampled` means all three example batches finished. `open` leaves the question unresolved. A mismatch between the replay and observation is a separate checker failure. These runs cannot prove that every caller eventually gets a reply.

### Who can sign or withdraw?

Run `compiler/bin/gamma review 04-bench/aircheck/desk.gamma --brief`. In [the original desk](../aircheck/desk.gamma), the second signer must differ from both the producer and the saved signer. If the test fails, `stay` leaves the first name alone. Another version prints `stay and set saved = input.dj`. The next attempt now compares against the latest name, even though the screen still asks for another DJ.

[The short summary](../../compiler/bin/model/caller-brief.mjs) combines checked starts and small caller tables. Read `Open/Signed + Pull` as the same choice in both states. `Signed(input.dj)` saves the supplied name. `Sign → Sending` describes the paths in the listed caller states. The saved and queued record can share one line only if every assignment agrees. Each conditional path must have a committed SQLite example. A fixed timeout and direct copies from like-named starting fields may stay in the detailed report. Long or incomplete groups stay there in full.

When a whole reply table would overflow, one [named reply](../../compiler/bin/model/reply-table-text.mjs) can still show every equality and both public answers. The [controls](caller-brief.test.mjs) change a signer, the allowed role, a length, only one copy of a record and a stored name. Try `node --test 04-bench/automatic/caller-brief.test.mjs`. When `--recover` adds restart findings, a complete caller sequence may use [up to two additional lines](../aircheck/README.md#what-does-recovery-add).

### Does a pickup change cancel the print job?

In the [choir counter](../exp15-counter/reading.md), an order moves to
`Printing` with one pending request. A singer can nominate someone
else to collect it. The new pickup name is saved on both branches
below. Consider what happens when the room replies.

| Nonempty name | Before the room gets the order | While the room has it | Later `Refused` |
| --- | --- | --- | --- |
| `stay Printing(...)` | Still queued | Claim still live | Finishes as `declined` |
| `enter Printing(...)` | Cancelled | Claim cancelled locally | No effect on the order |

On a committed entry the [store](../../runtime/src/sqlite-store.ts)
cancels outstanding work from the previous visit before inserting new
work. Repeating the same state name, arguments or deadline does not
preserve an old request or timer. A room that has already received an
order can still print it.

```sh
compiler/bin/gamma review 04-bench/exp15-counter/original.gamma --decisions
node --test 04-bench/automatic/event-work.test.mjs 04-bench/exp15-counter/counter.test.mjs
```

For an ordinary caller example, inspect `examples[].work` in the
[checked event rows](../../compiler/bin/model/event-replay.mjs). The
[second execution](../../compiler/bin/model/event-work.mjs) starts
from scratch. It takes the same inputs and hands the only pending
request to the adapter just before the last call, at the same clock
reading. It checks the exact request ID and generation. When possible
it supplies a payload-free reply or a timeout. A cancelled reply must
leave the trace, emissions and six SQLite tables unchanged. A live
settlement must reproduce the decisions and stored values.

This extra execution requires a direct caller with no deferred replay,
one dispatchable pending request, no due timer and no intervening clock
advance. The ordinary example can still show several old requests and
their dispositions. The displayed histories describe particular runs.
The separate idle-state proof asks whether **any** further caller can
get the machine moving again.

### What exactly triggers the camera?

[The wildlife survey](../wildlife/BRIEF.md) waits for another beam reading. A second signal from the same side, a signal from another station and an alarm due at exactly four seconds have different implications. A reviewer needs the exact rule that queues the camera and the values in the command.

Run from the repository root after the compiler build, with Z3 and the ordinary review tools installed.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/wildlife/crossing.gamma --brief --out "$out/camera"
node --test 04-bench/automatic/event-rules.test.mjs 04-bench/automatic/event-brief.test.mjs
node 04-bench/automatic/event-rules-audit.mjs $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

Look for `evidence.eventRules`. In `Tracking`, a committed `Beam` queues three frames when the station matches the original, the strength is at least 60, the side differs from the first and the clock is strictly before `saved.pair_by`. The alarm instead checks the saved strength against 90 and the clock against `saved.shoot_by`. Its command requests one frame. Both use the saved shooting deadline. These statements concern one committed decision. Nothing guarantees the alarm runs promptly or the camera saves a picture.

Read `Tracking + Beam` as a new Beam report arriving in Tracking. An unqualified input field belongs to that report. `saved.west` belongs to the reading already stored. “On match” describes the first branch. The [short report](../../compiler/bin/model/event-brief.mjs) shows two-way choices with successful SQLite examples for the alternatives. Each block has to fit in full. An unchanged field copied from the same starting argument and a fixed timeout can stay in the detailed report. A late queue example takes priority over additional blocks. The count at the bottom covers other selected highlights, not every fact in the evidence.

The [checker](../../compiler/bin/model/event-rules.mjs) starts with handlers that have two or more exits. It also takes a single exit with one unconditional request on an alarm or when a caller computes [alternative values](#which-score-leaves-the-desk). It proposes comparisons between inputs, immutable arguments, saved fields and the current clock. For each rule the solver needs an admissible assignment. A final query rules out a missing case, two cases applying together, a different exit or a wrong [field equation](../../compiler/bin/model/event-values.mjs). This distinguishes two paths into the same state. The compiler supplies the route and type inventory. The full review goes on to check [other single exits](#what-if-the-handler-makes-no-choice). A calculation outside the supported expressions stays unresolved. A [second inventory](event-schema.test.mjs) also names fields missing from the scalar projection, including lists and deeply nested members. A successful replay for a case does not fill those holes.

The [replays](../../compiler/bin/model/event-replay.mjs) check the generated decisions, timers and committed outbox in SQLite. They try both values of an output flag. If the last alarm queues one already expired request, inspect `afterPump`. The first checkpoint records the just committed alarm, before the real worker claims the request. The second records the expiry in the same worker pass. These observations do not give a caller an opportunity to intervene between them. An unreachable example can leave a source rule without a replay. An actual disagreement fails review. The [audit](event-rules-audit.mjs) rereads the source exit inventory and reruns the SMT files. On the original 47 programs it now covers all 22 branching caller and timer handlers, 56 exits and 57 direct examples. Adding [the radio station](../aircheck/README.md) gives 26 proved tables, 65 exits, 66 direct examples and four further trials with two buffered inputs each. [Checking computed values](#what-value-did-the-calculation-save) and the [dates within a selected request](#which-date-stops-dispatch) accounts for all projected assignments in those tables. There are also eight exits on four branching starts. This count excludes replies and single-exit handlers. These counts cover handlers with multiple source exits, even when several exits enter the same state. The [tests](event-rules.test.mjs) also check 128 camera cases and 48 warehouse counts against separate expectations.

A source exit can select several result labels. The audit counts a
feasibility check for each represented label before the final check
for an uncovered or incorrect decision. It also compares the labels
with the strings in the result calculation. For a quick check of all
three recent programs run

```sh
node 04-bench/automatic/event-rules-audit.mjs 04-bench/exp13-radio/original.gamma 04-bench/exp14-split/workshop.gamma 04-bench/exp15-counter/original.gamma
```

The desk, workshop and counter have nine caller handlers and 23 direct
examples between them. The first two contribute five separate label
questions. An example establishes one execution. Each exclusion still
needs a negative solver result.

### What if the handler makes no choice?

```sh
compiler/bin/gamma review compiler/starter/machine/main.gamma
node --test 04-bench/automatic/event-direct.test.mjs
```

The starter puts a parcel on the shelf supplied by `Arrive` and keeps that shelf on `Collect`. Both decisions are unconditional. Replacing the final shelf with a constant changes the answer. A single alarm is just as interesting. Changing the appointment's alarm to two seconds leaves the stored deadline at three. Check the times in the two independent SQLite records.

A full review follows the [choice and refusal checks](../../compiler/bin/model/event-replay.mjs) with a separate allowance for up to eight other one-exit handlers with zero or one request. Look at `eventRules.direct` alongside `eventRules.rows`. A budget cut sets `directTruncated`. A change to the observed queue withdraws both sets of results. An unreachable case cannot be counted as a replay.

The [audit](event-rules-audit.mjs) starts from source handlers, excluding startup, replies, implicit ignores and deferrals. Across 50 sources at `9f7d230` it found 28 branches plus 64 single exits without a request, 20 with one and three with two. With the extended check, 105 of 115 had proved rules, no reported missing fields and complete examples. Those made 156 SQLite examples plus eight FIFO trials. Ten remained open, including three handlers with multiple requests.

### Does the reason survive cancellation?

In [Drain](../exp2-payout/tests/fixtures/drain.gamma) a caller reports a failure. While waiting for the outstanding check to drain, the machine sends `Compliance.cancel` with the saved job ID. It stores `ToRejected(input)` as the eventual destination. The two strings have different jobs. [Replacing the reason](event-direct.test.mjs) with the ID gives `ToRejected(saved.job.id)`, even though the state tag, the result tag and the request still match.

The [variant check](../../compiler/bin/model/event-options.mjs) compares the declaration with the projected fields of every alternative. It needs one fixed result tag. For an active payload it currently handles a complete copy from one input, context or state field. SQLite must agree on the tag and its entire payload. A computed reason stays open. This settled four of the ten missing handler accounts, bringing the total to 109 of 115 with 160 replayed examples and eight FIFO trials.

### Can the task stop before handing work to its Writer?

```sh
compiler/bin/gamma review 04-bench/exp4-payments/payout.gamma --recover
node --test 04-bench/automatic/event-task-stop.test.mjs
```

The payment task can receive `Cancel` before the remote approval completes. The event rule checks that the task returns `Cancelled` and issues no request. For the example, [the linked replay](../../compiler/bin/model/event-task-stop.mjs) binds the compiled Ledger Writer and runs an actual ticket through SQLite. It checks the original request, the terminal row, the owner and version, the cancellation receipt and the absence of a local call. A remote request marked `Cancelled` may already have been delivered.

This check covers a single unconditional terminal caller decision without handoff or deferred input. The two payment versions and the publisher each supply one such decision. No matching Writer means no linked result. Changing the program to return `Declined` changes the result. Losing the event receipt, changing the owner or marking a pending request settled invalidates the account.

Across [the audited 50 programs](event-rules-audit.mjs), all 115 explicit handlers for caller events and alarms now have checked decisions. Those cover 156 exits, 170 direct SQLite examples and 14 additional FIFO trials. The count excludes implicit ignores, deferrals, launch and replies. There are no missing field equations in those reports. The check assumes a committed decision. It cannot conclude that every input commits or that the result is right for the business.

### Did every handler get an answer?

Read `evidence.eventCoverage` or the full `gamma review`. The [count](../../compiler/bin/model/event-coverage.mjs) starts with the generated program's explicit caller and alarm handlers. Check this list against the compiler's separate traversal, including source lines, exits and alarms. Match single and grouped requests by state, event and source location. The report names uncovered decisions and fields. A stale report cannot borrow another program's counts.

```sh
node --test 04-bench/automatic/event-{coverage,schema}.test.mjs
compiler/bin/gamma review 04-bench/auto-holdout/dispatch/dispatch.gamma
```

[Controls](event-coverage.test.mjs) exercise three independent questions.

* **Which decisions have rules?** Nine single exits exhaust an allowance of eight. The report names the ninth.
* **Which have all their fields?** A [list in an outgoing record](event-schema.test.mjs) can stay unknown even when both exits have SQLite examples.
* **Which have examples?** Two handlers in a program that starts in a terminal state retain their conditional rules and get zero concrete examples.

Count all source exits, even ones the solver can exclude. Under a valid decision, twice an integer cannot be one. The [proof](../../compiler/bin/model/event-rules.mjs) reruns the excluded guard as its own query, alongside the check of the remaining assignment. Change one to two and both exits need a live rule again. An alarm can have an explicit handler in a later state. Count that handler there without borrowing the original state's delay. The rule for a replayed firing can still be open.

The 115 handlers above pass all three questions. The accounts concern committed decisions. They do not prove that a request passes its guards, reaches a recipient or satisfies the intended business rule.

### When did the queued alarm run?

A timer can fire in one state and run in another. The [search](../../compiler/bin/model/event-deferred.mjs) asks for an entry that releases the queue, then tries the schedule against the generated program. Require a real alarm with its original ID and due time. Deliver it through the SQLite timer pump and check the order inside the release transaction. The event keeps its firing time. A handler reading `now` sees the release clock.

In [SafetyCheck](event-deferred.test.mjs), `Mark(317)` waits ahead of `Check`. At 10 ms the timer fires. At 11 ms the release enters `Open(0)`, the saved mark updates it to `Open(317)` and only then does the alarm finish in `Warning(317)`. Releasing the alarm alone reaches `Clear`. Follow `transfer` and `batch.order` on the example in `evidence.eventRules`. The execution comparison can now reach both results in the generated graph.

```sh
node --test 04-bench/automatic/event-{deferred,paths}.test.mjs
```

These are bounded examples. The search tries a single alarm, two firings with distinct IDs and a caller ahead of a firing. The separate check of the handler describes a valid decision given its inputs. Neither check promises eventual release, arbitrary queue coverage or an on-time pump.

### Which code releases the batch?

Run `node --test 04-bench/automatic/event-brief.test.mjs`. In the [paint shop](../tint/README.md), pass the order code instead of the chip code to `Release`. Both versions keep the chip and worst reading. One finishes the sale.

```text
SignOff + Release · input.chip = saved.chip → finish in Released. Else stay. Keep chip and worst in storage.
```

The [short rule](../../compiler/bin/model/event-brief.mjs) can summarize a caller decision with exactly two exits, no new request or alarm and the same direct copies on both sides. `input` is this event, `saved` the prior payload and `start` the arguments to the machine. `Else enter SignOff` explicitly re-enters the state. A stay does not. A change to even one saved field, a deferred replay or an incomplete set of examples sends the details to `evidence.eventRules`.

### What value did the calculation save?

When [the radio desk](../aircheck/desk.gamma) queues a recording, both the saved length and the requested length equal `start.stop − start.start`. Change a single expression and the report can explain that both are one second longer. Both programs can pass review. The desired length is the station's decision.

Run `node --test 04-bench/automatic/event-calculations.test.mjs 04-bench/automatic/event-options.test.mjs 04-bench/automatic/start-rules.test.mjs`. The [calculation check](../../compiler/bin/model/event-formulas.mjs) proposes a formula for an otherwise unresolved numeric or Boolean field. The [final query](../../compiler/bin/model/event-rules.mjs) checks the exact exit for a different result, a missing optional value or a number outside the safe integer range at any evaluated step in the formula. It checks only the selected arm of a conditional. Division by a positive constant truncates toward zero. The [replay](../../compiler/bin/model/decision-rule.mjs) uses integer arithmetic on concrete values.

An apparent zero such as `(x + 1) − 1 − x` can fail at the largest integer. An absent optional price cannot be read even to subtract it from itself. Both errors defeat a proposed equation. The controls also change an outbox row and the equation for only the sent length. On the 48 programs this settled nine of the ten open caller assignments and the two open startup assignments. A proved formula explains what is stored if the decision commits. It cannot establish that every input commits.

### When does the wait end?

```sh
compiler/bin/gamma review 04-bench/sprint/packet/baseline.gamma --out /tmp/desk-opening
node --test 04-bench/automatic/event-opening.test.mjs
```

Read `evidence.eventOpening`. A committed start stores an instant 90 seconds ahead. The alarm also comes due after 90 seconds. Change `after 90s` to `after 86s` and the two dates part company. In `event-opening.smt2` the [check](../../compiler/bin/model/event-opening.mjs) compares the saved expression and alarm overflow condition with their own offsets. The source and decision inventory supplies the alarm declaration. A fresh SQLite trace starts at 37 ms and checks both dates and the empty outbox.

[Required fields](../../compiler/bin/model/event-opening-inputs.mjs) are checked on both the opening and the caller. For shared refined integers the proof reuses the same checked declaration, rebuilds both integer domains, then asks whether either differs. The generated validators see each field missing in turn and each endpoint and its neighbours. All other fields must be valid. An independent auction admits −2 through 0 and 2 through 5. A list, a dependent record and a constraint found only on the caller remain open.

The check needs one caller, a single direct opening without requests, a saved instant, an entry alarm and numeric inputs on both sides. On the [50 programs](#what-if-the-handler-makes-no-choice) through `7c2652e`, only the race met all those conditions. A validation result cannot promise that a step commits or that a host delivers an alarm on time.

### Which score leaves the desk?

```sh
compiler/bin/gamma review 04-bench/sprint/packet/baseline.gamma --out /tmp/gamma-sprint
node --test 04-bench/automatic/event-calculations.test.mjs
```

A race has two possible attempts. Each miss costs 2,500 milliseconds. Can the desk report the first score but send the second? Read the [calculation](../../compiler/bin/model/event-calculation-text.mjs) in the full report. A shared rule requires the saved and queued equations to agree. Read them separately when they differ. The alarm has its own assignments even though it only has one exit.

[Split the choice](../../compiler/bin/model/event-calculations.mjs) at each comparison, including equality. Require every retained case to be possible. Ask Z3 if the cases can overlap, miss an input or predict a different answer on a committed step. Replay the concrete examples in SQLite and check both the new state and the request. The race has eight caller histories and one alarm history. Even an exact tie and a second score at the deadline have examples. The board can still refuse a request.

Across 50 sources at `c317185` the [audit](event-rules-audit.mjs) counted 28 branching decisions and nine more with one request. All 37 had proved conditions and 88 checked examples in total. One field still lacked an equation, the Pi tool's message. Eleven further single-request callers fell outside the selection. Read the two counts separately when assessing coverage.

### Does a stray input restart the clock?

At the [robot desk](../sprint/packet/baseline.gamma), the wrong bib leaves the first score waiting. At 37 ms, the saved cutoff and the alarm both point to 90,037 ms. A stray input at 38 ms can have four different effects.

| Decision | Same timer? | Alarm due (ms) | Saved cutoff (ms) |
| --- | --- | ---: | ---: |
| `stay Waiting(cutoff)` | yes | 90037 | 90037 |
| `enter Waiting(cutoff)` | no | 90038 | 90037 |
| `stay Waiting(now + 90s)` | yes | 90037 | 90038 |
| `enter Waiting(now + 90s)` | no | 90038 | 90038 |

```sh
npm run build:compiler
compiler/bin/gamma review 04-bench/sprint/packet/baseline.gamma --brief --out /tmp/desk-timer
node --test 04-bench/automatic/fixed-alarm.test.mjs
```

Use Z3 and Lean 4.22.0 for the [tests](fixed-alarm.test.mjs). Set `LEAN` to the executable if needed. Look in `evidence.fixedAlarm`. For a single direct timed start, the [solver check](../../compiler/bin/model/fixed-alarm.mjs) covers every decision that ends in the initial state, including a return from elsewhere. It has to exclude reentry, spending the timer and changing a saved instant. [Lean](FixedAlarm.lean) shows why those conditions suffice across any number of commits and restarts in the stated model. The compiler and SQLite implementations remain trusted. A [separate replay](../../compiler/bin/model/fixed-alarm-run.mjs) checks the timer rows before and after reopening the same file. A possible change needs a real execution before it is reported as `moved`.

A deadline can be unrelated to the timer even at creation. Check the [opening dates](#when-does-the-wait-end) too. The [late worker test](fixed-alarm.test.mjs) first pumps 8,176 ms after the due time. Preserving the alarm says nothing about when a worker wakes. Deferral, upgrades, replacing the database and multiple owners are outside this rule.

### From the first input to the posted number

```sh
compiler/bin/gamma review 04-bench/sprint/packet/baseline.gamma --brief --recover
node --test 04-bench/automatic/calculation-brief.test.mjs
```

Try reading [the rules](../sprint/packet/BRIEF.md) beside the report. An opening run of 39,502 with two misses ties a later run of 42,002 with one. Before the cutoff the second wins. At the cutoff the first does. When the second wins, a board reply echoing attempt 1 sends the display to “Check desk”. Change `s.attempt` to `1` in the posted display and a correctly echoed second attempt can still show up as first.

[Follow the decision](../../compiler/bin/model/calculation-brief.mjs) from both accepted ranges through the clock and score to [every reply and displayed value](../../compiler/bin/model/calculation-results.mjs). A second input with a different event ID checks an ignore while the original request is pending. The conclusion about ignoring the input comes from checking both the source and the decision inventory. The example checks one SQLite commit. The adapter bound assumes a fresh store and one owner, including recovery. A duplicated delivery can still produce two recipient records.

The sequence needs one caller and alarm, complete matching rule and field inventories, checked opening, write cap, echo comparison and one whole display. It can show different saved and transmitted scores. A missing answer, changed archive or overlong line leaves the ordinary selection of individual results. Eight lines normally suffice. Separate expressions for the sent and saved record or a longer alarm rule can need a ninth. A concrete mismatch and up to two restart findings can follow.

### How did the station choose that song?

```sh
compiler/bin/gamma review 04-bench/exp11-encore/original.gamma --brief
node --test 04-bench/automatic/alarm-choice-brief.test.mjs
```

For a fixed alarm that turns running counts into one request,
[read the calculation](../../compiler/bin/model/alarm-choice-brief.mjs)
together with [how the receipt is checked](../../compiler/bin/model/alarm-choice-replies.mjs).
Look first for the revision that permits a correction. Then
follow the two sums and the tie through the command and the lookup.
The public result needs both the correct status and the right data.

This summary fits a specific shape. The counts start at zero. A
common clock condition limits inputs. The worker can make at most one
write call, then retry a read. Both receipt paths compare the whole
saved record. One view displays a status and an optional result. Each
part needs its own checked evidence. A discrepancy, missing rule,
incompatible shape or overlong line leaves the ordinary highlights
in place. A [second example](alarm-choice-brief.test.mjs) calculates
a weighted dryer load. Use `--decisions` for other shapes or to see
each branch separately.

### Can two different pairs send the same message?

Run `node --test 04-bench/automatic/event-transaction.test.mjs`. In [Proposal](../exp7-pi/proposal.gamma), the alarm queues `Tools.finish` with `"after:" + saved.first + "," + saved.second`. Changing the pair from `("a,b", "c")` to `("a", "b,c")` gives `after:a,b,c` both ways. Read the request alongside the saved pair.

For a committed event, [the compiler](../../compiler/src/refine/scalar/induction/expressions.rs) exposes the specific append returned by a helper. The [consumer](../../compiler/bin/model/event-words.mjs) must trace every part in order to a literal or a handler field. A choice between two joins stays open. Changing a separator in the proposed formula or altering the queued text invalidates the evidence. With this change all 37 selected decisions above have equations for every projected field and no reported omissions. The example shows why the equation alone cannot guarantee unique identifiers.

A fresh review can now discover this pair on its own.

```sh
compiler/bin/gamma review 04-bench/exp7-pi/proposal.gamma --brief
node --test 04-bench/automatic/event-message.test.mjs
```

[Search](../../compiler/bin/model/event-message.mjs) starts with a checked text equation containing two distinct fields from the saved state or current input. Try moving a literal separator, or shifting the boundary between adjacent strings. [Replay](../../compiler/bin/model/event-message-history.mjs) two fresh histories through the normal guards and compare the whole queued request, including other arguments, timeouts and cutoffs. The examples must also agree on context, schedule, earlier requests and the remaining input fields. If another argument distinguishes them, there is no pair.

Look for `evidence.messagePairs`. The limits are four rules, 16 proposed input assignments, eight steps per history and eight SQLite stores. One of the 50 programs had an eligible join. Its two stores produced the Pi example. An unsuccessful search says nothing about uniqueness.

### What if the next decision happens before commit?

In [payout](../exp2-payout/payout.gamma) submit two approvals before the checks finish. An invalid signature leaves the machine waiting. The next approval can pass, so the transaction commits in `Paying`. Reverse the approvals and the second is ignored. The final payment looks identical. The events which caused it are different.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out "$out/payout"
node --test 04-bench/automatic/event-transaction.test.mjs
```

Read `next` as the state immediately after that decision, provided the whole transaction commits. The [expression check](../../compiler/bin/model/event-words.mjs) keeps the ordered text fragments of the approval and payment key. It allows different fragments to produce the same text. A string constructed by this example is a demonstration of matching, with no evidence of staff identity.

In `evidence.eventRules.rows` compare `examples`, `replays` and `batch.order`. The [trial](../../compiler/bin/model/event-transaction.mjs) checks each call to the generated machine against its expected input, including inputs that are buffered again. It compares stored timers including retired rows, queued requests, the inbox, observed emissions and the state after commit. An executable guard can reject a transaction. The rule requires a successful example for every target when a guard, deferred input or emission is involved. Only the trials check the order of replays and the emitted values.

[The controls](event-transaction.test.mjs) reverse, drop or repeat buffered payloads. One gallery input starts a print job and its timer. The next cancels both in the same transaction. Deleting the cancelled timer still fails the trial even when no active timer remains. The payment and scheduler examples try two buffered inputs at a time. They give no bound on the length of a real inbox.

### Which caller did the guard refuse?

In [the rail example](event-refusal.test.mjs) the program sends a positive lane number. The sign's guard wants a negative one. On an attempted `Route` the short review now reports the input, `direction` and the rollback. It keeps the table open. Read `evidence.eventRules.rows[].refusal` for the input sequence, prior state and source line. Reproducing one refusal is evidence about that attempt. A guard may deliberately reject some inputs.

**Can any caller take that branch?** The [separate check](../../compiler/bin/model/event-admission.mjs) uses the caller condition and the exact fields of that send. For `n > 0`, sending `n` to a sign that requires `n < 0` cannot work. Sending `0 - n` works. A positive number accepted only at `978643` is enough to keep the question open even if every trial failed. With a reproduced refusal and a proven conflict, `gamma review` returns `REVIEW` (exit 1). The branch can still have a useful purpose, for example to roll back deliberately.

Read `refusal.conflict` and `additionalRefusals` on that row. With `--out`, run `z3 current/event-conflict-1-1.smt2` from the output directory for the first row and exit. After checking the branch table, the final answers must be `sat` (the branch is possible), `sat` (it can form a typed request) and `unsat` (none can pass all the checks). The [bindings](../../compiler/bin/model/guard-terms.mjs) include the immutable arguments. Each source exit has its own proof even when two sends share a line, service and destination. This covers direct caller exits with one unconditional remote request and supported field comparisons. A timer firing, deferred work, emitted events or incomplete bindings keep this check open. The conclusion applies to that exit. Another branch can use the same service.

The same question applies to a caller with **no branch at all**. A sensor supplies a `Nat`, the service accepts an `Int`, and the request guard requires a negative reading. Neither declaration in isolation is contradictory. The connection rules out every successful send. See `evidence.eventRules.singleExits` and `singleExplored`. The [audit](event-rules-audit.mjs) counts this group separately from the branch tables. In 48 files it found 58 single-exit callers. Of these, 47 send nothing, nine send once and two have two send sites. Only the cancellation of a payout in `Checking` had an applicable request guard. The [conditional check](#which-cancellation-is-blocked) now considers the case where both requests are active. The [single-send controls](event-refusal.test.mjs) include a reachable conflict, an unreachable handler, one rare passing input and two callers sharing a service.

Run `node --test 04-bench/automatic/event-refusal.test.mjs 04-bench/automatic/event-clocks.test.mjs`. [The trial](../../compiler/bin/model/event-refusal.mjs) compares two builds and snapshots a fresh store before and after the refusal. The same guard must reject the caller. No committed state, ID, work, timer or observation may change. A store that swallows the error, shifts a timer or consumes the input contradicts the evidence.

[Independent schedules](event-clocks.test.mjs) include 150 pairs of early approvals with both orders of the two checks. Of these, 118 committed and 32 rolled back on deadline overflow. Another 25 child retries cover both sides of the cutoff and a timer overflow. With a payout retry alarm days late, a second adapter call starts one millisecond before cutoff, and none starts at cutoff or one millisecond after. These 178 runs exercise a single owner and simulated clocks.

### Which cancellations are queued together?

```sh
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma
node --test 04-bench/automatic/event-multiple.test.mjs
```

In `Checking` a payout may have a budget check, a compliance check or both outstanding. On `Cancel` and on `CheckTimedOut` it cancels just the outstanding ones. When both are present, the budget request comes first in the queue. Both handlers enter `Draining`. Only the alarm saves the rejection reason `"checks_timed_out"`.

Read `evidence.eventMultiple` for a single exit with several request sites. The [proof](../../compiler/bin/model/event-multiple-proof.mjs) checks the ordered active sites, payloads, timing and saved fields. A separate induction considers every incoming route including stays. The type admits two absent checks, but a fresh run from launch cannot be in `Checking` with both absent. Migration and restoration can break this premise.

The [replay](../../compiler/bin/model/event-multiple.mjs) requires a joint SQLite commit for each combination left in the check. A separate fixture exercises all four subsets, including zero. Two guards accepted in isolation can still rule out the pair. Overflow in the second cutoff leaves the first request and the input receipt uncommitted. An altered second timeout invalidates the account.

[Dispatch](../auto-holdout/dispatch/dispatch.gamma) adds a third decision with two sites. Together they bring the 50-source audit to 112 of 115, 167 direct examples and 14 FIFO trials. These checks establish queue order on committed decisions. They make no promise about the order of delivery.

### Will every active cancellation pass its guards?

In the [payout](../exp2-payout/payout.gamma) a customer can cancel before either check replies, or after just one reply. The 30-second alarm has the same three possibilities. If an earlier approval is waiting in the queue, it can run again inside the transaction.

```sh
npm run build:compiler
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out /tmp/check-admission
node --test 04-bench/automatic/event-multiple-admission.test.mjs
z3 /tmp/check-admission/current/event-admission-1.smt2
z3 /tmp/check-admission/current/event-admission-2.smt2
```

The [proof](../../compiler/bin/model/event-multiple-admission.mjs) starts at launch and checks all six later routes back to `Checking`. Whenever present, the budget ID equals `start.req + ":budget"` and the compliance ID equals `start.req + ":compliance"`. For each trigger, try to violate any active request's payload validation or guard. Passing the other request is never assumed. Read `evidence.eventMultiple.rows[].admission`. The earlier question in `eventRules.singleExits` only looks for a contradiction that rules out every passing request.

The [controls](event-multiple-admission.test.mjs) exercise the three combinations, then repeat each with an earlier queued input. A guard rejecting just `rare-☕` leaves all twelve positive examples intact. The [search](../../compiler/bin/model/event-multiple-refusal.mjs) now supplies that ID and reproduces four rollbacks. Try each trigger before any reply and after the budget passes. The compliance check is still outstanding in both cases. The [validation replay](../../compiler/bin/model/event-transaction.mjs) also rejects a host that checks only the first command and writes the correct rows anyway.

Both positive results concern these handlers on a fresh run. Another sender of the same operation can have a different answer. Other evaluation errors, later decisions in the transaction, database failures or upgrades can invalidate a larger claim. The proof stops before delivery.

The [caller audit](event-rules-audit.mjs) counts a guarded exit once.
`singleExits` in the underlying report searches for a conflict and can
stay open when approval is possible. The audit also checks the positive
proof from `eventMultiple`, reruns the solver and requires an actual
joint issue of all the sites in order. Payout's `Cancel` qualifies.
`refused` counts a witnessed refusal on particular arguments.
`conflicts` covers an impossible combination. `open` preserves the
uncertainty when neither side supplies sufficient evidence.

### Which reply exits are impossible?

A ticket desk checks that the serial number in a reply matches
the number on the request. Imagine the handler also compares the
serial, but with the test reversed. Every accepted reply takes
the dispute branch. The usual example for the valid branch will
never appear.

```sh
node --test 04-bench/automatic/remote-admission.test.mjs
```

On a missing history the [review](../../compiler/bin/model/remote-admission.mjs)
asks about each exit twice. Could it run on a typed reply? Could it
still run after the exchange check with any of the possible issuing
sites, including retries? Only the second question can exclude the
valid branch in this example. Each remaining case needs its own
SQLite history. A previously seen commit that contradicts the proof
fails the review.

Both the full and decision views name the rule and the affected
exit. This applies to a matching reply on a fresh standalone
instance. Another reply can still reach the same state. The rule
may deliberately make a defensive branch impossible. `ANALYZED`
leaves that judgment with the reader.

A [test](remote-admission.test.mjs) reclaims a read after restart.
Another sends a different lot on retry and keeps all three exits.
The 55-program audit still checked 371 of 371 remote handlers.
The new cases exercise guarded variants, including variations of
the [grain program](../grain/main.gamma).

### Can a reply pass and still produce a rejected command?

When a Payout check fails, Gamma may have to cancel the other
check. Can the cancellation fail its own rules? A committed example
can show the right check ID once. The following proof asks whether
*any* matching reply that passes admission can produce an invalid
request, assuming evaluation of the arguments succeeds.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out "$out/check"
z3 "$out/check/current/followup-1.smt2"
node --test 04-bench/automatic/followup-admission.test.mjs
node 04-bench/automatic/remote-audit.mjs "$out/audit"
```

The [query](../../compiler/bin/model/followup-proof.mjs) includes
every send on every exit of the handler, even a sibling without
an explicit guard. It links the incoming check to possible issuing
sites and accounts for any launch values it reuses on every return
to this state. Each request must have an active example. A second
[SQLite run](../../compiler/bin/model/followup-replay.mjs) checks
the order and arguments of the actual validators and the stored
commands.

For the two failing checks in [Payout](../exp2-payout/payout.gamma),
all active cancellations pass. A test changes just one rule to
reject an unusual ID. The ordinary example still passes. Its proof
stays open and the actual transaction rolls back on that ID.

The 55-program audit counted 18 ordinary reply handlers issuing
requests with a direct guard. All 18 have this proof. Twelve are
standalone. Four belong to [the second payout](../exp4-payments/payout-v2.gamma)
and two to [the publisher and indexer](../exp5-publish/README.md).
Run `node --test 04-bench/automatic/followup-peer.test.mjs`.

On a local call the check covers the actual subject, such as a
payment and a bank posting. The [paired replay](../../compiler/bin/model/followup-peer.mjs)
also checks who is waiting and what the Writer queues on startup.
Those steps are examples. For a Writer retry the proof needs the
current assigned head on every route.

### Which caller owns the next write?

[The payment Writer](../exp4-payments/writer.gamma) can receive
`Storage.watch::Confirmed`, answer one caller and start watching
the next. The incoming answer is about the first payment. The new
request must match the second one.

`compiler/bin/gamma review 04-bench/exp4-payments/writer.gamma --recover --peer 04-bench/exp4-payments/payout-v2.gamma`
marks this request `for the second caller`. The
[proof](../../compiler/bin/model/followup-proof.mjs) checks
that a second caller exists whenever this branch sends. It then
checks the new request against the remaining queue. It cannot
assume the reply commits or that the outgoing guard already passed.
A fresh SQLite replay checks the first owner's stored answer, the
nested validation calls and the second owner's waiting request.

Including `from` guards adds six handlers whose only outgoing rules
read the queue. In the [55-program count](remote-audit.mjs) all 24
eligible handlers across nine programs have proofs. They cover 25
request sites including two advances, with 26 fresh examples and 143
independently rechecked solver answers.

Run `node --test 04-bench/automatic/followup-peer.test.mjs`.
An extra guard refusing gross amount 9,973 leaves the ordinary
examples intact. The proof stays open and SQLite rolls back the
whole decision for that second payment. A fabricated second caller
also loses the proof. A separate verifier can veto the transaction
even when these request checks pass.

Fresh instances only. Timeouts, later deferred callers, other reasons
for rollback and actual delivery are separate questions.

### Which input made the cancellation roll back?

Start with the unmodified payout and run the tests above. To exercise the [rare refusal](event-multiple-admission.test.mjs) through the CLI, keep the approval module beside the changed program.

```sh
trial=$(mktemp -d)
cp 04-bench/exp2-payout/approval.gamma "$trial/"
sed 's/job == req + ":compliance"/job == req + ":compliance" \&\& owner != "rare-☕"/' \
  04-bench/exp2-payout/payout.gamma > "$trial/payout.gamma"
compiler/bin/gamma review "$trial/payout.gamma" --brief --out "$trial/audit"
z3 "$trial/audit/current/event-rejected-1-1.smt2"
```

Expect `review` (exit 1) and `sat`. Start the payout with `req = "rare-☕"` and `amount = 1`. After 30 seconds, `compliance_target` rejects the second cancellation. The whole transaction rolls back, leaving the original alarm and both outstanding checks. The same input also prevents an explicit `Cancel`. Whether to reject that customer is a separate decision for the owner.

For a single exit with several requests, the [bounded search](../../compiler/bin/model/event-multiple-refusal.mjs) tries up to sixteen paths, six decisions deep. Each accepted witness requires the same failed validation and calls in order from the generated program and a fresh SQLite replay. The alarm must be the next one due. The stored rows and observations must match the snapshot before the failed step. The saved solver query ties the attempted requests to the decision. The prefix is checked by execution.

An `open` result can survive the search. Regrouping nested joins in the parcel test confuses the proof but reproduces no failure. We keep these cases separate from `refused`. The examples do not establish that the guard always fails, or that a caller already in the deferred queue behaves the same.

### Which send rejected the argument?

The [Printer test](event-multiple-payload.test.mjs) calls `Recorder.mark` twice on one line. Both arguments come from a legal caller. A `mark` label must differ from 713. Put 713 in just the second field and both request IDs are allocated before argument construction fails. The transaction rolls back. Neither request is handed off.

```sh
node --test 04-bench/automatic/event-multiple-payload.test.mjs
```

In `evidence.eventMultiple.rows[].admission.refusals`, `site` is the zero-based source position, `allocated` the IDs observed during construction and `field` the failed argument. An inactive earlier site consumes no ID. An ordinary guard refusal has fully constructed commands. An argument failure has no such list. Each [argument check](../../compiler/bin/model/event-multiple-payload.mjs) needs an unambiguous field, a legal input, proof of the first failing evaluation and a fresh SQLite rollback. A separate `replay` means an earlier caller really stayed buffered after the step releasing it rolled back.

The direct and buffered examples concern the same value. Changing the caller type to reject 713 makes it an invalid input before either send. A guard rejecting 714 instead can coexist with the argument failure. The search needs a successful example of every required activation. This extra replay handles one caller deferred immediately before the entry that releases it. Operations with no `enforce` rule still check argument types.

Run `node 04-bench/automatic/request-audit.mjs`. The [inventory](request-audit.mjs) checks each generated remote operation, including unguarded operations, against the [compiler's list](../../compiler/src/compat/guards.rs). On 53 programs 105 remote operations were in scope, 24 of them in the narrower guard inventory. Among these programs three caller or alarm handlers issue groups on a single exit. Their payloads pass together in [Dispatch](../auto-holdout/dispatch/dispatch.gamma) and both [Payout](../exp2-payout/payout.gamma) cancellations. All three archived checks repeated. This count excludes request groups in startup and reply handlers.

### What if the worker wakes late?

The same [Printer tests](event-multiple-payload.test.mjs) arm a timer for 3,000 ms. Its handler sends the current time to two request sites. An argument rejects exactly 7,531 ms. A worker arriving on time succeeds. A worker arriving 4,531 ms late fails without consuming the timer. Invert the predicate and that same late arrival becomes the only success.

The [prefix search](../../compiler/bin/model/source-prefix.mjs) for grouped sends prefers an on-time worker. It can now suggest any later integer millisecond inside the 30-day search window. The [replay](../../compiler/bin/model/source-inputs.mjs) keeps the original due time in the event. For a rejection at 2,999 ms the formula considering an isolated decision sees a possible failure. The worker cannot fire before 3,000 ms from this start. A failed search leaves the claim open.

### Will waiting longer unblock the alarm?

Run the [rare cancellation](#which-input-made-the-cancellation-roll-back) example above, then inspect `evidence.blockedAlarms` and run `node --test 04-bench/automatic/blocked-alarm.test.mjs`.

A worker wakes after 30 seconds. The alarm tries to cancel two outstanding checks. One guard rejects the second cancellation. This leaves the original checks pending and the same alarm due. The runner still reports `RunnableNow`. Starting the worker later cannot change a rule that rejects this owner.

The [solver](../../compiler/bin/model/blocked-alarm.mjs) fixes the actual state, context and fired timer but leaves the worker clock free from the rejection through the largest safe integer. It recomputes which requests run, with their type constraints and guards. The [second worker](../../compiler/bin/model/blocked-alarm-run.mjs) opens the original SQLite file under another boot ID.

The [press test](blocked-alarm.test.mjs) has no guard. Its alarm is due
at 3,000 ms and tries to record the start and current times. Each must
be below 7,531 ms. If the worker wakes at 7,531 ms, the second argument
fails while the command is being built. The alarm fires inside the
transaction, both request numbers are allocated, and the transaction
rolls back before command validation. There is no committed command
list. An older scan stays pending.

The check links the failed field to that invocation and the earlier
evaluations. It confirms the same error and unchanged store on a second
boot. No safe later clock admits the two arguments. Change the allowed
times to zero or exactly 7,531 ms. A refusal at 3,000 ms now has one
later solution. The second worker commits at that time and hands off
both requests. A different helper failure on a proposed retry leaves
the answer open.

| Result | What the evidence says |
| --- | --- |
| `blocked` | No such time admits the group. A later retry left the file's logical contents unchanged and called no adapter. |
| `later` | The actual timer committed at one later time. The example records which requests reached the adapter. |
| `open` | The test could not conclude. In one Payout history the host had already claimed a sibling. Recovery can run first. |

These are examples of individual saved checkpoints. They use ordinary pump order, nondecreasing clocks and no intervening input or upgrade. A caller or a pending reply could change the result. In the [window control](blocked-alarm.test.mjs) the only passing instant is 91 days after creation. Moving it before the due time rules out every retry.

### Can a valid reply still leave its request unsettled?

In the [parcel starter](../../compiler/starter/main.gamma), replace `Ready => resume parcel` with `Ready => resume operation`. Both are strings. A worker gets `Ready` for the correct parcel. Its next request uses the operation key as the parcel. The `original_parcel` rule refuses to print. The transaction rolls back, including settlement of the successful check.

```sh
dir=$(mktemp -d)
sed 's/Ready => resume parcel/Ready => resume operation/' compiler/starter/main.gamma > "$dir/edit.gamma"
compiler/bin/gamma review "$dir/edit.gamma" --brief
node --test 04-bench/automatic/blocked-reply*.test.mjs
```

Look for `REVIEW` (exit 1) and `evidence.blockedReplies`. For one fresh claim, [three queries](../../compiler/bin/model/blocked-reply-proof.mjs) check that the observed rejection fits, every admitted reply of that tag has a route, and no allowed value or delivery time from the handoff onward can satisfy all the outgoing request checks. The last two queries must find no counterexample.

[SQLite](../../compiler/bin/model/blocked-reply-run.mjs) confirms the incoming answer passed and the outgoing request failed. On reopening, the starter reissues the read and the second answer fails again. A write has separate recovery behavior. The [tests](blocked-reply.test.mjs) cover a successful recovery, a new attempt and a refusal of `UncertainCrash` even ahead of an overdue timer.

The search tries a first handoff after launch and up to three callers. It needs one outstanding request and no deferred input. The proof keeps that exact checkpoint fixed. Other replies, new events or a different order can still succeed. Among 53 programs five had eligible handlers. The search found no refusals there. This gives no general assurance of acceptance.

### Can both requests pass together?

A rail switch sends `turn(n)` and `align(n)` in one decision. The first accepts `n ≤ 0` and the second `n > 0`. Test them separately and both pass. The transaction can never commit. `gamma review` can now stop on this inconsistency with no external specification.

Run `node --test 04-bench/automatic/event-requests.test.mjs`. [The check](../../compiler/bin/model/event-requests.mjs) links each request to the same caller variables, preserving separate names for the two guard checks. The solver must find a decision and properly typed requests. It records whether each guard can pass on its own and asks whether they can all pass together. For a conflict the joint answer is `unsat`. A separate final `sat` query matches the direct SQLite trial, including every sent field in order and the first rejected operation.

In `evidence.eventRules.singleExits` read `refusal.conflict.sites` and `refusal.commands`. The experiment covers two to eight distinct guarded operations on one caller exit. An unsupported field, a repeated operation or a missing guard leaves the case open. A direct observation of the request list and the rejecting decision distinguishes this refusal from later deferred work. [Changing the other queued argument](event-requests.test.mjs) while retaining exactly the original refusal breaks the comparison. A single common admissible input, however rare, prevents a claim that every transaction is blocked.

### Which cancellation is blocked?

Change just one argument of `Checks.cancel_compliance` in [the payout's `Checking` state](../exp2-payout/payout.gamma). Pass the payout ID `req` as the job ID instead of `ch.check_id`. The [test](event-requests.test.mjs) makes the edit in a temporary copy. A run with both checks outstanding now returns `REVIEW` even though the declared bounded checks passed. The job ID cannot equal itself with `":compliance"` appended. The existing `compliance_target` guard supplies that requirement.

```text
Checking + Cancel · Checks.cancel_budget L212, Checks.cancel_compliance L215 cannot pass their guards together.
One SQLite trial · Checking + Cancel · compliance_target L425 blocked Checks.cancel_compliance. Rolled back.
```

The trial first defers an approval. The failed cancellation leaves the caller's ID unspent. After compliance finishes, the same cancellation ID on that instance succeeds and queues only the budget request. The [proof](../../compiler/bin/model/event-requests.mjs) applies where all the listed requests are active. It does not imply every cancellation fails.

Run `node --test 04-bench/automatic/event-requests.test.mjs 04-bench/automatic/event-request-lengths.test.mjs`. The [controls](event-request-lengths.test.mjs) make two guards refer to the same word using different literal numbering. Each can accept an input alone. They cannot both require a positive increase in length in opposite directions.

### Which requests actually ran together?

A dispatch always calls `audit(n)`. With an input mode it also calls `red(n)`. Without one it calls `blue(n)`. Both audit and blue require `n ≤ 0`, while red requires `n > 0`. Every guard can pass on its own. All three calls can never occur together. The useful finding is narrower. The audit and red pair can never pass together. At zero the audit and blue pair succeeds.

The [search](../../compiler/bin/model/event-activations.mjs) tries the exact list of sends on a single caller exit. For every omitted send the solver must establish that it is inactive in that case. It checks that one exit is selected, the active requests can be constructed together and their combined guards cannot pass. The [replay](../../compiler/bin/model/event-activation-run.mjs) must also reach this selection, identify the actual guard and check the rollback in SQLite. Only the combination of both results warrants `REVIEW`. See `evidence.eventRules.activationExplored` and `refusal.conflict.activation`, which lists the inactive sites. Additional examples appear under `additionalRefusals`.

Run `node --test 04-bench/automatic/event-activations.test.mjs`. All eight choices of guard direction, two modes and three values give 48 independent dispatch tests. The search tries at most 24 selections from exits with at most eight sends and handlers with at most eight exits. It applies only to open rows without a previous refusal and requires distinct operation names with a guard for each active send. It can miss other selections, including a second error on a previously reported row.

### Does the name fit?

A caller chooses `"west"`. The guard accepts `n + "-lane" == "east-lane"`. The lengths agree. [Checking the actual letters](../../compiler/bin/model/guard-words.mjs) rules out a successful request. Change the caller to allow any name except `"west"`. A failed trial can still appear, but `"east"` prevents a claim that every request fails. Run `node --test 04-bench/automatic/event-refusal.test.mjs`.

Each successful guard append preserves the ordered UTF-16 units of both operands. Source and guard atoms share one numbering after translation. Only words mentioned in the check need a reverse mapping to their numbers. This handles `"a" + "bc"` and `"ab" + "c"` spelling the same word. There is no bound on the input length. The solver expands at most 512 units of literal text across the table, keeping lengths for the rest. It can still admit impossible assignments and it can time out. Either leaves the verdict open.

### Which optional fields did the event save?

Run `node --test 04-bench/automatic/event-options.test.mjs` or inspect `compiler/bin/gamma review 04-bench/auto-holdout/radio/app.gamma`. A radio slot can be empty or carry data when the producer chooses `Take`. To follow a copy through this decision the [checker](../../compiler/bin/model/event-options.mjs) reconstructs the layout from the generated wire types. It checks the presence tag first. A payload equation must hold when the value is present. An unconditional read requires proof of presence on that branch.

The [tests](event-options.test.mjs) distinguish saving an item, leaving it alone, clearing it and handing it off. A missing item, a narrower record and a changed SQLite payload cannot justify a copy. One wider record has an empty object as a field. Comparing only the scalar fields loses that property. In this case the verifier leaves the whole-record claim open. Nested options and other variants need separate evidence.

The [print desk](../auto-holdout/dispatch/dispatch.gamma) can hold two offers. If `Select` queues a booking, does the next state keep the exact offer in the command? A single present offer has to match the entire new state and the entire request argument at the same time. Seven equalities picked independently from either offer could otherwise yield a price from one shop and a ticket from the other. The proof allows identical offers. It establishes the common value. It cannot identify a unique winner from that equality.

### Which earlier vote did the request use?

A counter submits a revision, a badge and a quantity. The [depot](../depot/README.md) remembers the last two fields of a second submission and can later choose a badge from either saved vote. An input field name leaves the choice ambiguous.

```text
next.second = Some({ badge = input.badge, units = input.units }).
sent.witness = (saved.first.badge if input.units = saved.first.units, else saved.second.value.badge).
```

The first equation applies when a split is saved. The second applies on filing. The [constructor check](../../compiler/bin/model/event-options.mjs) covers every output field and reconstructs the complete record on SQLite examples. The [text check](../../compiler/bin/model/event-string.mjs) tries a constant choice or a single test with two results. It proves that the test can be evaluated on that exit, that each selected payload exists when read and that the resulting string matches the actual request. Placeholder numbers from inactive constructors cannot justify a string. Other cases stay unresolved.

```sh
compiler/bin/gamma review 04-bench/depot/packet/baseline.gamma
node --test 04-bench/automatic/event-{options,string}.test.mjs
```

The independent [assay test](event-string.test.mjs) makes the same choice for two laboratory instruments. It also changes the helper, the persisted record and the outgoing request. A valid equation can faithfully describe a wrong choice. Compare the named counter with the quantity they actually reported.

### Did anyone cast that vote?

A queued request can contain a real badge and a real quantity even though nobody with that badge counted that quantity. For the [depot](../depot/README.md#did-these-values-travel-together), inspect `evidence.recordMatches` or try the [independent inventory experiment](event-records.test.mjs).

```sh
npm run build:compiler
node --test 04-bench/automatic/event-records.test.mjs
compiler/bin/gamma review 04-bench/depot/packet/baseline.gamma --out /tmp/gamma-votes
```

The [query](../../compiler/bin/model/event-records-proof.mjs) takes two to four sibling records of the same named type, including optional ones. For every member it finds the unique distinct outgoing field that always equals that member of some present record on this exit. It tries every field of the right type, without matching names. Then it asks a stronger question. Can the request differ from **every whole record**? A positive guarantee needs a universal match and at least two uniquely matching choices [replayed in SQLite](../../compiler/bin/model/event-records.mjs). A mixture needs an actual history, prior state and pending request. A theoretical mixture alone stays open. The saved `current/event-record-1.smt2` includes both checks.

The inventory test runs 540 histories across two implementations. Two irrelevant columns imitate real ones on every queued sample. The solver still rules them out. Both implementations queue 144 requests. Only the changed one mixes records, 36 times. Changing the saved record or the outbox behind the checker withdraws the result.

This check covers selected direct caller decisions with one unconditionally queued command, up to eight scalar members and sixteen outgoing fields. Ambiguous assignments, other layouts and a fixed single source can yield no finding. Equality establishes agreement of values. It cannot identify which object was used when values coincide, tell whether mixing is allowed or establish what a recipient did.

### Can the printed condition change the decision?

A review may repeat every earlier test in every row. That makes it hard to see what the third counter must do. For a wide table, [the printer](../../compiler/bin/model/guard-labels.mjs) can use the failure of earlier rows to simplify later ones. Read `else if` from the top. An earlier test must have returned false before the next row applies. A missing payload or failed sum does not count as a false answer.

For up to ten distinct tests, the checker considers every combination of true, false and unavailable. It compares each abbreviated row with the original, including which values must be available. If conditions overlap, the table is too large or the comparison fails, it keeps the full rows.

The [independent reader](../depot/labels.mjs) parses the displayed comparisons for all seven depot cases. It checks the written conditions in order against the original guards in Z3. It treats missing fields and failed arithmetic separately from false results. Its vocabulary is deliberately limited to this exercise. It rejects familiar-looking edits such as allowing a difference of three to reach the lead.

```sh
node --test 04-bench/automatic/guard-labels.test.mjs
node 04-bench/depot/labels.mjs --edits
```

### Can the organiser still cancel?

In [the cleanup program](../litter/cleanup.gamma), cancel while the desk is counting volunteers or while the organiser is choosing a route. If the input commits, it stops the plan. No write can have been queued for that instance. Choose the route first and it queues exactly one text. Further choices and cancellations are ignored.

Run from the repository root after building the compiler. The last command checks each set of states against a second inventory of handler exits.

```sh
compiler/bin/gamma review 04-bench/litter/cleanup.gamma --brief
node --test 04-bench/automatic/caller-actions.test.mjs 04-bench/automatic/early-input-review.test.mjs
node 04-bench/automatic/caller-actions-audit.mjs $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

The [proof](../../compiler/bin/model/caller-actions.mjs) includes every branch, including any that cannot run. Start with states entered by a write and mark everything reachable from them. The remaining states have no previous writes. Reverse the walk to find states with no possible future writes. This works across any number of timer firings, replies or retries. A handler which sometimes queues a command needs a closer look. Reaching a terminal alone cannot rule out an earlier write.

The [audit](caller-actions-audit.mjs) found 16 tables in 46 programs. Among 93 active combinations of states and inputs, 19 stop before any write, 59 ignore the input, four queue a write and 11 have other handlers. [SQLite](../../compiler/bin/model/caller-action-run.mjs) confirmed 64 examples. The summary of stops and writes requires a complete set of examples and a classification for every active combination. The full form distinguishes a handled stay from an ignored input. Either can consume the input ID.

This applies to fresh instances, new committed inputs and successful reads. See `evidence.callerActions` for individual histories. The table excludes deferrals, local peers, keyed replies and emissions. A [control](caller-actions.test.mjs) saves a message in a declared read. Even a proof of zero queued writes cannot rule that out.

### What happens to the next caller?

A conditional handler can lead to a state with no explicit caller handlers at all. At the [depot](../depot/packet/baseline.gamma), file two agreeing counts, then send another count or feed message. Both are ignored. The committed request remains pending with the same payload. At the [print desk](../auto-holdout/dispatch/dispatch.gamma) the alarm has already started the booking by the time another input can arrive.

Run the audit [above](#can-the-organiser-still-cancel) or try the [focused tests](caller-continuation.test.mjs).

```sh
node --test 04-bench/automatic/caller-continuation.test.mjs
compiler/bin/gamma review 04-bench/automatic/view-split/pickup.gamma --out /tmp/locker-continuation
```

The [caller search](../../compiler/bin/model/caller-action-run.mjs) can take suggestions from completed event and reply examples. It starts with fresh storage and executes every input again. The [replay](../../compiler/bin/model/early-input-run.mjs) checks consumed IDs, requests, actual calls, timers and state. At the locker the worker reopens an abandoned release, commits the recovery decision and starts the history read in the same pump. A new scan and a cancellation are tried separately after that pump. See `evidence.callerActions.samples` and the `reboots` entries. These are real reopens under a simulated interruption.

Across 52 programs, 14 had no applicable caller table and six used excluded features. The other 32 had 184 combinations of active state and caller. SQLite confirmed all 141 simple cases, comprising 99 ignores, 32 stops, six reads and four writes. The 43 other handlers have separate event rules. The count excludes their branches. Multiple abandoned claims and additional due work in the recovery pump are outside this replay.

### Can we discard during a read?

Run `compiler/bin/gamma review 04-bench/tint/tint.gamma --brief` and `node --test 04-bench/automatic/caller-reads.test.mjs`. In the paint shop a discard in `Measuring` cancels the pending meter read. An [edit](../tint/edits.json) turns that handler into an ignore. Now the queued read survives and the shop can still get an answer. Repeating the same event ID does nothing.

The [inventory](../../compiler/bin/model/caller-actions.mjs) distinguishes reads from writes and lists each state that ignores the event. For a program that only reads, the shorter stop rule needs every live state's response to that event and a SQLite example in each. The [search](../../compiler/bin/model/caller-action-run.mjs) first missed `SignOff`. Reusing the inputs from the release check reached it with both meter codes matching. Only a fresh replay of the whole history counts.

Running the audit above on 49 programs produced 20 tables with 118 cells. Of these, 27 finish, six queue reads, four queue writes, 69 ignore the event and 12 have other handlers. Fresh SQLite trials exercised 89. On the paint shop the 14 simple cases all have examples. A separate event rule covers both outcomes of `Release` in `SignOff`. A real read that already crossed the boundary can still reach the meter.

### What does a new scan actually ask for?

In the paint shop, run `compiler/bin/gamma review 04-bench/tint/tint.gamma --brief --out scans`. Inspect `evidence.callerActions.claim.rows[].read` and run `z3 scans/current/caller-read-1.smt2`. The first row should give `sat` then `unsat`. The first check admits an input. The second looks for a missing exit or a wrong assignment.

```text
Scan · timeout Ready/Retry/Retint 5s → Measuring(input.chip). Queue Meter.read(batch=start.batch, chip=input.chip).
```

`input` is the new event. `saved` is the preceding payload. The value in parentheses after the destination is the **new** payload. A read can take the previous chip for one and the newly scanned chip for the other. A request timeout is the interval for the attempt. It does not set a deadline for getting the request out of the queue.

The [check](../../compiler/bin/model/caller-read-rules.mjs) reuses the caller decision proof for a read with a single exit, then repeats the decision on SQLite. Where possible it changes just the last payload. The short rule groups matching assignments, lists timeouts separately when they differ and requires an example for every active state's reaction to that event. The full table lists which states ignore it. Run `node --test 04-bench/automatic/caller-reads.test.mjs` for the [edits](../tint/edits.json), including a change that shortens only the corrected batch's timeout.

### What can happen on the second wait?

[North Yard](../grain/README.md#two-lab-requests) waits in the same state for both lab tests. A timeout can queue one more test on the first visit. A timeout on the second goes to Hold. A missing result goes to Hold either time. Withdrawal can cancel either request.

```sh
compiler/bin/gamma review 04-bench/grain/main.gamma --out visits --brief
z3 visits/current/repeat-entry.smt2
```

[This check](../../compiler/bin/model/repeat-entry.mjs) connects every arrival to every possible next decision using the saved values. A solver answer of `unsat` rules out a pair. Keep the rest and follow the possible paths, including callers that leave the request outstanding. Reaching a third request, an ambiguous retry or another way back into the state prevents this conclusion. Compare solver output with `evidence.repeatEntry.proof.expected`.

The program must start by queuing a single remote request and waiting without timers or deferred inputs. For each reported event, [SQLite tests](repeat-entry.test.mjs) exercise it both on the initial visit and after each possible first retry trigger. A caller can arrive before or after handoff. A requeue names the operation. Its arguments may change. Cancellation of a dispatched request cannot undo a service effect.

### What does the retry counter count?

In [payout](../exp2-payout/payout.gamma), replace `p.attempts + 1` with `1` and remove the contract. Gamma can still prove that the lookup handler only enters `RetryWait` when `attempts < 5`. The counter stays at one. Six identical adapter calls occur in 75 simulated seconds. In the original, at most five requests queue per fresh instance. All five time out in this example and five negative lookups lead to `NeedsReconciliation`.

For a short report the [formatter](../../compiler/bin/model/brief.mjs) keeps this count beside the cutoff. The [original application tests](original-review.mjs) require the six sends to remain visible alongside other payment examples.

[Find a local threshold](../../compiler/bin/model/retry-counts.mjs) between two and sixteen without assuming the saved invariant. Otherwise a field known to stay at one would satisfy any larger limit. The three solver questions check whether continuing just below the threshold is possible in the handler, continuing at or above it is impossible, and stopping at the threshold is possible. Reachability of those inputs is a separate question.

[Replay on SQLite](../../compiler/bin/model/retry-count-run.mjs) requires the same write, a timeout, an isolated read with a payload-free answer and the same timer before each retry. Check the payload, clock, timeout, deadline and new attempt at the adapter. The example establishes handoffs, with no claim about acceptance by a real recipient or indefinite repetition.

Run `node --test 04-bench/automatic/retry-counts.test.mjs`. Look in `evidence.afterRead.retryCounts` and rerun `z3 DIR/current/retry-count-0.smt2` with the saved directory. A completed check returns `sat unsat sat`. The search tries at most six candidate questions per program.

### Can the worker start the same write twice?

A [cleanup text](handoff/README.md#can-a-restart-send-the-same-text-twice) can reach its adapter zero times or once after a crash. For one fresh instance on a continuous SQLite history, `evidence.workerCalls` applies the same rule to every declared write. The [proof](../../compiler/bin/core/Claims.lean) also counts accepted replies. Reclaiming one read six times can still authorize just one follow-up write. A transport can create two messages in one call.

### Can a rolled-back request reach an adapter?

[Try a seat reservation](handoff/README.md) with a provider recording each call in a separate SQLite database. Both worker entry points now reject an enclosing transaction. Removing that guard lets the provider see six reservations with only one committed in the worker.

### Does the deadline limit retries if the counter breaks?

Yes, conditionally. In the edited payout above, a fresh instance can queue at most **103,680** payments if its decision clock never goes backwards (including on restart) and persisted timers cannot fire early. Every new payment must wait at least five seconds. The last one must queue strictly before the six-day cutoff. In milliseconds the bound including the first request is `1 + floor((518400000 - 1) / 5000)`. The original counter proves a much smaller limit of five without these timing assumptions.

[The calculation](../../compiler/bin/model/elapsed-counts.mjs) uses the [same cutoff](#when-does-the-dispatch-window-start) across all queue sites. Z3 must also exclude late queueing in every later handler. A check just before dispatch would still allow a queue full of expired requests. For an inclusive cutoff the last millisecond counts too.

Find the shortest delay on **any** path from a write to the next. Each issue must enter a state and queue at most one such write. A stay can spend time without restarting a clock. Only a unique relative timer that cannot be deferred earns time. The compiler checks the actual alarm on every entry. If SQLite fires it in an example, review also looks for a matching due date. The JSON field `basis` distinguishes `entry` from `entry+SQLite`. Lookups and worker crashes can be immediate. A bypass can reduce the delay to zero.

Inspect `evidence.currentCutoffs.elapsed`. Run `node --test 04-bench/automatic/elapsed-counts.test.mjs`. A file-backed shelf reservation reached three queues at 0, 5 and 10 ms. Allowing the exact cutoff gave a fourth at 15 ms which expired before the adapter ran. Rolling the clock back or shortening the stored delay also broke the strict limit. This bounds queued commands, including cancelled ones. It gives no bound on recipient actions.

[Recheck this limit with Lean](bounds/README.md#what-if-the-deadline-is-the-only-limit). The reader recompiles, rebuilds a separate date argument with Z3 and checks every entry edge. The author supplies no theorem. The timing and compiler assumptions still matter.

#### Can the six-day bound actually be reached?

Run `node --test 04-bench/automatic/retry-clock.test.mjs`. With the counter reset, let each payment immediately report `UncertainCrash`, answer its lookup with `NotFound` at the same instant and fire the retry timer exactly on time. The ordinary generated machine queued 103,680 payments in 311,044 decisions. The last was five seconds before the cutoff. On the cutoff the machine entered `NeedsReconciliation` without another send. These are simulated inputs to executable decisions.

A separate file-backed test reopens SQLite after each claim and changes the boot ID. Across 27 shorter runs it counted 1,437 queued payments including two that expired before handoff. The fastest runs reached the bound in all eight counter-reset versions. In the ninth version the window permitted twelve, but the counter stopped at five. Finally an independent path enumeration checked the spacing calculation on 118,283 small synthetic graphs.

### Can the worker keep calling the adapter?

[The ticket desk](handoff/README.md#how-many-attempts-can-leave-the-worker) retries even on `Expired`. No deadline guard stops the queue. The shared cutoff is 12 ms after the first issue and every retry needs at least 4 ms. Only the first three attempts can pass the runner's strict gate.

Inspect `evidence.currentCutoffs.eligible` for the maximum count of distinct write attempts queued **before** the cutoff. This also bounds attempts reaching the standard adapter when pumping committed work with nondecreasing clocks across restarts, including the clock read at dispatch. Ties expire. `elapsed` separately counts all queues where the code supplies a guard. A stronger queue limit suppresses redundant output. Neither count constrains copies made by the adapter or the number of provider records.

### What changes if a retry queues exactly at expiry?

Run `node --test 04-bench/automatic/cutoff-pair.test.mjs` with the compiler built, Node 24, TLC and Z3 available. In [the parcel example](cutoff-pair.test.mjs), allowing a retry at 15 ms adds a fourth SQLite queue. The pump settles it with `Expired`. Both releases called the adapter three times. Extending the cutoff to 16 ms instead gives a fourth call. Those examples use an adapter that returns the `TimedOut` tag immediately. Waiting for each actual timeout moves the retry times and can miss the tie.

For `gamma review OLD NEW --brief`, [compare the proved limits](../../compiler/bin/model/cutoff-pair.mjs) separately from counts observed on the same pump schedule. Look for `evidence.cutoffPair`. The first eligible changed method needs a shared example launch, proved queue and eligibility limits on each release, and no tighter counter. [Replay](../../compiler/bin/model/cutoff-trial.mjs) handles one initial write and isolated retries driven by timers. It tries up to 24 pump times from the two minimum spacings and a second schedule delayed to the earlier cutoff. Even matching upper bounds can hide different behavior on that delayed pump. A missed example leaves the question open. No provider is contacted.

### Did the retry reach the adapter?

A recovery handler can queue a second booking just as the offer expires. [Two print runs](../auto-holdout/dispatch/README.md#did-the-desk-book-again) give different answers. One repeats the call. In the other SQLite commits `Expired` and never calls the adapter a second time.

For each sampled isolated write, single-file review tries a worker replacement and a timeout. If the next write expires immediately, it can also try a new input with future dates in plain records extended by one timeout. It retains the event clock and validates the new inputs, actual claim, retirement and further call or expiry. See `evidence.retryHandoffs`. A second call does not establish a duplicate commit. A repeated payload may describe two different legitimate intentions.

At most 48 runs, including up to 12 with different dates. The runner needs a single party, a real owner change on the crash path, one live write and no intervening steps. A fresh worker opens the same SQLite file. The adapters and clock are simulated. An empty search leaves other writes, later steps and other schedules open. A timed-out worker and a real process kill are separate experiments.

```sh
node --test 04-bench/automatic/retry-handoffs.test.mjs
node 04-bench/automatic/reply-paths.mjs --retries "$out/reviews"
```

### Which field changes on retry?

The first lookup uses a transfer number. A timeout and a timer later,
the same lookup uses the origin instead. Give those inputs equal
values and the difference disappears.

For one program [the check](../../compiler/bin/model/retry-contrast.mjs)
looks for two calls to the same operation, with the same state and
saved data at both handoffs. It tries a second start differing in
one scalar. The two argument records must differ in one scalar in one
run and match in the other. The second call stays fixed. Both runs
must reach the adapter through SQLite with the same timing, events
and simulated replies. If an earlier request also changed, the full
report says so. Real replies to that request could differ.

Look under `evidence.retryContrast` for both runs. The search takes up
to 24 schedules, 512 decisions and eight stores. It starts from
ordinary timeout examples, requires a single live attempt and allows
one intervening alarm or caller. It omits crashes and concurrent
requests. A switch can be deliberate, as the backup pager in the
[tests](retry-contrast.test.mjs) illustrates. Silence leaves other
inputs and paths open.

```sh
node --test 04-bench/automatic/retry-contrast.test.mjs
```

### Can the caller still check again?

Suppose a save times out. A lookup says `Missing`. Does that end the request? [Compare the two answers](../auto-holdout/pocket/README.md#when-a-record-is-missing). Single-file review tries the data-free answers to a lookup after both timeout and worker replacement. It reports the resulting state, whether it is final and what happens on a further caller action, timer or immediate request. If the worker sends another write instead, look for a second handoff. That shows what reached the adapter. Only the recipient can say what it committed.

The [SQLite experiment](after-read.test.mjs) starts with a history that reached a receipt. It checks the actual inputs, clock, state, context, claims and request data. It tries up to three starting histories, eight answers per read, four next actions and 40 runs. If the next lookup has identical operation and data, the experiment may offer the earlier receipt as a possible later answer. An actual service might exclude that schedule. Check `evidence.afterRead` for individual runs, public views and skipped cases.

```sh
node --test 04-bench/automatic/after-read.test.mjs
# After generating Pocket Copy reports
node 04-bench/automatic/receipt-equations.mjs --alternatives "$out/reviews"
```

### When do the two answers always agree?

```sh
node --test 04-bench/automatic/receipt-equation.test.mjs 04-bench/automatic/receipt-conditional-send.test.mjs
scratch=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/supply/app.gamma --out "$scratch/proof"
z3 "$scratch/proof/current/receipt-0.smt2"
z3 "$scratch/proof/current/receipt-reopened-0.smt2"
```

Start in Booking. Keep the saved move and the original arguments the same. Give `Moved` a receipt, or lose the answer to a timeout, enter Checking and give `Found` the same receipt. If both paths commit, the complete final data agrees. The clocks need not match. A missing or dishonest reply, different lookup, further work, intervening event or new send falls outside this statement.

Read `evidence.receiptPaths.agreement.rows` for the exact events and states. [The comparison](../../compiler/bin/model/receipt-equation.mjs) needs two real SQLite endings. The first Z3 answer (`sat`) checks that the source route pair is possible in its abstraction. The second (`unsat`) excludes different terminal tags or fields, including data hidden from a view. Missing intermediate fields become unconstrained. Every terminal field must be represented. Tree size is limited to 256 branch combinations and the script to 8 MiB. An open formula alone cannot establish a reachable difference. A proof contradicted by the sample or its control fails review.

To [replay the survey](receipt-equations.mjs), pass one or more existing review directories. For example, after [running the corpus](after-loss-corpus.mjs) use `node 04-bench/automatic/receipt-equations.mjs gamma-reports/after-loss`. In the first run, 22 stripped programs, 32 field cases, 17 radio cases and 28 crate cases supplied 66 comparisons. 61 had proofs. Three had observed public differences and two task results exceeded the scalar projection. Programs can share source and the search can miss reply pairs.

[Terminal variants](receipt-variants.test.mjs) bring the timeout count to 62 proofs, three observed differences and one unsupported result. With `--reopen`, 61 have proofs and the same three have differences. One result remains unsupported and one pair lacks a complete restart example. A constructor written directly at a return or selected by a nested `if` expression can carry a unit or a fully represented payload. Each leaf needs a known constructor and a translated path condition. At depth 24 or beyond 256 choices the comparison declines that expression. Compare the named tag and the selected payload with the independent protocol schema before asking for equality. A hidden change can matter even if both versions print the same message. Run `node --test 04-bench/automatic/receipt-variants.test.mjs`.

[Assembled room details](receipt-variants.test.mjs) close the remaining projection gap in that run. Among 66 timeout comparisons, 63 now have proofs and three have observable differences. The reopened worker has 62 proofs and the same three differences among 65 comparisons, with one unmatched case. The two routes share an otherwise arbitrary function on string pairs. Equal operands must give equal text. Different pairs might give identical text. This rule applies to represented terminal expressions. A removed equation leaves the room result open. Appending one character on a rare branch exposes a different stored value on SQLite.

To investigate the unmatched restart, add `--reopen --explain` to the survey. The original crate report `c0bfcbc0410c` reaches `Pool.move::UncertainCrash` in `Booking`. Every route in that handler ends in `Stopped` without a call (line 129). When the handler has a possible alternative, the survey leaves the case unreached. A [second test](receipt-actions.test.mjs) checks two actual runs. With the same recorded write, timeout asks `Pool.receipt` and reopening stops. Run `node --test 04-bench/automatic/receipt-actions.test.mjs`. A mismatch in the request, starting history, record, attempt or restart invalidates this example.

When the first pair agrees and the model allows a difference, [try another receipt](../../compiler/bin/model/receipt-search.mjs). Keep the sampled job, pending write, loss and lookup fixed. Try changing a single field, then different data, then the delivery clocks inside the timeouts. Per open comparison this adds at most one assignment of up to 64 receipt fields and two SQLite replays, plus two for a control. Only a successful replay can add a witness. `search` reports the counts. When `samples[i].suggested` is present, the corresponding `agreement.rows[i].initial` retains the original comparison.

Run `node --test 04-bench/automatic/receipt-search.test.mjs`. A single unusual reference changes the crate result only on lookup. Another example needs an exact numeric grade, an absence flag and the original record ID. Rejecting the proposed grade at the boundary removes that witness. Missing a witness leaves the question open.

The second query requires another pair of SQLite runs. In `evidence.reopenedReceipts` the write is already claimed. The runner closes the database without an answer, reopens it under another owner and observes the generated `UncertainCrash`. There was no process kill. A timeout proof does not transfer. Each loss gets the same independent search budget. Add `--reopen` before the directories in the survey command to retry the original prefixes. On the same 66 inputs, 65 reached the corresponding lookup. Of those, 60 had proofs, three had visible differences and two needed more result structure.

### Which fields still agree on a cold restart?

Run `node --test 04-bench/automatic/answer-recovery.test.mjs` and `compiler/bin/gamma review 04-bench/exp4-payments/writer.gamma --recover`. The [Writer](../exp4-payments/writer.gamma) finishes only when the operation and posting agree with the entry sent to storage. The caller and Writer both use attempt one. A claim needs the right participant, instance, attempt and generation. The [replay](../../compiler/bin/model/answer-recovery.mjs) checks the build, the request bodies and [which answer SQLite committed](#which-reply-did-sqlite-commit) before adding examples. Separate branches after the kill never share claims or states.

See `evidence.currentAnswers.recovery`. The [stripped corpus](after-loss-corpus.mjs) has 15 programs with scalar field comparisons. The 22 entries produced 106 relevant answers before interruption and 2,362 after, with 16,074 comparisons across fields. The counts include branches from the same checkpoint. Seven programs supplied no question. Combining the ordinary and restart trials gave examples for 37 of 41 transitions with questions. An unobserved transition can be unreachable. An observed equality on its own proves nothing about other inputs.

### Do simultaneous events give different answers?

See also [two ways to lose a distinction](timing/README.md#two-questions-now-visible-in-ordinary-review). A lane can ask for the same reading as its sibling. Two different endings can give the caller the same card. Review prints these as questions with committed examples.

Run `node --test 04-bench/automatic/orders.test.mjs` and `compiler/bin/gamma review 04-bench/exp7-pi/driver/deadline.gamma`. The 30 ms alarm competes with an in-flight reply. One order gives `Received`, the other `Expired`. In [the checklist](../auto-holdout/checklist.gamma), one positive and one negative answer give `Blocked` in either order. Accepting the first positive answer changes that.

The [sampler](../../compiler/bin/model/order-samples.mjs) proposes a prefix and a pair of replies, or a timer and a caller or reply. A [real runner](../../compiler/bin/model/scripted-run.mjs) holds simultaneous claims until the chosen answers arrive. Two fresh runs use identical inputs and simulated clocks. A cancelled timer cannot stand in for its replacement. A late answer to a retired claim cannot finish the new attempt. The comparison covers the immediate public views, results, outstanding requests and emissions. It may expose a temporary difference, such as a cancellation still pending in payout.

On 22 original and 22 stripped programs, each run compared 68 pairs across five programs. Order affected the scheduler, payout and Pi deadline. Five programs need a bound peer. The rest produced no eligible pair in the sample. The search tries up to 1,500 inputs, twelve preceding deliveries and 32 pairs per program. It excludes crash histories and simultaneous timeouts. [Controls](orders.test.mjs) cover a guard that rejects one path, private differences with an identical view, and an intentional race.

[Source-guided reply checks](order-replies.test.mjs) can find two ordinary answers the sampler missed. In the [timing example](timing/README.md), one edit changes the margin only when both a difference and a sum have particular values. The [comparison](../../compiler/bin/model/order-formula.mjs) shares one start and puts each answer on its own attempt in both orders. The solver suggests 100 and 60,100. Two fresh SQLite runs publish 60,000 and zero. A different private value with an identical public view is insufficient.

For two calls queued at startup, `evidence.orders.orderCheck` can also prove identical terminal state and fields. Both ordinary replies must commit at one instant with no other input. The proof excludes timeouts and says nothing about the first observation. It requires a matching replay and full terminal data, with no extra work, emission or unmodeled effect. Prefixes after a caller can supply examples only. This search allows eight event pairs, 256 route combinations per pair, 256 generated decisions and 24 store executions beyond ordinary sampling.

Run `compiler/bin/gamma review 04-bench/automatic/timing/safe.gamma --out NEW_DIRECTORY`, then `z3 NEW_DIRECTORY/current/reply-orders.smt2`. Each group of five answers checks a possible launch, hazards before the second answer, a possible pair of orders, uncovered outcomes or calculations, then differing terminal tags or data. The required answers are `sat unsat sat unsat unsat`. A missing proof remains open.

### What if two people submit at once?

Two reviewers give a paper scores of 5 and 2. With both submissions
at the same simulated instant, one particular edit produces `Poster`
in that order and `Declined` in the other. In a warehouse example
one order calls `Inventory.post`. The other ends in `Review`.

[The comparison](../../compiler/bin/model/ordering-contrast.mjs)
uses two distinct IDs for one caller event and keeps each ID with
its original payload. It tries a common start and the same submissions
on two new SQLite stores. The first submission must leave a live
machine with no request. After the second submission the worker
pumps immediately. Compare the public ending or the actual first
write handoff, including method and arguments. Private state alone
is insufficient.

Run `node --test 04-bench/automatic/ordering-contrast.test.mjs`.
An intentional first submission priority also gives a difference.
Equal public endings with different private tags do not. These
examples use at most 64 proposed pairs, eight stores and a simulated
day, without earlier requests, overdue timers, deferred replay,
restart or emissions. No result excludes other orders. See the
[historical controls](../auto-holdout/README.md#can-we-observe-a-difference-without-the-earlier-program).

### Do both orders queue the same work?

Run `node --test 04-bench/automatic/order-requests.test.mjs` or review the [caption publisher](../auto-holdout/field/subtitle/app.gamma) with `--out NEW_DIRECTORY`. Two `Found` replies can leave a command pending in a nonterminal state. The [queue check](../../compiler/bin/model/order-request-formula.mjs) compares operation, mode, complete scalar payload, timeout and absolute cutoff. One [edit](order-requests.test.mjs) reverses a signed shift depending on which reply arrives first. Re-entering the checking state instead retires the other reply. In the [parcel check](scales.gamma), reversing the readings determines whether a diversion is queued.

In `evidence.orders.orderCheck.requests` look for a pair with a concrete replay. Each pair of answers in `current/reply-requests.smt2` asks whether either order can queue work and whether the queues can differ. A proof requires `sat unsat` and a nonempty SQLite example. The check assumes a fresh guarded launch of two calls and typed ordinary answers at one instant with no intervening action. It covers the queue after both deliveries, including an answer retired by the first. It says nothing about earlier views, later delivery or which inputs the business meant to accept. Explicit cancellation, enforcement rules, emissions and incomplete command fields remain outside this proof.

On the same 22 original and 22 stripped programs, [Pi](../exp7-pi/driver/parallel.gamma) preserves the same next read across a stay. [Payout](../exp2-payout/payout.gamma) supplies three concrete differences. For instance, if both checks fail, reversing their order changes which cancellation is queued. The original runtime guards apply in the original program. This search has its own eight pairs, 256 route combinations per pair, 256 generated decisions and 24 SQLite executions.

Run `node 04-bench/automatic/order-request-matrix.mjs` to [check 24 programs](order-request-matrix.mjs) against all 192 two-bit histories in SQLite. The pending fields differed in 20 programs and matched in four. In two of those four, the history still differed. An earlier command can be cancelled before dispatch, leaving a different payload in a cancelled row or changing the surviving attempt number. The proof excludes both. See `example.orders[].issued` for the actual rows created during each replay.

### Which requests received an answer?

From the repository root with Node 24, the [verification tools](../../scripts/README.md#tools), `npm ci` and `npm run build:compiler`, run these commands. This example also has an [ordered TLA+ model](../parallel-replies/README.md#will-the-queue-finish). It can keep retrying even with service of every attempt.

```sh
node --test 04-bench/automatic/write-batches.test.mjs
compiler/bin/gamma review 04-bench/automatic/crates.gamma
```

[Three crates](crates.gamma) have amber, blue and coral labels. The first `Loaded` answer always closes coral and cancels the sibling attempts. In two SQLite runs the same adapters received the same requests. The machine reached `Aboard` after answers for coral, blue and amber in one run, amber, blue and amber in the other. In the second run the late coral answer could no longer commit. The recipient might still have loaded that crate.

A count hides which request survived. In [parallel returns](../auto-holdout/subjects.mjs), a timeout on A followed by a retry leaves B and A. Timing out B instead leaves A and A. Both queues have two entries. Even the count can be wrong if removing a token and adding back an already present operation name collapses a replacement.

For one shown start, the [decision check](../../compiler/bin/model/write-batches.mjs) records the full saved state, ordered live commands and which distinct launch bodies have received ordinary replies. A later attempt with the same body counts. A timeout or crash tag does not. At each reached snapshot it tries every slot and unit reply. A stay consumes one slot and appends any replacement. Entry discards all siblings before queuing new work. The [whole handler check](../../compiler/src/refine/scalar/induction/ambient.rs) excludes reads of time, attempt bindings and targeted cancellations. Unit handlers cannot inspect delivery metadata. With fresh numbers, a repeated snapshot therefore has the same possible next decisions. This relies on checked lowering and deterministic generated code.

The check accepts one remote write operation, two to four requests at launch, at most four per entry and at most one per stay. Callers, timers, local peers, lanes, keyed closes, executable guards, cutoffs and valued replies are outside its scope. A budget limit leaves the graph open. The [paired replay](../../compiler/bin/model/write-batch-replay.mjs) tries up to twelve ordinary replies at one instant. It checks the claims, generations, cancellations, late answers and commits against a build that records actual closes. No pair implies no guarantee. The [controls](write-batches.test.mjs) compare all 87 choices in 19 snapshots with a hand-written TLA+ model and change one retry destination while preserving occupancy. Only the tests run that model. No proof of scheduling, delivery, recipient effects, ownership or program correctness follows.

[Does every start have the same queue rules?](../parallel-replies/README.md#does-every-start-have-the-same-queue-rules) Look at `evidence.writeBatches.control`. When every branch agrees on entry, destination and number of sends, review derives a bound for all successful fresh starts and reply decisions. [Direct argument sources](../parallel-replies/README.md#which-request-always-gets-a-reply-before-completion) can also be followed through the whole queue, even when the two launch values match. [Individual handles](../parallel-replies/README.md#did-the-reply-close-the-handle-that-supplied-the-request) can be followed from construction through repeated retries to the reply that actually closed each one. A changed payload can still matter to the recipient.

[Which attempt makes progress?](../parallel-replies/README.md) Requiring *some* reply over and over can still leave the oldest request waiting forever. [Review follows an arbitrary attempt](../parallel-replies/README.md#what-does-review-check-with-tlc) through retries and cancellations. It spells out the service assumption. Run `node --test 04-bench/parallel-replies/batch-attempts.test.mjs`. [SQLite can confirm a stop](../parallel-replies/README.md#can-the-queue-really-drain-before-completion) using the same path or a different order when deadlines intervene. The separate single-launch model also tracks the command bodies.

### How far can an outgoing value move?

For a named pair of ordinary replies, the [range check](../../compiler/bin/model/order-ranges.mjs) asks which integer values can appear in the pending queue after either order. The [caption checks](order-requests.test.mjs) reach −120 and 120. Comparing truncated ten-unit bins admits −129 and 129. Another edit changes only the minimum to −80. None of those ranges says which policy is right. A [scale](scales.gamma) variation produces only even values between −14 and 10.

Run `node --test 04-bench/automatic/order-requests.test.mjs`. In `evidence.orders.orderCheck.requests.ranges` each proved endpoint has a SQLite example. Rerun `z3 NEW_DIRECTORY/current/reply-request-bounds.smt2` after a review with `--out`. Each group of four results must be `sat unsat sat unsat`. These check the minimum, a smaller value, the maximum and a larger value. The script contains the final checks, independent of optimization. A proposed endpoint can be wrong. For a squared comparison the optimizer proposed ±111 locally. The search found values beyond both and bisected to ±120. An endpoint that cannot be replayed leaves the question open.

This pass tries two fields per program with a three-second search deadline, up to 36 solver calls of at most 1,500 ms each and at most eight bisections per endpoint. It uses the same launch and queue restrictions as the preceding proof. A bound says nothing about a real recipient or the reachability of every value in between.

### What do the two answers compute?

For the first proved pair of integer replies, [decision rules](reply-outcomes.test.mjs) show what the code actually chooses. The three comparisons on the reply values partition the same source scope. For each, a replay suggests a terminal tag. The solver checks for a different tag on either order. For a single integer result it also tries zero, either input, their sum and both differences. An exception can have a second pair of runs. A public view beside the rule is a concrete example only. This pass gets another 256 decisions and 24 store executions. Run `z3 NEW_DIRECTORY/current/reply-values.smt2` and compare its answers to `evidence.orders.orderCheck.outcomes.proof.expected`. The proof points to the original order checks by digest. [Results and scope](timing/README.md#what-does-the-comparison-choose).

Sometimes the first public difference takes another event. Run `node --test 04-bench/automatic/order-followup.test.mjs`. Two concurrent reads return. Whichever arrived first, both orders now display `waiting` with the same outstanding confirmation. The same third reply makes one answer `left` and the other `right`. [Other controls](order-followup.test.mjs) distinguish a later alarm and an identical caller input that triggers replay from two different deferred queues.

For equal unfinished observations with different stored data, the sampler tries up to 16 follow-ups per program. It requires matching claimed requests and timer identities. It compares each fresh run with its original pair before applying the new input. The report keeps the immediate observation alongside the later change. In the stripped corpus 63 of the 68 comparisons differed immediately. The other five supplied no additional witness here.

### When does the dispatch window start?

In the [payout experiment](dispatch-windows.test.mjs), the machine starts at 11 ms. Approval arrives at 20 ms but the checks only finish at 700 ms. Gamma handles the deferred approval and first queues payment at 700 ms. The adapter runs at 900 ms. The cutoff on every attempt is **700 ms plus six days**. Change the literal to eight days and both the proof and the execution change.

[Infer the window](../../compiler/bin/model/dispatch-windows.mjs) from a confirmed first issue, grouping all lanes of one operation. Track whether any request has already been queued. On the first issue check every active send against the decision clock plus the proposed delay. After that point, prove preservation of the saved copies through every possible handler and compare all later deadlines with the first. A fresh read of the clock on retry can lose the proof. The offset is inferred for successful decisions from fresh starts. A queued request may already have expired by the time the adapter could run.

Run `node --test 04-bench/automatic/dispatch-windows.test.mjs`. Find the inferred delay, potential first and later sites, proof hash and sample in `evidence.currentCutoffs.windows`. With `--out DIR` run `z3 DIR/current/dispatch-window-0.smt2`. A proved row gives `sat` for a possible first issue and `unsat` for any violation of the induction. A one-millisecond shift, another lane and a mutable delay are separate controls. Use `--fixed-window` on `verify` to require a particular duration. An actual recipient's retention period needs its own evidence.

### Is the request already expired?

A printer accepts a job before a saved closing time. With `safe_until: end` the worker cannot start it at closing time. With `safe_until: now + 2s` a job queued one millisecond after opening can still start at closing time. Changing `now >= end` to `now > end` in the rejection branch can queue a job with no time left. The [tests](issue-cutoffs.test.mjs) check these cases with a real SQLite runner and a test adapter.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out "$out/pay"
z3 "$out/pay/current/issue-cutoffs.smt2"
node --test 04-bench/automatic/issue-cutoffs.test.mjs
```

For each handler and operation with `safe_until`, the [source check](../../compiler/bin/model/issue-cutoff.mjs) compares the decision's `now`, the dispatch cutoff and each projected incoming state `Instant`. In `evidence.currentCutoffs`, each relation has three solver answers in order of before, at and after. Only `unsat` excludes an order. A proof applies when a decision successfully queues that operation. Without a [matching SQLite example](../../compiler/bin/model/issue-replay.mjs), any exclusion stays conditional. Replays use fresh starts and hypothetical responses. The cutoff may intentionally differ from a stored date.

For an already expired request, [try a pump](../../compiler/bin/model/issue-pump.mjs) immediately. For a later cutoff, try a pump at the saved date. This extra trial requires one live request and no competing timer due. It checks the persisted lease, attempt, claim generation and data against the test adapter, or confirms the worker settled the request with `Expired` and skipped the adapter. A real service may run on a different schedule. The recipient's behavior stays open.

### Which event starts the cutoff?

In the [crossing survey](../wildlife/BRIEF.md), suppose a first reading arrives at 11 seconds and the other end reports at 13. The dispatch cutoff is 17 seconds. Recomputing `now + 6s` on the second reading would allow a camera call at 17. A demonstration with both readings at 11 would hide the difference.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/wildlife/crossing.gamma --out "$out/camera"
z3 "$out/camera/current/issue-origins.smt2"
node --test 04-bench/automatic/issue-origins{,-expiry}.test.mjs
```

When different events in one state can queue the same operation, [the checker](../../compiler/bin/model/issue-origins.mjs) asks whether each cutoff is a fixed offset from queueing or from the decision that opened the state. Opening means initialization or a transition from another state. All stays and same-state entries must preserve the proposed date. A separate comparison checks strict or inclusive limits on the queue clock. The checker tries zero and up to 31 positive constants, then checks the original expressions on every projected route. A missing projection, ambiguous origin or inconclusive solver answer can leave only a labelled example. Compare the solver answers with `evidence.currentCutoffs.origins.proof.expected`.

These equations apply to successful decisions from a fresh start. They do not prove an event can happen, a timer wins, or a camera is called. The [expiry test](issue-origins-expiry.test.mjs) fires an alarm, claims its new request and settles it as expired in one SQLite worker pass. The adapter sees zero calls.

### Which date stops dispatch?

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/dispatch/dispatch.gamma --out "$out/desk"
z3 "$out/desk/current/request-dates.smt2"
node --test 04-bench/automatic/request-dates.test.mjs 04-bench/automatic/request-date-review.test.mjs
```

The [print desk](../auto-holdout/dispatch/dispatch.gamma) sets a cutoff for booking. Is it always the earlier of pickup and quote expiry? [The comparison](../../compiler/bin/model/request-dates.mjs) groups successful writes by source state, input and operation. For two to eight projected `Instant` fields, it tries equality with each field, the minimum and the maximum. See `evidence.requestDates` in the report. The first check of each group must admit a request and the negation of a reported equality must be impossible. Compare the answers with `proof.expected`.

The [same comparison](../../compiler/bin/model/date-equation.mjs) can also explain an individual branch, such as `safe_until = min(sent.quote.expires, sent.quote.ready)` on `Select`. That proof uses the dates in the one outgoing request. A time one millisecond before both may respect both bounds but cannot equal their minimum. [The controls](event-options.test.mjs) change the ordering, the set of dates, the application and the durable cutoff at claim time. This equation covers queueing. The worker experiment below checks dispatch separately.

A [worker](../../compiler/bin/model/request-date-replay.mjs) must also reach a single write with guards active. It can pause just after the claim becomes durable. The check uses a simulated clock and a test adapter. It asks for examples where each field comes first, including a real dispatch or an expiry at that instant. When possible the solver leaves a full millisecond between the earliest date and the next boundary. A worker can then start the adapter strictly inside that interval in a separate run. Adjacent dates still allow an equality test. Whether the earlier date should govern dispatch and how long the shop takes remain independent questions.

### When is the timer due?

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp6-first-use/appointments/main.gamma --out "$out/visit"
z3 "$out/visit/current/timer-alignment.smt2"
node --test 04-bench/automatic/timer-alignment.test.mjs
```

The [appointment](../exp6-first-use/appointments/main.gamma) stores an instant and sets a timer. Every successful entry must set that value to entry time plus the delay. Every stay that can leave a timer active must preserve it. The [analysis](../../compiler/bin/model/timer-alignment.mjs) asks first whether an abstract path exists, then whether it can violate the equality. Look for `sat` then `unsat` for each proved group. A normal firing retires the active timer. A [deferred firing](timer-alignment.test.mjs) can run beside a newer timer of the same name. The check includes that case.

Before reporting equality, Gamma also needs a [fresh SQLite run](../../compiler/bin/model/timer-replay.mjs) with a matching active timer. A one-millisecond discrepancy is visible even if the handler never consults the stored date. Delivery can be late. In two-file review the comparison follows the same state, event and saved field. A lost proof and two observed unequal dates get different descriptions.

Across 22 stripped programs, eight timers had three projected instants to compare. Appointment agreed. In scheduler a 30-second timer can be earlier or later than the safe window. In payout the retry timer can fire days before the bank cutoff. Both serve different purposes. The check covers projected `Instant` fields on fresh runs. Missing or unsupported fields, upgrades and host scheduling still need attention.

### What decides the label on a request?

A short report might say `"png" if transparent or both height and width ≤ 256, else "jpeg"`. The full report also gives examples with one input changed. See the [photo service](../auto-holdout/pocket/README.md#when-does-the-app-request-png).

A single unconditional request in a single handler route can choose between two literal strings. Review looks for a Boolean input, a common upper bound on one or two integers, or either condition. It tests candidate explanations against the translated expression across primitive input and state domains. Both sides must be possible, the rule unique within this search and the search for an exception unsatisfiable. Review also needs SQLite examples with active guards that isolate each listed input. A correlation, unsupported expression or exhausted budget can leave a field open.

This checks one field on commit. It says nothing about which format a user prefers or whether every request succeeds. Inspect `evidence.textChoices` and `current/text-choice-*.smt2` in the output directory. Run `node --test 04-bench/automatic/text-choice.test.mjs` for independent examples including a third label, one exceptional reading and an altered queue entry.

### How much does each number shrink?

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/pocket/pocket-copy.gamma --brief --out "$out/photo"
z3 "$out/photo/current/scale-0.smt2"
node --test 04-bench/automatic/scale-law.test.mjs
```

The photo job swaps axes for sideways photos. It scales only above 640 pixels in compact mode and 1,600 otherwise. It rounds down and keeps at least one pixel. [The check](../../compiler/bin/model/scale-law.mjs) takes two positive integers and up to two controlling flags. It needs one unconditional request with exactly two integer coordinates, reachable for examples just after initialization. Look for `evidence.scaling`. No image or expected ratios are provided.

The first 16 solver answers establish feasible inputs for the examples. The last answer, `unsat`, excludes an exception anywhere in the validated handler domain. For input `x`, larger input `m` and limit `c`, rounding down to `y` requires `y × m ≤ x × c < (y + 1) × m`. At the minimum retain just the upper inequality. Check the minimum separately. For nearest with halves up use `(2y − 1) × m ≤ 2 × x × c < (2y + 1) × m`. This avoids using the program's division to decide whether that division was correct.

[The quota example](scale-law.test.mjs) changes the limits, pairing, lower bound and rounding. It also tests an exception on a pair absent from the examples, a failing calculation whose value is discarded, a blocking guard and a changed request. A blocked replay cannot support a printed rule. Neither the formula nor the examples prescribe the correct limit for an owner.

### How many whole spaces will the yard reserve?

```sh
compiler/bin/gamma review 04-bench/grain/main.gamma --brief --out audit
z3 audit/current/round-0.smt2
```

A 201 kg load takes three spaces of 100 kg. [North Yard](../grain/README.md#whole-spaces) gets the same rule from two implementations. Even when a load of 1 kg fails a refinement check, the [rounding check](../../compiler/bin/model/round-law.mjs) can describe the requests that do get queued. Look for `evidence.rounding` in `audit/report.json`.

For a field calculated from a single integer, the checker tries ratios suggested by exact multiples. It then discards the samples. For every path that can send that operation in the same handler it asks whether the result `y` can break the rule. Rounding `x / 100` up requires `−100 < x − 100y ≤ 0`. Rounding down requires `0 ≤ x − 100y < 100`. The last solver answer must be `unsat`. This includes repeated sends and branches the examples never reach.

The earlier `sat` answers require two different nonzero exact multiples and at least one rounded result. Each case must also reach a simulated adapter via SQLite with guards enabled. [Tests](round-law.test.mjs) cover signed values, truncation toward zero, nearest with ties up, hidden exceptions, a blocked send and an altered adapter.

This conclusion relies on the compiler's integer model and Z3. The search can miss a useful scale or lack examples. The rule describes a successful queue on valid inputs. It says nothing about how often the handler runs, which loads get rejected or which rule the yard wanted.

One Boolean can also select between two different rules. The [cleanup experiment](../litter/README.md#how-many-teams) queues one team per two or four people, including a final partial team. Each branch needs its own examples and a single exception check covers both branches together. For a shifted rule `floor((n × x + a) / d)` the remainder `n × x − d × y` must be between `−a` and `d − 1 − a` inclusive. Both ends need examples. A stated origin for a saved quantity additionally checks every route that writes the state. A different origin on another path can remove that label even if the formula holds.

### Can the caller raise the budget?

Run `node --test 04-bench/automatic/numeric-updates.test.mjs`. For the [desk command below](#which-parts-of-the-saved-order-reach-the-booking), also run `z3 "$out/run/current/numeric-updates.smt2"`. Look for `evidence.numericUpdates`. Lower, equal and higher proposals must each be possible. The final question asks whether any successful update breaks the proposed formula.

[The check](../../compiler/bin/model/numeric-updates.mjs) considers a caller updating a number in the same state without issuing a request. It tries replacement, retention, a floor, a ceiling and both limits together. Every claimed part of a clamp also needs a [SQLite run](../../compiler/bin/model/update-run.mjs). An ignored increase in one field need not leave the whole instance unchanged.

In the original desk an increase from two to three takes effect and the alarm keeps its deadline. A second policy keeps two. A mistake replaces the alarm even for an unchanged budget. At 1,000 ms it moves the deadline from 10,000 to 11,000 ms and cancels both requests. These rules concern successful decisions. A timer calculation can still fail near the clock limit.

### Who is holding the item now?

The [museum](../auto-holdout/museum/README.md) starts with a borrower and a lender. `saved.custodian` equals `start.borrower` in `Away`. What happens in `Inspecting` after check-in? The original has `start.lender`. Edit G has `start.borrower`. Both satisfy their own code, and the owner can read the difference without writing a rule.

[State inputs](../../compiler/bin/model/state-inputs.mjs) groups direct equalities from the fresh-state induction. It takes the first saved field with two unambiguous starting fields across up to eight states. The successful-decision proof supplies the equalities in the named states. Separate guarded SQLite runs with distinct inputs must visit each named state, with at least one history showing both values. Each proposed path is limited to 16 steps and 8 KiB. A different saved value after commit is a disagreement. Missing or blocked paths give no summary. The short report needs two free lines.

Run `node --test 04-bench/automatic/induction.test.mjs`. The tests include a deliberate store discrepancy, split histories, blocked paths and a full report with no room in the summary. Equality alone cannot establish where the value came from, whether a transfer was authorized, or what an existing instance will do after migration.

### Did the two services see the same amount?

Take [payout](../exp2-payout/payout.gamma) without its contract. Change `Checks.run_compliance(req, amount, …)` to pass `1` as the amount. A single-file review can now show

```text
SQLite replay · same start.req · Checks.run_compliance.amount = 1, then Bank.bank_payout.amount = 100 (start.amount).
Source check · For every pair queued in one fresh run, amount differs exactly when start.amount != 1.
```

[The reader](../../compiler/bin/model/request-values.mjs) uses one existing SQLite execution that links a settled request to a later write. The two payloads must share a nonempty string equal to the same starting field, backed by the operation-wide proofs. One numeric field is a stable integer literal. The other has the same field path and a proved equality to a launch argument. The observed numbers have to differ. A shared field can be a label instead of an order identifier.

The [second line](../../compiler/bin/model/request-conditions.mjs) needs more. Every site that queues one of these operations has to use the same literal or copy the same immutable integer, including retries. The check compares both projections of each argument in the same build. The condition applies whenever both requests queue in a fresh instance. Some runs stop before either request reaches a recipient. See `evidence.currentExchanges.requestConditions` and [the independent SQLite runs](answers.md#check-the-behavior-first).

Run `node --test 04-bench/automatic/request-conditions.test.mjs` to change a rare branch and a retry. Either change removes the claim. Run `node --test 04-bench/automatic/request-values.test.mjs`. It independently claims the requests for amounts 1 and 347. A print shop that always orders two proof sheets before a batch can give the same observation deliberately. The [owner rule](../verification-results.md#try-that-edit) blocks the payout mistake even if no simulation reaches the bank. Neither arithmetic transformations nor differently named fields are covered by this short comparison.

### When do two calculations disagree?

Change the fee in the second request of the [payment program](../exp4-payments/payout.gamma) from `gross / 100` to `(gross + 1) / 100`. Calculate the net from the new fee. Leave approval untouched. Run one-file review with no policy or examples. The [test](request-comparisons.test.mjs) does exactly that, including a rerun of each saved solver file.

```sh
npm run build:compiler
node --test 04-bench/automatic/request-comparisons.test.mjs
node 04-bench/automatic/request-comparison-audit.mjs
```

| Gross | Fee approved | Fee posted in request | Net approved | Net in second request |
| ---: | ---: | ---: | ---: | ---: |
| 99 | 0 | 1 | 99 | 98 |
| 100 | 1 | 1 | 99 | 99 |
| 199 | 1 | 2 | 198 | 197 |

If both queue, the fee increases by one and the net decreases by one exactly when `gross mod 100 = 99`. The [search](../../compiler/bin/model/request-comparisons.mjs) also starts with a matching pair in a printing service. It finds differing quantities for runs of 136 and 273, then confirms agreement for 137. The [proof](../../compiler/bin/model/request-comparison-proof.mjs) covers every issue site of each method, including a retry. An edit affecting only the retry breaks it.

Inspect `evidence.currentExchanges.requestComparisons`. A replay suggests which two fields to ask about. The solver varies all inputs independently on each side except one shared launch number. It checks a constant difference, an exception at one value or an exception at one remainder. The comparison covers up to four field pairs. The [audit](request-comparison-audit.mjs) selected two of 52 programs, both payment versions, and proved four equalities. An absent row says nothing. The check cannot infer whether a price change is allowed, force either call to happen or tell what an external account recorded.

### Did we send the same value twice?

The [museum desk](../auto-holdout/museum/README.md) checks a work of art back in. An edit changes `Lab.lookup(accession, e.receipt, …)` to `Lab.lookup(accession, accession, …)`. Both strings are valid. In the single-file summary the two fields now appear together.

`Lab.lookup · when queued on fresh runs, accession and receipt both equal start.accession.`

[The summary](../../compiler/bin/model/outgoing-text.mjs) needs a direct equality covering every site that can issue this operation. A matching example, a single handler or an offset equation is insufficient. The statement applies if the request is queued. Repeating a value can be intentional. Swapping two different identifiers or passing a third identifier can go unnoticed here.

Run `node --test 04-bench/automatic/outgoing.test.mjs`. The [SQLite control](outgoing.test.mjs) supplies two different receipts. Both queued requests carry the same accession twice.

### Which parts of the saved order reach the booking?

Run `node --test 04-bench/automatic/request-records.test.mjs`. Also try the command below. In `report.json`, `evidence.requestRecords.rows` links each record to fields and `traces`. In the same directory, run `z3 current/induction.smt2` and `z3 current/outgoing.smt2`. The first script checks the inductive facts (`sat` then `unsat`). The second asks for an exception to the reported equations (`unsat`).

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/dispatch/dispatch.gamma --brief --out "$out/run"
(cd "$out/run" && z3 current/induction.smt2 && z3 current/outgoing.smt2)
```

[One named record](../../compiler/bin/model/request-records.mjs) can occur inside another. Look for a single occurrence on each side, reconstruct the ordinary fields from the generated schema and require a direct equality on every leaf. A missing projection or an offset equation cannot establish a copy. Separate comparisons consider a caller's new record, prior saved data and equally named scalar starting arguments. A comparison is a question. Sharing a type does not oblige a program to copy a record.

[SQLite histories](../../compiler/bin/model/request-record-replay.mjs) can expose a difference. With the artwork test alone, the desk books two copies with one saved. Another edit sends the new run to one printer and the old run to the other in one transaction. A third populates `order` with the returned ticket. Source equations cover successful issues from a fresh start. The histories show individual requests actually queued, with the executable guards active. Neither establishes anything about the printer.

### Which offer gets chosen?

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/dispatch/dispatch.gamma --brief --out "$out/desk"
compiler/bin/gamma review 04-bench/auto-holdout/dispatch/dispatch.gamma --decisions
node --test 04-bench/automatic/choice-review.test.mjs
z3 "$out/desk/current/choice-0.smt2"
node --test 04-bench/automatic/choice-law.test.mjs 04-bench/automatic/empty-slots.test.mjs
node --test 04-bench/automatic/choice-matrix.test.mjs
```

> Select · If pier and hill would each win alone, Press.book.quote takes lower cents, then earlier ready, then pier.

The same rule appears next to `Select` in `--decisions`. This distinguishes
two bookings that [used to have identical decision views](../auto-holdout/README.md#which-differences-survive-a-shorter-view).
Both save and send one unchanged offer. Only one prioritizes the price.
The [reader](../../compiler/bin/model/choice-replay.mjs) checks the
joint and solo runs for every priority and tie before showing the rule.
A separate `rule incomplete` means some other part of the handler still
needs evidence.

[Three copies of the decision](../../compiler/bin/model/choice-proof.mjs) see the same time, input and other saved data. Give one both offers and each of the others just one. Each offer has to be selected unchanged on its own. The first five answers are `sat`. Each side can win on each priority and different records can tie. The last answer is `unsat`. Within this condition there is no exception to the whole rule. Check `evidence.choices` for proof inputs, assumptions and [SQLite examples](../../compiler/bin/model/choice-replay.mjs). Those include a cheaper offer that would be ready later.

A handler can have that rule even if it can never see two offers. [An independent check](../../compiler/bin/model/empty-slots.mjs) uses inductive facts from a fresh start. When both replies fill `pier`, `hill` stays empty and the report says so first. The [radio matrix](choice-matrix.test.mjs) varies three priorities, their directions and the final tie across 96 programs. It checks 2,016 histories with its own comparator. None of this determines the right business preference.

### What if it takes two updates to reach an exit?

```sh
node --test 04-bench/automatic/event-witnesses.test.mjs
node --test 04-bench/automatic/choice-matrix.test.mjs
```

The radio has two separate inputs. To see each side win `Mix` when
both are present, both inputs have to arrive before `Mix`. Repeating
one input just overwrites the same reading. The first search can
[combine independent updates](../../compiler/bin/model/source-writers.mjs).
For missing examples the [second search](../../compiler/bin/model/event-witnesses.mjs)
works back through the fields used by each update and condition. It can
skip an irrelevant stay. Both searches can try different readings while
still allowing a tie. Look under `eventRules.explored` for `primary` and
`saved` path and assignment counts, summed across the searches for each
rule. Zero in `saved` means the second search spent none of that budget.

This adds up to 24 paths and 20 solver assignments per eligible
incomplete rule. Both searches share the same 320 decisions and 32
SQLite stores. Existing refusals, grouped requests, local task stops
and deferred histories keep their own checks. A failed search leaves
the case open. On the radio matrix the general search now reaches all
480 exits in addition to the independent 2,016 ranking histories.
The decision view uses the checked program inventory to distinguish
a missing proof from a machine with no reads or service replies.

### What happens at exactly the deadline?

A check-in at 2,999 ms succeeds. At 3,000 ms both a customer
and the alarm can be ready. Which one goes first can change
the answer. A test compares three deliveries of the same input,
then runs the alarm first in a separate SQLite store.

```sh
node --test 04-bench/automatic/clock-contrast.test.mjs
```

| A checked example | What happened |
| --- | --- |
| Inclusive check-in | At 3,000 ms the customer reached `Present`. The alarm first reached `NoShow`. At 3,001 ms the same customer reached `NoShow`. |
| Two possible inputs at the alarm | At 11 ms, a gain of 0 reached `Low` and 7 reached `High`. Firing the alarm first reached `Closed`. |
| Re-entering a waiting state | The stored date stayed at 2,000 ms. The new timer waited until 2,001 ms. |
| Command at the cutoff | SQLite queued the command but the worker expired it before calling the adapter. |
| Call at the cutoff | A command queued earlier could reach the adapter at the instant the machine stopped accepting new work. |

The [search](../../compiler/bin/model/clock-contrast.mjs)
uses the saved dates, active alarm and existing caller or reply
histories as starting points. At equality it can show a second
terminal outcome when one scalar in the caller input changes.
The prefix, clock and active timer must match. It also compares
the same reply on two different lanes. Each displayed outcome requires a
[new SQLite run](../../compiler/bin/model/clock-contrast-replay.mjs)
with the matching arguments to generated code, alarm, stored values
and commands. The tested clock and service replies are simulated.
The trials cover short
histories without earlier writes, restarts or deferred replay.

A deadline can deliberately include the last millisecond. The
[historical trial](../auto-holdout/README.md#can-we-observe-a-difference-without-the-earlier-program)
measures how often the comparison produces an example.

### Which reply wins at the alarm?

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/dispatch/dispatch.gamma --brief --out "$out/print"
z3 "$out/print/current/reply-windows.smt2"
node --test 04-bench/automatic/reply-windows.test.mjs 04-bench/automatic/reply-window-review.test.mjs
```

A quote reaching an empty slot at exactly ten seconds is too late in the [original](../auto-holdout/dispatch/dispatch.gamma). One edit changes `<` to `<=` at Hill. Replaying the live reply first now shows “Booking Hill”. Replaying the alarm first shows “Unavailable”. A different edit puts Hill's offer in Pier's slot.

[The source check](../../compiler/bin/model/reply-windows.mjs) uses a stored date already shown to match the active timer. It tests the date and selected literal offsets. On each side of the proposed boundary and at equality, one possible result must remain and the other must be excluded. The result can be a next tag, a Boolean initially false or a slot initially empty, conditional on the reply committing. Compare the solver output with `evidence.replyWindows.proof.expected` and its `alignment` digest with `evidence.currentTimers.proof.digest`.

The [SQLite examples](../../compiler/bin/model/reply-window-run.mjs) require the same timer and live claim. The outcomes after both deliveries are observations on those inputs. A missing example, changed timer generation or rejecting guard prevents a witnessed rule. A contradiction fails review.

### Can a caller discard an answer that arrived on time?

Compare these two handlers while a read is in progress. Both end in `Waiting` with one `API.fetch` due.

```gamma
on Restart => stay Waiting
```

```gamma
on Restart => { send API.fetch(timeout: 1s) enter Waiting }
```

Only the first keeps the original request. For the second, the [review](../../compiler/bin/model/restart-reads.mjs) checks every projected route of the handler. Each successful execution re-enters the state and issues the same sequence of reads. The old replies now belong to retired attempts. This is conditional on handling that event successfully.

In a separate SQLite run, Gamma holds the adapter answers, repeats an input with fresh IDs and releases each retired answer **before** its timeout. The earlier attempts must be cancelled, with no new step or change in the six saved tables when their replies arrive. With a single read, the checker also tries answering the live attempt. Read `evidence.currentExecutions.restartReads` for the exact inputs, request bodies and IDs. The [print desk](../auto-holdout/dispatch/dispatch.gamma) shows both behaviors on **two** concurrent quotes. `Revise` replaces them and `SetBudget` keeps them.

This samples up to two event kinds directly after initialization, three submissions each, with up to four reads and ordinary payload-free replies. It covers a fixed operation sequence, with either all new IDs or all the original ones. A sample alone cannot show what happens on every branch. The test makes no claim about eventual completion or what a recipient already did.

Run `node --test 04-bench/automatic/restart-reads.test.mjs`. An independent adapter returns answers in a different order. A store mutation changes the saved revision while leaving the visible tag intact.

### Does a saved reply still change the next decision?

The [print desk](../auto-holdout/dispatch/dispatch.gamma) asks two
presses for quotes. Pier has answered. The caller revises the job to
the same specification. Hill answers the new request at two cents.
At the deadline, the new Pier quote is still outstanding.

| Code at `Revise` | Old Pier quote of 1 cent | Old Pier quote of 2 cents |
| --- | --- | --- |
| Make a new round | Booking Hill | Booking Hill |
| Keep the old quotes | Booking Pier | Booking Hill |

The [experiment](read-influence.test.mjs) changes only
`new_round(change.run, round.budget, now)` to
`round with { run: change.run }`. Both old offers are still valid.
Hill wins ties. The edited desk can book a different printer because
of an earlier quote. Should a revision invalidate it? That is the
desk's decision.

Run `node --test 04-bench/automatic/read-influence.test.mjs`. In a
single-file review, inspect `evidence.readInfluence.rows[].samples`.
The [search](../../compiler/bin/model/read-influence.mjs) tries two
values of one earlier reply field and two values of a fresh reply field.
All four runs start from scratch on [SQLite](../../compiler/bin/model/read-influence-run.mjs).
The same reads must be issued with the same bodies and active attempt
IDs. On-time replies from retired calls must leave all six tables intact.
A row can show a difference in the final view, return value, completion
or queued writes. Matching examples leave other values open.

The prefix includes up to five inputs and four pending reads. The search
can try one further caller or alarm. It replays up to four groups with
one worker and a single claim per read. It skips deferrals, local work,
repeated earlier requests without a unique match, and clock schedules
outside this experiment. A concrete example can stand even when the
TLA+ model leaves cancellation on a `stay` path unverified.

### Can a caller keep resetting a timer?

When a handler returns to the same state with `enter` it starts a new timer. A `stay` preserves the old one. For the [pickup service](../auto-holdout/field/pickup/app.gamma), edit `p08` rearms `Elapsed` on a wrong scan. Two identical scans at 30,000 and 59,999 ms move the original 60,000 ms date to 90,000 and then 119,999. Pumping the worker at the original date leaves the service in `Offered`. Without those scans it reaches `Lapsed`. Every further reentry still has to beat the original saved deadline. The last attainable due date is 119,999 for this start.

Run `node --test 04-bench/automatic/timer-renewal.test.mjs`. Review `04-bench/exp1-scheduler/scheduler.gamma` with `--out NEW_DIRECTORY` and compare `z3 NEW_DIRECTORY/current/timer-renewal.smt2` with `evidence.currentRenewals.proof.expected`. The [analysis](../../compiler/bin/model/timer-renewal.mjs) covers contiguous ordinary caller steps in one state, without intervening replies, deferred replay, firings or upgrades. It checks **every** route back to that state for increases in the cutoff or remaining count. Across 22 stripped programs, seven timers cannot be reset this way and one has a date bound. The 32 field programs have 31 fixed and one bounded.

A [separate control](timer-renewal.test.mjs) resets every 15 ms. The caller returns the same state, context and single relative alarm with no work. The checked handler cannot read the clock or allocate an attempt. Thus the same input can keep rearming the timer while dates, IDs and storage permit. Forty SQLite restarts confirm the schedule. The proof and the examples make no promise about when callers arrive or a worker runs. A changing saved cutoff can leave this open even with two observed resets.

### Can a reply or intervening step rearm a timer?

A caption service has twelve seconds to collect two answers. An edit replaces `stay Checking` with `enter Checking` on the first English answer. The worker hands both requests to their adapters. At 11,999 ms, that answer moves the cutoff from 12,000 to 23,999 ms and cancels the French request. [Supplying both answers](timer-paths.test.mjs) queues publication in the original and eventually holds it in the edited build. The one-file review demonstrates the reset without the original.

```sh
node --test 04-bench/automatic/timer-paths.test.mjs
node 04-bench/automatic/timer-path-matrix.mjs
work="$(mktemp -d)"
node 04-bench/auto-holdout/field/run.mjs prepare "$work/field"
node 04-bench/automatic/timer-path-corpus.mjs "$work/field" "$work/timers"
compiler/bin/gamma review "$work/field/subtitle/s05.gamma" --out "$work/review"
z3 "$work/review/current/timer-paths.smt2"
```

In `evidence.currentTimerPaths` the [source check](../../compiler/bin/model/timer-paths.mjs) considers routes back to the timed state before its own alarm fires. Other states can use the same event name. A date that never increases across the intervening steps can bound the next due date if every return checks it. Alternatively, an integer that never increases and drops on each return bounds their number. Compare Z3's responses with `proof.expected`. A return can be unreachable. The [two SQLite runs](../../compiler/bin/model/timer-paths-run.mjs) compare the same prefix with and without more work. Neither the bounds nor the trials guarantee that a worker will fire a timer.

The [independent matrix](timer-path-matrix.mjs) tried 1,536 schedules on 32 programs. All eight established date limits were attained. Each remaining variant exceeded the analogous limit computed from its starting date. In the [54-program survey](timer-path-corpus.mjs), the scheduler moved RunTimeout from 30,000 to 40,000 ms by timing out and retrying. Only `s05` among the 32 locker and caption programs gave a second example. The search is limited to one instance, short histories and selected fields. Direct caller-only resets have their own check above.

### Can replies keep postponing an alarm?

Start a 30-second alarm while publishing a file. The write times out at 5 seconds. An immediate lookup says the file is absent. Re-entering `Publishing` queues the same write and starts a new 30 seconds. If the same answers continue, **the old deadline can pass without a single alarm firing**.

The [check](../../compiler/bin/model/timer-rearm.mjs) looks for one to four replies with exactly the same saved values, one pending request and the same alarm at the end. It validates each exchange and decision. The handlers must be independent of the current clock and new delivery IDs. The elapsed time must be positive and less than the original alarm delay. The example admits turns from 5,000 through 9,999 ms. A second SQLite execution tries the upper end. In `currentTimerPaths.timers[].repeat` inspect `edges`, `proof` and `second`.

Assume immediate dispatch, those answers in the indicated windows, no competing inputs, successful commits and enough capacity for clocks and IDs. A different reply can end the cycle. An observed delay alone remains useful even when the repeat cannot be established.

Run `node --test 04-bench/automatic/timer-rearm.test.mjs` and `node 04-bench/automatic/timer-rearm-matrix.mjs`. An [independent enumeration](timer-rearm-matrix.mjs) tried all times for 120 short examples. The checker found the exact interval in all 76 that could delay the alarm and claimed none of the other 44.

### Who wins after the deadline?

Run `node --test 04-bench/automatic/timer-boundaries.test.mjs`. In the appointment review above, also run `z3 "$out/visit/current/timer-boundaries.smt2"`. Each answer tests whether one handler target is possible in one time interval. Only `unsat` excludes a target. If all but one are excluded, the remaining tag is conditional on the handler committing. A matching caller step in SQLite changes the label from `conditional` to `forced`. This refers to the decision before immediate deferred replay. It says nothing about whether every input is accepted, or even whether a later public view distinguishes the outcomes.

For `CheckIn` the result before the saved instant is `Present`. At that time and later it is `NoShow`. This also describes the timer deadline while the proved alignment holds and that timer is active. In the scheduler, use the saved cutoff for `RetryChild`. The child timer can have a different date.

[Try both orders](../../compiler/bin/model/timer-boundaries.mjs) on identical SQLite histories. The caller and the overdue timer compete for the same generation. In seven edits to the guard, three showed a public difference at the deadline and five showed one including late deliveries. A solver-selected caller 17 ms late gets `checked-in` only if the timer hasn't been delivered. The earlier program returns `no-show` at that time either way. Another edit cuts admission short by one millisecond without exposing any race. The search uses up to 96 runs per program, two caller payloads per prefix and eight extra time queries over 30 simulated days. It covers selected caller handlers and active alarms.

## Starting line

[bare.mjs](bare.mjs) copies 26 sources, blanking contract blocks while retaining line numbers and views. There are no adjacent policies, outcomes, examples, companions or generated code in the destination. Four files supply definitions. **All 26 pass `check`**. All 22 executable inputs stop at `E0805` during `verify` without exploring any states. This is a deliberate protection against accidentally dropping a verification target. It says nothing about whether the programs are safe.

From the repository root with Git, tar, Node 24 and Rust as in the [compiler instructions](../../compiler/README.md), reproduce against a clean historical tree. The compiler has no external Rust dependencies. No TLC install is needed for this baseline.

```sh
scratch=$(mktemp -d)
mkdir "$scratch/base"
git archive 5a59ac6 | tar -x -C "$scratch/base"
cargo build --locked --release --manifest-path "$scratch/base/compiler/Cargo.toml"
GAMMA_CORPUS="$scratch/base" node 04-bench/automatic/bare.mjs \
  "$scratch/bare" "$scratch/base/compiler/target/release/gamma"
```

`$scratch/bare/baseline.json` contains the stripped source hashes and individual diagnostics. The list is fixed for this experiment. The text transformation is specific to these examples and checks for unremoved contract blocks and lost public views.

Run `GAMMA_CORPUS="$scratch/base" node 04-bench/automatic/review-corpus.mjs "$scratch/reviews"` to review a whitespace and comment edit in all 22 executable sources. All 22 passed without reported changes after [removing the dependency on line numbers](../../compiler/src/refine/positions.rs).

## Independent cases

[Pickup and podcast publishing](../auto-holdout/field/README.md) added 32 fresh sources. All 18 faulty variants passed through single-file review as `ANALYZED` at `fd6595e`. The two-file review found 16 concrete differences on the faulty variants and proved none of the eight intended refactors.

A second author prepared six applications with 40 inputs and 134 executed schedules, five with changes in the adapter. Of 38 runnable sources, 17 are controls or intentional changes and 21 have an independently observed failure. Two more cases exercise the type checker. These counts and hashes were frozen before evaluating new checks. [The first results](../auto-holdout/README.md#first-run-at-852961c) preserve the original compiler's answers, including a false deadlock and ten stopped controls. In the [second run on the same programs](../auto-holdout/README.md#second-reading-at-c476f67) all four reported deadlocks replayed in SQLite and only one control still differed.

[Two more applications](../auto-holdout/fresh/README.md) exposed six missed behavior changes in a second set of 25. [The rerun](../auto-holdout/fresh/README.md#second-reading-at-620c6b0) proved five rewrites and found all eighteen differences after adding handler proofs and trying combinations of caller fields.

- Corpus SHA-256 `c727ed0cb84b6d0d8fb1b3778d61bdb393b3738de983a28989e1fc83c5c5004f`
- Oracle SHA-256 `bda54d20a8810bd3def65e6761915aa6b65fef76e3f5ba0b2bab5c8d86a20c15`
- Execution traces SHA-256 `b0d1b23a0f9e6b2fe515a238410fb9e431a42577e8ffce108ce4f441ba42f730`

Record the first attempted diagnosis by the compiler alone, later comparisons with an earlier version and the independent observations separately. A suggestion to inspect a reachable state counts as evidence only if the path explains the specific failure. Flagging every edit would catch both intentional changes too.

### First assessment protocol

The executable is frozen at `852961c` before reading any of the 40 programs. Use the supplied implementation only, then the prior release where one is available. Make no new policy, per-example hints, adapters or input overrides. Keep a separate record of `check`, `verify --automatic`, generated crash samples and `review`, including their exit states. Compile each candidate as it stands. An invalid or unsupported case remains in the denominator. Preserve the first run even if the compiler is improved later.

1. Count an automatic diagnosis only when an existing check fails for the actual reason or reports the specific failing execution. Count a relevant risk or a change in a property separately. Merely pointing at a state or blocking an unfamiliar edit earns no diagnostic credit.
2. Separate the ability to distinguish a change from judging whether it was intended. Record clean and intentional programs that would be stopped. Never turn a manually inferred rule into an automatic success.
3. Have independent reviewers attempt a diagnosis from anonymized command output before reading the answer key. Keep the evidence from one file separate from the release comparison. This tests readability for agents. It supplies no human reading times.
4. Score the independent recipient and adapter runs separately. The compiler does not see those applications' backends. If two cases have identical source their differing external outcomes cannot be learned from that input alone.

## Inspection result

Build the current compiler, install TLC as in [the guide](../../compiler/README.md#checking-a-contract), and use the archived `scratch` tree from above.

```sh
npm run build:compiler
GAMMA_CORPUS="$scratch/base" node 04-bench/automatic/inspect.mjs "$scratch/inspection"
node --test 04-bench/automatic/progress.test.mjs 04-bench/automatic/terminal.test.mjs 04-bench/automatic/requests.test.mjs
```

The [driver](inspect.mjs) checks all 22 without a handwritten claim. Its output includes one machine-readable report per program and an aggregate `inspection.json`. The first run with TLC 1.8.0 covered 425 snapshots, 1,271 eligible inputs and 1,445 labelled transitions. There were no control snapshots without some route to a terminal. **Thirteen programs could nevertheless stay active forever after new caller input stopped.** A loop of timeouts and replacement calls can do that. Six programs included waits for a caller. Five had guards left open by the abstraction.

Only three programs could hold on to the very same attempt forever. Both payment tasks can wait for `Ledger.record` and the publisher can wait for `Catalog.publish`. A local worker is free to withhold a response in the model without the owner's fairness assumptions. In the scheduler and payout machine, an early `Approve` can remain queued at termination. The [SQLite replay](terminal.test.mjs) reproduced both cases and exposed an actual refusal during startup validation. The [upgrade tests](../../runtime/tests/terminal-deferred.test.ts) cover history retention and rollback. None establish that a payment happened.

## What if startup has two answers?

Run `node --test 04-bench/automatic/initial.test.mjs 04-bench/automatic/bounds/bounds.test.mjs` with TLC and Lean available. The [startup cases](initial.test.mjs) admit several committed snapshots before the first external event. One program can start in `Open(true)` or `Open(false)`. A single `Go` loses only on the second path. Another has two paths to one initial snapshot. Losing the second path there would incorrectly certify a retry deadline.

Each bound in the [Lean checks](bounds/README.md) must cover every possible start, including the requests already queued at creation. A model trace with more than one distinct start identifies its predicate when unique (`InitialCase_0` and so on), or the merged snapshot in fingerprint order (`Init_` with its index). Ordinary TLC counterexamples and witnesses still begin with `Init`. The archive checks the full starting state. Open data conditions can admit extra cases, so model reachability alone cannot supply the real inputs.

### Does the screen keep the queued amount?

Run `node --test 04-bench/automatic/display-carry.test.mjs`. The [volunteer board](../litter/README.md#after-the-text) shows the number of teams while a message is pending. If a timeout leads to a zero, callers see a different number even though the original message still names the right count.

The [proof](../../compiler/bin/model/display-carry.mjs) starts at every entry into that wait. One remote request must be issued and its field must equal the saved field displayed to the caller. Ignored inputs leave it alone. Every handled caller path must stay and preserve it. Each matching answer must finish, with the same value or one known literal for that answer. A solver checks for an exception. Two distinct issued values must survive replay on SQLite through every kind of answer, including real file reopens to simulate worker replacement on a write.

Inspect `evidence.displayCarry` and `current/display-carry-0.smt2` in the output of a one-file review. The result concerns successful reads after committed decisions in a fresh instance. Concurrent work, deferral, replacement requests and exits on cancellation are outside this proof. It places no requirement on which value the application ought to show or what the recipient saves.

### Can a saved zero disappear?

Run `node --test 04-bench/automatic/display-options.test.mjs` and `compiler/bin/gamma review 04-bench/tint/tint.gamma --brief --out board`. Both versions in the test store a worst reading of zero after release. One shows `Some(0)`, the other `None`, even after reopening the same file. A third edit drops the zero later in host code.

`evidence.displayOptions` maps a public optional value to its [source](../../compiler/bin/model/display-options.mjs) on a successful read. For each state and supported terminal variant, compare the checked constructor, the public tag and the exact copy path or literal. `saved` is the current payload. In a matched case `saved.value` is the payload of that variant. The short report can show one complete mapping.

The [expression check](../../compiler/bin/model/option-expressions.mjs) also follows an integer offset and a comparison with an integer literal when one branch returns `None`. It checks a payload only on the branch that uses it. A shelf can show `None` when empty and `Some(0)` when stocked but nothing has sold. The SQLite test reopens that shelf and changes the guard, copied field and offset separately. All three changes disagree with the old replay.

The [grid](display-options.test.mjs) has six expressions in three states. The check covers all 216 combinations, including arms no run reaches. A second grid exercises both branch orders of all six comparisons, including empty text, false and zero. Literal tags still come from the control table. A conditional tag requires both alternatives in the checked source.

The check is limited to direct constructors or these expressions at the root or in a top-level record. A missing copy never implies `None`. Other computations can remain open or absent. The result says nothing about the last saved value, read availability or host formatting. For example, adding one to the largest safe integer can fail during a read even when the constructor is known.

### Does the exact threshold count?

Run `compiler/bin/gamma review 04-bench/tint/tint.gamma --brief` and `node --test 04-bench/automatic/reply-blocks.test.mjs`. When the larger reading is exactly the tolerance, the original goes to sign-off. Changing `<=` to `<` sends that batch back for tinting.

Read the meter group from the top. `Missing/TimedOut` share a result. Under `For Measured`, `input` is the reply, `saved` the chip in the waiting state and `start` the machine arguments. Each arrow names the state and the text of `v1.stage`. Check the separate field rules for what the program saved or displayed elsewhere.

The [formatter](../../compiler/bin/model/reply-blocks.mjs) uses the complete checked table on a read-only path. It can group several constant answers and one branching reply. When two cases share tests and differ by the exact opposite final test, the remaining case is the failure of those shared tests. The short review must have room for all replies and the issuing read rules together. Concrete discrepancies and restart findings keep their places. This is a selection of evidence about committed decisions. Open checks and further details remain in the full report.

### What number did the reply put on the screen?

A paint meter reads 17 in daylight and 43 under the shop lights. The tolerance is 42. Both programs order **Retint**. One displays the worse reading, 43. The other displays 17. A correct label can hide the error.

```text
Measuring · Meter.read::Measured → SignOff/Retint · v1.worst = Some(max(input.daylight, input.shop)).
```

Run the [independent examples](reply-assignments.test.mjs) with Node 24, the release compiler and Z3. Use the normal review prerequisites for the CLI. The [audit](reply-assignment-audit.mjs) accepts a list of sources. Add `--without-hints` before that list to suppress input suggestions from the reply tables.

```sh
node --test 04-bench/automatic/reply-assignments.test.mjs
dir=$(mktemp -d)
compiler/bin/gamma review 04-bench/tint/tint.gamma --out "$dir/board"
z3 "$dir/board/current/reply-assignment-0.smt2"
node 04-bench/automatic/reply-assignment-audit.mjs $(git grep -lE '^(machine|task) ' 34a1eb3 -- '04-bench/*.gamma' 'compiler/starter/*.gamma' | sed 's/^34a1eb3://')
```

[The check](../../compiler/bin/model/reply-assignments.mjs) verifies all deciding cases and their assignments against the original handler. It follows each field copied by the public view back through storage to a term in the caller context, prior state or received answer. Two branches can even enter the same state with different text. The [replay](../../compiler/bin/model/reply-assignment-run.mjs) checks the inputs, committed fields, queued effects and actual public answers on a second build. When possible, change one operand and repeat. A table can suggest inputs but cannot supply a passing example. See `evidence.replyAssignments`.

For [two lanes](timing/safe.gamma), the final calculation can be correct and still show a margin of 538 instead of 130. The first answer saved a constant 2. Follow the `next.time` equation for that earlier reply and the `saved.time` equation for the later one. Each statement concerns its own matching reply, conditional on commit and a successful read.

Across the 49 earlier programs 63 of 73 candidate handlers had proofs and examples, both with and without hints. They covered 89 cases, 92 displayed copies and 113 replays including 24 single-field changes and seven reopens. Seventeen of those changes altered a public answer. Six whole-variant handlers and four handlers with local peers remained open. These counts overlap the decision tables. They do not count unique fields.

### How many answers did we forget to ask about?

Take [the race](../sprint/README.md). Four replies can arrive from the board. For each, ask what the status, attempt and time will say. That gives twelve questions. The first table proved the status for all four replies. A count of one table proved out of one proposed hides the other eight questions.

The [inventory](../../compiler/bin/model/reply-inventory.mjs) starts with [declared return types and operations](../../compiler/src/refine/scalar/induction/reply_schema.rs). It checks the type layout, dispatch and pending operations against the generated application and the decision plan. For every state that receives a send, handles a reply or explicitly ignores one, expand all reply tags for that operation. An entry cancels the previous attempts and a stay keeps the same state tag. Include dead handlers, missing tags, local delivery and unsupported fields. A nested record contributes its leaves. An optional value or named variant counts once, including its payload. An input without a public view has no field to count.

Use the compiler, Node 24 and Z3 at the repository root. These commands run the [audit](reply-inventory-audit.mjs) and the [tests](reply-inventory.test.mjs). The first list pins the 49 programs before the sprint desk. For a different revision use the corresponding source files.

```sh
node --test 04-bench/automatic/reply-inventory.test.mjs
node 04-bench/automatic/reply-inventory-audit.mjs $(git grep -lE '^(machine|task) ' 34a1eb3 -- '04-bench/*.gamma' 'compiler/starter/*.gamma' | sed 's/^34a1eb3://')
node 04-bench/automatic/reply-inventory-audit.mjs 04-bench/sprint/packet/baseline.gamma
```

The original 49 include 34 with public views and 43 with reply inputs. Just 28 have both. Of 343 reply inputs, 102 had no view. The rest gave 454 questions, including 12 local and 11 returning a named variant. Group by state, operation and public field to get 144 possible tables. The original decision-table search proposed 65, proved 63 and covered **216 of 454 questions**. The count requires every declared tag and the correct source lines in a proved table. Other checks may know something about the remaining fields. This is coverage by one method. It measures neither program correctness nor the fraction of reachable states.

### Can two checks answer the same question?

Use the [combined audit](reply-coverage-audit.mjs) with the same program list. A normal one-file `review` prints the counts and names the missing fields. `evidence.replyCoverage.answers` gives one entry per declared state, reply and public field.

```sh
node --test 04-bench/automatic/reply-coverage.test.mjs
node 04-bench/automatic/reply-coverage-audit.mjs $(git grep -lE '^(machine|task) ' 34a1eb3 -- '04-bench/*.gamma' 'compiler/starter/*.gamma' | sed 's/^34a1eb3://')
compiler/bin/gamma review 04-bench/sprint/packet/baseline.gamma
```

[The count](../../compiler/bin/model/reply-coverage.mjs) first takes whole proved tables. For another field it can use a checked assignment if every deciding case has the equation or a checked literal fallback. Replays read the same view on each branch, including an answer with no copied values. A field can also have one fixed value on every possible destination, or use literal values under the proved conditions of another field. These structural answers require no extra SQLite replay. The review distinguishes them from the tables and assignments.

On the original set, decision tables accounted for 216 questions, assignments for another 60, and fixed answers for 123. That left **55 open of 454**. We covered every tag in 107 of 144 groups. Seven programs still had gaps. Examples include a result built by a helper, an input processed before commit and a task resuming from its Writer.

The sprint desk adds twelve questions. Four concern status. Two concern the values shown after `Saved`, where even a mismatch must show zero. The other six are the zeros shown on refusal, timeout and a lost acknowledgment. An edit that always displays attempt one can also have full coverage. Compare the answers with the owner's rules or with a previous version.

### Did the photo result keep the whole recipe?

[The photo program](../auto-holdout/pocket/pocket-copy.gamma) returns a named variant. The answer `Ready` contains a file and a four-field recipe. With the same build and tools as the reply audit, run

```sh
node --test 04-bench/automatic/reply-variants.test.mjs
dir=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/pocket/pocket-copy.gamma --out "$dir/photo"
z3 "$dir/photo/current/reply-variant-3.smt2"
```

```text
Rendering · Album.save::Saved → Finished · v1 = Ready(file = input, recipe = saved).
LookingUp · Album.find::Found → Finished · v1 = Ready(file = input, recipe = saved).
```

[The proof](../../compiler/bin/model/reply-variant-proof.mjs) checks every possible constructor and every active leaf. It compares projected results with the actual assignment to the saved sum or the explicit constructor in the checked view. The wire type supplies a separate list of all the required fields. Dropping a number from both projections must fail.

[The replay](../../compiler/bin/model/reply-variant-run.mjs) varies the file and an earlier image dimension independently. [The tests](reply-variants.test.mjs) compute rotation, size and format from the initial photo and image inputs. All eleven replies have a proof and an example. The 15 SQLite histories include four one-field controls and a real reopen after the write loses its acknowledgment. A second program returns two different constructors in the same state. An unsupported nested payload keeps the entire affected reply open.

These eleven answers bring the first 49 programs to 410 of 454, in 110 complete groups. `evidence.replyVariants` describes the result on the matching commit and a successful read. It does not say that the recipe was computed correctly before the write.

### What does the screen say after each reply?

In the [cleanup](../litter/README.md#one-volunteer) two handlers display different results for one volunteer. A different edit displays a success after a refusal. With the usual verification tools at the checkout root run

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/litter/cleanup.gamma --out "$out/review"
z3 "$out/review/current/reply-table-0.smt2"
node --test 04-bench/automatic/reply-table.test.mjs 04-bench/automatic/reply-text-value.test.mjs
compiler/bin/gamma review 04-bench/wildlife/crossing.gamma --brief
node 04-bench/automatic/reply-table-audit.mjs $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

For one operation, state and public field, the [source check](../../compiler/bin/model/reply-table.mjs) requires a handler for each declared reply. It tries unconditional outcomes, one Boolean, a partition by one integer or a [combination of facts](#which-fields-decide-the-answer). The minimum and maximum on each route propose boundaries. They are discarded as assumptions. On every validated input, exactly one cell and one decision path must apply. They must agree on the destination. Each cell needs a `sat` answer. The last answer must be `unsat` for gaps, overlaps or conflicting exits.

In `--brief` a short table fits on one line. A [wider reply decision](#does-the-exact-threshold-count) can use a complete group. Otherwise check the detailed report. A compound reply label such as `Accepted/Refused` gives both replies the same displayed value. In a combined `From start` line, read `site ← date` as the request's site taking the starting date. If the exact calculation and its origin fit, the short report can leave a plain upper bound on the same field at the same sites to the detailed evidence.

The compiler supplies the state flags and direct view literals. The [replay](../../compiler/bin/model/reply-table-run.mjs) exercises both ends of each interval, each Boolean, each inferred condition and each unconditional case against a second build on SQLite. For a lost write reply it reopens the database to get the actual recovery event. `evidence.replyTables` keeps the inputs, observations and solver files. Try the signed temperature test with a single exception at zero.

A field may also combine literal answers with [one direct copy](../../compiler/bin/model/reply-text-value.mjs) of a reply String. For the camera, `Saved "saved " + reply` means that the displayed text includes the exact receipt. Every path from that handler to the terminal state must copy the same input field. The view must read it once, with optional literal text on either side. Two SQLite runs vary just that field. A calculation that happens to return the same example cannot replace the structural check.

A row says what a successful read returns immediately after the matching reply commits. It cannot certify admission or reachability for an entire interval. Possible [additional decisions before commit](#can-a-queued-input-change-the-answer-before-commit), delivery from a local peer and keyed replies stay outside this direct check. Z3 checks the case split and destination. The text comes from the source projection. The service owner decides which field the caller ought to see.

### Can a queued input change the answer before commit?

Run `node --test 04-bench/automatic/reply-fifo.test.mjs` and `compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out bank-review`. Both passing checks can take the payout into `WaitingApproval`. If an approval is already waiting it can make another decision before that transaction commits.

The [boundary check](../../compiler/bin/model/reply-fifo.mjs) compares the generated handlers with the full checked plan. At a live boundary the only inputs that can remain queued are ones this state defers. For each reply exit, a stay keeps that queue and a final entry ends replay. On other entries, the direct table needs every possible queued input to be ignored or deferred again. One enabled handler keeps the table open. There is no bound on the number of waiting inputs in this argument.

See `evidence.replyTables` and `claim.fifo`. A constraint on early approval in `Checking` leaves the later bank and cancellation cases available for checking. The [replay search](../../compiler/bin/model/reply-prefixes.mjs) can exercise a cancellation after one passing check, a second attempt or a delayed bank lookup. It checks timer history and an empty deferred queue in each direct example. Separate tests run both orders of checks with three actual waiting approvals. A short result marked `SQLite example` can change when the same reply arrives later.

A different question survives that ambiguity. What does `v1` actually say? For a fresh instance both `WaitingApproval` and `Paying` say `"Pending"`. Under `evidence.replyTables.rows[].public`, `cell.state` names the immediate exit. `possibleStates` includes every state that any sequence of originally deferred input kinds could reach from there. All must have the same literal value. The exact state table stays open.

The [extra check](../../compiler/bin/model/reply-outstanding.mjs) starts with an empty outbox. It checks every way of entering and staying in the reply state. At most one attempt of the operation can be live there and a live attempt requires the saved handle to be present. Reissuing or recovering that attempt must preserve its identity. The converse need not hold. A matching failure while the other check is pending shows `"Pending"`. A failure after the other check passed shows `"Rejected"`. These answers exclude migrated instances.

The [SQLite cross-check](../../compiler/bin/model/reply-public-replay.mjs) requires examples of every extra destination. Here it runs twelve direct histories and two with a bad approval followed by a good one. The proof allows an arbitrary queue length. Changing just the label on `Paying` loses both claims. Reversing the two approvals in SQLite fails the review even when the label agrees. The first 49 programs now have 414 of 454 answers in 112 complete groups, including four fresh-only answers. See `evidence.replyCoverage.totals.fresh`.

### Has the bank posted or has the ledger confirmed?

Run `compiler/bin/gamma review 04-bench/exp4-payments/payout.gamma --brief` and `node --test 04-bench/automatic/reply-table-local.test.mjs`. After a matching bank post, a successful read of the caller's `v2.status` shows `"Posted"`. A ledger entry still has to come back. In [the example](../exp4-payments/payout.gamma) its later verified delivery makes the ticket say `"Paid"`.

The [check](../../compiler/bin/model/reply-table-local.mjs) stops at the transaction that commits the remote reply. For a task it binds the matching Writer, uses the actual scoped ticket and verifies the stored request and pending local call, including the subject and waiting state. In `evidence.replyTables` a claim marked `callerCommit` refers to that snapshot. A later step can run in the same pump. There is no promise that polling will see the intermediate value.

These rules cover matching remote answers before any local delivery. They exclude an incoming local reply, jointly committed changes to caller and Writer, and keyed replies. Missing or ambiguous partners leave the rows open. When using `--recover --peer <file.gamma>` the caller replay uses the same selection.

### What did the helper calculate?

Run `node --test 04-bench/automatic/reply-helpers.test.mjs`. Try `compiler/bin/gamma review 04-bench/auto-holdout/museum/loan.gamma --out museum-read` and `compiler/bin/gamma review 04-bench/auto-holdout/dispatch/dispatch.gamma --out print-read`.

At the museum, a missing lab result means staff review. The card also shows the custodian and the humidity above 60, or zero if there was no excess. At the print desk a reservation with the wrong ticket still displays `"Check "` followed by the original press and ticket.

The [compiler](../../compiler/src/refine/scalar/induction/view_expressions.rs) retains a separate reading of supported view expressions for the observation check. A [proof](../../compiler/bin/model/reply-helper-proof.mjs) reads the helper arguments in the caller's scope, binds just the parameters in the function, and substitutes each new saved value. It checks the displayed equation for every case, including untaken branches of the examples. For text, the order and value of every operand must agree. The [replay](../../compiler/bin/model/reply-helper-run.mjs) needs every proposed case, including both sides of a conditional where possible.

The 12 additional answers in `evidence.replyHelpers` come from 19 cases with 10 more histories varying one field. Two examples include a real reopen. A different humidity limit changes the equation. Reversed subtraction loses all three excess equations. Calculating a value on a successful read gives no guarantee every read succeeds. The first 49 programs now have 442 answers and 132 complete groups.

### Did the ledger get the number on my ticket?

Run `node --test 04-bench/automatic/reply-task-reads.test.mjs`. Compare `compiler/bin/gamma review 04-bench/exp4-payments/payout-v2.gamma --out payout-read` with `compiler/bin/gamma review 04-bench/exp5-publish/publish.gamma --out publish-read`. Use `--recover --peer 04-bench/exp4-payments/writer.gamma` on the payment command to select that Writer explicitly.

For both payment versions a posted or recovered bank identifier reaches `v2.receipt` and the same identifier is queued for `Ledger.record`. An approval refusal selects `Declined` and leaves both receipts empty. A missing publication object returns `Missing` without a revision. These are reads of the caller at the remote commit, before any local delivery.

The [source check](../../compiler/bin/model/reply-task-proof.mjs) checks every outcome bit and optional field in the relevant match, or follows the saved copy and identifies matching leaves in the local request. A different input can genuinely reach the screen in an edited program. Only an established equality gets a line about the shared value. The [replay](../../compiler/bin/model/reply-task-run.mjs) binds a compiled Writer and compares the actual service ticket, waiting address and complete subject. Changing only the saved receipt and changing only the queued posting give different evidence.

Look in `evidence.replyTaskReads` for the linked digest, source proof and histories. Across three programs we checked 16 additional fields in 20 SQLite histories, including two reopens and eleven one-field changes. The first 49 programs now have 430 answers and 128 complete groups. The Writer's later reply is a separate question.

### Which ticket did the Writer resume?

Run `node --test 04-bench/automatic/reply-local-run.test.mjs` from the repository root with Node 24, the release compiler, Z3 and Git. The [replay](../../compiler/bin/model/reply-local-run.mjs) starts two real callers and a linked Writer. Both callers can use attempt 1. Check the caller key, attempt and full waiting subject, then follow that ticket through resumption.

A [second SQLite connection](../../compiler/bin/model/reply-local-store.mjs) sees the old image while checking the Writer's evidence and during the nested caller decision. After commit it must see the Writer and exactly the selected caller advance together. A changed binding, saved answer, owner or sibling discards even earlier clean examples. [One-input changes](../../compiler/bin/model/reply-local-plans.mjs) are recorded separately from edits that need two or more coordinated values.

Run `node --test 04-bench/automatic/reply-local-control.test.mjs` for
[the publisher without contracts](reply-local-control.test.mjs). For
each of two callers, the same repository read and write can precede
either a `Published` or `Conflict` result. Changing just `accepted` in
the simulated repository answer switches the displayed outcome. The
revision stays fixed. Keep the earlier read intact when testing a
single field, even if adjusting it could make the decision more plausible.

The two payment versions and the publisher gave 34 deliveries in 17 fresh paired stores. Each run uses simulated remote responses and a verifier accepting the evidence for the active request. Separate tests use the payments database and a bare Git repository. Rejecting the Writer's evidence keeps two tickets waiting across a reopen. Two simultaneous edits against one empty branch give a publication and a conflict at the same revision. These are concrete histories. They cannot establish when a Writer will deliver or whether evidence from a production system is true.

### Can the right caller get another ticket's receipt?

Run `node --test 04-bench/automatic/reply-tickets.test.mjs`. In a new
[ceramics example](reply-tickets.test.mjs) the kiln gets the cup's tray
and returns the vase's slip. Without an identity check the cup shows
`Glazed`. The vase is still waiting. With a verifier comparing the
slip and tray, both wait. A matching slip passes the same verifier.

The [experiment](../../compiler/bin/model/reply-tickets.mjs) needs two
distinct waiting records. Each must have the local subject type. Look
for that type exactly once inside both the pending read and its answer.
Replace just the answer's nested record with the second caller's.
Keep earlier inputs, outgoing requests, the waiting address and all
other fields fixed. Check the complete committed history and the
unchanged public result. The generated example uses a simulated service
and a host that accepts its evidence.

On the publisher without contracts, `review --brief` can show three
separate observations from `evidence.replyLocalReads`.

- The first caller gets `Published` with the second change in the receipt.
- Keeping `Repository.apply.accept=false` and flipping only the read's
  `accepted` changes the public result from `Published` to `Conflict`.
- The value returned by `Objects.inspect`, which differs from its
  argument in this run, reaches `Catalog.publish.blob`.

The last observation uses a second run varying that answer. These
experiments test possible behavior. A service could legitimately
return a new identifier. An absent line makes no claim of equality.

### Does complete coverage catch a wrong ledger entry?

Try `node --test 04-bench/automatic/reply-local-reads.test.mjs`. Run `compiler/bin/gamma review 04-bench/exp5-publish/publish.gamma --out result-read`. Then `z3 result-read/current/reply-local-0.smt2` should give `sat` for each of two choices and `unsat` for a missing or inconsistent case.

At a successful joint commit the publisher displays the returned revision for both `Published` and `Conflict`. The accepted bit decides which label appears. For each payment version both receipt views show the bank posting. The newer view also shows the ledger entry. The [proof](../../compiler/bin/model/reply-local-proof.mjs) checks every result tag, the full selected payload and all supported public fields, including the presence of an optional value. [Replay](../../compiler/bin/model/reply-local-reads.mjs) needs an actual linked delivery for each choice. A different Writer build cannot supply the other half of the review.

Look in `evidence.replyLocalReads` and `evidence.replyCoverage`. Changing only `entry: Some(r.entry)` to `entry: Some(r.posting)` in the [second payment version](../exp4-payments/payout-v2.gamma) leaves **50 of 50** questions answered. The equation now says `v2.entry = Some(input.posting)`. Reviewing the edit alone gives `ANALYZED`. Comparing it with the original gives `CHANGED` with a committed example showing different entries.

For [the original 49 programs](#can-two-checks-answer-the-same-question) all 144 groups and 454 field questions now have answers. The checks were developed on these programs. Read the totals as a breakdown of methods.

| Method credited once per field and reply | Questions |
| --- | ---: |
| Complete decision table | 216 |
| Fixed source literal across all exits | 123 |
| Checked assignment and literal alternatives | 60 |
| [Caller before Writer delivery](#did-the-ledger-get-the-number-on-my-ticket) | 16 |
| [Calculated display](#what-did-the-helper-calculate) | 12 |
| [Local delivery with a Writer](#which-ticket-did-the-writer-resume) | 12 |
| [Whole named result](#did-the-photo-result-keep-the-whole-recipe) | 11 |
| [Fresh instances after deferred replay](#can-a-queued-input-change-the-answer-before-commit) | 4 |

The denominator includes only declared reply and public field combinations. Twenty-eight programs contributed questions. The remaining programs lacked a reply or a view. Answers describe **successful reads after a matching reply commits**. They can include unreachable inputs. They say nothing about a missing delivery, a failed read, recipient honesty or the owner's intent. The separate sprint example adds 12 more answers.

### Would a different entry show up?

Run `compiler/bin/gamma review 04-bench/exp4-payments/payout-v2.gamma --brief` and `node --test 04-bench/automatic/reply-local-reads.test.mjs`. The test builds a separate copy with the wrong ledger entry. Its one-file review gives two different kinds of information.

* At the `Recorded` commit both `v2.receipt` and `v2.entry` show `input.posting`. The proved equations give the same source for both fields on every covered return. We compare within a public view because two versions can intentionally expose the same number.
* In a pair of SQLite histories the bound Writer gets a different entry for one ticket. The caller stores that different entry. Every public view at that commit remains identical. See `examples[].change.kind` equal to `hidden` in `evidence.replyLocalReads.rows[]`. The two histories must agree on the other ticket, all earlier caller inputs and the waiting subject. The remote reply and the local payload must each differ in one field.

When other checks need attention the brief keeps both lines together before routine facts. The first statement is conditional on commit and a successful read. The second is an example. A service can intentionally keep internal data private. Neither fact by itself makes the program invalid.

### Same final state, different text

Run `node --test 04-bench/automatic/reply-terminal-values.test.mjs` and `compiler/bin/gamma review 04-bench/exp6-first-use/print/main.gamma --out print-check`. In `evidence.replyTables` compare `Checking`, `Submitting` and `Reconciling`. The print spool can return an existing job. A matching key with different content must still give `"Conflict"` to meet this application's examples. Both that string and `"Queued"` travel through `Returned`.

The [text check](../../compiler/bin/model/reply-text-value.mjs) follows a public read into the saved result. On each exit the solver must agree about the assigned value as well as the case and state. It can check a literal, a choice of two literals in a single return, or a direct copy from a plain String. For the [room service](../exp6-first-use/rooms/main.gamma), `start.room` identifies the requested room. Replaying two starts with just that field changed keeps every subsequent input fixed. Swapping it with `start.customer` changes the rule and the public answers.

A refinement on a different field need not interfere with a plain copy. A refinement on the copied source itself, a change of source between paths, or a computed return outside this fragment can leave that table open. The owner still decides which value to display.

### What if the answer depends on a sum?

A second reviewer gives a paper the highest possible score. Can it still be declined? Run these from the root.

```sh
compiler/bin/gamma review 04-bench/auto-holdout/fresh/conference/app.gamma
node --test 04-bench/automatic/decision-formula.test.mjs 04-bench/automatic/event-options.test.mjs
```

In `OneReport`, first exclude an invalid score, a duplicate reviewer or the author. Keep the previous report in these cases. A score below three on either review, a total below seven or two nonexperts means decline. Only then can a total of nine earn an oral slot. The remaining accepted papers receive posters.

If simple comparisons fail, the [proposal](../../compiler/bin/model/decision-formula.mjs) follows the actual branch tests through local values, alternatives and integer calculations. The [checker](../../compiler/bin/model/decision-rule.mjs) reconstructs a typed expression, requires a presence check before an optional read and submits it to the same final coverage and agreement query. The [display](../../compiler/bin/model/decision-formula-text.mjs) omits a test on a later branch only if that branch carries the exact complement.

The same approach covers [grain grades](../grain/main.gamma) and two [subtitle tracks](../auto-holdout/field/subtitle/app.gamma). Replays use exact integers with the runtime range check at each intermediate. An overflowing calculation cannot count as taking the other branch. These rules describe committed decisions. A variable divisor or an oversized formula can still leave a case open.

### Which fields decide the answer?

Run `node --test 04-bench/automatic/reply-conditions.test.mjs` and
`compiler/bin/gamma review 04-bench/auto-holdout/field/pickup/app.gamma`.

The locker displays **Opened** after a release receipt if the parcel,
station, bay and lease match the saved slot and the slip is nonempty.
Otherwise it shows **Ask staff**. The same rule applies to a lookup
after losing the original reply. Removing just the lease comparison
changes the rule and both actual displays for a receipt with the
wrong lease.

The [inference](../../compiler/bin/model/reply-conditions.mjs) considers
equalities, numeric comparisons, flags and selected literals over at
most 16 fields. It asks what has to hold on **every** route to each
destination. It drops redundant conditions and can reserve a final
case for all other answers. The [complete proof](../../compiler/bin/model/reply-table.mjs)
asks again whether the proposed rules partition every admissible
reply and agree with every exit. It accepts no assumption from the
search. During replay the actual input, saved data, start arguments
and time determine which rule applies.

The [tests](reply-conditions.test.mjs) vary each slot field and the slip,
reverse the race winner rule and try either finish time first. They
also remove an equality from the proof while leaving every application
example unchanged. Z3 finds the conflicting exit. A missing replay,
a computed label or a decision without a simple rule can still leave
a table open. Matching the saved slot alone cannot establish that it
was the right slot to save.

[Radio bookings](../auto-holdout/radio/app.gamma) need a usable deadline
at handoff. The replay search can ask for a launch where a matching
command is still eligible when queued. This narrows the examples only.
The actual worker decides whether to send. In a one-millisecond window
the worker starts the call in time and can receive the timeout three
seconds later. If the window closes immediately the replay cannot
justify displaying the table. Run the same test command above.

### Which value did the ticket screen show?

```sh
compiler/bin/gamma review 04-bench/grain/main.gamma --out tickets --brief
z3 tickets/current/display-0.smt2
```

Both the original and [R12](../grain/README.md#booking-tickets) display exactly what they saved. The original saves the yard's booking reply. R12 saves the lot number. A check that only compares the public field with storage misses the difference.

[Compose the direct read](../../compiler/bin/model/display-fields.mjs) with every assignment entering this terminal from the same state and reply. The first solver answer, `sat`, checks for a feasible combination of scalar values. The second, `unsat`, excludes a conflicting assignment on every projected route. The certificate covers the assignment. The compiler supplies the [lexical copy](../../compiler/src/verify/projection/view_copies.rs) in the public reader. The analysis checks that both compiler exports agree on the copy.

Two guarded SQLite histories must also reach that terminal with only one reply field changed. Check the issued commands, the settled reply, stored value and generated public read. See `evidence.displayFields`. Here `prior` means the state payload before the reply and `start` means launch arguments. A computed view, two equally good source fields or a missing second example can prevent a conclusion.

[The tests](display-fields.test.mjs) include different wire names, a rare disagreeing branch, a changed adapter and an incorrect display. The result describes equality on successful reads of the indicated transition. It cannot establish that every reply reaches that terminal or the meaning of a ticket.

### What if the receipt names a different file?

Give the reviewer a copy of [Archive](../exp6-first-use/files/main.gamma)
with **all** contract blocks removed. Nothing in this experiment asks
for a particular digest.

```sh
d=$(mktemp -d)
sed '/^contract {/,/^}/d' 04-bench/exp6-first-use/files/main.gamma > "$d/main.gamma"
compiler/bin/gamma review "$d/main.gamma" --brief --out "$d/audit"
node --test 04-bench/automatic/display-replies.test.mjs
```

In one SQLite run `Vault.publish` gets digest `"input-0"`. A simulated
`Stored("input-1")` still gives `Archived` with `v1.digest="input-0"`.
In another, publish times out. A lookup with `"input-0"` gets
`Found("input-1")` and reaches the same answer.

The [handoff check](../../compiler/bin/model/display-fields.mjs) needs
two actual replies to identical commands on matching attempts in separate
runs. It uses an operation-wide equation from [the launch
analysis](../../compiler/bin/model/launch-fields.mjs) to select a unique
request field with the same immutable source as the displayed value.
The example can have identical strings in the ticket, body and digest.
Their equality in this sample cannot choose the field.

[The controls](display-replies.test.mjs) rename the wire field, remove
uniqueness, alter the captured call and supply an independent SQLite host.
Restoring `stored_digest` blocks the first example. The lookup is a
separate decision and needs its own evidence. Neither history shows
what the service actually stored.

### Can this terminal actually give that answer?

Run `node --test 04-bench/automatic/witness-source.test.mjs 04-bench/automatic/witness-results.test.mjs` with the release compiler, Node 24, TLC and Z3. The [desk](witness-source.test.mjs) always reaches `Done`. It rejects a request only when `x < 5 && x > 7`. The model can choose that result. The source rules it out. Replace `&&` with `||` and SQLite demonstrates both outcomes. A different result that prints the same public answer can also keep the witness open.

The [clearance example](witness-source.test.mjs) allows `Open` only for the wrong door. A reply rule demands the right door. TLC reaches `Open`. With the executable rule, a different door fails validation and a matching reply locks the door. The test tries all nine door pairs plus each timeout in SQLite. A certificate with the reply link removed loses its proof. A timeout leading to `Open` or another request origin can keep the witness possible. A second program reaches `Done` and excludes just one of its named answers.

[Guarded induction](../../compiler/bin/model/witness-exclusions.mjs) takes rules from the same checked module. It can apply an explicit remote reply check to the handler that received that answer. If needed, [request origins](../../compiler/bin/model/request-alternatives.mjs) include every possible matching send. Earlier saved fields, clocks and handler inputs get fresh variables. The check drops unsupported premises, including queues, local partners, joined guard values and projections with word equations. A blocked reply cannot rule out an unguarded timeout. The compiler collects eligible links before one induction. If certification fails it leaves source exclusion unavailable, including when a second run with different premises might have succeeded.

A [word guard](../../compiler/src/refine/scalar/induction/words.rs) can make one result impossible. No `x` spells `"ab"` when repeated twice. Two independent fields can. The same check applies if a helper takes the two arguments or a Boolean local names the decision. The [tests](witness-results.test.mjs) split literals at every UTF-16 boundary including the middle of an emoji, add a value outside the literal, and check the resulting set of committed answers. The [controls](witness-source.test.mjs) also exercise the same event twice with different inputs and a solver interrupted during the final proof. No exclusion follows from a failed search for example inputs.

Witness checks that add variables for whole words keep their own sequence
equations. The extra [scalar comparison](#could-a-test-be-wrong-by-one)
does not certify these equations. Requiring the sequence declarations
to look like scalar definitions used to discard a valid exclusion when
one handler ran twice.

Try `enter Done(decide(x))` where `decide` returns the enum. The [exporter](../../compiler/src/codegen_tla/views/returns.rs) follows local helpers, including aliases inside their bodies. The [source check](witness-source.test.mjs) independently asks which constructors can be returned. For `x + x == "ab"` it refutes the requested result even when TLC chose it. For `"aa"` an execution confirms it. The [reply tests](public-answers.test.mjs) compare each immediate and saved decision against the generated code. If one branch merely passes through an arbitrary enum parameter, the terminal loses its automatic constructor projection. A policy requiring the missing projection fails with `E0823`.

The same check works for `let answer = decide(x)` followed by `enter Done(answer)`. The model uses the original value of `x`. Try `node --test 04-bench/automatic/public-answers.test.mjs`. A [test](public-answers.test.mjs) keeps a copy of an earlier answer, flips a reply field, reuses both names and commits the copy. A binding inside a branch can hide a previous result only within that branch.

The [finite check](witness-results.test.mjs) uses every Boolean function on two inputs. It runs four starts per function and compares all 32 possible result labels with the entire set of committed answers. Thirty are present. The two missing results are exactly those excluded by induction. A missing input to the proof or an unknown branch must leave the possibility open.

### Can a proof and a test agree about the wrong program?

Yes. In an isolated copy of the compiler we made named arguments
follow their positions. Consider a method declared with `pickup`
first and `dropoff` second.

```gamma
send Lift.move(dropoff: lane, pickup: 7, timeout: 1s)
```

| Start | Expected pickup, dropoff | Faulty proof and SQLite |
| --- | --- | --- |
| `lane = 7` | 7, 7 | 7, 7 |
| `lane = 12` | 7, 12 | 12, 7 |

The original exit inventory still matched. The wrong rule passed its
solver checks and matched the generated program. The compiler now
checks the [actual decision against the typed source](../../compiler/src/decision/validate.rs).
The altered compiler reports `E0801` at the send. The release compiler
gave the correct answer in both cases before and after this change.

Run `node --test 04-bench/automatic/decision-translation.test.mjs`
with Rust, Node, Z3 and a built CLI. The [test](decision-translation.test.mjs)
builds temporary compilers, checks that all six entry points used here
reject the fault, then tests the independent [argument comparison](#can-the-right-exit-carry-the-wrong-quote) with the first check disabled. Only when both checks are missing can the old proof and wrong executable agree. All changes are in a disposable copy.

### Could a test be wrong by one?

Try this condition with the exact value `7123123123123`.

```gamma
if value > 7123123123123 { enter Done(1) } else { enter Done(0) }
```

In a temporary compiler we changed only the solver's `>` to `>=`.
The startup proof passed and the chosen SQLite examples agreed with
it. The real program stored zero at equality. The solver predicted one.
The same happened at zero. Five other edits to the comparison, operand
or arithmetic were already visible in ordinary checks.

[Read the declarations and operators](../../compiler/src/decision/guards.rs)
directly from the typed syntax. For the supported inputs, independently
[compute which exit each test selects](../../compiler/bin/model/guard-query.mjs).
Allow only declarations and definitions from the solver export.
Check that the source inputs are consistent. Next ask whether any
source case could violate a projected premise, lose its exit or gain
another one. This catches a wrongly narrowed domain even if both exits
look right on what remains. It accepts `value >= 8` for `value > 7`.

Run `node --test 04-bench/automatic/guard-source.test.mjs` with a built
CLI, Node and Z3. The [controls](guard-source.test.mjs) include all
36 pairs of integer comparisons, a missing field in the print shop's
order comparison, an empty arithmetic domain and a changed guard
through the CLI. With `review --out`, rerun `z3 current/source-guards.smt2`
inside the output folder if present. Each checked handler should have
`sat` then `unsat`. Find the handler and answers in
`evidence.currentInduction.guards.rows`.

The [source evaluator](../../compiler/bin/model/guard-reference.mjs)
follows pure calls with scalar and structured results, including arguments with record
fields, function-local bindings and nested calls inside an imported
module. The caller can define another helper with the same name.
In [Tint](../tint/tint.gamma), the first test checks the batch. A
second test compares the larger of two readings in a newly built
record with a tolerance. Choosing the other reading at equality makes
no difference. Choosing the smaller reading can change the exit.

A match on `Option<Slot>` illustrates why the domain matters. Let
`Slot` be `Full(Positive) | Standby`. A full order must have positive
quantity. A standby order has no quantity. An absent order has neither
a quantity nor a slot tag. Only check that one tag is set under `Some`,
and only require a positive quantity under `Some(Full(...))`. The same
[controls](guard-source.test.mjs) run all four paths in SQLite, including
both sides of a quantity threshold. In Payout a match on one outstanding
check is followed by a match on another. Reading the first tag twice
changes the set of possible decisions.

Giving a type a name should preserve those distinctions. In the
[alias example](induction-inputs.test.mjs), `Ticket` names an optional
positive integer and `Gate` names a result carrying a ticket or a string.
`Ok(None)` and `Err("wait")` are legal values. `Ok(Some(0))` fails both
at creation and as an event. We check the positive predicate only for
an active quantity. A condition on the entire result, an ambiguous type
name or more than twelve alias steps leaves that extra comparison open.
At the 64-field limit, the new pass only fills spare space.

This is a comparison of scalar conditions where their arithmetic
succeeds. It uses the parsed and typed program, safe integer semantics,
the solver's literal numbering for strings and Z3. A numeric identifier
for a string in a diagnostic denotes an equality class. The input may
be unreachable. Unrepresented calls, receipt partitions,
missing terms and unresolved solver checks leave coverage open.
One unrepresented condition leaves its own handler open. The [same-line control](guard-source.test.mjs) still catches a changed threshold in the next handler, even if the two handlers have the same source line. When a user-defined choice also contains `Some` or `Err`, its own declaration gives the active flag and payload.

A [second comparison](#can-the-right-exit-carry-the-wrong-quote) looks at the values on each exit.

### How many choices did we compare?

In [Dispatch](../auto-holdout/dispatch/dispatch.gamma), a helper filters
each quote, another chooses one and a match decides whether to book.
In [Payout](../exp2-payout/payout.gamma), the approval helper constructs
a string and returns a result. Repeated joins have fresh variables in
the scalar projection. For this comparison alone we replace each fresh
declaration with an application of the same arbitrary two-argument
function. Equal ingredients in the same order must yield equal text.
For an append actually evaluated in the source, require its
[UTF-16 sequence](../../compiler/bin/model/guard-words.mjs) to be
the concatenation of the two words and its length to be their sum.
This rules out `v + "x" == v + "y"`. Only the selected arms of choices
and short circuits need to evaluate. There is no assumption that the
approval is genuine or that the runtime can allocate that much text.
Results relying on this interpretation are marked under `guards.rows[].text`.

The [audit](guard-source-audit.mjs) checks that each credited handler
has a distinct source row and reruns the proof from disk. From a built
checkout, use these commands. The last one also needs a completed
[historical single run](../auto-holdout/README.md) in `$HISTORY`.

```sh
node 04-bench/automatic/guard-source-audit.mjs --mutate 04-bench/exp2-payout/payout.gamma
node 04-bench/automatic/guard-source-audit.mjs --mutate --history "$HISTORY" \
  $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

| Standard scalar plans | Programs | Branching handlers checked |
| --- | ---: | ---: |
| Shipped machines and tasks | 61 | 106 / 106 |
| Historical versions passing static checks | 189 | 540 / 540 |

Two historical programs failed static checks. The counts include
repeated definitions in related versions. All 1,292 solver answers
repeated. Inverting each of the 1,586 projected exits one at a time
always failed. This is a test of this collection and this projection.
A receipt analysis may subdivide a single exit. A task may have
no branching handlers visible here. A helper could still choose
the wrong quote even if both versions enter `Booking`.

### What if the compiler prints a plus?

A transfer asks the bank for 500 cents. The final statement should
show 495 after the fee. I deliberately changed the TypeScript printer
to emit addition for subtraction. At `24869476`, keeping the fault out
of the request and putting it in the returned statement let an ordinary
one-file review pass. The source model still predicted 495. All 30
active assignments agreed with the source and three were inactive.
After reopening SQLite, the statement said 505. A version that charged
the wrong amount in the *request* already failed a sampled comparison.

[Read the emitted expression](../../compiler/src/codegen_ts/readback.rs)
against the expression the printer was asked to render, before writing
the file. This checks the operation, both operands in order, bindings,
calls, fields, constructors and complete next-state values. Every
character must be consumed. A disagreement stops the build. The reader
recognizes only this backend's current syntax, so a formatting change
can need a corresponding update.

```sh
cargo test --locked --manifest-path compiler/Cargo.toml codegen_ts::readback_tests
node --test 04-bench/automatic/emission.test.mjs
```

The [test](emission.test.mjs) uses an ordinary compiler with a genuine
source edit and a temporary compiler with the printer fault. The latter
must preserve an existing file and withhold the solver plan. A source
edit to addition gives 505 in both Z3 and the store. The fixture caps
the amount at a million cents so overflow is a separate question.
The [expression tests](../../compiler/src/codegen_ts/readback_tests.rs)
change operands, helper owners, case bindings and escaped strings.
Across the 250 programs used for the assignment audit the checked
compiler generated byte-identical TypeScript.

This check trusts the parsed tree, resolved decision, scope and type
information. Runtime primitives and the meaning assigned to the result
by JavaScript are outside the expression check. Correctly printing a
mistaken source calculation is possible.

### Who gets the notification?

```gamma
let alias = route.recipient
emit Desk.notify(recipient_id: alias, payer_id: route.payer)
```

At `4b73379c`, changing the printer to reverse just the values let a
one-file review pass. The saved IDs were correct. After reopening the
store and closing the case, the callback saw `recipientId: "p-1"` where
the program said `"r-2"`. Immediate notifications do not go through the
durable outbox.

[Check the actual command](../../compiler/src/codegen_ts/readback/commands.rs)
against the resolved arguments before writing the file. The [controls](../../compiler/src/codegen_ts/readback/commands/tests.rs)
also change a transport deadline, local subject, receipt and cancellation.
The reader checks one complete push for each supported action. It trusts
the diagnostic observer's own expression tracing. It cannot tell whether
someone intended the payer to receive a notification.

```sh
cargo test --locked --manifest-path compiler/Cargo.toml codegen_ts::readback::commands
node --test 04-bench/automatic/emission.test.mjs
```

The [SQLite test](emission.test.mjs) checks the callback after restart,
then deliberately swaps the IDs *in Gamma*. That source edit must still
work. A separate fault in the printer must stop the build and withhold
the proof. Across the same 250 programs, both normal and instrumented
TypeScript were byte-identical with the reader enabled.

What if the right notification goes out on the wrong event? In the
[second experiment](emission.test.mjs), `Quiet` and `Notify` both
enter `Done`. Only `Notify` fires the callback. Another version uses
`if notify` with the same two outcomes. A faulty printer could exchange
the two event labels or the two branch bodies. All state and command
expressions remained correct. Both faulty builds passed ordinary
review before this check.

The [dispatch reader](../../compiler/src/codegen_ts/readback/control.rs)
records where the printer put each decision body. It checks the text
between bodies, including the condition, the event or tag, any payload
binding and the fallback behavior. Each body must belong to the right
arm in the checked decision. This trusts body boundaries and references
recorded while emitting, and the compiler's event and type inventories.

```sh
cargo test --locked --manifest-path compiler/Cargo.toml codegen_ts::readback::control
```

The [remaining controls](../../compiler/src/codegen_ts/readback/control/tests.rs)
check the scope of a repeated `let`, helper conditionals, borrowed
`if let` actions and the complete return to the runner. An otherwise
correct function can quietly discard every notification by returning
`emits: []`. A shadowed name needs its previous meaning in the
initializer and the new one in the continuation. These checks share
the compiler's resolved scope and marked output positions. They do
not examine a subsequently edited file or verify the JavaScript
implementation of a runtime primitive.

### Can the right exit carry the wrong quote?

[Dispatch](../auto-holdout/dispatch/dispatch.gamma) has two eligible offers.
Pier charges 600, Hill charges 590. At ten seconds SQLite saves Hill's
quote and sends it to the booking service. Change only the solver's
price comparison from `<` to `>` and both values become 600.
All four branch comparisons pass. Both versions enter `Booking`.

The [second comparison](../../compiler/bin/model/assignment-query.mjs)
reads the original [statements and declarations](../../compiler/src/decision/guards/outputs.rs).
It follows the name bindings at each send, reads arguments by name or
position and checks saved fields, outgoing fields, timeouts and cutoffs.
An `if let` can change whether a request exists. The solver gets no
projected invariant, route test or proposed value as an assumption.

For each group of fields the solver first asks whether a source input
can exercise them. An absent option has a tag but no active payload.
A division by zero in a sibling expression can prevent the whole
assignment. The solver then looks for **any** disagreement on these
inputs. An individual field earns credit only for a nonempty case and
a failed search for a difference (`sat` followed by the handler's
`unsat`). The generated file retains the order of the groups and the
answers in `evidence.currentInduction.assignments`.

```sh
d=$(mktemp -d)
f=04-bench/auto-holdout/dispatch/dispatch.gamma
compiler/bin/gamma review "$f" --out "$d/desk"
z3 "$d/desk/current/source-assignments.smt2"
node --test 04-bench/automatic/{assignment-source,source-assignment-safety}.test.mjs
node 04-bench/automatic/guard-source-audit.mjs --assignments --mutate "$f"
```

The [price test](assignment-source.test.mjs) feeds the actual state
from SQLite to both solver formulas. The [safety tests](source-assignment-safety.test.mjs)
include an unreachable payload, a discarded field that fails and a
short circuit that avoids the failure. The [audit](assignment-audit.mjs)
counts each field on each exit, including repeated sends. It inverts a
Boolean or changes one encoded value by one and requires a disagreement.

The first pass covered 15,940 of 17,792 positions. Another 1,340
were inactive or locally impossible. We repeated all 5,647 solver
answers and caught 925 changes. See [the expanded comparison](#which-projected-values-are-still-open)
for the 512 that originally stayed open.

A local example for the computation can come from an unreachable state.
Text checks now include the sequence constraints above. The shared
table expands up to 512 code units of literals per query file. Longer
constants still have a distinct identity and a length. A solver model
can still admit an unrealizable string. Use a separate execution to
establish that a path is real.
The source comparison trusts parsing, type checking, the primitive
domains and Z3. It does not simulate resource exhaustion, runtime
authorization, delivery, host code or a database transaction.

### Which projected values are still open?

The first pass covered 15,940 positions. Checking the generated task
checkpoints, rules on whole records and assembled text closed the
remaining 512, including 18 inactive positions. We used the same
250 programs and counted a field once per syntactic exit and send.

| Comparison | Checked | Inactive or impossible | Open | Solver answers replayed |
| --- | ---: | ---: | ---: | ---: |
| Conditions per branching handler | 646 | 0 | 0 | 1,292 |
| Saved fields, request arguments and timing | 16,434 | 1,358 | 0 | 5,912 |
| Local reply subjects and answers | 42 | 0 | 0 | 6 |
| Public reads per exit and view version | 3,865 | 1 | 0 | 15,464 |

At `58905840` the [full mutation run](guard-source-audit.mjs)
detected 21,927 individual changes on the same 250 programs. We inverted
1,586 exit conditions in those 646 handlers and changed 16,434 active
assignments, 42 local reply fields and 3,865 public results, one at a
time. Each comparison rejected the altered projection. The two
additional historical sources failed static checking before this step.
The mutations test agreement with the source, including the case where
the source itself selects the wrong recipient.

Five view arms have no incoming transition. They are listed separately.
The impossible read follows the false branch of `person == person`.
The source comparison checks local calculations on the supplied
domains. For example, the solver can consider a successful lookup
that a real bank would never return. The last two rows use the event and public read projections.
The table excludes database writes, host decisions and delivery.

In [Payout](../exp2-payout/payout.gamma) changing the order of the
prefix and the request identifier keeps the approval branch intact.
In [Pi](../exp7-pi/proposal.gamma) the original command and both lookup
paths need the two message parts in order. In [Rooms](../exp6-first-use/rooms/main.gamma)
the detail depends on the result. The [tests](assignment-words.test.mjs)
exercise the direct and recovered text. A wrong detail can pass a
faithful copy into the final view. This is why we compare assignments
and views separately.

A computed string has a slot and a list of operands in the decision
plan. The slot alone makes no claim about the content.
In [the scanner](record-conditions.test.mjs), the two sides append
`"x"` and `"y"` to identical inputs. The scalar comparison permits both
answers while SQLite rejects equality. Changing both suffixes to `"x"`
makes the same input succeed. A [missing field](outgoing.test.mjs)
on a second simultaneous request must also prevent a claim that both
requests copy the input.

```sh
node --test 04-bench/automatic/{assignment-words,receipt-variants}.test.mjs
node 04-bench/automatic/guard-source-audit.mjs --complete --mutate 04-bench/exp2-payout/payout.gamma
node 04-bench/automatic/guard-source-audit.mjs --complete --mutate --history "$HISTORY" \
  $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

Use a completed [historical run](../auto-holdout/README.md) for
`$HISTORY`. `--complete` requires field, local reply and read coverage.
An open comparison or a read without a successful result fails the audit.
Add `--mutate` to invert every branch exit, change each checked assignment
or local reply field and change one active field of each checked public result.
CI does this on six programs covering 77 exits, 929 assignments,
20 local reply fields and 103 public reads.

### Where does the record rule apply?

In [MixDesk](../exp13-radio/original.gamma), `Sheet` permits revision
zero. `Submission` requires a positive revision. The desk starts with
empty sheets. It accepts a new sheet only when its revision is later
than the saved one. Applying the rule to the saved sheets would
silently discard the first edit.

The independent comparison keeps the original record path for each
predicate, including predicates inherited through aliases. It binds
`self` to all the members at that path. A rule on the record inside an
option runs only when the option is present. A missing option can still
be stored when no record could satisfy the rule.

The [record tests](source-assignment-safety.test.mjs) exercise ordered
intervals of width at most five. They include overflow, signed division,
a zero denominator and a short circuit that avoids it. The
[branch control](guard-source.test.mjs) changes only the solver to
require width at most four. Width five exposes the conflict.
The MixDesk controls change each of the three edits into a silent
no-op. All fail. The unedited program compares all 67 positions.

```sh
node --test 04-bench/automatic/{guard-source,source-assignment-safety}.test.mjs
node 04-bench/automatic/guard-source-audit.mjs --assignments --mutate 04-bench/exp13-radio/original.gamma
```

### Which calculations can actually run?

A program reads a number `v` and issues a request with `timeout: v - v`.
It also saves 11. The timeout evaluates to zero. This is a valid duration
and an invalid remote timeout. SQLite rejects the command and the save
together. The [comparison](assignment-admission.test.mjs) now withholds
credit for all three fields. It covers both ends of the accepted range,
1 through 2,147,483,647 milliseconds. A notification field also named
`timeout` can still hold zero.

The order matters.

* A [division by zero](guard-prefix-safety.test.mjs) in an earlier send
  argument can prevent reaching the next `if`. Only the taken arm of an
  earlier `if let` can stop that calculation.
* A timeout of zero allows the next `if` to run. We still compare the
  two choices. The protocol rejects the commit afterwards.
* A [Writer](assignment-local-reply.test.mjs) with a malformed local
  reply can also lose the sibling saves. The subject and the evidence
  both have to satisfy their declared types.
* A reached `safe_until` can still leave a command in SQLite. The pump
  expires it before adapter handoff.

```sh
node --test 04-bench/automatic/{guard-prefix-safety,assignment-admission,assignment-local-reply}.test.mjs
```

The comparison uses these conditions to exclude impossible examples.
It assumes no external service response and does not certify an actual
commit. A reply can carry a different well-typed receipt.

### Who receives which receipt?

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp4-payments/writer.gamma --out "$out/writer"
z3 "$out/writer/current/source-local-replies.smt2"
node --test 04-bench/automatic/{assignment-local-reply,local-reply-source}.test.mjs
node 04-bench/automatic/guard-source-audit.mjs --replies --mutate \
  04-bench/exp4-payments/writer.gamma 04-bench/exp5-publish/indexer.gamma
```

The [Writer](../exp4-payments/writer.gamma) executes `reply Ledger.record(s.head, receipt)`.
It may start watching the next payment in the same step. The solver could
accidentally use the next payment's ID, or return the bank posting reference
in place of the ledger entry. Both mistakes leave the destination and
types unchanged.

See `evidence.currentInduction.localReplyValues`. The [comparison](../../compiler/bin/model/assignment-query.mjs)
uses the checked decision plan, which retains both arguments. The [audit](guard-source-audit.mjs)
reads its reply certificate once and mutates an independent compiler output.
It reconstructs the source expressions and checks the operation, line, position among sends,
the condition for issuing each reply and each active field. A second reply
on the same line has a separate position. The two successful Writer exits
supply ten fields each. [Indexer](../exp5-publish/indexer.gamma) supplies
eleven on each of two exits. Rerunning the Writer proof should give two
`sat` answers for active fields and `unsat` for any difference.

[Negative controls](local-reply-source.test.mjs) include a changed
projection that passes structural coverage and stops CLI review. A missing
scalar remains open. An [invalid reply](assignment-local-reply.test.mjs)
can prevent either argument from being committed. An accurate translation
can still faithfully describe an incorrect program. Checking the original
queue, a caller's subsequent actions and a host's attestation requires
different evidence.

### What does a task comparison start from?

The [payment task](../exp4-payments/payout.gamma) has no explicit
booking state to inspect. Each `await` becomes a checkpoint with a
typed record of earlier results. The [task tests](task-assignments.test.mjs)
change only the solver's account of these checkpoints. Changing the
initial fee, the net used in a lookup after timeout, a saved bank
posting, the item sent to the Writer or the evidence returned as `Paid`
each stops comparison. The publishing control changes each possible
result of one conditional return.

Run `node --test 04-bench/automatic/task-assignments.test.mjs`.
The report marks the comparison with `assignments.task`. This is an
independent evaluation of the typed checkpoint expressions.

**Before the solver runs** the [compiler](../../compiler/src/task/check.rs)
keeps the original waits long enough to compare the machine with them.
For the [transfer](../exp2-payout/tests/fixtures/transfer.gamma), try
changing `Found(r) => resume r` to `Found(r) => resume proof`.
The two strings happen to have the same type. After a lost write,
a lookup timeout and two restarts the test now returns the approval
as the receipt. That is what the edited program says.

We made the same substitution in the compiler while leaving the source
alone. All 28 active fields still compared successfully after translation.
Checking the machine at the handoff now stops the compiler at `resume`.
[The Rust controls](../../compiler/src/task/check_tests.rs) also alter
saved slots, restores, events, retries and later commands. Run
`cargo test --manifest-path compiler/Cargo.toml task::check_tests`.
The check recognizes the current encoding. An optimization that drops
earlier results needs a corresponding change here.

### Does the model show the right amount?

A customer sees 97 after settling a quote for 100 with a fee of 3.
[Change](view-source.test.mjs) only the solver formula for the
public read from subtraction to addition. The account still enters
`Paid`. The branch, the saved amounts and the executable still agree.
The model would tell us that the customer saw 103.

`gamma review` [evaluates each view arm](../../compiler/bin/model/view-source.mjs)
on the fields saved by each incoming transition, including a stay.
For credit there must be a possible transition and a successful source
read. The two answers must agree on that transition, then agree again
with the input and route restrictions removed. A solver projection
that restricts the fee to zero cannot hide a difference. An absent
option needs no stored payload. An active receipt needs its own field.

```sh
d=$(mktemp -d)
f=04-bench/exp4-payments/payout.gamma
compiler/bin/gamma review "$f" --out "$d/payment"
z3 "$d/payment/current/source-views.smt2"
node --test 04-bench/automatic/view-source.test.mjs
node 04-bench/automatic/guard-source-audit.mjs --views --mutate "$f"
```

The [audit](view-source-audit.mjs) counts once for each transition and
view version. Its first run on the 250 programs compared 1,703 live
and 2,150 terminal results. One exit was impossible. Twelve reads in
Rooms still lacked a saved field. Five arms had no incoming transition.
There were 15,416 solver answers to replay. Changing one active result
on each of 103 checked pairs in the six CI examples always failed.

A model can agree with a calculation that sometimes fails. In the
same account, the largest safe integer minus `-1` overflows. SQLite
reproduces that error and review fails even though the calculations
agree for all successful reads. A checked view trusts the projected
saved fields. The [assignment check](#can-the-right-exit-carry-the-wrong-quote)
tests those separately. Neither establishes a reachable history or the
correctness of an actual host rendering.

### Did every branch reach the proof?

A solver can return a valid answer about an incomplete set of paths. In a test, keeping just the branch taken on one input hid an alternative retry count. The TypeScript executable was unchanged.

A [second compiler walk](../../compiler/src/refine/scalar/induction/coverage.rs) lists the commits in every lowered handler before filtering by any conditions. The [reader](../../compiler/bin/model/decision-coverage.mjs) checks the order and number of exits, destination, entry versus stay, request names, kinds, locations, whether sends and local replies are conditional, and the first attempt binding and cancellation site in each handler. It also compares the name and delay of every timer that an entry arms to the destination's declaration. A stay must arm none. Local answers are checked on every read of this plan. Field origins for requests are attached to the same build. Every receipt occupies one commit. Conditional results use the ordinary saved tag and payload fields. Agreement requires exactly one active tag per reply and all of its fields.

Run `node --test 04-bench/automatic/decision-coverage.test.mjs`. Deleting either side of a branch, unconditionally issuing a conditional send, changing the destination or losing one part of a receipt prevents a proof. Both walks start at the same checked decisions. The [source check](../../compiler/README.md#checking-the-translation) now checks their construction first. A structural comparison can still miss an incorrect formula for a guard.

The amount, caller match and dispatch cutoff proofs also check the
stored projection again before using it. For example, a queue can
disappear from a branch after the coverage check while the state
transition survives. Changing a field expression is even easier to
miss. A digest includes handlers, fields, timers, sort information,
solver definitions and the string table. This detects changes since
the first walk. See [the separate comparison](#could-a-test-be-wrong-by-one)
for the meaning of selected branch expressions.

### Can the running program violate the invariant?

For a failed state invariant in the program or a policy, Gamma attempts to reach a committed SQLite state where the same assertion is false. It checks the original predicate on the observed result. Both `verify` and `review` retain the TLC failure and `E0807`. In a review, look under `evidence.currentContract`. In `verify --json` start at `claims`.

| `execution.status` on the violated claim | What happened |
| --- | --- |
| `replayed` | SQLite reached a violation along the projected steps of the model example. |
| `other-execution` | SQLite reached a violation through a separate search. The displayed model path remains unconfirmed. |
| `unreplayed` | The bounded search found no committed violation. |
| `unsupported` or `unavailable` | This check could not run or attest the result. |

Compare this with `sourceCheck.status` on the same claim. [Source induction](../../compiler/src/verify/witness_source.rs) enumerates every state and named terminal result where the invariant might be false, including multiple ways to give the same public answer. It leaves history, unknown data and counts unconstrained. The proof concerns successful steps from fresh starts.

| `sourceCheck.status` | What is ruled out? |
| --- | --- |
| `all-excluded` | Every possible violating state or named result. TLC still failed. Inspect the abstraction. |
| `endpoint-excluded` | The final state or result on TLC's path. A different ending could fail the same check. |
| `path-excluded` | An intermediate step. A different path can still reach this ending. |
| `not-excluded` or `unavailable` | No such conclusion. A solver miss and a replay miss together still leave the issue open. |

A [contradiction](../../compiler/bin/model/invariant-replay.mjs) between a committed example and an exclusion or a mismatched build adds `E0829`. Run with `--out` to keep the proof table in `witness-states.json` and its solver query. Inspect `traceExclusions` and `candidateResults` beside the actual states and results.

Read `execution.inputs`, `observed.trace`, `rows` and `proof` together. A replay checks step order, state and available model projections. The clock and external replies are simulated. The model may leave data unspecified. A fresh search can miss a real counterexample. A finite run never certifies a liveness violation.

```sh
node --test 04-bench/automatic/invariant-replay.test.mjs 04-bench/automatic/witness-results.test.mjs
```

In the [controls](invariant-replay.test.mjs), an abstract branch takes `x < 5 && x > 7`. No number satisfies it. A different transition reaches the same public answer. The [truth table](witness-results.test.mjs) excludes both unreachable results from a failing assertion. Moving one clause to a reachable result yields a committed violation. Another case reopens a worker with a dispatched payment and finds a new payment pending. Changing both appearances of a [repeated string](witness-replay/README.md#one-input-used-more-than-once) supplies a real input after a single-copy change missed it.

### Which model witnesses have a real execution?

[Replay through SQLite](witness-replay/README.md) uses a witness already in the program or policy. Run `node --test 04-bench/automatic/witness-replay/probe.test.mjs` and `node 04-bench/automatic/witness-replay/corpus.mjs "$scratch/witnesses"` after `scratch=$(mktemp -d)`, with Node 24, Java, TLC, Z3 and the built compiler.

On 13 applications, all 35 witnesses have a committed example. Four examples reopen a database. Two require losing a read and trying it again while its sibling is still live. Seven run a local task and Writer using two real callers. The proof of a property over every modeled path, an execution satisfying a particular question and the host’s behavior outside Gamma remain different claims. Where search finds no example, the ordinary model result stands unless the source excludes all matching results.

## Can the model follow the real program?

Run `node --test 04-bench/automatic/crosscheck.test.mjs` from the root. The [execution check](../../compiler/bin/model/crosscheck.mjs) reads the labelled TLC graph and the generated TLA+ actions, compiles the source, generates type-checked inputs and compares actual decisions with every remaining possible path. It checks order, state tags, newly queued operations, pending routes and the deferred FIFO. Clock advancement between decisions is allowed. Resetting to any vertex with the right state name would hide errors. A mismatch has to replay on a fresh build without the value probe.

The [request checks](../../compiler/bin/model/sample-facts.mjs) evaluate stable field expressions independently, look for matching earlier inputs and compare actual requests against the per-operation and distinct body limits along these histories. An input match only shows that such a value occurred. It cannot identify which occurrence supplied it. Both sides omit owner guards so a trace may be blocked with enforcement enabled. Arithmetic or validation failure during a generated decision is recorded separately.

On the `5a59ac6` sources the [corpus job](bounds/README.md) tried 85,128 inputs and ran 89,093 decisions including immediate replay. It compared 45,213 queued commands, 103,422 stable field values and 81,884 input origins. None disagreed. These are overlapping samples. Fourteen programs reached the 6,000-input cap. No observation here establishes completeness. The path search prioritizes a new set of possible vertices, stops at 32 further inputs and samples values and clocks. It does not test a real provider, deployed queue or every timer ordering.

The report separates terminal tags reached in generated executions from those seen only in the finite model. After the ordinary search, [caller combinations](../../compiler/bin/model/caller-values.mjs) use any remaining allowance. On the [conference program](../auto-holdout/fresh/conference/app.gamma), 258 ordinary inputs and 1,826 further tries together reached all four endings. Raising the oral cutoff to 999 left `Oral` in the model, with no matching execution sample. Conversely, adding an unmodeled outcome for a high score gives a replayable disagreement. The [test](crosscheck.test.mjs) checks it against the SQLite store as well.

A timer firing can occupy the same FIFO as a caller. Run `node --test 04-bench/automatic/deferred-review.test.mjs`. The [reader](../../compiler/bin/model/control-archive.mjs) requires two timer places and two caller places only for the matching configuration. It checks the capacity invariant, timer declarations and stored snapshots. It rejects changed bounds and a missing invariant. A third possible queued firing still blocks verification.

An earlier [incorrect two-state graph](../../journal/2026-12-16-one-none-too-many.md) had a valid zero-send certificate. Input seven refuted that translation. The repaired graph admits all 24 samples including both a write and a no-write path. The [controls](crosscheck.test.mjs) also change the payment recipient while keeping state names fixed, report a wrong reply origin, lower two bounds and break arithmetic.

### Was the timeout possible at startup?

The scheduler can finish in `TimedOut` before starting any child. It can also time out later while waiting. A graph that predicts the wrong initial result can still show the right list of final states.

```sh
compiler/bin/gamma review 04-bench/exp1-scheduler/scheduler.gamma
node --test 04-bench/automatic/start-paths.test.mjs
node 04-bench/automatic/start-paths-audit.mjs $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

[The graph check](../../compiler/bin/model/event-paths.mjs) reruns up to eight [committed startup examples](#can-the-recording-open) after the ordinary, reply and caller searches. The generated decision has to match the initial graph and the SQLite result, including the order of pending requests. A new initial vertex need not add a new state name. Look for `possibleInitialVertices` and `startPaths` under `evidence.currentExecutions.explored`. The graph still abstracts data and omits executable guards. A starting match stops at creation.

The [audit](start-paths-audit.mjs) matched all eight examples in four branching programs out of 48. The scheduler added one initial vertex and label. Global counts of vertices, edges, views and endings stayed the same. [Changing one startup destination](start-paths.test.mjs) to `Cancelled` kept every ending reachable. Only the new replay exposed the mismatch at creation. Two separate SQLite creates confirm the different outcomes.

### Can the graph follow a stock report with no paper?

The [print desk](../auto-holdout/measure/app.gamma) can finish in `Short` when it needs one sheet and has none. Ordinary execution samples originally reached `Ready` and `Expired`. A [separate event check](#what-exactly-triggers-the-camera) had already reached `Short` on SQLite.

```sh
compiler/bin/gamma review 04-bench/auto-holdout/measure/app.gamma
node --test 04-bench/automatic/event-paths.test.mjs 04-bench/automatic/event-fifo-paths.test.mjs
node 04-bench/automatic/event-paths-audit.mjs $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

[The graph check](../../compiler/bin/model/event-paths.mjs) now takes the inputs from the committed examples and runs them again from startup. Each generated decision has to fit the same continuing path in the TLC graph. [A control](event-paths.test.mjs) exports a second program with `Expired` in place of `Short`. The original sampler alone accepts that model. Replaying the actual inputs shows the error and reproduces it on a fresh build.

Look for `explored.eventPaths` under `evidence.currentExecutions`. A second decision from [the same inbox](event-fifo-paths.test.mjs) is part of the same dispatch. Public reads wait until commit. Expiry after the timer transaction is another dispatch even in the same worker pass. Each active alarm must match its stored number, name and due time before the runner can use its active position. This search has 216 additional inputs and retains the depth, clock and inbox limits.

The [audit](event-paths-audit.mjs) compares the same graph and reply inputs with and without the event examples. Across 48 programs, 15 had branching caller or timer handlers. The 70 histories replayed 201 inputs and 207 decisions. They added ten possible edges, three vertices, one projected answer and the missing `Short` ending. Counts can overlap. These paths give no proof about unexplored inputs. The graph still omits executable guards, exact time and emitted values.

### Is Returned a public result?

A machine keeps a note, either `"blue"` or `"red"`, in a terminal
state called `Returned`. Its only view says `"done"`. The [controls](public-result.test.mjs)
read the actual note in SQLite. They also compare the public answers
of two releases. Changing the note alone gives no difference on that
surface. Let the view display it, remove the view, or make the program
a task returning the note. Each of those three comparisons finds the
changed value.

Run `node --test 04-bench/automatic/public-result.test.mjs`. A compiled
task declares its role in `machine.source.task`. State names alone never
give a machine a separate return channel. The [display proof](view-split/README.md#what-if-the-view-hides-a-terminal-note)
can establish that the two views always agree for a fresh instance even
when the stronger decision comparison stays unverified. Lower-level access
to [raw worker state](view-split/README.md) can reveal differences.

### What will the caller actually see?

Both a successful Git publication and a conflict end in `Returned`. The same `Catalog.publish::Decided` answer cannot justify either result at will. [The comparison](../../compiler/bin/model/public-answers.mjs) now keeps the deciding Boolean, result constructor and **all** visible fields on one shared set of matching TLC vertices. Only the final state after deferred replay is public. A computed or missing mapping remains open at the affected state. A business requirement written against a public field still needs a complete supported projection.

With the [bounds prerequisites](bounds/README.md) available, run from the root.

```sh
out=$(mktemp -d)
node --test 04-bench/automatic/public-answers.test.mjs
node 04-bench/automatic/bounds/corpus.mjs "$out/programs"
node 04-bench/automatic/public-audit.mjs "$out/programs"
```

In payments a ticket can still say `Paid` with no receipt. The automatic graph tracks `v1.receipt.tag` separately, so `None` disagrees with `Some` even when `v1.receipt` is an open value. For a view returning an option directly this is `v1.tag`. A record field called `tag` has its own path, such as `v2.tag.tag`.

Across 12 programs with public answers the check compared 99,648 values on 40,940 snapshots. Of 36 public paths there were 106 mapped state and path combinations and 56 left open. [Changing each reachable answer](public-audit.mjs), including individual cases of one returned result, produced 132 disagreements in 132 attempts. Four publisher edits also failed against the unchanged model, including swapping a conflict for a success. Regenerating both sides from the same wrong rule can still make them agree.

The same sample now checks [direct literals](../../compiler/bin/model/public-copies.mjs) independently of the graph. For example, a view can put the integer 73 in a nested record field even when TLC keeps no value for that field. Across the same 12 programs all 68 literal rows were read, with 45,287 comparisons. Changing each expected literal separately produced 68 replayed disagreements. A selected literal inside a helper or conditional is outside this check. See `projection.viewConstants` and `explored.viewConstants.byRow`.

When a view copies a saved value, the compiler also [records the two paths](../../compiler/src/verify/projection/view_copies.rs). The [runner](../../compiler/bin/model/public-copies.mjs) reads both ends after deferred events have drained. In a payment it can check `Some(r.posting)` all the way to the identifier. The identifier itself stays outside TLC. Replacing the posting with the entry can pass a constructor check and fail this check.

Across the same programs, 11 had at least one direct copy. We exercised all 31 copy rules in 40,324 comparisons. Substituting a different saved field on the same branch gave eight replayed disagreements out of eight. Calculated labels remain outside this check. The source and the executable can still both copy the wrong field.

### Do both clients get the same receipt?

[This comparison](../../compiler/bin/model/ticket-answers.mjs) checks shared top-level fields of record views on **one completed instance**. It compares adjacent versions declaring the field. A difference is a question because two versions can intentionally use different meanings. Intermediate states are excluded. A payment in progress can legitimately say `Posted` to one client and `Pending` to another.

Run `node --test 04-bench/automatic/ticket-answers.test.mjs` with the prerequisites above. Regenerating from a source edit to `v1.receipt` made 127 of 133 terminal SQLite outcomes say `Paid`. Every paid outcome gave the older client a different identifier. Replacing both versions together removed the question. Comparing against the previous source still reproduced the change. The simulations use invented external replies. They cannot establish which number the bank assigned.

### Do the counters actually match?

In the payout example, replacing `attempts + 1` with `attempts + 2` can leave the same state, request and public result on the first retry. The [counter comparison](../../compiler/bin/model/saved-counters.mjs) checks the saved value on each decision, including replay within one transaction. On the first `RetryNow` it now sees three attempts where the graph expects two.

The [tests](saved-counters.test.mjs) exercise exact counts, upper buckets and unknown values. A top bucket of five admits all counts from five upwards. An unknown count cannot rule out a path, and the review counts such samples separately. All fields must agree on a common possible vertex. In the 22-program run only the parallel payout used this projection, with 220 exact comparisons among 8,544 decisions. Run `node --test 04-bench/automatic/saved-counters.test.mjs`.

### Is the same work still outstanding?

The payment model knows which check handles are still present. [Compare those tags](../../compiler/bin/model/saved-slots.mjs) after every decision, along with the target selected for a future cancellation reply. A shared field spelling only matters in the states that own that field. The model still lacks the identity inside a handle.

Run `node --test 04-bench/automatic/saved-slots.test.mjs`. Moving a job to the other field, changing `Retry` to `Stop` or changing the destination after a cancellation all fail against the original model. Replacing the job ID alone passes this particular check. The [controls](saved-slots.test.mjs) also distinguish an absent job from a present job whose own constructor is called `None`. The corpus run compared 14,396 presence indicators and 13,485 saved constructors across three programs.

### Does a saved enum stop a retry?

```sh
compiler/bin/gamma verify 04-bench/grain/main.gamma --automatic --out lab
node --test 04-bench/automatic/saved-slots.test.mjs
node 04-bench/automatic/enum-chains.mjs chain-models
```

In `Sampling(First)` the lab can time out and try once more. In `Sampling(Last)` a timeout ends the job. A model that forgets which value is saved invents an endless retry. For a state holding one enum whose constructors carry no data, the [compiler](../../compiler/src/codegen_tla/payloads.rs) keeps the constructor when it can affect a later branch. Copies can carry that information across states. Only one state is active at a time, so the model needs one extra column.

[Check the writes](../../compiler/bin/model/saved-slots.mjs) on the archived transitions as well as the saved values on actual runs. Unknown writes keep every possible branch open and give no credit to the concrete comparison. A constructor named `NONE` is a real value in an active state. The sentinel `.unknown` cannot be a constructor name.

[Seven chains and seven cycles](enum-chains.mjs) compare every timeout against the expected sequence and a SQLite run. The [grain measurements](../grain/README.md#saved-attempts) include a real cycle on a different service. This control model says nothing about the correctness of a booking amount.

### Does the saved answer still control a later decision?

Run `node --test 04-bench/automatic/booleans.test.mjs 04-bench/automatic/saved-replies.test.mjs`. In [the archive](saved-replies.test.mjs) a service returns two flags. The code saves one, then a caller asks to finish. The ordinary graph has the same six states, eight steps and one fairness group as the model with a policy observing this flag. The [selector](../../compiler/src/codegen_tla/reply_inputs.rs) follows a field through the saved value and later decision. It needs no contract to distinguish the two answers.

Invert the flag during execution. The graph still offers both destinations and the same number of requests. Following the selected answer exposes the mismatch. Another control overwrites the saved flag in SQLite. The store control uses the actual answer as its independent expectation. A separate test gives two concurrent reads all four pairs of answers, in both orders. A policy observing a different field still has to preserve the ordinary model.

### What does a refused reply return?

Remove the owner rules from the [publisher](../exp5-publish/publish.gamma) and reverse its last condition. A one-file review can report

```text
If Catalog.publish::Decided commits in Committing · accepted=false → Published, accepted=true → Conflict.
```

The [graph reader](../../compiler/bin/model/reply-decisions.mjs) groups incoming Boolean values by handler. All combinations must have a single immediate terminal state or result tag each. Then it checks each combination against every route for that handler in the compiler's scalar projection, leaving saved values and other inputs free. A possible input must exist in that projection. A different result must be impossible. A real service may never return that reply and a guard may refuse it. The public view can display other text.

Run `node --test 04-bench/automatic/direct-replies.test.mjs`. The controls swap the branch, erase a relevant second flag, supply a wrong table and stop short of completion. The brief report uses only complete one-flag tables. Inspect `currentExecutions.replyDecisions` in the evidence for larger tables. With `--out DIR` rerun `z3 DIR/current/reply-decisions.smt2`. For each proved row the two answers per combination are `sat` then `unsat`. Limits are four modeled flags per reply, 64 combinations across the report and 8 MiB of solver text.

### Can one answer disagree with itself?

Run `node --test 04-bench/automatic/direct-replies.test.mjs 04-bench/policy-preservation.test.mjs`. [A second read](../policy-preservation.test.mjs) of the same availability bit once yielded the opposite value. The ordinary model now selects that field even when the answer is used immediately. The seats model kept its 19 states and went from 55 to 46 edges. Both fairness groups survived comparison with the owner's policy. A reply can carry [up to four selected bits](#what-if-several-flags-come-from-one-answer). An observation that drops an available alternative still fails `E0826`.

[The door example](direct-replies.test.mjs) includes a reachable stop and an impossible one. The executable replay has to match the actual bit, including its wire spelling.

The signal example uses `Ready(Bool)`. Deliver `Finish` early and let the queue replay it, or deliver it after the answer. Both orders must use the received bit. Replacing the scalar with a record containing `value: Bool` keeps the same answers but changes the interface. The cross-check rejects the wrong shape even if the destination tags match. The `<payload>` marker only appears in generated evidence.

### What if several flags come from one answer?

A service returns `may_open` and `has_key`. The handler saves two fields.

```gamma
let allowed = r.may_open && r.has_key
enter Review { open: allowed, keyed: r.has_key }
```

Can the next handler find `open` true and `keyed` false? An earlier model allowed this and TLC found a deadlock. The [selector](../../compiler/src/codegen_tla/reply_inputs.rs) now retains both values on each occurrence. No such stop is possible in this example. Invert the last operand of the conjunction and the stop is real. The [tests](joint-replies.test.mjs) require an actual SQLite run to reproduce it.

Run `node --test 04-bench/automatic/joint-replies.test.mjs 04-bench/automatic/bound-replay.test.mjs`. For two through four fields we checked all 28 assignments against SQLite, including the saved values and final answers. A second check compares the generated action labels against independent truth tables. It covers 160 programs and 768 assignments for pairs of Boolean operators, then 64 programs and 512 assignments for `if` expressions. Each form runs inline and in a local helper. The hidden operand controls use a string computation outside the Boolean model. Keep both alternatives available exactly when the unknown operand can affect the answer. A [request count control](bound-replay.test.mjs) also needs the combination `allowed && !revoked` behind seven unrelated fields to reproduce a change from one request to two.

The model can select four direct fields per reply event, giving up to sixteen combinations. Moving the check to a [local Boolean helper](../../compiler/src/codegen_tla/helpers.rs) preserves the generated model in the examples. We check 16 combinations through nested calls, the same 16 through a conditional and four more after saving the entire reply for a later event. An unsupported computation or a fifth relevant field can leave a branch open. [Coverage](../../compiler/src/verify/coverage.rs) checks the combinations at every eligible state. Keeping both values of each field while removing one combination must fail. An external policy must preserve each ordinary choice, including its reply values. [History](../../compiler/README.md#checking-the-answer) can still record one selected field per reply across events.

## Do answers end the loop?

Run `node --test 04-bench/automatic/service.test.mjs` and `cargo test --manifest-path compiler/Cargo.toml automatic::service`. The [conditional search](../../compiler/src/verify/coverage/automatic/service.rs) keeps ordinary fairness and asks two additional questions once callers stop. What if recurring losses on a route imply recurring service answers there? What if continuously enabled local replies arrive?

| Extra assumptions | Programs with a possible endless active path out of 22 |
| --- | ---: |
| None | 13 |
| Only local replies | 13 |
| Only recurring remote answers | 7 |
| Both | 6 |

The scheduler needs just the remote assumption for `ChildRuntime.cancel_child`. Payout with parallel checks needs it on both cancellation routes. The publisher needs `Objects.inspect` and the local `Catalog.publish`. Ending active work includes waiting for another caller.

All six remaining loops can repeat **without further losses**. Both payment tasks can keep hearing `NotFound`. The Writer can keep receiving a mismatched confirmation. The indexer can keep seeing a moved reference. Files can receive `Unavailable`, and Print can receive `Empty`. Writer and indexer have abstract data choices. SQLite reproduced 100 absent lookups followed by a positive one, and 100 mismatched confirmations followed by a matching one. An earlier write may still be on its way. Ending a wait on the first negative answer would change the outcome.

An [independent walk enumeration](../../compiler/src/verify/coverage/automatic/service/tests.rs) checked 104,976 graphs. It tracks which losses, answers and fairness conditions a repeating walk actually visits. Five mutations lost enabledness, counted another route's answers, combined local checkpoints, omitted a required answer from a witness or removed a whole component prematurely. Each failed the enumeration.

### Can the handler keep running?

`RetryWait` in [payout](../exp2-payout/payout.gamma) needn't assume the bank will ever answer successfully. Each trip through this retry path increases `attempts`. Before the increment it's at most four. No path that can keep returning to this loop can keep reducing it. Resetting the count instead loses this proof and introduces a dependency on bank answers. A separate cancellation loop already depended on answers.

Run from the repository root with the compiler built and Z3 on PATH.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out "$out/payment"
z3 "$out/payment/current/induction.smt2"
z3 "$out/payment/current/ranking.smt2"
node --test 04-bench/automatic/ranking.test.mjs
node 04-bench/automatic/ranking-matrix.mjs
```

Expect `sat` then `unsat` for induction and `unsat` for the recurrence check. The second proof uses the first. The [analysis](../../compiler/bin/model/ranking.mjs) takes every nonterminal path through each source handler, including stays and replay. In any infinite sequence, some paths must recur forever. Once the last transient step is gone, these paths must [connect back to one another](../../compiler/bin/model/ranking-graph.mjs). A bounded strict increase on a recurring path needs some recurring path to undo it. A path also needs [a predecessor with compatible saved values](../../compiler/bin/model/ranking-links.mjs). When splitting a range the proof must still cover the values outside the selected constants.

Across the 22 stripped programs, the earliest sufficient conditions were as follows. Each row below adds to the ones above. Count a reply only when its handler actually runs.

| Additional condition | Programs first resolved | Nonterminal paths first resolved |
| --- | ---: | ---: |
| Control flow and induction alone | 6 | 61 |
| Changes in saved integers, flags and Option or Result tags | 0 | 15 |
| Compatible consecutive paths | 0 | 0 |
| Each reply or alarm consumes a separate request or arming | 1 | 9 |
| Only finitely many handled inputs of the listed caller kinds | 2 | 16 |
| Recurring losses on listed routes imply recurring handled answers | 7 | 22 |
| Still open | 6 | 24 |

The [execution audit](../../compiler/bin/model/ranking-audit.mjs) matched 49,503 nonterminal observations, 551 with more than one possible source path. It checked 20,316 comparisons of saved values, including 1,904 required strict changes, and 6,481 consumptions of requests or alarms. All 181 tested consecutive path pairs remained possible. In the [small timer exercise](ranking-matrix.mjs), each of three values can move to any of the three or finish. Two encodings of all 64 tables gave the same results. Each had 16 finite by control, seven more by counting and three more by excluding impossible sequences. SQLite repeated a value in the other 38. None of those 38 received a finiteness proof.

`proved` or `conditional` means only finitely many successful handlers can commit, under the listed assumptions. A job can stop processing because it needs a caller, rejects a reply, or waits forever. `open` leaves an infinite sequence possible in the abstraction. No claim here bounds elapsed time or guarantees a successful result.

### What must go missing for handlers to run forever?

[Writer](../exp4-payments/writer.gamma) can keep handling `Confirmed` replies forever in the source model. **At most two can match both the operation and posting of the current item.** With a second item the first match spends the saved `Some`. No branch replenishes it. With `None` a match finishes the batch. This bound holds on finite runs too.

In a [two-caller SQLite test](absence.test.mjs) both matching confirmations counted. Add one extra condition on `receipt.entry` and six confirmations match the original two fields before the same callers finish. The proof disappears. The executable audit also catches dropping either field from the proof.

The [analysis](../../compiler/bin/model/ranking-absence.mjs) asks what happens if every recurring operation in a particular state also keeps handling certain answers there. If the conjunction contradicts the source graph, at least one such group of answers must eventually disappear while the operation keeps recurring. The search tries ordinary tags and small equalities suggested by other decisions. It checks each proposed equality against all branches for that reply. No provider promise is assumed.

For [Files](../exp6-first-use/files/main.gamma), an endless sequence needs at least one of two patterns. Either `Checking` keeps handling inspections and eventually sees neither `Vacant` nor `Occupied`, or `Reconciling` keeps handling lookups and eventually sees neither `Found` nor `Different`. The state matters. In [Print](../exp6-first-use/print/main.gamma), `Empty` leaves `Checking` and repeats `Reconciling`.

Across 22 stripped programs the search produced such a conclusion for all seven needing the service assumption and all six still open. For 22 of the 24 alternatives it also bounded the number of matching answers on **every successful prefix**. Eighteen bounds are one. Writer and Indexer each get two. The two remaining bounds of one in parallel payout require a separate queued request per handled reply. The proof checks the remaining count at initialization and on every transition, including terminal entries. The executable audit checked 139,930 of these inequalities.

```sh
node --test 04-bench/automatic/absence.test.mjs
node 04-bench/automatic/absence-matrix.mjs
out=$(mktemp -d)
node 04-bench/automatic/bounds/corpus.mjs "$out/programs"
node 04-bench/automatic/absence-corpus.mjs "$out/programs"
```

The [independent walk test](absence-matrix.mjs) covered all 81 two-state, two-answer tables with timeout retries. It found 646 recurring sets of responses. All 58 tables requiring a missing answer got a proof. The other 23 each have a loop handling every ordinary answer in every recurring state. The [corpus check](absence-corpus.mjs) rebuilds the conclusions from reported routes. Removing any one of the 24 alternatives lets a counterexample through in the abstraction. These checks say nothing about whether a provider sends a response, an instance keeps committing, or a waiting job eventually finishes.

### Can two replies leave an empty queue?

Checklist starts two requests with the same operation name. Either can
answer first. After either first answer the other is still outstanding.
If the last one answers, can the machine stay unfinished with nothing
left to do?

The [batch check](../../compiler/bin/model/work-batches.mjs) numbers the
requests separately and tries every order of their legal answers. The decision graph supplies the entry and each stay. The inventory selects this question before certification when several slots can coexist and only replies can retire them. The same checker verifies the nonempty launch and every exclusion. For
each order it asks Z3 if a path through the handlers can stay in the
state even after the last answer. Entering a state starts a new check.
This argument covers up to four unconditional requests per entry,
without caller events, alarms, deferred inputs, explicit cancellation or
new requests on stays. Dropping a request on a stay breaks the argument.

On 53 runnable sources the original check found 30 that always had work
while unfinished, 21 that could need a caller and two unresolved.
The batch proof closes both remaining cases, Checklist and the timing
example. The [audit](work-audit.mjs) rechecks all 55 solver files.
A supplementary proof appears as `evidence.workExclusion`. The earlier
result stays in `currentExecutions.liveWork` when available.

These claims start at a fresh launch, stay on one version and assume the
store keeps its records intact. They apply after successful commits.
An outstanding request has handlers for all its legal replies. It could
still go unanswered. A caller handler could reject every input.

```sh
node --test 04-bench/automatic/work-exclusion.test.mjs
node 04-bench/automatic/work-audit.mjs
compiler/bin/gamma review 04-bench/auto-holdout/checklist.gamma --out .gamma/checklist
```

### If handlers stop, where can the instance be?

In the [parallel driver](../exp7-pi/driver/parallel.gamma), `stay Waiting` after the slow answer preserves the fast request. Change it to `enter Waiting`. The same tag appears in SQLite but the other request is cancelled. Both versions have finitely many successful handlers under the request-count condition. Only the first keeps work available after every nonterminal step.

The [source check](../../compiler/bin/model/live-work.mjs) tracks a lower bound on live requests, local calls and timers. It counts a request only where **every legal answer has a handler**. A stay can preserve other requests. Re-entry drops them. The solver checks that every successful start and handler preserves at least one of the proposed descriptions of live work, splitting on saved constructor tags when needed. `gamma review` records the proof in `report.json` under `evidence.currentExecutions.liveWork`.

Choose a set of routes that covers every possible final state outside the named waits. For each selected route, an active timer must eventually fire or a live request must receive a valid reply, and the handler must commit, unless a later handled step retires it first. In the parallel driver this suffices on `Api.fast` and `Api.next` alone. In the [deadline driver](../exp7-pi/driver/deadline.gamma) either the alarm or the request suffices.

| Conditional conclusion after successful initialization | Stripped programs |
| --- | ---: |
| Eventually enters a terminal tag under the handler-count and delivery conditions | 10 |
| Reaches a terminal tag or stops in a listed state with a caller handler | 6 |
| Reaches a terminal tag or keeps handling events under the missing-answer restriction | 6 |

The delivery condition is substantial. In the [SQLite controls](live-work.test.mjs), a valid answer can fail arithmetic and roll back. Ignoring one legal reply leaves a real wait. A named caller can remain absent indefinitely. Terminal tags include failures.

Run `node --test 04-bench/automatic/live-work.test.mjs` and `node 04-bench/automatic/live-work-corpus.mjs "$out/programs"` after the bounds run above. The [corpus check](live-work-corpus.mjs) rechecked 76 descriptions of live work and enumerated all 687 candidate delivery sets across the programs. The executable audit compared 49,956 nonterminal snapshots. Minimality is relative to these conservative descriptions.

### If I leave now, what happens next?

In the [warehouse](../auto-holdout/fresh/warehouse/app.gamma), a `Count` can leave the order in `Open`. If it enters `Matching` and nobody intervenes, what happens when the five minutes are up?

[Review](../../compiler/bin/model/timer-exits.mjs) follows the successful exit from a real idle instance. Here the only wake is `Elapsed`, and every route of that handler enters `Review`. The report distinguishes that fact from the SQLite example where the timer fires exactly at five minutes. The stored deadline and next wake have to agree with the source. When the caller has other routes, the report only says which one the replay took.

Look for `completion` on `evidence.currentExecutions.liveWork.callerExits.rows[].exit`. From one observed entry, review can follow up to eight consecutive timers. Each handler must enter a single next state on all its routes, issue no requests and ultimately reach a terminal state. The claim assumes successful commits in order with no other inputs or upgrades. Clock delays and the contents of the final public answer are separate questions.

Run `node --test 04-bench/automatic/timer-exits.test.mjs`. Delaying the pump moves the second deadline in the locker example. Adding a second possible destination or a loop removes the conclusion. Moving only the host's next wake by a millisecond causes a disagreement.

### Which call would actually work?

[Review Payout](../exp2-payout/intro/review.gamma) can stop with no alarm and no request in `NeedsReview`. Does a caller have any way to move it? Gamma can now give a concrete answer.

```sh
compiler/bin/gamma review 04-bench/exp2-payout/intro/review.gamma
compiler/bin/gamma review 04-bench/exp6-first-use/library/main.gamma
compiler/bin/gamma review 04-bench/depot/packet/baseline.gamma
node --test 04-bench/automatic/caller-strategy*.test.mjs
node 04-bench/automatic/caller-strategy-audit.mjs
```

```text
NeedsReview · Recheck → Checking, queue Bank.lookup.
Held · Issue(patron = saved.patron) → Issued.
```

The first line starts a lookup. The second changes the book's status. It may send the reader around a cycle. Other examples allow withdrawal, rejection or cancellation. These are possible actions. The owner decides which ones make sense.

The [proof](../../compiler/bin/model/caller-strategy-proof.mjs) tries constants and fields already present in the program. It checks every possible unfinished idle state against the work inventory. Idle means no live request, timer or deferred input. For each proposed call, Z3 looks for any valid data at an allowed time that could cause a failed check, calculation error or different outcome. Each rule also needs a [fresh SQLite example](../../compiler/bin/model/caller-strategy-run.mjs). See `evidence.callerStrategies`. Where several calls are needed they can use one allowed instant. Copies use the current values at each step.

A caller must know those values. The proof assumes no intervening decisions, enough clock range and storage, an intact fresh instance, no extra host checks and no event ID. It cannot promise delivery, a caller showing up or a successful outcome.

A caller can get out of a recount without choosing where it ends up.
In [the depot](../depot/packet/baseline.gamma), the checker finds a
synthetic badge distinct from the stored badges. It repeats the first
count with that badge and the current revision. If the first count and
the expected amount differ by more than three, that input leads to
`Manual`. Otherwise it queues `Register.file`. Both alternatives have
a fresh committed example. This checks the protocol. It gives no basis
to submit an invented tally or claim a second person actually counted.

A [separate check](../../compiler/bin/model/caller-strategy-inventory.mjs)
shows that no series of caller actions on a book can take it out of
`Available`, `Held` and `Issued` or start work. It also separates a
limited class of unguarded post-commit notifications from the caller
transaction. A museum reminder callback can still fail after commit.

At `1d52dac` plus this change the [audit](caller-strategy-audit.mjs)
checked 54 programs. In 22 a caller may be needed. The checker found
a sufficient call in all 36 possible idle states of 21, with 37 SQLite
histories and 135 solver answers. The [recall machine](../exp9-field-recalls/README.md)
defers inputs and remained open in that run.

The search now budgets 128 groups of assignments across the idle tags.
One group tries the assignments for a particular clock and exit, or one
assignment against several exits. Each solver call keeps its own byte
and time limits. A slow first call used to eat into the five seconds
shared by the entire search. The [delay control](caller-strategy-cases.test.mjs)
simulates six seconds between clock reads. The updated audit covers 59
programs, with 22 strategies for the 24 that can need callers. It
rechecks 139 solver answers and 38 SQLite histories. The mix desk needs a
sequence of submissions and remains open alongside the recall machine.

### Can the caller get out of this wait?

A payout times out and a lookup reports `Missing`. In a [variant of payout](caller-exits.test.mjs), `NeedsReview` accepts `Recheck` only when the two halves of a payment in whole cents agree. At two cents `Recheck(1)` queues a lookup. At one cent **no sequence of calls** can leave `NeedsReview`, queue a request or set a timer. Both runs use the same external replies and the same last caller input. The difference is the starting amount.

A graph can contain a route out while some real inputs make that route impossible. [Replay the waiting instance](../../compiler/bin/model/caller-exits.mjs) with executable guards. Confirm the idle wake decision in SQLite and the absence of live claims, requests, timers and deferred inputs. Propose facts on the stored and starting values. Remove facts that a future caller can change. Check every caller route for an exit or a broken fact. A later call can help even when the first fails. The proof must survive all of them.

See `currentExecutions.liveWork.callerExits.rows[].closed`. A saved proof needs an assignment for each caller handler and an impossibility result for **any** exit or broken fact. Run `z3` on `current/caller-wait-0.smt2` using the actual filename in `closed.proof.file`. `exit` can hold a separate working example. No conclusion follows from finding neither. A closed wait may be intentional. Values, notifications and public answers can still change. This covers fresh single-machine instances, simulated replies, successful calls and rollback on failure. Local peers, caller deferral, upgrades and work at the remote service remain outside this check.

Run `node --test 04-bench/automatic/caller-exits.test.mjs` and `node 04-bench/automatic/caller-exits-matrix.mjs`. The [finite comparison](caller-exits-matrix.mjs) checks 81 retry programs with three starts each. Of 243 starts, 81 could finish immediately on a call, 72 required more calls, and 90 could never finish. In 36 of those 90 the stored number could still change. The [other controls](caller-exits.test.mjs) include 256 payment and retry combinations plus photo exports where a single earlier flag changes the outcome after a missing receipt. The search tries up to eight earlier flag changes when all the sampled callers behave the same way.

We also ran the 22 example programs with and without contracts. Each pass reached 11 candidate waits in six programs. Every wait had an example of a working exit and none had a confirmed closed example. An exit on one input says nothing about another saved value.

### What happens after the largest notice?

```sh
compiler/bin/gamma review 04-bench/exp9-field-recalls/main.gamma --brief
node --test 04-bench/automatic/caller-boundaries.test.mjs
```

After a successful dispatch with notice `9007199254740991`, `Ready`
can change yards. No legal number is larger, so no sequence of moves
and notices can lead to another dispatch. A caller that normally
counts up one at a time may never hit this in practice. A single
input is enough to get there.

The [extra search](../../compiler/bin/model/caller-boundaries.mjs)
looks at numeric fields used to decide whether to leave a wait.
It tries integer limits and values near constants from the program.
A proposed wait needs a path from startup, a new committed SQLite
history and a separate [closure proof](../../compiler/bin/model/caller-exits.mjs)
against every caller. The search takes the remaining caller budget,
with at most four fields, eight targets, 24 paths and 12 assignments
per candidate state. No result from it means the question stays open.

Of the 23 recall versions, 19 give the result at the highest notice.
The single-order edit `7f9c` closes at **every positive** recorded
notice. Three others dispatch again. They accept an equal number,
accept a different number even when smaller, or reset the saved
number to zero. The tests supply a real second order in each case.
None of these observations says whether reuse is allowed.

### What works below the limit?

In an idle `Ready` with `saved.latest < 9007199254740991`, one
`Notice(number = saved.latest + 1)` queues a dispatch. That holds
after deferred replay too, provided no request, timer or buffered
input remains. Twenty of 23 related programs have both sides
checked. In 19 the next number works. In `7f9c` a notice of one
works only while the saved number is zero.

```sh
node --test 04-bench/automatic/caller-complement.test.mjs
```

The [positive proof](../../compiler/bin/model/caller-complement.mjs)
uses the region outside one proved numeric wait. It needs one
specific allowed input and effect for that entire region. For a
neighboring number it checks overflow **before** assuming the input
passed validation. Otherwise the validator itself could hide a
counterexample. A separate SQLite history must demonstrate the call.

This covers a single untimed call with sufficient storage, available
IDs and no intervening action. It can also choose a constant such
as the minimum allowed temperature. The environment can always
decline to make the call. Nothing requires the crew to arrive.

### Which other orders are stuck for the same reason?

In the two-way split, **every odd amount** has the same problem once idle in `NeedsReview`. The [second proof](../../compiler/bin/model/caller-classes.mjs) can replace an observation about one amount with a condition on one field. It tries exclusions, cutoffs and divisibility. It must include the original case and at least one additional value accepted by the generated validators. Each handler needs a possible assignment both inside and outside the original example. Every step from the wider class must keep it closed, even after updates.

Inspect `closed.wider.condition` and run Z3 on `closed.wider.proof.file`. The original proof and the actual SQLite sample remain separate. The new result is conditional on reaching this state without pending work. For example a format field can admit an empty string in its schema even when the current program produces only PNG or JPEG. The wider proof need not show that this third value ever occurs.

Run `node --test 04-bench/automatic/caller-classes.test.mjs` and `node 04-bench/automatic/caller-classes-matrix.mjs`. The [comparison](caller-classes-matrix.mjs) covers 11 divisions of a payment and 125 different retry tables. The wider check succeeded on 64 tables. The other 61 retained their original proof alone. Among 1,125 retry starts, 111 took more than one call to escape. The longest needed four. Across both groups 211 solver certificates gave 825 matching answers.

### What if the amounts keep moving?

A checkout needs two cents. It has one cent in cash and none in credit. The customer can move the cent between accounts forever. **No sequence of transfers lets this order pay.** The [verifier](../../compiler/bin/model/caller-relations.mjs) finds `saved.cash + saved.credit < start.due` from a real idle move. Z3 checks that every supported caller preserves it, with no way out of this state and no new request or timer. Another order can still leave the state.

The [payout control](caller-relations.test.mjs) reaches a similar situation after a timeout and a missing receipt. Editing tax shifts the original total between goods and tax. It can never reconcile the total with the order. Calculating goods from the order instead lets the next call request a lookup.

The search proposes comparisons of two scalar fields and sums of two numbers against a third. It tries up to 96 conditions on 12 fields per move within the caller check budget. Each included field must matter. Leaving that field free with the others at their observed values must allow an exit in the model. Inspect `closed.relation` and run `z3` on `closed.proof.file`. A proof applies to any such **idle** checkpoint. Other states and callers in other versions have separate obligations.

Run `node --test 04-bench/automatic/caller-relations.test.mjs` and `node 04-bench/automatic/caller-relations-matrix.mjs`. The [independent graph](caller-relations-matrix.mjs) used 16,464 SQLite transitions from 4,116 typed states. Six proofs covered 336 stuck starts. All six one-line edits defeated the proof, with escapes from the chosen starts taking seven to nine calls. The edited programs still had 100 other stuck starts. The search saw one move in each program. Silence gives no guarantee of progress.

### Can several waits form a trap?

A customer brings a bike in for repair. Anyone can get another estimate. Approval and refusal both check `by == customer && by == opened_by`. When a different person logged the repair, **nobody can decide**. Both terminal states are reachable for other customers. Each state has a working exit. The problem only shows up when we ask how the same job can finish.

`gamma review` can show `Open → AwaitingApproval → Open` with `start.customer ≠ start.opened_by`. A [second SQLite trace](caller-cycles.test.mjs) shows a decision that works when the two people coincide. For the first group, [Z3 checks](../../compiler/bin/model/caller-cycles.mjs) every caller handler over arbitrary saved values. Once idle inside the group, no series of calls can leave it, queue a request or set a timer. Fields and notifications can still change.

The search needs a real round trip through two to four idle states, a declared terminal, an actual exit under different starting data and one distinguishing flag or comparison of start fields. It skips timed groups. It cannot tell you who should be allowed to approve. Run `node --test 04-bench/automatic/caller-cycles.test.mjs` to replay the proof and the controls.

### Which loops actually repeated?

Run the [finite replay](recurrence.test.mjs) and [full check](recurrence-corpus.mjs) with Node 24, the built compiler, Z3 and TLC.

```sh
out=$(mktemp -d)
node --test 04-bench/automatic/recurrence.test.mjs 04-bench/automatic/iteration.test.mjs
node 04-bench/automatic/recurrence-corpus.mjs "$out/programs"
compiler/bin/gamma review 04-bench/exp4-payments/payout-v2.gamma
```

Of 22 programs, the graph suggested six loops even with callers quiet and services answering. All six ran twice in succession in SQLite, first in a stripped build and independently with their original rules. [The runner](../../compiler/bin/model/recurrence-store.mjs) compared live rows at every turn, including hidden fields, the pending request body and settings, timers with generations, deferred events and the peer's queue. The envelope revision and attempt counters advanced. Each step added one settled request to the untouched history.

| Program | Replies that kept it busy |
| --- | --- |
| Payments v1 and v2 | After a post timeout, the bank kept reporting `NotFound`. |
| Payment Writer | Storage confirmed a different operation or posting. The assigned payment was still waiting. |
| Git Indexer | The repository returned a head and then reported that it had moved again. |
| Files | The vault kept reporting `Unavailable`. |
| Print | The spool kept reporting `Empty`. |

Each repetition uses one outstanding call, a fixed simulated clock, no caller or process failure, and adapter answers we supply. A provider can forbid those answers. One control repeats with fresh attempt IDs 1, 3 and 5, then makes a different decision on attempt 6. Neither three equal live images nor a failed search settles whether the loop lasts forever.

### Can it repeat again?

All six examples also have a conditional [proof of repetition](../../compiler/bin/model/iteration.mjs), with and without their original rules. Inspect `evidence.recurrence.iteration`. The SQLite prefix supplies a real starting point. Then check one full cycle of **ordinary answers** against the exact saved data, context, assigned work and pending request. Every step must consume that request, create just one replacement and leave no timer, cutoff, cancellation, deferred work, local answer or other effect. The last step restores the first live configuration.

An [independent compiler pass](../../compiler/src/refine/scalar/induction/ambient.rs) visits the entire handler including unchosen branches. A clock read, attempt binding, cancellation or keyed receipt can prevent dropping a changing input. Delivery IDs alone are abstracted. A data field called `id` still has to agree. With fresh IDs and those exact answers, these decisions can therefore be composed any finite number of times. The proof trusts the compiler traversal, the generated deterministic expressions, the checked rules and the supplied answers. Storage, real scheduling and the provider may stop a repetition.

[Independent tests](iteration.test.mjs) enumerate 64 transition tables with three live values and one exit. With the exact starting point and period as hints, all 38 cycles closed and all 26 finite programs stopped. The driver also checked each decision across 760 actual dispatches while advancing the clock. A control stops at attempt six and gets no proof even though it repeats twice on SQLite.

### What if each answer schedules a timer?

Run `compiler/bin/gamma review 04-bench/auto-holdout/supply/app.gamma --brief` and `node --test 04-bench/automatic/recurrence-timed.test.mjs`. In the [depot](../auto-holdout/supply/app.gamma), receipt lookups can keep returning Pending. Even a service that answers every call can leave the transfer waiting. At 10, 40 and 70 seconds, SQLite has the same live work with a fresh attempt. Two different alarms fired. The original expiry timer had been cancelled.

A [search](../../compiler/bin/model/recurrence-timed.mjs) tries up to 16 paths, 512 decisions and 30 simulated days. It accepts up to nine labels through the first turn. One machine, one outstanding request or timer per phase. A prefix can include a caller and full timeout. Each turn needs identical data, immediate ordinary answers, alarms fired when due, no other caller and the same work, including due times relative to now. [SQLite checks](../../compiler/bin/model/recurrence-timed-store.mjs) cover the handoff and settlement, fresh timer and attempt numbers and inactive history.

[The additional decision check](../../compiler/bin/model/recurrence-timed-law.mjs) rules out dependencies on IDs, clock reads, cutoffs, cancellation and keyed replies during a turn. It checks the cycle again against a fresh build. On success, any finite number of turns fits the argument provided the clock and counters have room. Three controls repeat twice then diverge on time, a new ID or expiry. A client intervening or the service changing its answer can still end the wait.

### What if every call takes the full timeout?

Run from the root after `npm ci` and `npm run build:compiler`, with Node 24 and Z3 available. The review also needs the [model checker](../../scripts/README.md#tools).

```sh
compiler/bin/gamma review 04-bench/exp1-scheduler/scheduler.gamma
node --test 04-bench/automatic/timeout-loops.test.mjs
node 04-bench/automatic/timeout-loop-matrix.mjs
```

The [scheduler](../exp1-scheduler/scheduler.gamma) can stay in Draining. At 0, 5,000 and 10,000 ms the same cancellation waits under attempt IDs 2, 3 and 4. The [search](../../compiler/bin/model/timeout-loops.mjs) requires one live remote request, a full positive timeout, unchanged state and context, the same command except for the ID, and no active alarm, cutoff, deferred input or other wait. SQLite must record each transition and retire the old request. The [closure check](../../compiler/bin/model/iteration.mjs) rules out reading the clock or distinguishing IDs, and requires identical emissions. Under repeated timeouts that same decision can run again while IDs, clock and storage last, commits succeed, emissions return and no other input arrives. A service guarantee can rule out those replies.

A [badge printer](../auto-holdout/badge.gamma) can start printing as soon as the drying timer fires. In the retry edit, the worker hands off attempt 2 inside that same pump. Comparing a claimed command with a pending retry would give a false disagreement. Where this is possible, the checker first executes a complete cycle. It keeps that cycle in the trace. It then compares two further complete cycles, still requiring a pending command at every comparison. See `initialTimeoutSteps` and the checks at 11, 15 and 19 seconds in the [regression](timeout-loops.test.mjs).

In another [test](timeout-loops.test.mjs) we reopened the database across 32 timeouts, then returned `Drained`. The scheduler reached Cancelled. A managed runner also aborted four hanging requests and accepted a real answer on the next call.

The [matrix](timeout-loop-matrix.mjs) runs 64 transition tables with 760 SQLite deliveries. Of those, 26 return immediately to the same work. Another 12 return only after two or three timeouts. Each of the 38 cycles now has a proof. The 26 terminating tables received none. The search permits at most four timeouts per cycle. Every phase must agree, including its command, duration, clock advance and emissions. A fifth step can escape the search.

A shared Writer needs an [actual assignment](../../compiler/bin/model/recurrence-store.mjs). Reproduce the caller's wait and flush the queue. Each observed phase must preserve the exact waiting record. A new posting during the timeout invalidates the replay. In a separate run the caller stayed in Recording across 20 timeouts. With one assigned item, three more repeated waits qualified for proofs. Across 22 programs we now have 22 such proofs in 13 programs with the original contracts and the same findings after their removal. A local answer, simultaneous batches and changes to the queue remain outside this argument.

### What if the graph suggests the wrong period?

A two-step loop through the same tag can hide a rotation through three saved values. After a mismatch in live data, `review` tries up to four extra prefix steps and four repetitions of the shortest label pattern in a second search under the same limits. It reports an adjusted loop only after both SQLite replay and the decision proof succeed. See `evidence.recurrence.adjusted` for the original proposal and the new boundaries.

Run `GAMMA_ALL_LABELS=1 node --test --test-name-pattern="recovers different" 04-bench/automatic/iteration.test.mjs` to generate all 128 actual graphs. In both the inline and helper versions, the graph proposed two Busy answers from the initial state for every table. The exact proposal worked on 24 of 38 real cycles. The additional search found the other 14. In both versions all 26 terminating programs remained unconfirmed. The default CI test generates representative graphs and uses the shared labels for the rest.

### Does the repetition argument survive a separate proof?

The [Lean experiment](Iteration.lean.in) checks the extracted transition table independently of the loop search. With Lean 4.22.0 on PATH or `LEAN` set to its executable, the built compiler, Node 24, Z3 and TLC, run the following from the root.

```sh
out=$(mktemp -d)
file=04-bench/exp5-publish/indexer.gamma
compiler/bin/gamma review "$file" --out "$out/run"
node 04-bench/automatic/iteration-lean.mjs "$file" "$out/run/report.json" "$out/proof"
node --test 04-bench/automatic/iteration-lean.test.mjs
```

Inspect `tables.json`, `Iteration.lean`, `lean.log` and `report.json` under `"$out/proof"`. The [extractor](iteration-lean.mjs) reruns each recorded decision and interns all its live data before and after. The generated theorem quantifies over a natural starting ID, any number of repetitions and an arbitrary clock function. The live configuration comes back, the pending ID increases by repetitions times period and every recorded answer settles under the next consecutive ID. This is an abstract machine with natural numbers. The compiler, extraction and input independence analysis remain trusted. SQLite supplies separate evidence of reachability.

The [test](iteration-lean.test.mjs) checked twelve theorems with no reported axioms. It then bypassed the JavaScript checker and changed ten transition tables directly. Lean rejected each one, including a request reusing the incoming ID and an extra effect.

## Which call answered?

[Two reads, one method](lanes/README.md) uses replies without payloads. Each route has its own handler, including after a restart. Interchangeable [reads in batches](bounds/bounds.test.mjs) can share the same handler when issued on entry. A new handler that clears a checklist after only one answer can still have exactly the same names as the old one. The [count of prerequisites](#what-has-to-happen-first) distinguishes them. See [the routing controls](lanes/lanes.test.mjs) for a store mutation and a retry crossing routes.

Run `node --test 04-bench/automatic/later-batches.test.mjs`. Start with one read. On its reply queue three more, then settle them out of order. The [SQLite test](later-batches.test.mjs) sees three pending at once and four in total. TLC accepts the limit of four and rejects three. Another test first issues two reads from a deferred timer. The exporter checks eligibility even if the first batch only appears after startup.

## Which approval was used?

In [permits.gamma](permits.gamma), the desk approves A, approves B, then pays A. In `choose`, replacing `first.grant_id` by `second.grant_id` changes one thing. The payment uses B's grant. Both variants pass a rule that the subject must equal the original. SQLite sent `A/1` and `B/2` respectively. From the repository root try the change without writing a rule.

```sh
file=04-bench/automatic/permits.gamma
dir=$(mktemp -d)
sed 's/first.grant_id/second.grant_id/' "$file" > "$dir/edit.gamma"
compiler/bin/gamma review "$dir/edit.gamma"
compiler/bin/gamma review "$file" "$dir/edit.gamma"
node --test 04-bench/automatic/permits.test.mjs
```

The two-file command exits 1. It shows the two approvals, the changed payload, and that the old and new grants came from checks of `original` and `alternate`. The names alone do not establish which subject a person intended. No assertion is needed to show the change.

[The analysis](../../compiler/src/verify/forward/answers.rs) tracks the handling state and how many later replies of that kind have been handled. A loop can make several distances possible. It groups eight or more together. A shared subject requires agreement across all sites that can supply the selected answer. With two different requests into the same state the [controls](permits.test.mjs) report the occurrence and leave the subject open. Independently, the execution samples compare actual replies and their issuing data with those facts. They made 7,381 such comparisons on the original 22 examples.

### What can change with the same answer?

Run `compiler/bin/gamma review 04-bench/exp2-payout/tests/fixtures/transfer.gamma`. The bank receives the same ID for approval. The reply supplies the same proof. Yet a payment for 99 cents and a payment for 1 cent both reach the outbox in the [test](authority-pairs.test.mjs). An ID might already identify an authorized amount at a real bank. The example establishes what the implementation sends.

Run `node --test 04-bench/automatic/authority-pairs.test.mjs`. The [search](../../compiler/bin/model/authority-pairs.mjs) selects a path that copies part of an answer into a write. It keeps the synthetic events, clock, selected request and corresponding answer fixed. For caller input, there may be no request. The full payout accepts the same `Approve` input for different amounts, but the earlier budget and compliance requests differ too. Both details matter. The tests replay the inputs in independent SQLite stores, mutate a stored field and try a rejecting guard.

Only one start argument changes per pair. The search retains a first path per source, skips ambiguous reply origins and local transfers, tries up to 64 traces and returns up to eight pairs. On both original and stripped sets of 22 programs, two produced examples. A consistent swap of fields can produce zero pairs even if the wrong subject reaches a recipient.

### What does one answer determine?

A desk receives `price + tax` and returns a permit. The subsequent purchase sends `price * 2` and the permit. Changing either starting number changes the quote. Changing both can keep the quote at three while the purchase costs two or four. The [tests](exchanges.test.mjs) confirm two different costs under one quote and answer. Changing the purchase to `price * 2 + tax * 2` gives a proof that the cost must agree across runs.

Run from the root after building with Z3, TLC and Node 24 available.

```sh
node --test 04-bench/automatic/exchanges.test.mjs 04-bench/automatic/writer-exchanges.test.mjs
node 04-bench/automatic/exchange-audit.mjs
scratch=$(mktemp -d)
node 04-bench/automatic/exchange-corpus.mjs "$scratch/comparisons"
z3 "$scratch/comparisons/review-7/current/exchanges.smt2"
```

The [source comparison](../../compiler/bin/model/exchange-proof.mjs) considers two runs independently. Select a particular handling of an answer in one state. Keep the request body and answer fixed across runs. For a caller, keep that input fixed. For each scalar field of a write newly queued by that handler or a later one, ask if the two values could differ. A missing expression stays free. Stays can retain an outstanding request. Only fields unchanged through every stay can connect its saved state to the answer. Later assignments keep a link only when every incoming path copies it. The proof covers successful paths including loop repetitions and can admit impossible ones. Both writes must occur. The guard checks in the executable can exclude more paths.

[Execution](../../compiler/bin/model/exchange-replay.mjs) has to confirm at least one matching write before the tool reports an equality. A difference needs two SQLite runs with scripted adapters, hypothetical answers and all executable guards. Look at `alsoChanged` to see other inputs, requests or schedules that differ. No local reply is invented. A proof about a selected answer makes no claim that this answer authorized or caused the write.

The [independent audit](exchange-audit.mjs) made 2,528 starts, including 704 stale replies, in 11 variants. It observed 1,824 writes and checked 3,712 fields. All 21 reported equalities held on this domain and all nine variations recurred. The audit drives the store directly, separately from the replay search.

In the [22 stripped programs](exchange-corpus.mjs), 12 programs supplied 40 potential input and write combinations plus nine questions restricted to one decision. SQLite confirmed a matching write in 41 of these 49 cases, covering all 12 programs. Of 138 scalar comparisons, 77 were determined by the exchange alone. Two more required the same service key. Twenty-nine pairs varied 59 fields. No scalar question in this run remained open. The other eight combinations were proved impossible. There may be more possible combinations beyond the search budget. For the parallel payout, the same `Approve` can accompany different amounts, but the earlier budget and compliance requests see those amounts. For the payment task, `Approvals.check` and `Granted` determine all seven fields of `Bank.post`, even in a control that systematically pays the wrong ID.

[A second check](../../compiler/bin/model/exchange-terms.mjs) joins the expressions at all sends, including retries. The lookup key can determine the original request ID without an explicit rule because it prepends a constant to that one argument. For a reply read from saved state, the checker first rules out handling a second occurrence anywhere on the same path. For a direct send it can follow the current input without assuming that a previous input of that kind was identical. `derivation` records the source term, lines and supporting fields separately from the SMT checks.

Run `node --test 04-bench/automatic/exchange-terms.test.mjs`. In 1,024 SQLite starts the first request identifies its owner when it repeats that one input. Adding a different input after the delimiter allows two owners. The controls also add a second send site or refresh the saved reply before using it. Calling a field determined says nothing about whether its value is the intended one.

### Which approval are we holding fixed?

[Two guarded runs](exchange-variations.test.mjs) can handle the very same refused `Approve` and then accept different approvals. A question about the first input includes the second one. A question about the [decision that sent the payment](../../compiler/bin/model/exchange-scopes.mjs) cannot use it. For each variation the [search](../../compiler/bin/model/exchange-variations.mjs) fixes an occurrence in the history and replays two fresh instances. It checks the selected request and reply and validates each intervening adapter call. A later `Tools.review::Checked` can change the Pi text while the preceding `Tools.begin::Saved` stays identical.

This initially added five pairs across ten SQLite runs, resolving eleven open fields. Source-guided search now finds two of those pairs first. The test checks both searches. Run `node --test 04-bench/automatic/exchange-variations.test.mjs` and `node 04-bench/automatic/exchange-audit.mjs`. A deliberately false implication must disagree with the actual pair. Failure to find a variation proves nothing.

### What follows from accepting the input?

The [approval helper](../exp2-payout/approval.gamma) checks a string made from a constant prefix, the request, a separator and the caller. Hold the entire accepted input fixed. The caller is known. Removing the same suffix and prefix from equal strings recovers the request. When the handler immediately queues a payment, the bank key, request, epoch and approver are fixed. The amount can still differ. The earlier budget and compliance requests see the amount. This is an example predicate over text and confers no evidence of authenticity.

Run `node --test 04-bench/automatic/accepted-input.test.mjs 04-bench/automatic/exchange-terms.test.mjs 04-bench/automatic/text-assemblies.test.mjs`. Each join gets a name in the scalar search. In the [exchange comparison](../../compiler/bin/model/exchange-proof.mjs) equal parts give equal results and either known part can be removed from the result. [Lean](TextAssembly.lean) checks both removals with no reported axioms. Dropping either equation lets the solver give two routes to a single accepted card. If both parts are free the same text can already come from two different routes. The separate service-key controls use the same preliminary room or parcel query for two different orders. SQLite queues the correct distinct keys. Both remaining qualifications therefore matter.

### Would checking the amount suffice?

For the immediate write, yes. Run `node --test 04-bench/automatic/approval-amount.test.mjs`. The [test](approval-amount.test.mjs) removes the contract and adds a positive `approved` amount to `Approve`. The handler then starts with this check.

```gamma
if a.approved != amount { stay WaitingApproval(w) } else {
  // The existing approval and send run here.
}
```

The same accepted input now determines every field of the immediate payment. Change `!=` to `>` and two different amounts pass again. A refused input can still precede a different successful approval. And a caller who supplies a different amount has supplied a different input. The sample helper does not bind that field to a trusted order. The [original API](../exp2-payout/payout.gamma) remains unchanged.

For this experiment even the *inputs* to the proof confirmation came from the program. The [prefix search](../../compiler/bin/model/exchange-search.mjs) prefers histories that have issued enough calls to match the replies. It tries up to four spellings assembled from the actual comparisons and joins, each at most 4,096 UTF-16 code units. The search can miss examples. Only the independent proof and a write reproduced through the store earn `determined`. No supplied example or policy is needed.

### Can the same token accompany two amounts?

```sh
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --brief
compiler/bin/gamma review 04-bench/exp4-payments/payout.gamma --out payment-review
node --test 04-bench/automatic/token-pairs.test.mjs
node 04-bench/automatic/token-audit.mjs
```

1. The original payout queues different amounts on two starts with the same `Approve`, token and key. Earlier checks see different amounts.
2. Add the amount to `Approve` and compare it with the order. One fixed accepted input now determines the payment. Change **both** the starting amount and that input amount. SQLite accepts both runs, queues different amounts and sends the very same token and key.
3. Put the checked amount in the token too. The [source proof](../../compiler/bin/model/token-pair-proof.mjs) now establishes that matching tokens imply matching amounts on all direct sends of this operation from that handler. The application must still establish who supplies a trustworthy token.

Gamma looks for a record passed alongside a separate value. It derives the question from the shapes. For example, a [shipping desk](token-matrix.mjs) checks that scanned sheets equal twelve times the box count. The count can change behind the same shipping label unless the label distinguishes it. The independent host tried 640 fresh SQLite runs.

For a keyed task with a scalar reply copied into a write, the [comparison](../../compiler/bin/model/token-pairs.mjs) also tries varying just one field inside the record. The two payment tasks can post different currencies or payees with the same service key and permit. This takes separate stores and **different approval requests getting the same simulated answer**. The real service wrapper rejects a conflicting second start in one store. An adapter encoding the order in its reply distinguishes the orders.

Look at `evidence.currentExchanges.tokenPairs`. The [search](../../compiler/bin/model/token-pair-run.mjs) holds other inputs and times fixed. The proof allows independent clocks and inputs, and requires matching records across all pairs of direct sites. Both need two fresh SQLite handoffs. No conclusion about later retries, a real service granting the reply, or delivery follows. Variations are observations. A recipe can accompany two different photo request IDs without anything being wrong.

In the first [52-program audit](token-audit.mjs), 14 programs had a projected nested write, 13 had exchange analysis and four supplied candidate pairs. Six of ten questions varied and four were open, both `permit` and `order.gross` on both payment tasks. Search failure never counts as a proof.

### Does that hold on the fifth payment too?

```sh
node --test 04-bench/automatic/token-writes.test.mjs
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out retry-review
node 04-bench/automatic/token-audit.mjs
```

The [write check](../../compiler/bin/model/token-writes.mjs) asks two questions in `evidence.currentExchanges.tokenWrites`. The answers can differ.

| Payout version | In one run, does every write carry the same payload? | In different runs, does the same token require the same amount? |
| --- | --- | --- |
| Original | Yes | No. Two stores queue different amounts with the same token and key. |
| Check the approval amount at entry | Yes | No. Change the order and approval together. |
| Also carry the checked amount in the token | Yes | Yes. Matching `token.approved` alone suffices. |
| Change the amount on the fifth write | No | No. The direct check on the first write still holds. |

The [proof](../../compiler/bin/model/token-write-history.mjs) remembers the payload of an arbitrary earlier write and checks all decisions that could follow. It also compares sends within one decision. Across runs it can pick different starts, clocks and sites. It allows any number of retries. For a positive answer the entire payload must have a supported field projection and the check needs actual SQLite comparisons. A solver suggestion alone cannot establish a difference. A [rare edit](token-writes.test.mjs) changes 8765 to 8766 on retry. The checker reproduced it from the suggested start. Adding another condition the search missed left the question open.

Across 53 programs, 15 contained a write with a nested record. Five fit the comparison and gave different scalar values with matching records. Only Payout supplied a pair of writes within one run. A shipping label can quite reasonably appear on different requests.

The result concerns queued payloads on successful fresh decisions. Attempt IDs, timeouts, deadlines, migrated state, delivery, authority and the recipient's behavior are separate questions.

### Which payment fields actually fix the gross amount?

The four open cases at `6e03a27` needed two different changes. Hold the starting order still and vary only the simulated answer. The bank request can change just its permit. Now keep the permit still and try changing gross without changing fee or net. There is no such pair in the checked handler, even across different orders and clocks.

The [solver query](../../compiler/bin/model/token-pair-proof.mjs) starts with the other projected record fields. It excludes the target itself, the enclosing record and the scalar reply. It tries removing each equality independently. Several individually removable fields may be needed together, so a smaller set needs its own proof. In both tasks only fee and net were needed. The result is a sufficient set. Other programs may admit more than one such set.

In [the controls](token-pairs.test.mjs), removing either retained equality allows a different gross. Replacing the computed net with one cent lets SQLite produce two requests differing only in gross. The service tests also vary the reply without changing the original order and cover 13 independently chosen amounts per task from one cent through the declared maximum.

The same 52-program inventory now returns eight variations and two implications for its ten selected questions. The two proofs hold when the named reply handler queues the immediate write. The search for variations changes at most one starting and one event field. A missed variation stays open.

### Can two inputs give the same text?

The [display comparison](receipt-study/README.md#how-do-we-test-the-display-proof)
and request comparisons can strip a common prefix or suffix. They
can also prove that regrouping text or adding an empty literal
leaves it unchanged. Run `node --test 04-bench/automatic/receipt-study/text.test.mjs`.

In [Pi](../exp7-pi/proposal.gamma), the pair `["A", "B,C"]` gives `after:A,B,C`. So does `["A,B", "C"]`. [Two guarded SQLite runs](text-assemblies.test.mjs) show the same body at `Tools.finish`, then the same body at `Tools.receipt` after a timeout. Decide whether the text is a display label or must preserve the original split. In the parallel payout the bank's key on both operations and the two cancellation identifiers each determine the starting request ID.

Run `node --test 04-bench/automatic/text-assemblies.test.mjs` with the [bounds tools](bounds/README.md). [Lean](TextAssembly.lean) checks the two string arguments as lists of code units. With one distinct immutable input, the output length gives the input length even when repeated, then its first occurrence determines the input. With two separate inputs the join can lose the boundary. Lean reports no axioms for either result. The [extractor and replay](../../compiler/bin/model/text-assemblies.mjs) remain trusted. The check needs an actual pair accepted by the guards before reporting an ambiguous field. An unsuccessful search leaves the field open.

### Can a failed check still lead to payment?

Set `out=$(mktemp -d)` and run `compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out "$out/payout"`. In `Checking` a budget failure can go back to `Checking` if the budget handle was already closed. From there both checks could appear to pass. But the first reply retires the only attempt. No second answer can take that path.

[After a handled input](../../compiler/bin/model/after-input.mjs), Gamma searches for an invariant using up to three Boolean fields or outer tags per state and the pending counts of up to 16 remote operations. Untracked inputs remain possible. A reply needs a live call. Entering cancels old calls. The search treats two or more as arbitrarily many and never assumes handoff order. Z3 checks the proposed invariant from initialization, every handler route and every relevant send using nonnegative integer counts. The source analysis lets caller, timer and deferred handlers run in any order. It needs no bound on the number of decisions. Replay `z3 "$out/payout/current/after-input.smt2"` and compare the first `sat` and subsequent `unsat` answers with `currentExchanges.afterInput.proof.expected`. A solver limit leaves the question open.

The conclusion covers **new commands** in one fresh SQLite instance from this handler onward. Earlier requests may still arrive, and another instance or a migration could behave differently. It does not assert that every handler can be reached. [Change just one rejection](after-input.test.mjs) to enter the approval state and the corresponding exclusion disappears. SQLite queues the payment, even when approval arrived before the failed check.

The same graph can [suggest an experiment](../../compiler/bin/model/exchange-routes.mjs) if the source check is inconclusive. After the budget cancellation finishes, its sibling can still time out five seconds later and reissue. After the bank times out and returns `NotFound` on lookup, a retry timer can issue a new payment. In the two SQLite histories the lookup key and answer agree while the amounts differ. Each earlier check saw its own amount. This asks whether a lookup key alone was meant to identify that amount.

Run `node --test 04-bench/automatic/exchange-routes.test.mjs`. The [independent driver](exchange-routes.test.mjs) checks the live claims, answers, persisted rows, deadlines and exact retry attempt. Proposed paths never establish the existence of a write on their own. Switching a stay to an entry retires a sibling and removes the evidence.

### Can a later reply help us find the original send?

In the [two-offer print desk](remote-witnesses.test.mjs) the reply
check found a booking but the exchange check could not get both
quotes before the alarm. A [second attempt](exchange-reply-prefixes.test.mjs)
can now reuse just the inputs leading to the write. It identifies
a possible send and stops there. The later receipt stays out of
the new run. The input of interest, pending command, stored row
and adapter call must agree in a new guarded execution.

The extra search keeps earlier examples and exclusions. It uses a
separate allowance with the original execution limits. See
`currentExchanges.explored.replyPrefixes`. On this program eight
additional decisions and two SQLite replays linked the same
booking to both earlier offers. A booking must preserve the order
when the whole launch is fixed. Other fields can still vary.

```sh
node --test 04-bench/automatic/exchange-reply-prefixes.test.mjs
```

### Can a booking follow a refusal?

Yes, even when both offers are required. One press replies `Busy`.
Then `Revise` cancels the other request and asks both presses again.
The new offers arrive on attempts 3 and 4. At the alarm the adapter
sees the booking on attempt 5. This says nothing about whether the
first refusal should prevent a later booking.

For a missing example, [the search](../../compiler/bin/model/exchange-insertions.mjs)
tries inserting an input immediately before or after another handled
input in the same state. A confirmed run can supply a path for a
further insertion. It rebuilds timers and attempts from live work
and checks the resulting handoffs and stored rows in fresh SQLite
runs. See `currentExchanges.explored.insertions`. The extra search
tries at most four paths per row and shares a separate allowance of
384 decisions and 48 replays across the rows. A miss stays open.

The [subtitle edit](after-input.test.mjs) has a different answer for
each scope. When English arrives first, re-entering `Checking` cancels
the French lookup. When French arrives first it can leave the English
lookup live. Only the English reply can queue `Feed.attach`, even
though the French reply can precede that write. The [induction](../../compiler/bin/model/after-input.mjs)
checks every issuing route against the live request counts and saved
tags. In `currentExchanges.afterInput`, `immediate` applies only to
that decision. `excluded` also applies to later decisions. The separate
`earlierWrite` question asks whether a previously queued write survived.

```sh
node --test 04-bench/automatic/{exchange-reply-prefixes,after-input}.test.mjs
```

### Can the same count precede two different totals?

Yes. In the [stocktake](../auto-holdout/fresh/warehouse/app.gamma),
both runs receive the same count for a different bin. The machine
stays open. Two later counts agree within each run, but the totals
differ between runs. Restrict the question to the matching count
that queues the post and its units determine the total.

For an open scalar field, the [search](../../compiler/bin/model/exchange-continuations.mjs)
can keep the selected occurrence and try new inputs on the way to a
known write. It prefers identical histories through that occurrence.
See `pairs[].samePrefix` on comparisons marked `continuation`.
Without an identical prefix, the original comparison still requires
the same caller input, or the same request and handled reply.
A comparison from the issuing decision can also answer the broader
question. Both executions must pass the generated guards and agree
with SQLite, including intervening claims. This pass can add one
comparison per row, with a separate allowance of 32 solver questions,
32 candidate pairs, 384 decisions and 48 replays per build. A miss
leaves the field open.

The [additional proofs](../../compiler/bin/model/exchange-fixed.mjs)
check whether a never-filled slot forces a constant or a saved value
survives all later decisions, including retries. Look for
`currentExchanges.fixedFields.claims`. Each `query` indexes three
answers in `current/exchange-fields.smt2`. A retained value taken
from a direct write also needs the indexed proof in `current/exchanges.smt2`.
Both writes must occur. An equality gives no assurance that the
chosen value is right for the recipient.

```sh
node --test 04-bench/automatic/{exchange-terms,exchange-reply-prefixes}.test.mjs
```

### Does the answer depend on the starting values?

In the [parcel task](../../compiler/starter/main.gamma), two fresh
instances can ask about the same parcel and receive the same answer.
If they started with different service keys, the labels can be issued
with different keys. Holding that key fixed still guarantees equality.
In `currentExchanges` look for both `status: "varies"` and
`determinedBy: "sameKey"` on the same field.

For fields known to agree at the same start or key, the
[extra comparison](../../compiler/bin/model/exchange-continuations.mjs)
tries changing one starting string. A matching string in another
input may need to change too. Both runs still use the same selected
occurrence and must pass the executable checks. Service key changes
use two distinct keys in the same scope. See `pairs[].change` on
comparisons marked `startVariation`. This search shares the previous
allowance for later inputs and the overall limit of five pairs per
row. A failed trial keeps the narrower result.

An [additional proof](../../compiler/bin/model/exchange-fixed.mjs)
can sometimes remove the need to fix the start. In a
[subtitle edit](exchange-terms.test.mjs), both lookups ask about the
English file. A French reply must still match the original French
file for a write to follow. The proof checks routes that can issue
the write or continue handling events, then checks every send.
Whether a service would return that reply is a separate question.

### What can a Writer do with one answer?

Run `compiler/bin/gamma review 04-bench/exp5-publish/indexer.gamma`. For a [local Writer](../../compiler/bin/model/writer-exchanges.mjs), launch a real caller, flush the committed queue and drive the assigned batch. Stop when the adapter sees the next write. The caller is still waiting. The [tests](writer-exchanges.test.mjs) rebuild each history independently and check the dispatch record, the queue and the caller.

In `Reading`, hold `Repository.current` and its `Head` answer fixed. Every field of `Repository.apply` queued in that decision is fixed as well. The four fields of the edit also agree with the earlier request in that run. The broader question includes retries and later items. After `Moved`, a later `Head` can change both `observed` and `accept`. Both findings apply. Earlier builds reported only the broader question.

The [two-caller run](../../compiler/bin/model/writer-batch.mjs) commits two tickets, assigns one batch, checks a receipt and resumes the first caller before following the second edit. Hold `Repository.find::Known` and all other Writer answers fixed but change the second ticket. The four edit fields in the later write change. Keeping both tickets and changing only the last repository head changes `observed` and `accept`. The immediate write still has six fixed fields. A second ticket is a legitimate reason to see different values later.

The first search tries four caller inputs and eight replies per operation. The two-caller continuation tries up to 16 input candidates and 13 steps including one nested resumption. Both share the same 48-replay limit. A sample host verifier accepts a literal reply for a request containing the assigned subject. A real host may need stronger evidence. The [independent test](writer-exchanges.test.mjs) tracks the operation ledger and changes the queued head, reply, adapter claim and verification decision separately. This does not establish a larger batch bound or verify the real repository.

### Did the write keep the same order?

Run `node --test 04-bench/automatic/record-flow.test.mjs`. The [payment task](../exp4-payments/payout.gamma) sends an order to `Approvals.check` and another to `Bank.post`. With its contracts removed, the source check proves that every one of the six scalar order fields survives. This holds independently for both versions of that task.

The [controls](record-flow.test.mjs) swap the payment ID and the payee, then separately change the gross amount by one cent on only one value in the admitted range of one trillion. Both transformations are deterministic. The second gives this execution in a single file review.

```text
Approvals.check.order.gross 73125 → Bank.post.order.gross 73124
Approvals.check.order.net 72394 → Bank.post.order.net 72393
```

The test reconstructs those requests using the public SQLite store, a different ticket and its own arithmetic for 73,124, 73,125 and 73,126. A release with a guard that stops the incorrect send cannot supply a witness for that send.

The [correspondence](../../compiler/bin/model/record-flow.mjs) requires one argument of a shared declared record type on either side. The argument names can differ. A pair of indistinguishable parameters is left ambiguous. The proof checks the listed scalar paths before imposing constraints shared with a second run. Each question occupies one output line of `exchanges.smt2` starting at `row.recordCheck`, indexed from zero. A successful base and a real occurrence are required. A differing result must be observed on the actual reply's request and a later write. An unprojected optional note can change even when every listed scalar agrees. The [test](record-flow.test.mjs) confirms that SQLite discrepancy separately. A match on an unprojected field in the sample establishes no guarantee. The tool cannot decide which changes were intended. In the first run five possible exchanges in the publishing worker lacked a caller, leaving 20 fields open. The two-caller runs witness all 20 changes on later items.

### When did we queue that order?

The [delivery test](record-flow.test.mjs) requests a quote for ten. A different event queues a purchase for forty while the quote is outstanding. Approval queues a purchase for ten. The adapter then sees both, in that order. The same approval also works when the earlier amount is fifty. All three fields of the newly queued order are determined, while the first order delivered after approval can still differ.

[Earlier work](../../compiler/bin/model/earlier-writes.mjs) asks a separate question about pending writes on this route in this instance. An entry cancels them. A state with no incoming write of that kind cannot retain one. If there is at most one remote call and a non-deferred reply consumes it, there can be no sibling. These structural checks ruled out an earlier pending write on 25, 18 and two rows respectively. An [inductive count](../../compiler/bin/model/after-input.mjs) resolved two more. There can be at most one live request on the route consumed by the reply in that state. Both Pending and Dispatched requests count. That gives 47 exclusions on 49 rows, including rows on which the later write itself is impossible.

On the two remaining rows we observed an earlier retry. Two cancellation operations have identical five-second timeouts. In the [managed client](earlier-retries.test.mjs) their adapters can start two milliseconds apart. The first times out, queues a retry and leaves it pending. The other reports `Drained` a millisecond later. The retry survives that answer and reaches the adapter. Pumping the first retry before the second timeout gives the reverse case too. Run `node --test 04-bench/automatic/earlier-retries.test.mjs` with the tools above. The checked-in schedules use a controlled clock.

Otherwise the search tries up to 12 histories including one extra caller input. A reported example needs the same pending request before and after the selected event and its actual claim at a scripted adapter. The [controls](record-flow.test.mjs) change seven claim details and four stored values. All eleven lose the example. Changing a stay to re-entry cancels earlier work. A guard, expiry or exhausted search can leave the answer open. Already dispatched work, other owners, restarts and real recipient commits lie outside this check. An adapter trace can coexist with `E0804` for overlapping writes in the finite model.

Two optional audits use Node 24, Z3 and the built compiler. The programs use no author-supplied rules.

```sh
node 04-bench/automatic/record-flow-audit.mjs
node 04-bench/automatic/scalar-decision-audit.mjs
```

- [Reachable exchanges](record-flow-audit.mjs) used independently selected schedules across 73 programs, 13,888 starts and 22,848 queued writes. We tried 2,304 stale answers and 2,304 deferred replays. All 144 cross-run implications held across 41,152 comparisons. The 88 claims that record fields stayed equal held in 34,240 comparisons. Other observations included 22,232 differing field values. A write can count against several earlier events.
- [Decision coverage](scalar-decision-audit.mjs) supplies typed saved states directly, with no assertion that a user can reach them. The source relation admitted all 5,274 successful decisions in 44 programs, including 120 starts. We set aside 126 arithmetic failures. Changing two correct outputs gave two rejections.

### Which starting values reach the service?

Run `node --test 04-bench/automatic/launch-fields.test.mjs` and `compiler/bin/gamma review 04-bench/litter/cleanup.gamma --brief`. On a fresh run, `Desk.count · site ← start.date` means that every time this program queues the desk request its site equals the starting date. [One swapped read](../litter/README.md#which-site) still type checks. Equally typed fields can also have different names on purpose.

The [checker](../../compiler/bin/model/launch-fields.mjs) uses existing outgoing equalities. A single handler can speak for an entire operation only when it covers all its occurrences. An argument local to initialization needs that additional check. A change on a later request in the same run can be a useful counterexample. The [replay](../../compiler/bin/model/launch-replay.mjs) separately looks for launch values that differ within each comparable group. It checks the queued request, claim and call with the guards active. A blocked request, ambiguous match or missing example keeps the corresponding claim out of the short report. See `evidence.launchFields` in a one-file review. Neither the proof nor the sample requires matching names or a copy at the recipient.

### Did two fields trade places?

Run `node --test 04-bench/automatic/crossed-fields.test.mjs`. Swap `operation` and `payee` in the order passed to `Bank.post`. It is still impossible to vary the payment independently of the approval request. But in one execution, the approval and the bank use the same `Payment` record type and two fields trade places.

The [comparison](../../compiler/bin/model/crossed-fields.mjs) requires one matching record parameter on each side, an identified answer that supplies part of the write, distinct scalar values and direct copies from the same input or adjacent starting arguments. [The tests](crossed-fields.test.mjs) check posted orders in SQLite, reuse a field twice, add an ambiguous parameter, vary the issuing quote and reverse a train journey on purpose. A reversal is a fact about the inputs. It does not tell us the intended direction of travel.

### Which order gets looked up?

Run `node --test 04-bench/automatic/lost-replies.test.mjs`. On the [room reservation](../exp6-first-use/rooms/main.gamma), replace the slot with the room in the lookup after a lost reply. [The comparison](../../compiler/bin/model/lost-replies.mjs) follows direct write-to-read edges labelled timeout or uncertain crash. It can match a renamed parameter through a unique shared expression using a starting argument. Corresponding fields with different expressions can still be equal. A matching constant in one execution cannot establish equality for all starts.

The [tests](lost-replies.test.mjs) check both commands on opposite sides of a process kill. The observed example requires one outstanding write, a matching attempt, generation and payload, and the newly issued read on that recovery path. A log entry may intervene. An intervening decision, deferred event or multiple outstanding requests rules out this particular explanation.

Across 22 stripped programs, 14 pairs of operations gave 21 field comparisons, counting a common record once. Sixteen shared an expression, five were unknown. Fourteen field comparisons also had matching values in a sampled restart, including one with unknown source. Local pairs are excluded from that last count. A correct lookup key says nothing about whether the recipient can still receive an earlier command.

### Can two tickets ask the same question?

In the [room example](../exp6-first-use/rooms/main.gamma) two reservations can lose their replies. Both look up the same room and time. What happens if the only reply is the first ticket's ID?

```sh
compiler/bin/gamma review 04-bench/exp6-first-use/rooms/main.gamma --brief
node --test 04-bench/automatic/ticket-lookups.test.mjs
```

The ordinary review shows `Booked` and `Conflict`. Change `owner == operation` to `owner != ""` and it shows `Booked` on both tickets. A separate SQLite calendar which accepts only the first reservation confirmed the difference. The reviewer needs to know whether the room can be shared.

[Compare two tickets](../../compiler/bin/model/ticket-lookups.mjs) from different submissions to the same keyed task. The [replay](../../compiler/bin/model/ticket-lookup-run.mjs) requires two actual handoffs of different write bodies and identical lookup bodies in one SQLite store. It checks request, claim, trace and queue rows. If one reply can finish both tickets, it also reads their public views. The adapter still receives the ticket ID separately.

Inspect `evidence.ticketLookups`. Search covers ordinary reads before one isolated write with no dispatch cutoff, followed by an immediate read from the same service. A simulated timeout and a new service owner after handoff exercise separate paths. No process is killed. The 18-prefix search varies the ID and at most one other argument. Missing a pair leaves the question open.

The [independent controls](ticket-lookups.test.mjs) exercise 192 ticket pairs across 12 small programs. Five programs allow a common read after distinct writes. The search reproduced all five on both paths and reported no such pair on the other seven. A nested field, a refused lookup and a refused common reply are separate cases.

### What survives an intervening decision?

Try `node --test 04-bench/automatic/receipt-key-groups.test.mjs`. One [crate dispatcher](../auto-holdout/supply/README.md) asks for transfer `X-286` on the initial lookup, then depot `Rigi` on each of the next two. The row is already committed. The caller still sees a waiting transfer. A proof about the first answer leaves the later polls open.

[The check](../../compiler/bin/model/loss-proof.mjs) can recognize one immutable machine argument across every read in a group, even when reads in another group take a different argument. Both loss handlers count in the first group. All write sites still count. A changed branch or missing argument projection prevents that shortcut. The SMT file covers the induction and the exact argument check also uses the source projection.

A fresh run of all 28 crate versions supplied 28 timeout pairs (27 proofs, one observed difference) and 27 restart pairs (26 proofs, the same difference). The [restart without a lookup](receipt-actions.test.mjs) remains separate. This adds one comparison on each route to the earlier crate run. The survey reuses each saved report's request facts. Generate fresh reviews before comparing coverage.

From the repository root, after the compiler build and with Z3, TLC and process interruption support, try the [observatory](observatory.gamma) or run the full measurement in a new directory.

```sh
compiler/bin/gamma review 04-bench/automatic/observatory.gamma --recover
node --test 04-bench/automatic/after-loss.test.mjs 04-bench/automatic/after-loss-audit.test.mjs
mkdir -p gamma-reports
node 04-bench/automatic/after-loss-corpus.mjs gamma-reports/after-loss
```

When a camera exposure loses its reply, a mount alignment and a three-second sleep precede the first read. The [source check](../../compiler/bin/model/loss-proof.mjs) proves that its ticket equals the earlier plate. The [restart sample](../../compiler/bin/model/loss-samples.mjs) finds the actual issuing decision and the new dispatch. A changed query asks for a different ticket. The [independent camera](after-loss.test.mjs) exposes the plate twice when that query misses. Changing the camera's own SQL lookup also duplicates the exposure with unchanged Gamma. Sending the band as a ticket establishes a different equality. Only the application owner can choose between those meanings.

A [separate audit](after-loss-audit.test.mjs) runs seven variants over all 27 triples of small inputs. The schedules use ordinary SQLite and a hand-written service, without consulting solver assignments or the generated crash search. All 405 claimed field comparisons agreed. The wrong choice of field was still provable. A retry that changes the plate also leaves future queries open, even though all 27 initial queries match.

Thirteen nested-record variants each open four SQLite owners in succession. They interrupt two write replies and one intervening read reply by throwing in the adapter and reopening the database. Every later request is compared to **each** earlier interrupted write, including the reclaimed read. All 218 claimed equalities agreed across 91 request pairs. A final mutant changes a plate only on the second crash. The ordinary one-kill search saw matching requests, the source check left that field open, and the repeated interruptions exposed the change. These controls exercise particular schedules. They do not establish the correctness of the translation.

The checker remembers one arbitrary issued write. A stay can retain that attempt. Entry retires it, including re-entry to the same state. The missing reply must match the live route. After the handler the original values survive as separate solver variables through arbitrarily many decisions. The [induction check](../../compiler/bin/model/induction.mjs) rejects any candidate equality that fails on a new issuance, a possible intervening step or a later send. `current/after-loss.smt2` checks the retained conjunction. Stable source expressions use a separate all-sites check. A repeated event name alone cannot identify an input occurrence.

The [22 stripped entries](after-loss-corpus.mjs) gave 39 groups across 15 programs, 21 in later decisions. Grouping uses the original write route, the new route and whether the loss handler itself queued the request. Of 107 scalar destination fields, 73 have inductive equalities and 13 more have stable expressions. The Payout key now survives the immediate lookup, later lookup and retry by induction even with the separate expression comparison disabled. Another 19 hold before the next local reply. The two remaining fields varied in an actual restart. In Indexer, a different repository head changed both the observed revision and the decision to accept. The four edit fields stayed equal until the local answer. A separate two-caller execution advances to a different edit in the decision that issues that answer.

Single outstanding requests supplied 644 observations in 35 groups. Two overlapping Payout cancellations supplied 12 observations in four more groups. This gives at least one example in all 39 groups. Keeping the first repeated write as a stop and trying one more pump on a separate copy added 30 histories in six applications. In the [drain control](after-loss.test.mjs), only a timeout of the repeat changes the job sent to the service. The [overlap check](after-loss.test.mjs) requires the matching interrupted claim, the same durable generation and a handler for its exact reply before comparing later requests. Cancelling a sibling without handling its reply supplies no example for that sibling. Counts include shared prefixes once per outcome. These counts cover only scalar projections, successful decisions, the same write route and reads of the same declared service. They establish no liveness, recipient semantics or general protection against duplicate effects.

### Can a later refusal erase an earlier loss?

```sh
node --test 04-bench/automatic/loss-answer-proof.test.mjs
d=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out "$d/payout"
z3 "$d/payout/current/loss-answers.smt2"
```

[Payment](../exp2-payout/payout.gamma) can finish as `Rejected` on a
first refusal. After handling a timeout or uncertain crash of
`Bank.bank_payout`, no successful terminal read of `v1` can give
that answer. This applies to the loss step itself, retries and later
successful decisions on the same fresh build. A timeout during an
earlier compliance check is a different question.

The [proof](../../compiler/bin/model/loss-answer-proof.mjs) keeps a
second copy of the states downstream of the settled loss. It checks each
entrance, including through timers, re-entry and queued callers. Later
steps remain in that copy. An inductive bound on attempts in this copy
can differ from the one that applies before the first payment. The check
accounts for every terminal state that could show a selected answer.
Changing only the display can destroy the proof. The application keeps
no extra flag.

`evidence.lossAnswers` lists the operation, triggering events, public
field and value, or a terminal tag for a machine without views. Candidates
include literal fields, some copied strings and tags of directly copied
variants. The scalar check treats each field separately. A missing projection can leave every value possible. The first two
solver answers check the underlying induction. Each further `unsat` rules
out the corresponding selected value. A `sat` answer needs a real history
before anyone can claim that a caller can see it.

A loss counts when the store settles a live write, including an
explicitly ignored timeout or uncertain crash. An ignored event
preserves the saved state. For each such state the proof includes
every possible next decision, including a timer. A stale reply to an
already cancelled request cannot count as a settlement.

For operations where a state can outlive a request, track an upper
bound on the pending and dispatched requests together. An accepted
reply spends one. An ignored loss followed by a reply to the same
operation needs two distinct requests. Entering a state retires the
old requests, even on re-entry. Staying can keep siblings alive.
New sends count after that step. Assuming extra siblings survive an
explicit cancellation is safe for an exclusion, though it can leave
an answer open.

For a batch of four, Gamma can infer that the number of confirmations
already saved plus the number of requests still available after a loss
is at most three. The bound has to survive every step, including
another loss or a replacement send. No bound on the number of steps
is a premise. The extra counts exist only in the proof.

Run `node --test 04-bench/automatic/lantern.test.mjs`. In the
[lamp controller](lantern.gamma) a lost unlock and a lost lighting
command give different guarantees. The [test](lantern.test.mjs)
adds a second place that can send the lighting command. Ignoring a
timeout there still lets the timer report `dark`. The runner also
checks recovery with a newly opened SQLite store. Ten small variants
exercise batches of one, two and four requests. Lowering the required
number of confirmations, issuing a replacement or entering the same
state again can each change the result.

Which loss matters in [Payout](../exp2-payout/payout.gamma)? Losing
the budget check or compliance check records `ToRejected` as the
destination after draining the outstanding work. Repeating a cancellation
request cannot change it to `ToCancelled`. Losing the cancellation
request itself is different. A caller could already have asked to
cancel. A late reply to the original check in that history is stale.

To establish that distinction the proof can keep a tag from a stored
choice. Every entry to the state and every subsequent step has to
establish it. The [controls](loss-answer-proof.test.mjs) change just the
saved destination, then exercise both checks, two kinds of loss, a
cancellation before the lost reply and a replacement request during
draining. All sixteen histories use the compiled application in SQLite.

This proves neither that the loss occurs nor that the program finishes.
The service can record the request with no answer reaching Gamma. The
check concerns successful managed decisions and reads, with no upgrades
or external changes to storage. In the [historical replay](../auto-holdout/README.md#can-a-caller-actually-see-the-other-563-values), 235 answers were excluded and each of the other 563 had a concrete example with the managed runtime and scripted services.

### Can the action and its explanation disagree?

[Crates](../auto-holdout/supply/app.gamma) can display `"stock changed"`
after a move succeeds. The text can be a receipt reference. All nine
reason strings have this ambiguity. After a lost move reply, a terminal
`phase` of `"stopped"` forces `detail` to say `"stock changed"`. Only a
refusal of the receipt lookup could have finished that history.

[Gamma](../../compiler/bin/model/loss-details.mjs) picks a public label
and a second field that can hold different literal strings. It tries
pairs that remained open separately. Every terminal path with that
label must support the implication, even when a different state might
display the same label. A missing assignment leaves room for a different
detail. The solver separately tries each possible finishing event.
The first part of the certificate repeats the scalar checks.

```sh
d=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/supply/app.gamma --out "$d/crates"
z3 "$d/crates/current/loss-details.smt2"
node --test 04-bench/automatic/loss-details.test.mjs
```

Two edits in the recorded histories preserve the words but change who
can stop a transfer. One treats a pending lookup as final. The other
stops on an uncertain crash during the move itself. The list of possible
finishing events exposes both changes. Whether either is acceptable is
a separate decision for the owner.

### What if the next write also loses its reply?

The [two-interruption benchmark](lost-twice.mjs) runs separately from ordinary review. From the repository root with the release compiler, Node 24 and Z3, use a new directory for the corpus.

```sh
node 04-bench/automatic/lost-twice.mjs 04-bench/exp2-payout/payout.gamma
node --test 04-bench/automatic/after-loss-audit.test.mjs
mkdir -p gamma-reports
node 04-bench/automatic/lost-twice.mjs --corpus gamma-reports/lost-twice
```

The bank records attempt 3. The worker dies. On a copy of those SQLite files the next owner handles the crash, asks the bank, gets a hypothetical negative answer, waits and sends attempt 5. That worker dies after the second commit. Another cold start can send attempt 7. Comparing 7 to both 3 and 5 matters. If the first retry changed the key, the nearest two requests can agree on the wrong value.

Each interruption uses SIGKILL. The second process has to reproduce the exact selected checkpoint, including the trace and durable fingerprint. The first new write on the same route is eligible only after the corresponding crash handler and with one outstanding dispatch at both interruptions. This still says nothing about why the program wrote again. The clock is virtual and the recipient is simulated.

The 22 stripped programs gave 28 kills in total. Six pairs in five programs reached 127 sampled continuations through both handlers. Checks covered 1,822 comparisons of bodies across boundaries and 1,133 request pairs. Counts include repeated prefixes and both choices of earlier write. No exercised equality failed. Indexer could change the observed revision and acceptance decision, as in the single-loss run.

With `--json` on one program, `baseline` uses the one-kill `ordinary` outcomes. `latest` uses `continuation` after the second kill. `original` uses `second.trace` followed by that same continuation. The controls reproduce a changed nested lookup only on the second restart and reject mismatched service counts and changed fields.

### Does the reply data reach any decision or output?

Run `node --test 04-bench/automatic/reply-data.test.mjs`. [A printer](../auto-holdout/badge.gamma) waits for a caption, then for ink to dry. Change the print argument to the original person's name. The data still goes through two states. No condition, command or public view reads the caption. In a second edit both possible receipts reach the final state but the view always returns the same string. Independent [SQLite controls](reply-data.test.mjs) vary the received values, including the recovered receipt.

[The source check](../../compiler/src/verify/forward/reply_data.rs) counts all possible branches, even unreachable ones. It follows plain aliases and whole state copies. A terminal result without a declared view and a value returned from a task count as possible uses. The status-only payout deliberately retains a receipt, and a file exchange checks a digest in separate owner rules. Either can show up here. On 22 stripped programs, four of 37 typed handlers were listed across those two applications.

Run `node --test 04-bench/automatic/reply-fields.test.mjs` for individual fields. In a [shipment](reply-fields.test.mjs) the reservation ID reaches the next write. Varying the quantity reserved between two and seven still queued twelve. A document service used a document ID while ignoring the returned recipient. Both tests check actual SQLite outbox bodies before and after a one-line edit. Changing the recipient after construction defeats the second check.

For eight record handlers in the 22 stripped machines, one had a partial read. A [publishing decision](../exp5-publish/publish.gamma) uses `accepted` and `revision`. The separate executable rules `own_revision` and `decision_matches` use `change` and `previous`. Review lists applicable rule names even though the automatic model omits them. A rule on that reply might inspect only the tag. See the actual predicate for its meaning.

## Which value reached the command?

[Generated client checks](bindings.test.mjs) queue a request through SQLite with a local name reused for its attempt. The old build issued job 1 instead of job 37. Nested matches on one source line and repeated helper bindings test the same scope rule. Run `node --test 04-bench/automatic/bindings.test.mjs`.

## Which job can an answer close?

### Did we hold this handle when we sent the request?

A first reply closes a lease. The program builds a replacement with the same key and stays in the same state. A second reply arrives from an earlier request. The declared key still matches. The [two-lane example](ownership-cases.mjs) shows the second reply closing the replacement. Changing `stay` to `enter` and asking again retires the outstanding attempt. Only the new reply can finish the job.

```sh
node --test 04-bench/automatic/ownership-source.test.mjs 04-bench/automatic/ownership.test.mjs 04-bench/automatic/ownership-review.test.mjs
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --brief
```

The [source check](../../compiler/src/verify/forward/identity/continuity.rs) follows the whole handle backwards from a close, through saved slots and intervening stays. It stops at possible issuing decisions. On fresh starts, `carried` means that if this reply closes a handle, the committed state at issue already held it. A proof can cover multiple original slots. A key comparison still matters. Either of two original leases could be closed.

The [observer](../../compiler/bin/model/ownership-store.mjs) follows moves and validator copies within one generated decision. Across serialization it needs a unique location and checks the committed state, command, attempt and claim on a reopened store. The observer and plain executable must agree. The search tries up to 1,024 decisions through eight events after startup and 16 replays. It skips deferred deliveries, bound local workers and system crash or expiry answers. A missing sample is inconclusive. The stripped scheduler, payout and drain task had 4, 6 and 1 release sites respectively. All 11 had a source argument and a matching replay.

### Which of two original handles did the answer close?

Run `node --test 04-bench/automatic/ownership-choice.test.mjs`. The [pair of histories](../../compiler/bin/model/ownership-choice.mjs) holds the entire committed prefix, claimed call and timed reply fixed. In a two-ticket machine, reversing Arm and Switch after issue changed which **original** ticket the answer closed. Both tickets were present at issue. Even every field and the declared key can agree.

Review records the two paths at `evidence.ownership.choice.witness`. The comparison follows the object through helper validations and its exact stored location between commits. It checks rows and claims before branching, then the actual received event and settlement on each path. The stores reopen before delivery. This is a store test without runner recovery. Either path might be correct. Moving one ticket temporarily and closing the same original does not count.

The separate search has the same limits as the first. It skips cases with only one possible original location per reply and state. Failure to find a pair leaves uniqueness open.

### Which handle supplied this field?

A request can read one ticket, and the only reply can close another. This can happen when both were held at issue, every field agrees and the declared key matches. There need never be a second possible ending.

```gamma
let left = Ticket { label: order }
let right = Ticket { label: order }
send Rack.clear(right.label, timeout: 1s)
enter Busy { left: left, right: right }
```

If `Cleared` closes `s.left`, the [short report](../../compiler/bin/model/brief.mjs) names the two slots. The [probe](../../compiler/src/codegen_ts/field_reads.rs) records the object supplying the selected field, even through a local alias, before it can be confused with another identical object. The [check](../../compiler/bin/model/ownership-field.mjs) compares those reads with the handle traced back from the actual close. It checks commands and state against an ordinary build and reopens the SQLite store before delivery. See `evidence.ownership.fieldSource.witness`. This is a question about which object was used. Two tickets may legitimately cover the same order.

The reverse result needs a separate argument. [Follow every route](../../compiler/src/verify/forward/identity/continuity.rs) to the issuing decision, including stays that moved a handle and retries that could have taken its place. Report only fields that come from the same handle on every possible issue for that close. See `sites[].continuity.fromHandle`. The result is conditional on a close from a fresh start. Unsupported expressions can lose the proof. No example found by the bounded search establishes uniqueness.

Run `GAMMA_OWNER_FULL=1 node --test 04-bench/automatic/ownership-field.test.mjs`. In [96 variants](ownership-field.test.mjs), the test removes distinguishable labels and asks which ticket supplied the argument. It compares the resulting evidence to an independent build with numbered jobs and a notification carrying the closed number. No branch reads the label. Across 752 releases there were 72 programs with at least one mismatch. The check reproduced all 72, including 48 where comparing two histories found nothing. The other 24 had a same-handle proof. Of 11 close sites on the stripped applications, seven gained a same-handle field proof.

### What if both loans look identical?

The [returns example](../auto-holdout/subjects.mjs) sends two `Desk.return_item` requests. When the **second** one succeeds first, which loan gets closed?

| SQLite event | What happened |
| --- | --- |
| Start | Request 1 used `First.a.code`. Request 2 used `First.b.code`. |
| `Filed` for 2 | Closed `First.a` and cancelled 1. Request 3 used `First.b.code` again. |
| Late `Filed` for 1 | No new commit. All six stored tables stayed unchanged. |
| `Filed` for 3 | Closed the loan carried from `First.b` to `Second.current`. |

This can happen even if both codes are equal. The [replay](../../compiler/bin/model/ownership-dispatch.mjs) follows the object that provided each field and its tracked copies inside each step. Between steps it checks which state slot was saved and read. Starting over with equal data, rebuilding the loan or changing the timeout drops the complete explanation. The ordinary build must agree with the observing build on committed rows and adapter calls.

Run `node --test 04-bench/automatic/ownership-dispatch.test.mjs`. An independent adapter labels the two loans and records both closes. The tests also change which field is sent, one claim, a late commit and a source proof. This single fresh launch is recorded under `evidence.ownership.fieldSource.dispatch`. A cancelled write can still have taken effect externally. Overlapping writes remain outside the main control model.

### Does choosing the other reply change which loan closes?

For [this shape of program](../../compiler/src/verify/forward/identity/initial_pair.rs), the compiler can follow both fresh handles for **all starting values**, including identical codes. The two sends each read a field from a different loan. If `Filed` for either initial request commits immediately after launch, it closes `First.a` and sends `First.b.code` again. If `Filed` for that new write commits next, it closes the same loan carried from `First.b` to `Second.current` and enters `Clear`.

This proof requires straight-line handlers, fresh constructors, two unkeyed writes to one operation, one data argument each and consecutive successful decisions. It says which handle supplied the field. It says nothing about which object a remote desk actually processed or whether the timeout durations match.

Run `node --test 04-bench/automatic/ownership-initial-pair.test.mjs`. An independent labeled build exercises 16 variants with each initial answer first. In a separate version a timeout swaps the saved loans. The later `Filed` then closes the other loan. This explains why the proof in `requestSources.releases[].initialPair` names the order of events.

### Which request fields match?

A job can also [change slots](handle-movement.test.mjs). Run `node --test 04-bench/automatic/handle-movement.test.mjs`. After moving the job out of `left` a test for an empty `left` enables a write. SQLite queues one command, TLC finds the write and the inspection reports a maximum of one. A second example passes through a required state before the move. A helper obscuring that transfer stops export. The same test file distinguishes an empty optional field from `Some(None)` where `None` belongs to the inner job type. The latter exposed a [false zero bound](../../journal/2026-12-16-one-none-too-many.md) even with a valid Lean certificate.

[Identity checks](keyed-close.test.mjs) use the scheduler and payout without contracts, two jobs with the same type, a repeated event and a worker that restarts. [One declaration](../../compiler/README.md#which-job-finished) relates the saved field to the request. A retry with another ID and an intervening swap fail during compilation. Editing the saved subject or the handle in SQLite rolls the reply back. From the root after building, run `node --test 04-bench/automatic/keyed-close.test.mjs`.

With the original declarations, `--automatic` tries every matching pair of direct scalar fields up to a limit of 256 per reply. Seven of eleven reply kinds that can release a job in the stripped corpus have a direct match. [Six payout replies](release-identity.test.mjs) preserve a payment ID with a literal suffix. Two of those also have a direct match, covering eleven distinct reply kinds in all. Changing just `":budget"` to `":compliance"` changes the inferred equation for pass, failure and cancellation. A fresh start alone gives no reason to prefer the original spelling. The [experiment](../../journal/2026-12-16-the-label-on-the-job.md) also shows how a stored edit can escape an inferred check.

The [96-program experiment](keyed-matrix.test.mjs) varies the request, job, later swap, retry, entry and close. Across 752 SQLite releases, 72 programs closed the wrong job at least once. Adding the key rejected all 72 and accepted the other 24. [Imported types](keyed-import.test.mjs) and aliases keep the same check.

[Remove the key](release-matrix.test.mjs) and the compiler can still suggest which fields to compare. On these 96 programs `review`'s search reproduced all 72 mismatches with synthetic inputs. The separately instrumented observer confirmed the attempt, request argument, saved value and event order. There were no suggestions in the other 24. In this matrix the graph itself had unrelated problems. A final ignored timeout can stall 64 variants. The others allow two outstanding closes on one route, giving `E0804`. The field witnesses still apply on the specific accepted histories. [Additional tests](release-risk.test.mjs) cover cases where a difference in source expressions cannot be reproduced. A warning can be mistaken. Only an explicit key makes the comparison compulsory.

Run `node --test 04-bench/automatic/release-risk.test.mjs 04-bench/automatic/release-matrix.test.mjs`. The [replay](../../compiler/bin/model/release-witness.mjs) compares the job at the actual `close` in a temporary build with an accepted request in an ordinary build. The two stores must commit the same state, outbox, deferred queue and timers. Invert a branch, shadow an input or compute a handle locally. The observed job changes accordingly. A false branch, a rejecting guard or a changed attempt counter in only one database cannot give a confirmed mismatch. Two branches with `close` on the same line now have distinct locations. The tests require the exact branch to execute even when both close the same variable.

The [144-program matrix](release-guards.test.mjs) tries a second request after a local input or a lookup reply changes the saved address. It varies when the change occurs, whether a local hides an earlier binding, and which branch establishes equality. The compiler recovers 20 direct and 20 fixed-prefix relations. Across 720 SQLite releases, 104 programs have at least one disagreement. Review shows 52 direct field mismatches. For the other 52, two histories close the same handle value with different request bodies. A separate test emit confirms both histories in SQLite. Some variants deliberately issue overlapping requests. Their source checks and examples remain separate from the control model's refusal.

Run the matrix after building the compiler. Optionally set `GAMMA_RELEASE_BASELINE` to the path of a second compiler binary that supports `verify --automatic --json`. The same fixtures yielded zero relations with `24fa7ea`. Only the current build executes the SQLite oracle. The paired search caches at most 16 candidate histories per close and tries 16 paired database replays in total. A single observed close gives no general identity rule.

```sh
node --test 04-bench/automatic/release-guards.test.mjs
node --test 04-bench/automatic/keyed-matrix.test.mjs 04-bench/automatic/keyed-import.test.mjs 04-bench/automatic/lineage.test.mjs
node --test 04-bench/automatic/release-risk.test.mjs 04-bench/automatic/release-matrix.test.mjs
node --test 04-bench/automatic/release-identity.test.mjs
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma
```

A [text and shadowing check](release-text.test.mjs) starts with ten programs. Its optional matrix varies 13 text expressions, ten updates and which side carries the prefix or suffix. Repeated names occur inside guards, helpers and nested blocks. Every variant allows overlapping calls, so the control model refuses with `E0804`. The check compares the ordinary SQLite claim to the saved job immediately before `close s.job`.

In 260 variants, 12 direct and 84 derived equations agreed with all 5,760 sampled closes for those programs. Another 64 programs broke the proposed equation on an actual execution and received no proof. The other 100 exercised expressions outside the selected templates. They received no equation and no execution verdict.

```sh
node --test 04-bench/automatic/release-text.test.mjs
GAMMA_RELEASE_TEXT_FULL=1 node --test 04-bench/automatic/release-text.test.mjs
```

## What has to happen first?

Run `node --test 04-bench/automatic/history.test.mjs`. The [history pass](../../compiler/src/verify/coverage/automatic/history.rs) keeps the minimum count of each event handled on every path into a snapshot. A required event has a positive minimum. In a dispatch example, one edit drops the second confirmation. Both releases require `Confirm`, but the minimum falls from two to one for both the request and terminal. It treats the current handler as a prerequisite for its own sends. A deferred arrival counts only when handled. The [controls](history.test.mjs) include a submission that bypasses an earlier unlock while leaving the write itself alone.

Of 51 reached operations, 25 have at least one required handler. Every modeled request to pay in [full payout](../exp2-payout/payout.gamma) requires approval and passes from both checks, including retries. Every path into `Paid` comes from a bank answer or a positive lookup. A positive answer for an earlier round would satisfy an unqualified “seen before” test. The result does not establish freshness or validate an external answer.

All three models with live linear obligations have a way to reach zero from every snapshot, yet each admits a fair path that never empties them. For example a caller can stop submitting work, or the environment can keep returning timeouts. The diagnostic concerns the count being nonzero. It cannot identify which individual job is still owed.

### How many different people does that take?

Run `node --test 04-bench/automatic/repeated-caller.test.mjs`. A model that requires two counts can still accept the same count twice. The [caller check](../../compiler/bin/model/repeated-caller.mjs) finds operations and endings requiring multiple handled events of one kind. It tries equal data with fresh IDs and redelivers the first ID as a control. The ordinary SQLite runner keeps its executable guards.

On the [25 programs](../auto-holdout/fresh/README.md) the two examples accepting the same badge or the same reviewer showed up. Two counts queued a post for 100 units. Two reviews could give any of the three decisions, depending on the repeated score. Redelivery of the initial ID made no progress. The [tests](repeated-caller.test.mjs) reopen the store at every input and reverse the ID control.

The search allows six submissions at time zero and 128 scenarios. It needs a caller payload and no local peer. It stops at the first queued request, deferred event or terminal. A missing witness establishes nothing. Even two different badges would not establish two different people.

## Which values agree?

Run `node --test 04-bench/automatic/lineage.test.mjs` after the setup above. On the 22 programs, 63 of 78 top-level arguments to operations are [fixed expressions](../../compiler/src/verify/forward/lineage.rs) over instance inputs and constants. Four more copy one or more incoming event kinds. Eleven have other sources, including composite records that mix the two. Nested fields are reported separately. Timeouts and cutoffs are outside this count.

In [Payout](../exp4-payments/payout-v2.gamma), the approval service, post, lookup and ledger entry all get the same computed order. The post also takes the permit from a granted reply. The ledger posting ID comes from either a successful post or a successful lookup. Swapping payee and operation in the post loses the order equality while preserving gross. Replacing the permit with the payee changes its source. [The controls](lineage.test.mjs) also check actual changes in generated commands.

The [SQLite cross-check](origin-execution.test.mjs) runs four input combinations on each of 22 small programs. On 86 commands it checked 240 stable values, 272 copy sources and 36 equalities against the actual queued data. The other two cases queued nothing. Run `node --test 04-bench/automatic/origin-execution.test.mjs`.

Changing all four calls to agree on the wrong order would preserve the equality. A constant ID is also stable. A stable field can still be a poor key. These facts permit a review of the implemented relationships without having to predict them first. They give no authority to the component that supplied the permit.

## Which clock is running?

Run `node --test 04-bench/automatic/timing.test.mjs 04-bench/windows.test.mjs`. The [timing analysis](../../compiler/src/verify/coverage/automatic/timing.rs) inferred six days for payout and one reused timestamp for the scheduler. An eight-day edit still used one fixed window. Only the supplied six-day check objected. Refreshing a cutoff on retry lost the equality. A renamed field still carried the timestamp after a restart.

Of four comparisons to an entry timer, only appointments had a provable common offset. The two scheduler checks and payout's retry wake compare against an older deadline. Five combinations of timer and command could retire a pending call. In [Pi](../exp7-pi/driver/deadline.gamma), both orderings ran on SQLite. An alarm scheduled for 30 milliseconds need not run before a reply to a call with a five-second timeout.

## How many times can this happen?

[The counter](../../compiler/src/verify/coverage/automatic/requests.rs) works on each operation separately. Count initialization. A step that inserts a fresh command costs one, even if a new attempt replaces the same operation. A cycle with such a step gives arbitrarily many sends. Otherwise collapse each strongly connected component and work backwards to find the largest remaining count. A path attaining that count establishes tightness. Prefixes can stop anywhere. An infinite loop need not be fair to allow arbitrarily many finite repetitions.

The [controls](requests.test.mjs) make the fifth permitted payment into six by changing the guard. They also reset the attempt number to one, removing the finite bound entirely. No assertion identifies a payment, retry field or intended limit for the compiler. The Rust controls independently explore a product of snapshots and counts over all reachable three-state graphs with missing, free and charging edges.

On the fixed corpus, 51 operation/program pairs included 22 remote writes, 26 reads and 3 local transfers. Twenty-six pairs have no finite bound in the graph. Eight write pairs in five files can issue the operation again after an uncertain answer. The question worth asking then is whether these are the same job and what the recipient does with a repeated request. The control graph cannot answer that.

The [independent reader and Lean proofs](bounds/README.md) recompute which actions add work from the raw graph and generated model. Lean checks a path attaining each finite maximum and proves that every path respects it. For an unbounded operation, Lean proves there is a path exceeding any given count. The model can admit impossible input values, so a repeatable loop here still needs a concrete explanation.

### Could a saved track have zero duration?

The radio program accepts lengths from 12 through 1,200. A model that
allows every natural number as a caller input loses the lower bound.
It can even give a negative capacity to a track that must have two
seconds left for solo audio.

The [compiler](../../compiler/src/refine/scalar/induction/evaluations.rs)
keeps the necessary integer conditions on a validated caller payload
in `inputNumbers`. The [store](../../runtime/src/sqlite-store.ts)
validates incoming events, including those replayed from the deferred
queue. A nested value contributes its condition only when all its
enclosing selectors are active. Unsupported predicates are omitted.
A reply, timer, launch, earlier state or parent record predicate
supplies no extra premise here.

The [final proof](../../compiler/bin/model/induction.mjs) separately
asks if a valid input could violate the proposed premise, without
assuming a previous state fact or a particular exit. Saved bounds
have to follow from **every write**, including initialization. The
[threshold search](../../compiler/bin/model/numeric-thresholds.mjs)
can use spare objectives to suggest large endpoints. An optimizer
result alone adds no fact.

```sh
npm run build:compiler
node --test 04-bench/automatic/induction-inputs.test.mjs
node 04-bench/automatic/induction-input-audit.mjs
```

The [audit](induction-input-audit.mjs) reruns the 17 certificates,
compares 459 length probes against the actual admissions and submits
459 publications. Every version proves both duration endpoints for
all three cuts and that each fade is between zero and ten. The
[negative controls](induction-inputs.test.mjs) change the suggested
premise, bypass the validator in a test host, and send a missing
option containing a type with no valid value. The result relies on
the ordinary generated validator being used.

### How can a weaker bound survive?

Fill a twelve-place window by pushing one number at a time. Each push
moves the earlier numbers along by one place. If a number can reach ten,
the claim that every place holds at most nine must eventually go. A
weaker claim that every place holds at most ten can survive. One changed
digit in the cap makes the stronger claim true again.

The [search](../../compiler/bin/model/induction.mjs) can leave the weaker
bound out of a premise that already includes the stronger bound. It
still asks both questions. A fresh Boolean constrained to equal the
entire premise lets several questions share it. Each round rebuilds the
premises after dropping invalid claims. Every survivor must still pass
the final induction proof. Run `node --test 04-bench/automatic/induction.test.mjs`
for the [window, interrupted search and second solver run](induction.test.mjs).

## What stays true across any number of steps?

A conjecture is a candidate fact about a state. During the search, an inconclusive answer or a solver timeout after some decisions can [drop unresolved candidates](../auto-holdout/pocket/README.md#one-unresolved-guess). Every surviving fact must pass the same final induction proof. See `stats.unresolved`. A missing or incomplete certificate leaves the proof open. If only the program digest is available, independent checks can still test a request calculation against that build. The [quota example](scale-law.test.mjs) exceeds the state budget while retaining independently checked field equations.

Run the following commands with [Z3 on PATH](../../scripts/README.md#tools). No expected number appears on the command line.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out "$out/attempts"
z3 "$out/attempts/current/induction.smt2"
node --test 04-bench/automatic/induction.test.mjs
```

The [payout](../exp2-payout/payout.gamma) saves a number called `attempts`. In `Paying`, `Reconciling` and `RetryWait` that number equals the total times this fresh instance has queued a payment. In `RetryWait` the number lies between one and four. At every step, at most five payments have been queued. Changing the retry guard to six changes the answer to six. Assigning `attempts: 1` on retry loses both the equality and the upper bound. Only a separate requirement can say that five is the intended maximum.

[The compiler](../../compiler/src/refine/scalar/induction.rs) describes every path to a successful decision using symbolic inputs. Unknown conditions admit both branches. A missing value cannot establish an equality. [The inference pass](../../compiler/bin/model/induction.mjs) starts with guesses about states, scalar fields and counts. It drops every guess contradicted by initialization or by any transition from the remaining guesses, revisiting dependents. This is a form of [Houdini inference](../../02-studies/automatic-verification.md#checking-many-guesses-together). The final check starts over with the retained facts. `sat` means some abstract initial step exists. `unsat` means no initial or later step can violate that conjunction. Both answers are required. The [tests](induction.test.mjs) corrupt the SMT postcondition and the reported count separately.

[Numeric proposals](../../compiler/bin/model/numeric-thresholds.mjs) try up to 256 optimization objectives. A condition `n + 17 > 2912` suggests 2,896. A bound on a sum and a ceiling on one input may also imply a floor on the other. After the first proof, another pass can use earlier saved facts. Each new state candidate goes back through all incoming transitions. The final proof file contains no optimization commands. Timeouts and limits can leave useful numbers out.

Run `node --test 04-bench/automatic/numeric-thresholds.test.mjs`. The [tests](numeric-thresholds.test.mjs) include a payout variant with a 2,912-attempt limit and a reset that breaks the argument. In 30 smaller variations, a separate calculation agreed with all 2,142 SQLite starts near the boundaries. All 36 tested endpoints occurred. Add an input validator requiring `n > 4000` and a handler that tests `n > 2912`. It is still true that passing requires at least 2,913, but a caller cannot reach that endpoint.

This argument allows more inputs than the real program can accept. It neither guarantees that a decision succeeds nor establishes that a state can actually occur. With the oral-presentation threshold raised to 999, the finite graph still reaches `Oral` and the source proof rules it out. Missing results remain open. An additional `withSingleReply` bound relies on a specific dispatch rule. The [parallel decision](../exp7-pi/driver/parallel.gamma) issues `Api.next` on every `Api.fast::Ready`. Calling that decision twice with the same reply issues two requests. The SQLite store delivers the reply once.

The scalar analysis follows local helpers that return records. In the [weighing test](induction.test.mjs), both alternatives copy the same incoming weight. Updating just one of them changes the saved weight on one input and invalidates its equality. Each call evaluates the arguments in the caller's scope. It then starts a fresh scope for the helper, including any local bindings. The compiler keeps scalar types alongside request fields because it encodes strings as equality classes and numbers as integers. Identical encodings do not imply an equality across these types. Opaque fields and large expansions can lose information.

The [corpus comparison](bounds/README.md) starts each proof without the graph. Of 25 finite graph maxima, 24 matched a direct upper bound and one matched with single delivery of the relevant reply. The 26 remaining graph loops had no finite source bound here. A loop in an approximate model can be spurious. On the same 22 programs the [independent evaluator](../../compiler/bin/model/invariant-samples.mjs) compared 303,780 facts across 89,093 generated decisions, including 3,965 immediate deferred replays. It found no contradiction. The compiler, scalar translation and solver remain trusted. Recovery, migrations, provider behavior and external commits need separate evidence.

### Can we reach the sixth payment?

The [replay](../../compiler/bin/model/replay-commands.mjs) compares every issued command with the saved rows, the complete group of claims returned by SQLite and the calls the adapter actually saw. A claimed sibling can be cancelled before the handoff. The comparison covers each step of one scripted boot, including requests that have already settled. Run `node --test 04-bench/automatic/source-claims.test.mjs` to change the timeout in the group and, separately, on the adapter's private copy. The two controls require distinct diagnostics.

Run `node --test 04-bench/automatic/bound-replay.test.mjs`. The comparison needs just the two programs. The [tests](bound-replay.test.mjs) remove owner requirements, then either increase the retry threshold or reset the stored attempt count on every retry.

Use `--brief` on the two files to see the previous ceiling and the observed count together. A shared input can end one run before the extra write in the other. For the broken counter you should see

```text
Bank.bank_payout · Previous code allowed at most 5 queued. Candidate queued 6 in SQLite by 75s.
After Bank.bank_lookup::NotFound at 70s, the previous run stopped in NeedsReconciliation. The candidate entered RetryWait.
```

The [formatter](../../compiler/bin/model/bound-replay-text.mjs) also reports a surviving source or [clock limit](#does-the-deadline-limit-retries-if-the-counter-breaks) for that operation when available. A candidate-only replay cannot settle which shared input caused the difference. A model-only maximum is labelled separately.

After both edits the [search](../../compiler/bin/model/bound-replay.mjs) found the same concrete difference. In two fresh SQLite instances, the fifth negative lookup, 70 simulated seconds after startup, puts the previous program in `NeedsReconciliation` and the candidate in `RetryWait`. This is the first visible change after 18 common inputs. The new program queues a sixth payment at 75 seconds and a sixth lookup at 85 seconds. The latter row is still pending when the search stops.

The solver supplies an upper bound. The control graph supplies a promising event sequence. If it has a repeatable segment that issues requests, the search can unroll it. The [independent count](../../compiler/bin/model/bound-replay-store.mjs) includes settled and cancelled attempts in SQLite. A sample that exceeds an old number in just the new build is weaker than an observed change under the same inputs. A count above a reported bound for the **same** build stops the review. A model loop can be impossible to replay. This search tries four methods, at most 48 steps, 2,048 input candidates and eight candidate database runs per method. It excludes crashes and local peers. It cannot count what a remote recipient applied.

### Can this expression fail?

In the same directory, replay `z3 "$out/attempts/current/evaluations.smt2"`. Expect `unsat` and check the preceding `induction.smt2` as well. Run `node --test 04-bench/automatic/evaluations.test.mjs` to try reversing the order of checks, breaking a guard and corrupting a certificate.

`n == 0 || 17 / n == 1` can safely evaluate the division. The second operand only runs with a nonzero divisor. Put the division first and that argument disappears. The [compiler](../../compiler/src/refine/scalar/induction/evaluations.rs) emits a question at the expression itself. The [proof](../../compiler/bin/core/questions.mjs) uses previously established state facts, validated scalar inputs and earlier branches. A later choice or a successful return cannot justify an earlier calculation. Each integer intermediate must fit the runtime's exact range. A timeout must also lie between 1 and 2,147,483,647 ms.

The first 245 checks missed an entire class of rejections. A valid subtraction can produce a value that its destination forbids. For instance a machine can save `n`, later build a record with `delta = n - 17` and enter a state requiring a nonzero delta. The failing input belongs to startup even when the failing event has no payload. The [tests](evaluation-validators.test.mjs) check the rejected SQLite commit at 17 and controls where the draft is repaired or the optional field is absent.

Run `node --test 04-bench/automatic/evaluation-validators.test.mjs` and `node 04-bench/automatic/evaluation-audit.mjs` with Node 24, dependencies installed, TLC, Z3 and the built compiler. The [independent inventory](evaluation-audit.mjs) traverses generated TypeScript and its runtime schemas. It identifies 329 event and destination occurrences in the 22 stripped programs. The previous compiler lacked labels for 88. The [destination checks](../../compiler/src/refine/scalar/induction/validators.rs) now cover all 329 with a corresponding question or explicit unsupported result. A matching label alone cannot validate the formula. Several operations may share a label.

The 330 reported questions include 301 proved safe, 14 conditional on clock headroom, nine conditional on string length and three excluded. Three scheduler increments remain open in source. [Two epoch checks](evaluation-projections.test.mjs) now follow the successful case of the imported approval helper. Treating a joined string in its guard as arbitrary still lets the verifier check the other fields of the result. Counts are per question and can repeat a line on different branches. They cover selected successful handler prefixes. Owner rules and unrecognized source patterns require separate checks. [Public views and migration](#could-reading-an-old-value-fail) have a separate input domain.

[String concatenation](../../compiler/src/refine/scalar/induction/text.rs) needs room for intermediate results, too. For the longest string used by this expression, let `L` be its length in UTF-16 code units. The compiler finds a bound `fixed + copies * L` and checks it against the running Node build's `MAX_STRING_LENGTH`. For instance the sample approval expression uses five literal units and two variable strings. The bound on each variable is sufficient and can be conservative. Literal strings alone can be checked outright. Contents remain unknown. This does not bound JSON size, memory use, or the cost of a later operation.

Run `node --test 04-bench/automatic/evaluation-text.test.mjs`. [128 SQLite launches](evaluation-text.test.mjs) check Unicode, aliases, conditionals and repeated arguments. Relax the length assumption by one and Z3 finds a violation. An integer addition in a discarded argument still fails. One expression can require both a clock margin and a string bound. Read both fields.

[Earlier requests](../../compiler/bin/model/evaluation-queues.mjs) put open questions in perspective. A scheduler increment can overflow only after at least 9,007,199,254,740,992 calls of `ChildRuntime.run_child` were queued in this instance. This counts all earlier committed requests, including cancelled ones. It makes no assumption that the adapter received them. The optimizer proposes a minimum for up to 16 combinations of a question and a counter tied to a saved field. Only a separate proof excluding a smaller counter yields `requiresQueued`. The decimal string preserves counts beyond JavaScript's safe integers. The bound is necessary. It can be too low or unreachable. The three scheduler results carry `outsideStore: "attempt-id"`. Starting at one and keeping the [next unused ID representable](../../runtime/README.md#what-happens-at-the-last-request-id) leaves fewer IDs than the proved minimum. SQLite can stop at allocation, but cannot reach those three arithmetic failures in a fresh instance. They stay open for the mathematical machine with unbounded allocation.

Run `node --test 04-bench/automatic/evaluation-queues.test.mjs`. In an independent meter, the fourth request suffices. Only the first three get cancelled. SQLite rejects the calculation and retains exactly those three rows plus the pending fourth one. [Changing the counter](evaluation-queues.test.mjs) can remove the bound and changing the trigger moves it from four to 38. Raising either proved threshold by one fails the certificate check.

### Could reading an old value fail?

Run `node --test 04-bench/automatic/evaluation-snapshots.test.mjs` and `node 04-bench/automatic/evaluation-audit.mjs` after building the compiler. The [snapshot checks](../../compiler/src/refine/scalar/induction/snapshots.rs) start again from each declared input domain. No assumption about values saved in fresh runs of the current release is available.

Across 22 programs, the [independent inventory](evaluation-audit.mjs) found two calculations in public views, one directly in a migration and three calls to a migration helper. With complete return validation there are also 64 generated checks of view results. The 43 snapshot questions gave 12 unconditional checks, six string limits and 25 open fields across five repair states when reasoning from primitive inputs alone. The library needs room for `Held for ` or `Issued to ` in front of a patron's name. Four old payout states need room for `payout:` before the request.

In the [negative control](evaluation-snapshots.test.mjs), startup always returns four. Both versions accept a stored zero. Two divisions and a positive return type can still fail on that input. A guard on each division and a positive fallback close all three checks. This establishes neither that zero occurs on a given installation nor that the fallback is the public answer the owner wants.

### Can the reader tell when it is finished?

`gamma review 04-bench/exp4-payments/payout.gamma` can tell a client to use `v2.status`. Both `"Pending"` and `"Posted"` mean the job is unfinished. The ledger still has work to do in the second case. The same client reading `v1.status` sees only `"Pending"` until completion.

The [check](../../compiler/bin/model/view-completion.mjs) compares every unfinished state to every terminal result of **one version at a time**. Each pair needs a difference the checked view must return. A literal text, Boolean or constructor tag can settle the question. Different pairs can require different fields. The complete patterns live under `currentExecutions.viewCompletion.versions`. A missing value matches anything. For a terminal match, all constructors must agree with the executable type. Each sampled read is compared with its pattern.

With and without owner contracts, eleven of the 22 programs had views and both kinds of state. Ten of 13 versions separated all pairs (97 comparisons in total). Three have an unresolved pair. The check covers successful reads of typed states, including unreachable states. It says nothing about how soon a ticket finishes or whether the answer is the right one.

Run `node --test 04-bench/automatic/view-completion.test.mjs`. The [independent comparison](view-completion.test.mjs) enumerates the concrete Boolean answers for 6,561 tables with missing fields. In one executable program two fields together distinguish completion even though each field alone looks the same on both sides.

### Can the program actually store that answer?

The [print desk](../exp6-first-use/print/main.gamma) computes its last answer from the spool's reply. View literals alone leave its completion ambiguous. The [second check](../../compiler/bin/model/view-completion-fresh.mjs) uses each assignment that could store the text returned by the view. It can now separate a fresh print job's three unfinished labels from `"Queued"`, `"Conflict"` and `"Cancelled"`. It makes no claim for older stored tickets.

The compiler identifies direct copies into a Boolean or text answer, including a record field. Z3 tests each label and all remaining strings, once for unfinished writes and once for terminal writes. Both groups must have a possible answer. A possible overlap, missing assignment or missing solver answer leaves the question open. Overlap alone cannot establish an executable collision. A `writes` result under the relevant `viewCompletion.versions` entry includes both sets and a replayable `proof` with `--out`.

Run `node --test 04-bench/automatic/view-completion-fresh.test.mjs`. The [checks](view-completion-fresh.test.mjs) compare 81 label tables with 324 executions. An arbitrary shelf name can overlap with `"Collected"`. A decision excluding that name makes the proof go through, even with infinitely many other possible shelf names.

### Can the same answer mean still waiting and finished?

`gamma review compiler/starter/machine/main.gamma --brief` reports `"Collected"` after an arrival and after pickup. It changed the earlier shelf name to `"Collected"`. The [parcel task](../../compiler/starter/main.gamma) can likewise report `"Printing label"` while waiting for the printer and after the printer replies with that text. The shipped [adapter](../../compiler/starter/adapters.mjs) prefixes its labels. The second example uses the full declared interface.

The [search](../../compiler/bin/model/view-ambiguity.mjs) revisits up to 96 short histories and tries changing one typed input at a time. It compares a complete view version with itself on the same job. In `currentExecutions.viewAmbiguity.questions`, `at` selects the earlier read and `allVersions` says whether every other version also agreed. Each history must run in fresh SQLite, including guard checks, command and claim matching, and any deferred replay. Each read sees a committed state. The stored completion flag has to change.

Run `node --test 04-bench/automatic/view-ambiguity.test.mjs`. The [tests](view-ambiguity.test.mjs) also call the generated ticket API, reopen the service after printing, add a second view with a completion flag, and rule out an example by rejecting one reply. A matching answer is a question for callers. Absence of one in this search is inconclusive.

### Can two completed jobs look the same after different work?

Run `gamma review compiler/starter/main.gamma --brief`. The same submission in two separate stores ends with `"Cancelled"`. On one run a caller cancels before any write request. On the other the adapter accepts a write and replies `Printed("Cancelled")`. The declared service interface permits that label. The bundled adapter produces different labels.

The [comparison](../../compiler/bin/model/view-terminal.mjs) asks whether **every** public version agrees between a caller ending and a directly handled ordinary write reply. It compares the entire submission and every visible field. A report needs actual SQLite commits, no write queued in the first history and a matching adapter call and settled attempt in the second. Look in `currentExecutions.viewAmbiguity.terminals.example`. The search tries up to 48 pairs, 96 answer proposals and 12 store runs. It cannot certify the recipient's effects.

Run `node --test 04-bench/automatic/view-ambiguity.test.mjs`. A completion flag leaves this example intact. A result type with separate cases for `Stopped` and `Label(String)` lets the view distinguish those cases, even if the printed text is `"Cancelled"`. The controls also exercise a reply guard and the generated public API.

### Can a reply rule exclude the overlap?

A ticket says `"Pending"` while the desk looks up a card. Two different replies can supply a final string. If the program already rejects `"Pending"` on **both** routes, [an additional check](../../compiler/bin/model/admitted-replies.mjs) can prove the remaining answers distinguish completion. A guard on the card's owner instead of its label leaves the collision possible.

The rule-free model and its view results stay separate. For each handled remote reply, the second check uses the actual admission test for that operation, the request it must have accepted and the fields of the incoming answer and immutable context. Where available, the [request alternatives](../../compiler/bin/model/request-alternatives.mjs) restrict the body to values the program could have sent. A failed rule applies only to its own occurrence. Every check has its own solver variables. Text literals are renumbered consistently across the whole program. Joins in rules and local peers are outside this pass.

In `currentExecutions.viewAmbiguity.guarded` look for the linked fields, `versions` and a fresh SQLite `sample`. A readable conclusion in the text also requires a successful example through a guarded reply. Accepted results say nothing about the service's ability to supply one. Banning all replies can strand the caller. [A separate check](upgrade-guards/README.md#can-any-ordinary-reply-pass-for-this-request) can find a particular request for which every ordinary reply is refused.

Run `node --test 04-bench/automatic/admitted-replies.test.mjs`. The [controls](admitted-replies.test.mjs) try two independent predicates across 16 programs. Of 128 calls through the public API, 104 completed and 24 were refused. The proof separated exactly the one program that excluded the overlap on both alternatives.

### Can a caller recognize the last answer?

On a fresh payout, `"Paid"` is a final answer. On the [parts counter](../depot/packet/baseline.gamma), `"Filed"` is final and `"Third count"` is still waiting. A stable saved result and a way to tell that work is finished are two separate properties.

```sh
npm run build:compiler
compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --out /tmp/payout-finish
node --test 04-bench/automatic/final-reads.test.mjs
node --test 04-bench/automatic/final-reads-lean.test.mjs
```

Set `LEAN` to the Lean 4.22.0 executable if needed. See `evidence.finalReads`. The [checker](../../compiler/bin/model/final-reads.mjs) takes the complete public answer for each state and checks terminal entry and dispatch in a fixed build. If a field has literal labels across all branches and the final set excludes all live labels, a caller seeing a final label knows that this instance has finished. Even one matching branch, an arbitrary string from the caller or a failed read can remove that conclusion. A given label may be unreachable.

In the [worker model](FinalReads.lean) terminal entry retires existing work and admits no new work. For the same build, view and uninterrupted database history, later ordinary inputs and reopens keep the saved revision, state and complete listed answers. A fresh event ID may still be consumed. [Managed SQLite replays](../../compiler/bin/model/final-read-run.mjs) try abandoned writes, late replies, expired timers, fresh and duplicate caller IDs and creating the same instance again. See `replay.unobserved` for terminals without samples. These runs use simulated adapters.

One owner, validated rows and the managed dispatch, rollback and reopen rules are assumptions. [Controls](final-reads.test.mjs) show why changing the host, altering a row or migrating the instance can change an answer. Keyed task admission and local queues require separate evidence. The check says nothing about reaching completion or what a recipient kept.

### Can the entire public response be read?

A museum loan enters `Referred` with a peak humidity of 61. Its card displays the phase, custodian and excess over 60. The original returns 1. Reverse the subtraction and the stored loan and phase are unchanged, but a negative excess fails validation. Even a reader interested only in the phase gets no card.

```sh
compiler/bin/gamma review 04-bench/auto-holdout/museum/loan.gamma
node --test 04-bench/automatic/read-safety.test.mjs
node 04-bench/automatic/reply-coverage-audit.mjs $(git grep -lE '^(machine|task) ' 7c2652e -- '04-bench/*.gamma' 'compiler/starter/*.gamma' | sed 's/^7c2652e://')
```

`evidence.readSafety` starts with the [whole generated view](../../compiler/bin/model/read-safety.mjs), including the dispatcher and return validator. Check every declared state, even ones the current search never reaches. The [structural check](../../compiler/bin/model/read-structure.mjs) follows stored types, helpers and every constructor. Arguments, eager intermediates and results each have obligations. For arithmetic, [ask Z3](../../compiler/bin/model/read-calculations.mjs) whether an active operation can fail. Disjoint string leaves can use the fact that the original SQLite envelope already fit in a single JSON string. A repeated leaf needs another bound. Unsupported forms stay open.

On the 50 sources at `7c2652e`, 35 have public views. All 37 view versions passed across 209 state arms with 638 validation checks and seven arithmetic scripts. [Joining by build and view](../../compiler/bin/model/read-results.mjs) covers the whole read for all 466 answered fields, representing 265 distinct state, reply and view combinations. The sprint contributes 12 fields and four combinations beyond the [original audit](#can-two-checks-answer-the-same-question). Local delivery is distinct from a remote commit.

Assume fresh validated data from this build, the same Node string limit, enough resources, a working store and a valid ticket and owner. Trust the generated expressions, validators and solver. This covers evaluating and validating the generated response. A host can still render the wrong thing, a database can be unavailable and a readable value can be wrong. A proof that stays open does not by itself establish a failure. The [tests](read-safety.test.mjs) include both a real failed read and a second view that stays readable.

### Which values are on the screen?

```sh
compiler/bin/gamma review 04-bench/exp4-payments/payout.gamma
node --test 04-bench/automatic/read-safety.test.mjs
```

The public receipt and the ledger entry are strings. In the detailed review `Paid` shows `receipt = Some(saved.value.posting)` and `entry = Some(saved.value.entry)`. Here `saved` names the state being read. A decision rule above it can have a different starting state.

After [checking the entire read](#can-the-entire-public-response-be-read), preserve the [expression for the result](../../compiler/bin/model/read-formula.mjs). This includes nested constructor cases, constants, copies, arithmetic, text and helper results. Compare it with a fresh generated dispatcher on up to eight validated inputs per state. The [full review](../../compiler/bin/model/read-answers.mjs) shows the mapping only if every state has a checked read and a matching example. An actual discrepancy fails review. `evidence.readSafety.versions[].arms[].evidence` retains the formula, count, example and digest. An expanded result over 512 units of structure or 32,768 characters of names and literals can lose its formula while retaining a read proof.

The [audit above](#can-the-entire-public-response-be-read) checked 209 expressions in 37 views with 936 generated examples. The examples may be unreachable. The result still trusts expression lowering. Separate SQLite runs check a stored 53 displayed as 53, 1 or 17 after division by three. All three are valid natural numbers. Choosing which is owed to a customer requires independent evidence.

### Is the ticket actually displayed?

[Two versions of the compressor shop](../exp9-field-recalls/README.md#reading-the-same-22-edits-again)
both save `Ticket/雪` on notice 7. Only the first displays it.
On the other, `--decisions` now shows

`Ready · v1 = ("No orders" if saved.latest = 0, else "Order on file")`

A public read can choose a saved string or literal, compare it with
another string and use the result to guard a calculation. In
[the read proof](../../compiler/bin/model/read-calculations.mjs)
all literal strings share the same table. An input can equal one of
them or be another value. A selection keeps its text type. A joined
string still needs its own length bound. An unsafe subtraction on
a selected branch keeps the whole display open.

[The tests](read-safety.test.mjs) check the committed state and
the actual view under both edits. They also reverse a condition,
alter a generated answer and test empty, numeric-looking and Unicode
strings. Run the two commands below from the repository root.

```sh
node --test 04-bench/automatic/read-safety.test.mjs
out=$(mktemp -d)
node 04-bench/exp9-field-recalls/recipe.mjs export "$out/inputs"
compiler/bin/gamma review "$out/inputs/de46.gamma" --decisions
```

The [public response audit](reply-coverage-audit.mjs) now supplies a
checked formula for all 242 state arms in the 55-program inventory,
1,194 in 189 compilable historical inputs, 69 in the recall trial
and 112 in the cue trial. Two historical inputs fail static checking.
The suites overlap. A formula for reading a given state does not tell
us which state is visible after a reply replays its inbox.

### Can a customer read a completed ticket?

A task accepts a quantity between 0 and 1,000. Its only public view computes `100 / (amount * 3 - 1233)`. A service response can commit a result of 411. The next status read divides by zero. A job with no remaining work can still be unreadable.

[Try a read after commit](../../compiler/bin/model/view-replay.mjs). Starting from an unresolved view calculation, Gamma connects the saved inputs to incoming decisions and asks for a candidate path from startup. A read can fail the review only after a guarded path commits with the expected states, requests and settled claims, a second build raises the same error outside the transaction, and the state still exists. This distinguishes a read failure from an exception that rolled back the decision. The view may contain several calculations.

Run `node --test 04-bench/automatic/view-replay.test.mjs`. The [tests](view-replay.test.mjs) submit and read all 1,001 quantities in two versions through the generated service. Only 411 failed. Changing 1,233 to 1,234 avoided the exception in all those runs. Other controls prevent that value from reaching storage, block creation with an executable rule, fail before commit or fail only on a second public view of a live instance.

A failure blocks one-file inspection and release comparison. The search tries up to 48 paths of at most nine decisions each, with at most 256 actual decisions and eight SQLite replays. Simulated clocks and replies, direct decisions without deferred replay and one instance without local peers. A missed example leaves the question open. Old snapshots and migrations are separate.

### Which values can a fresh run store?

A stored integer might be zero. Can this program write zero there? The [fresh read check](../../compiler/bin/model/view-safety.mjs) relates the primitive inputs to a view calculation to every handler that can save the state. It asks for any candidate assignment and then for one that makes that calculation fail. Run `z3` on the archived `view-writes-*.smt2` query in the inspection directory. The required answers are `sat` then `unsat`. A possible assignment can still be unreachable.

This uses every incoming route even when example search has a smaller path budget. It assumes successful decisions on validated inputs. A missing projection leaves the value free. The check skips joined text requiring a separate length bound. It covers neither imported data nor a previous version's storage. Safety of one calculation leaves other expressions and the meaning of the result to check.

Run `node --test 04-bench/automatic/view-safety.test.mjs`. In each of twelve programs, creation can save a multiple of three from zero through nine. An update can save one more than any of those. Among the twelve possible numbers subtracted from the divisor, four can never turn it into zero. The [tests](view-safety.test.mjs) exercise four starts and all sixteen one-update cases per program. All four proofs and eight real failures agree with these independent results. Erasing one assignment from the analysis invalidates the corresponding proof.

### Can a check at startup protect a later read?

The bill in the [read test](view-replay.test.mjs) is unreadable for quantity 411. Add the executable rule `enforce admitted on Meter.check(q) => q != 411`. If that request really uses the order quantity on every start, a later `Known` reply cannot produce the unreadable bill. Changing the request to use another field loses the guarantee.

Run `node --test 04-bench/automatic/view-guards.test.mjs`. The [startup check](../../compiler/bin/model/initial-guards.mjs) keeps each route, including any that send nothing. Each request uses its own arguments. Only immutable context passes to a later decision. A new event setting the amount is free to supply 411. Each text literal receives one number across **all** the launch rules. Otherwise one rule's `"cold"` and another's `"hot"` might accidentally mean the same thing.

A result under `safety.checks[].proof.requiresStartGuards` requires enforcement in the running program. Inspect `safety.startGuards` for the assumed requests, fields and one independently accepted SQLite launch. An open read gets a second search when the first example failed a guard. The second search has the same bounds and its own counts at `withStartGuards`. It still requires an actual committed result and failed read. No proof follows from a failed search. Rules with text joins or local queues, unlinked earlier data and migrations can leave questions open.

The [finite test](view-guards.test.mjs) tried 50 launches in each of nine programs. Of 309 admitted launches, 57 produced a failing read on the chosen continuation. The check proved four versions safe and reproduced all four kinds of failure. The ninth rejected every launch. Two rules on a single string supplied a separate control where only `"cold"` reproduces the failure.

A guard can also fail while calling a helper. The [meter](view-guards.test.mjs) checks that the spare reading is 1. A spare of zero never starts the machine. A spare of 1 admits a different amount, 3. SQLite commits `Done(3)` and the public read divides by zero. [A reply example](view-admission.test.mjs) accepts only a quote of 411 and still leaves an unreadable ticket. A guard failure can prompt another search. Only an accepted execution that commits and then fails the read counts. If the same helper fails in an earlier `let`, review keeps that failure on the decision.

### Does the returned value fit its type?

A view can construct a fresh record after the state is safely stored. An `Int` field can be negative even if the view promises a `Nat`. The [generated reader](../../compiler/src/codegen_ts.rs) checks the result including nested fields, aliases and variant payloads. [Snapshot evaluation](../../compiler/src/refine/scalar/induction/snapshots.rs) asks a separate question at this destination. The view can still read valid data from a fresh write even if its result would fail on an arbitrary input state.

Run `node --test 04-bench/automatic/integer-admission.test.mjs 04-bench/automatic/evaluation-snapshots.test.mjs`. The [boundary cases](integer-admission.test.mjs) exercise exported assertions, a result read after reopen and the actual generated payout with simulated adapters. An invalid amount left no instance. The smallest and largest positive safe integers arrived unchanged. A fractional value and the wrong positive amount substituted into saved commands prevented the two groups of claims from committing.

The same [payout test](integer-admission.test.mjs) edits a saved delivery number and reopens the store. Of nine malformed or conflicting edits, eight previously reached an adapter. All nine now stop before handoff. An ordinary run used attempts 1, 2 and 3. An unused gap gave 1, 2 and 7. Both paid. See [claim recovery](../../runtime/README.md#when-is-a-claim-recoverable) for the separate generation check. A valid number on the wrong command still needs independent evidence.

### What did the store check before commit?

A [repair job](../exp6-first-use/repairs/main.gamma) can have no estimate. If one exists it must be positive. The generated reader checks it again. The verifier can use the same validation on a successful **fresh write**, including only the fields of the chosen alternative. This closes all 25 field checks across the five states. Removing the commit check leaves ten open. All 25 stay open on arbitrary snapshots.

The [type walk](../../compiler/src/refine/scalar/induction/aliases.rs) follows up to twelve scalar aliases, keeping each supported predicate in the module that defined it. An imported type can inherit one limit and add the other. Run `node --test 04-bench/automatic/alias-domains.test.mjs`. Across 25 combinations, the [test](alias-domains.test.mjs) tried 275 starts. Of 175 commits, 30 left a result that failed to display. Review replayed each of the 16 broken programs and proved the other nine safe. Each proof checks both that a write is possible and that a bad result is impossible under the stated assumptions.

### Does the whole record meet the promise?

`type Active = Row where self.active` requires more than a Boolean field. A row with `active: false` is valid as a `Row` and invalid as an `Active`. The [record check](../../compiler/src/refine/scalar/induction/validators.rs) tests predicates on the final value, after any field replacements. A second alias can add `self.low <= self.high`. Both rules still apply, along with each field's declared limits. A function call inside the predicate remains unsupported.

The [view cases](evaluation-snapshots.test.mjs) keep arbitrary snapshots separate from states validated before commit. The [task case](evaluation-validators.test.mjs) reads the answer of a lookup into a stricter type. An inactive row fails while resuming, before the task reads its first field. SQLite retains the outstanding claim.

Run `node --test 04-bench/automatic/evaluation-snapshots.test.mjs 04-bench/automatic/evaluation-validators.test.mjs`. In the repair controls changing a Boolean clears only that condition. An inverted range still fails, as does a negative count in a `Nat` field.

### Can an accepted reply leave an unreadable result?

A store commits `Done(units - rate)`. Its public view divides 42 by the saved value. The [reply admission test](view-admission.test.mjs) shows two different outcomes. A quote that must differ from the actual order quantity excludes zero. Allowing only quotes of 411 still admits a matching order. The first example tried in the latter case was refused here. A second search using the reply rule led to a committed zero. SQLite kept the result after the read failed.

The [write check](../../compiler/bin/model/view-safety.mjs) considers each incoming route with its own rules. It tries the ordinary proof, startup alone, reply alone, then both when necessary. `safety.checks[].proof.replyEvents` identifies the request and reply checks used. `safety.replyGuards` records the handlers and issuing decisions. `withReplyGuards` counts a new attempt with the available checks. An unguarded sibling writing the same field can defeat the proof.

Run `node --test 04-bench/automatic/view-admission.test.mjs`. Six different predicates on five order sizes and five quotes gave 75 refusals and 75 commits. Eleven commits left an unreadable result. All three safe variants were proved safe. Another program needs both an independent check at launch and a reply rule. Moving either boundary by one admits a failure.

### Can evaluating a rule itself fail?

Run `node --test 04-bench/automatic/guard-calculations.test.mjs`. The [freight test](guard-calculations.test.mjs) uses a rate check of `120 / cases > 0`. At 500 cases it refuses the command normally. At zero it throws. A preceding `cases > 0` rule protects the calculation. Checking the same rule afterwards cannot protect it. The reply cases include a check that divides by the difference between a quote and the requested quantity.

The [compiler](../../compiler/src/refine/scalar/guards.rs) keeps calculation safety and truth separately for each rule in source order. [For each typed exchange](../../compiler/bin/model/guard-calculations.mjs), ask if execution can reach the rule, if the calculation can fail and if it can fail under a sufficient bound for string concatenation. A reply uses an admitted request. A rule that is always false can still be safe to evaluate. A later rule can be excluded when the first always refuses.

The interface may admit zero even if the program sends five every time. On an unresolved scalar question the [issuing check](../../compiler/bin/model/guard-calculation-source.mjs) binds the actual request fields and immutable context together at each send. It needs complete checks on the projected branches and assignments. The first solver question asks for a possible invocation. The second asks for a failure on **any** issuing path, including paths through different states. A proof needs `sat` then `unsat`. The rest of the reply stays arbitrary within the earlier rules. Queues, text joins and incomplete projections can leave this question open.

Storing the quantity on the order changes the question. If an edit replaces it only with another positive value, the denominator stays positive through any number of edits. Gamma [reconstructs the state proof](../../compiler/bin/model/induction.mjs) on the same build before using the incoming state in that second query. See `atSource.induction` for the proof it used. A changed proof removes this credit. Replacing `x > 0` with `x >= 0` makes `Edit(0)` followed by `Plan` fail in SQLite.

A protocol example uses the generated command or reply checks directly. It may never occur in a workflow. The test also launches the ordinary machine and supplies the corresponding event, obtaining a real claim before handing in a reply. On failure it checks the state and outbox against the pre-decision snapshot. A [workflow search](../../compiler/bin/model/guard-calculation-replay.mjs) asks for the request, reply and entire short history together. For a fixed request of five cases, dividing by `price - cases` fails on a quote of five. The runtime has to accept the prefix, find the live outbox attempt and reproduce the error. The rule line tells us where the search started. An earlier expression on that step can throw first. A verified failure blocks the strict check and any otherwise successful liveness check. Ordinary refusal and an unconfirmed exchange remain distinct.

A task can also put rules on a local call and its reply. Run `compiler/bin/gamma verify 04-bench/exp4-payments/payout-v2.gamma --require Evaluations`. All 43 decision checks and five rules pass. The last two rules check the order sent to the Writer and the receipt it returns. A reply requires an accepted order. Both [mutations](guard-calculations.test.mjs) add a division by `item.payment.gross - gross`. A matching payment makes the divisor zero. Both strict checks stop with `E0831`. A generated local exchange gives a failing input, while confirmation in a paired run remains separate.

An interface can admit a payment one cent short. Check `120 / (item.payment.gross - gross + 1)` before comparing amounts. The interface permits zero in the denominator. Both the direct posting and the later lookup actually send the original amount, so the denominator is one on both paths. The proof uses both send sites. An order that was cancelled or declined never carries a paid receipt. Its six inactive fields have separate exclusions. They cannot hide an unchecked send. Change the issued gross to one cent and the [test](guard-calculations.test.mjs) loses the proof.

The [calculation inventory](../../compiler/src/compat/guards.rs) covers both remote operations and the task's local exchange. It checks the two lists independently against the executable layout. Omitted and unsupported rules prevent a complete result. At most eight open rules feed the small workflow search. A long history, a queue, an unsupported calculation or a different delivery order may escape it.

### Which earlier guards protect this calculation?

`42 / n` is safe inside a handler whose incoming reply passed `n > 0`. An existing launch rule can protect a later calculation on an immutable argument. The same rule cannot protect the expression that computed its own input. The [additional proof](../../compiler/bin/model/guarded-expressions.mjs) asks about each still-open site separately after successful startup or reply admission. It requires a possible assignment and an impossible failure. A possible assignment may never be reached. No later send guard, migration or local queue participates.

The original attempt to find a failure remains independent. If a guard refuses the proposed value, the [search](../../compiler/bin/model/expression-replay.mjs) can try again with the earlier checks. In an invoice, both the submitted quantity and the returned quote have to exceed 410. The original search stopped after a refusal. The second found two values of 411. SQLite confirmed division by zero at `42 / (units - rate)`. Inspect `currentExpressions.afterAdmission` and `withGuards`. With `--out` rerun the listed solver file. Each pair of answers tests whether the site can run and whether the calculation can fail.

A reply rule can refer to the request. Suppose it rejects `rate == requested`. If every send submits `units` then `42 / (units - rate)` is safe here. Send 412 instead and a quote of 411 can break the calculation on an order of 411. To distinguish these cases the checker considers a [separate earlier decision](../../compiler/bin/model/request-alternatives.mjs) with every route that could submit this operation. All fields must come from the same send. It does not assume a particular reply order. Incomplete routes or more than 128 sends drop the extra restriction. An unrecognized field remains arbitrary.

Run `node --test 04-bench/automatic/request-alternatives.test.mjs 04-bench/automatic/admitted-replies.test.mjs`. Across 16 pairs of branches, 2,592 fresh SQLite runs yielded 488 rejected replies, 56 divisions by zero and 2,048 returned answers. The solver certified all nine safe programs and left the seven failing programs open. [Retry and overlap controls](request-alternatives.test.mjs) change a second submission. Another test takes the same handler twice with different inputs. The [ticket control](admitted-replies.test.mjs) changes just the requested text to make a finished label ambiguous.

Run `node --test 04-bench/automatic/guarded-expressions.test.mjs`. The [independent checks](guarded-expressions.test.mjs) try 1,323 combinations of order, reply and rule. They include 693 rejected starts, 350 rejected replies, ten actual arithmetic failures and 270 successful results.

### Can the solver find a failing input?

Run `node --test 04-bench/automatic/expression-replay.test.mjs`. In [the weighing example](expression-replay.test.mjs), an ordinary sample of 40 decisions found no error. The [search](../../compiler/bin/model/source-prefix.mjs) chose an initial weight strictly between 12,000 and 12,346, a second value of 35,434 and a final submission of 34,567. The two submissions sum to 70,001. That opens the guard, then the divisor is zero. An independent run reproduced the failure, checked that the failed step rolled back and supplied another value that succeeded.

The compiler supplies the question. For each unresolved expression, work backwards to initialization, joining saved fields to the earlier updates that produced them. Ask Z3 for initial arguments, later inputs and times. The solver can ignore a missing expression or a rule that the runner enforces. A solver answer alone has no effect on the verdict. [Actual execution](../../compiler/bin/model/expression-replay.mjs) must reproduce the error on the same step in the generated program and in a fresh SQLite runner with executable guards. The runner must obtain replies through actual claims and timers through its pump. A caller or reply rejected by the input type or a guard supplies no failure here.

A numeric answer can still miss the route to the calculation. In the [routing example](evaluation-text.test.mjs), reaching `100 / seats` needs `region + "-" + route == "coast-rapid"`. TLC reaches the final state in its control model. Start with `coast`, `rapid` and zero seats in SQLite and the only timer fails. It remains runnable after reopening the store. The [text search](../../compiler/bin/model/text-splits.mjs) can now supply the two words on a second pass through that path. The same check covers a caller value saved before the final event and a reply blocked by an executable guard.

A progress requirement can pass TLC while the corresponding decision fails in SQLite. Run `node --test 04-bench/automatic/verify-evaluations.test.mjs` for the [CI checks](../../compiler/README.md#can-the-decision-commit). The day-31 timer retains its bounded result and the witnessed rollback blocks CI. Changing the divisor gives an ordinary bounded pass. Requiring `Evaluations` still exposes the remaining clock assumption.

See `evidence.currentEvaluations` in `gamma review --json` for a [summary](../../compiler/bin/model/evaluation-summary.mjs) of listed checks. Direct proofs, excluded sites, calculations protected by earlier rules and failures beyond the store's attempt capacity each have a separate count. Clock and string limits are conditions. Each row stays in `currentInduction.evaluation.sites` with the digest of the list in the certificate. Run `node --test 04-bench/automatic/evaluation-summary.test.mjs` to change the reported site, build and solver answers.

The original search and the extra pass each allow 256 decisions and eight replays. Inspect `withText` for split counts, cutoff and actual executions. A split can be invalid, rejected by guards or fail to reach the target. Only the reproduced failure counts.

The [deadline search](../../compiler/bin/model/forced-timer.mjs) can then spend unused decisions and replays on one quiet schedule. It jumps to the exact due time of the only timer or lets a single read time out after immediate handoff. The first pass stops at competing work, waits, deferred inputs and writes. A [second pass](../../compiler/bin/model/competing-deadlines.mjs) can vary the schedule when a timer and requests or several requests compete. It tries a late wakeup, timeouts from a prompt handoff, and immediate simulated answers. It shares the remaining decision and replay allowance. It considers up to eight requests and one timer at a time. It can miss a different response, a particular delay, a cutoff or a restart. If callers exist, this run keeps them silent. The [day-31 controls](verify-evaluations.test.mjs) include a caller that could finish earlier. Its presence leaves the quiet failure possible. Local peers are outside this pass. One month can take a single step.

Run `node --test 04-bench/automatic/forced-timer.test.mjs`. On day 31 a release of zero units fails before the write. Closing and reopening the database leaves the timer due. A second example divides by zero at tick 41. A third reaches the same arithmetic problem with 41 real read timeouts. The competing cases include two siblings that both start at zero and time out at three and six seconds. One monthly timer can also fire before any adapter call if the worker wakes late. Check `currentExpressions.deadlines` and `currentExpressions.competing` for work spent. The 500-tick control exhausts the budget and leaves the question open.

The symbolic search tries up to 24 sites, 48 paths of at most nine decisions, 16 assignments and eight replays over 30 simulated days. The initial clock is symbolic. A [clock test](prefix-clock.test.mjs) distinguishes the starting time from elapsed time. The search prefers time zero or one when possible. In the [scheduler](../exp1-scheduler/scheduler.gamma) a legal duration of 9,007,199,254,740,991 ms fits at zero and overflows at one. The current guard rejects the unrepresentable sum before starting a child. It skips local peers, crash responses and deferred prefixes. It supplies typed hypothetical replies that a real service might never produce. Unknown, infeasible, unsupported or untried paths can remain. For example, none of 30 attempted scheduler paths could explain the three possible overflows. An unbounded number of retries is a different question.

The [conference example](brief.test.mjs) reports overflow when the final score is just 1. The previous reviewer replaced an accepted score with 9007199254740991. Although that mark fails eligibility, the handler saves it. The next reviewer triggers the addition. In a single-file `--brief` report, up to four confirmed arithmetic steps can show how the state got there. The test takes only the printed values, replays them on a fresh store and changes just the replacement score. Run `node --test 04-bench/automatic/brief.test.mjs`.

### Can any decision leave the first state?

For a single program, `gamma review --brief` names a state that no successful decision can leave. Inspect `evidence.openingExits` for the routes, a real SQLite launch and hypothetical local steps. A proof alone can move an otherwise successful inspection to `REVIEW`. A reproduced execution failure independently gives `FAILED`. With `--out` replay `current/opening-exits.smt2` against `proof.expected` in that evidence.

A [progress requirement](verify-evaluations.test.mjs) may say `always (in Holding ~> in Closed)`. The initial machine has a read outstanding and a timer a month away. The late pump reproduces a failure on day 31 and verification stops with `E0830`. Now limit the start to `211 * 19`. The ordinary sampler misses this launch. The proof finds the only valid start independently and commits it. The read can change neither the state nor the zero denominator, so no successful decision can leave `Holding`. The bounded control pass gets `E0832` when leaving is required. A promise that merely needs `Holding` while already there passes. A working second exit removes the proof. Replay `evaluations/opening-exits.smt2` against the `opening.proof.expected` array in `evaluations/checks.json`.

What about a later state? In the [tariff example](verify-reached-exits.test.mjs), placing an order equal to the limit and above twelve enters `Holding(0)`. Any other order closes normally. Once in `Holding` the only exit requires computing `420 / 0`. The [search](../../compiler/bin/model/blocked-exit-prefix.mjs) needs a real committed prefix from startup. The exit proof still covers **every** possible arrival and update. An input one millisecond early, a changed claim, or an order that rolls back cannot supply the prefix. A second incoming route that permits a successful exit can prevent the proof even when some orders really are stuck.

A shorter route to the same tag can skip the trigger entirely. In one run the actual sequence is `Draft → Accepted → Checking → Holding`. The owner asked both to reach `Checking` after acceptance and to close the order eventually. The first promise is already fulfilled. Only the second can justify a progress diagnostic. The [compiler](../../compiler/src/verify/evaluations.rs) checks the committed tags against each formula separately. Any intermediate goal that could already be true prevents that earlier trigger from supplying the result.

Run `node --test 04-bench/automatic/verify-reached-exits.test.mjs` for the prefix, alternative startup, reply and timer controls. With `--out tariff-report`, compare `z3 tariff-report/evaluations/reached-exits.smt2` to `reached.proof.expected` in `evaluations/checks.json`. Inspect `reached.prefix.trace` for the decisions that ran in SQLite. A hypothetical failure alone cannot establish a reachable state.

Run `node --test 04-bench/automatic/blocked-exits.test.mjs`. A timed counter can close only when `elapsed >= 500`. Every incoming decision either starts it at zero or adds one to a value below 500. Closing therefore needs `budget / (500 - 500)`. That fails for every budget. The same reasoning works at one million. The [proof](../../compiler/bin/model/blocked-exit-query.mjs) links all possible predecessor decisions to a current one. It may include impossible predecessors, which can leave an answer open.

The [check](../../compiler/bin/model/blocked-exits.mjs) considers each route out of the first state. It asks both the typed source and the scalar projection whether the route can be selected, and whether it can succeed. One projection alone gets no credit. A real SQLite launch confirms the opening state. Later [generated steps](../../compiler/bin/model/blocked-exit-evidence.mjs) use hypothetical saved data. These local examples check the failure mechanism. They cannot establish a reachable trace.

A second way out, a jump over the divisor, an unsupported handler or a stale build withholds the conclusion. String equality uses the same literal table across handlers. Joins, tasks, local workers, executable guards and several variant shapes are outside this check. A counter starting at zero and adding three can hit six. It skips five. Both pass a `>=` threshold, but dividing by the gap fails only at the exact threshold. The [inferred invariant](../../compiler/bin/model/blocked-exit-residues.mjs) keeps track of the remainder. A value can also have a fixed remainder relative to the launch value. The check looks for an input that breaks the proposed pattern on **any** incoming step. Both representations have to exclude that possibility independently. The proof can look past a step that copies the saved fields unchanged.

A second field can change while the counter stands still. Keep the preceding change to the whole record and, separately, the last change to each counter with a proved remainder. An update to one field need never coincide with an update to another. The [two-counter control](blocked-exits.test.mjs) reaches `(6, 0)` then `(6, 2)` before taking a successful exit. Requiring both changes on the same step could hide that exit.

Of 12 timer variations, eight got stuck in the independent store. The first proof identified four. With remainders the proof covers all eight. All four completions stay open. Discovery tries up to four fields and eight refinements per field within a time budget. Losing a hint can cost coverage.

Run `node 04-bench/automatic/blocked-counter-sweep.mjs` for [120 fresh programs](blocked-counter-sweep.mjs). The independent oracle checks the first value that reaches or passes the threshold, including negative and variable starts, decreasing values and intervening idle events. In 200 SQLite runs the check proved all 60 blocked programs and left all 60 completing ones open. These counts measure this family of programs. An open result gives no guarantee of completion.

### Did a failed read change the queued work?

A caller can get a broken ticket even when SQLite committed every command and timer correctly. The [paired check](../../compiler/bin/model/compare.mjs) keeps the decision and tries each view separately. It can report a failure at `views.v1` alongside the still-readable `views.v2`. A real command difference keeps its own path and the changed read in `publicChange`. A failed read has `readFailure: true` on the comparison and a `view` on the recorded execution failure. The [short report](brief.test.mjs) uses those markers so that even a record with fields called `failed` and `message` remains a successful value. A decision that failed before the commit has no view to compare. Identical failed reads with no other difference leave the search unverified.

Run `node --test scripts/compare.test.mjs` and `node 04-bench/automatic/compare-reads.mjs`. The [matrix](compare-reads.mjs) compares 14 variants in both directions, including each against itself. It uses actual SQLite rows and generated view functions for a single launch at 100 units. All 196 comparisons matched, including 68 different reads, 20 changed requests, 18 different timers, 46 decision differences and 22 guard differences. Four had matching observations. Eighteen could not support a comparison.

### What if three submissions have to agree?

Weigh three bins, each loaded by its own event. To get a reading the
first two must add to 137 and differ by 11, and the last two must add
to 100. A release accidentally counts the first bin twice. The
[example](source-pair.test.mjs) finds 74, 63 and 37. In fresh stores
those loads give totals of 174 and 211. Prevent loading the last bin
and the same edit gives no replay.

After trying a short history the [search](../../compiler/bin/model/source-writers.mjs)
works backwards from the fields the decision uses. When different caller
events can set them while staying in the same state, it tries one such
sequence. The original path and step limits apply. The solver proposes
the data and the two actual executions decide whether there is a change.
Run `node --test 04-bench/automatic/source-pair.test.mjs` after building
the compiler. A missing example leaves the question open.

### What if both versions succeed?

Run `node --test 04-bench/automatic/source-pair.test.mjs`. In the [two versions](source-pair.test.mjs) the weighing calculation succeeds. One release returns 1, the other returns 2. Ordinary comparison sampled 60 steps and missed that difference. A [joint model of the two programs](../../compiler/bin/model/source-product.mjs) found the shared start and the two necessary submissions. The same values reached both answers in SQLite. A neighboring value gave 0 in both. In another example an input of 99,817 and a timer at 5 ms left the next timer due at 12 ms versus 14 ms.

The two programs share inputs, time and reply data. They have separate stored values and can visit different states. String literals can have different numbers in the two compiler runs. Translate them by value. Use changes in requests, timer settings, branch destinations and scalar assignments to guide [the search](../../compiler/bin/model/source-pair.mjs). Require an actual difference in completion, a public view or result, pending commands, emitted events, active timers or deferral under guards. Stop at the first shared difference. The next reply might be unavailable in one version. A private rename and a changed saved value hidden by the same public view both pass through this search without a finding.

Run `node --test 04-bench/automatic/source-views.test.mjs` to exercise [a second search](source-views.test.mjs) when the first finds no difference. It computes the [public view on arrival](../../compiler/src/refine/scalar/induction/observations.rs) on each side, including a match on an optional selection. A hidden choice can change which track the producer sees. Keeping a different private record but displaying the same value is insufficient. The second search has the same limits as the first, recorded separately in `sourceReplay.views`. Views that cannot be projected can still be compared in the original executions.

Run `node --test 04-bench/automatic/after-handoff.test.mjs`. [Two more searches](../../compiler/bin/model/source-pair.mjs) address calls behind a timed choice. In `alarms`, ask about those choices separately. Try replies that alter stored data first, up to 84 paths and 28 per target. In `follow`, [reuse confirmed histories](../../compiler/bin/model/after-handoff.mjs) from a cutoff or an answer and try one more input on both builds. This includes a timeout, a caller during the wait or a one-field variation of a receipt. Try up to eight starts, 256 decisions and 24 replays. A fresh worker must use the actual matching timer and claim. See [the desk comparison](../auto-holdout/dispatch/README.md#what-changed-between-releases).

The solver sometimes calls a track “Offer a track” or gives it an empty name. If the example uses `namedInputs`, both programs ran again on the [printed inputs](../../compiler/bin/model/example-values.mjs). The query digest identifies the original search. A literal necessary for a branch survives when renaming would hide the change.

Try `node --test 04-bench/automatic/source-claims.test.mjs`. The [parcel checks](source-claims.test.mjs) change a request cutoff or timeout without changing the body. Another edit admits a reply exactly at 11 ms. Both scale requests must start together at 7 ms for the two replies to fit. The new release queues a diversion. The next pump expires it before the belt sees it.

In `evidence.sourceReplay.change.inputs`, `claimAtMs` records a delayed pump and `atMs` records the reply. The search tries a shared dispatch for consecutive replies and rechecks any shifted times in both releases. A timeout consumes its full interval. For a five-millisecond timeout at 11 ms, both adapters start at 6 ms even if the first answer arrives at 7 ms.

Run `node 04-bench/automatic/source-clock-matrix.mjs` for [90 release pairs](source-clock-matrix.mjs) using the [scale example](scales.gamma). Vary the first answer's time condition, the second timeout and which reply exposes a change at 11 ms. Enumerating all integer dispatch and answer times on that path gives 50 feasible cases. For each, the search found a schedule both releases replayed in SQLite. It reported no change for the other 40. This comparison covers one pump, the entry scale answering first and the exit scale finishing at the tie.

The search considers up to 512 route pairs, 24 goals, 48 paths up to nine steps, 16 assignments and 24 SQLite replays. It can miss changes in opaque calculations, views, ignored events, local workers and unexamined paths. Reply data is hypothetical. No difference found leaves equivalence open.

Run `node 04-bench/automatic/source-matrix.mjs` to [exercise this layer directly](source-matrix.mjs). Sixteen parcel programs combine four storage expressions with four sealing conditions. For each, run all 64 combinations of three two-bit values on SQLite, then compare all 120 unordered pairs. The search reproduced all 108 differences and reported none in the 12 equal pairs. The independent table checked the exact input and both reported values. This covers the specified start, load and seal histories only.

### Which conditions must hold at this point?

```sh
compiler/bin/gamma review 04-bench/auto-holdout/fresh/warehouse/app.gamma
compiler/bin/gamma review 04-bench/auto-holdout/fresh/conference/app.gamma
node --test 04-bench/automatic/prerequisites.test.mjs
```

In [Stocktake](../auto-holdout/fresh/warehouse/app.gamma), `Matching on Count → Inventory.post` has four necessary conditions. The bin matches the starting bin. The badge differs from the saved one. The quantities agree. The clock is strictly before the saved deadline. [Four one-line changes](prerequisites.test.mjs) each lose one proof. For each change SQLite actually queues a post in the new circumstance. Two different badge strings need not identify two people.

In [Submission](../auto-holdout/fresh/conference/app.gamma), the explicit minimum score for acceptance is three. For `Oral` the proof gets **four on each report**. It combines the established upper bound of five on the saved report, the constraints on the new one and the required sum of nine. Both scores need only be three or more for `Poster`, with a sum between seven and eight. Both decisions also need an expert and two distinct reviewer values, each different from the author.

[The solver](../../compiler/bin/model/prerequisites.mjs) groups every route to each entry or operation within the named handler. It tries bounds, comparisons, two-field sums and Boolean alternatives. It drops guesses refuted by even one route. Every retained condition has to hold in a fresh check of the whole induction. The execution audit reads the event, clock and saved data from **before** each decision, including deferred replay. Up to 12 relevant input names per group and 6,000 guesses are allowed. See `stats.prerequisites.skipped`. The assumptions for `init` differ from those on a migrated instance.

`New proof` and `Lost proof` describe what the comparison can establish. No rule is a sufficient condition. Another event can reach the same state differently. For example, an [appointment](../exp6-first-use/appointments/main.gamma) needs an expired deadline to reach `NoShow` on `CheckIn`. Its alarm handler has no such comparison. If an alternative is unknown the verifier can lose a useful fact even for an equivalent program.

### Which arm supplied the value?

Run `node --test 04-bench/automatic/variants.test.mjs`. The [print desk](../auto-holdout/measure/README.md) needs a present count even to report a shortage. `None` means no measurement. `Some(0)` reports an empty shelf. To reach approval on the budget reply in [payout](../exp2-payout/payout.gamma), the budget handle must still be present and the compliance handle must be absent. These are conditions on this particular transition.

The [compiler](../../compiler/src/refine/scalar/induction/variants.rs) represents an optional value by a tag and a payload. A result has a tag and two possible payloads. Only the active payload can supply a binding. For `Ok(Some(record))` even the inner tag requires the outer success. Refinements on a missing payload must never rule out the absent case. The [prerequisite check](../../compiler/bin/model/prerequisites.mjs) requires all the enclosing tags for any reported payload fact. The execution check reads actual tags. Changing an inferred tag in the report must fail.

The [controls](variants.test.mjs) cover a shadowed binding, an impossible payload type, nested data, one tag on every entry and a changed branch. The paired search and arithmetic tests reconstruct the selected constructors on the wire. They prefer numbers within a million of zero when possible and retain the full safe-integer range. A fault whose only input is the maximum safe integer still has to reproduce in SQLite.

On 22 stripped programs these changes took the number of proved handler conditions from 22 to 66. Following [deeper records](evaluation-records.test.mjs) gave 68. Following a [successful helper result](evaluation-projections.test.mjs) added two more. The independent execution audit checked 14,637 individual conditions, up from 1,938 on the same sample. Some computed matches and deep or large records still lose information. Unknown match arms must remain possible.

### Which destination did we save?

In [payout](../exp2-payout/payout.gamma), cleanup might need one more budget reply or one more compliance reply. On either reply, finishing as `Cancelled` requires the saved destination `ToCancelled`. Finishing as `Rejected` requires `ToRejected`. Changing which tag gets stored can change the conclusion even though the list of handlers stays the same.

Run `node --test 04-bench/automatic/named-variants.test.mjs`. The [source check](../../compiler/src/refine/scalar/induction/variants.rs) tracks named alternatives as well as `Option` and `Result`. A value has exactly one tag when present. A tag inside a missing `Some` has no such obligation. All tags of a named type must fit together in the remaining 64 slots for that projection. Deep payloads, ambiguous constructors and calculations outside the supported fragment can still lose information.

On the same 22 stripped programs, [the tests](named-variants.test.mjs) cover all six additional handler conditions, four in payout and two in the scheduler. The count rose from 70 to 76, and facts on saved states went from 300 to 302. One cleanup fixture now excludes `Cancelled`. Both versions of all 22 certificates replayed in Z3. On 89,093 decisions the two sets of facts agreed with generated execution. Checks of individual handler conditions rose from 14,637 to 14,969. This counts uses of the same facts on different decisions.

The separate [packet control](named-variants.test.mjs) chooses between a saved and a new value. It runs all 1,058 combinations against SQLite and independent integer arithmetic. For each one, the solver must allow the input, then rule out a different result or fault even with the unselected payloads free. This gave 966 commits and 92 rolled-back failures.

### What if the match is inside a calculation?

With Z3 on PATH, run `node --test 04-bench/automatic/pure-matches.test.mjs` and `node 04-bench/automatic/pure-match-audit.mjs`. The [expression check](../../compiler/src/refine/scalar/induction/expressions.rs) follows selected `Option` and `Result` branches through local and imported helpers, nested records and updates. For `Ok(Some(record))` a computation using the record needs both tags. Eager arguments and unused lets can still fail. An unselected division or overflow cannot exclude a real path.

In a [finite comparison](pure-match-audit.mjs), 24 programs each received 156 inputs. SQLite committed 3,132 and rejected 612. The symbolic calculation agreed with the result or fault in all 3,744 cases. We left unselected payloads unconstrained. This exercise does not establish total coverage of value shapes, runtime guards or time.

### Does the balance subtract every reading?

A workshop starts with a roll of material. A cut can use less than
requested. After a second cut the difference between subtracting every
measurement and subtracting just the latest one becomes visible.

Run `node --test 04-bench/automatic/reply-totals.test.mjs`. The
[induction](../../compiler/bin/model/reply-totals.mjs) searches for a
starting natural number and one saved amount in each live state. For
one reply and one pair of states, it tries counting a field from either
the answer or the state just before that answer. The accounting exists
only in the proof. A running sum adds each amount. A second possibility
retains only the latest one. Both start at zero.

At initialization and on every possible step, the proposed balance
plus that quantity must equal the original amount. In particular,
refusal, deferred input and an additional branch to the same destination
must preserve the equation. Every terminal without a balance is listed
as a place where observation stops. The [execution check](../../compiler/bin/model/reply-total-audit.mjs)
separately recomputes the quantity on each generated history, including
intermediate FIFO decisions. The tests change the equation, the charged
field, a waiting value and the Z3 files.

See `evidence.currentInduction.replyTotals`. In a review with `--out`,
rerun `current/induction.smt2` and `current/reply-totals.smt2` with Z3.
For each retained equation the latter checks for an abstract start,
a possible positive counted step and a violation. Expect `sat`, `sat`,
`unsat`. A satisfiable step alone does not establish reachability.
The search limits candidates to 128 and candidate and step combinations
to 4,096. A missing equation says nothing about compliance. The proof
covers committed fresh decisions. A meter can report the wrong amount. [The greenhouse](../greenhouse/README.md) compares both quantities across real SQLite reopens, including a deliberately incorrect adapter.

### Can it count returns as well as loans?

At [the headset desk](headsets/README.md), six units are reserved,
two actually leave, two are offered back and just one is accepted.
Opening at ten, the desk now has nine. The checker infers the
calculation over any number of committed loans and returns. While a
loan is pending the same balance can be split across two fields.

The [proof](../../compiler/bin/model/reply-balances.mjs) also checks
a ceiling separately. An edit that debits six and an edit that credits
two both keep the ceiling. The calculation exposes the choice made by
each version. Run `node --test 04-bench/automatic/reply-balances.test.mjs`.
The tests break five parts of the archived proof, including the
inequality needed to add a return without exceeding the opening stock.

[Check the actual rows](headsets/README.md#what-can-a-restarted-desk-know).
Exiting before and after the locker moves two headsets leaves identical
rows in every desk table, including after a new owner recovers the write.
The separate locker database still distinguishes the two histories.

[Ordinary review](headsets/README.md#when-can-the-desk-no-longer-recover-the-previous-number)
can also find an earlier visible difference that disappears from
every checked desk table. One version discards the earlier balance
as soon as someone offers a return. It must then rely on other
information if the calculation needs the previous balance.

### How much can we send?

Run this with Node 24, the compiler, Z3 and TLC.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/supply/app.gamma --out "$out/depot"
z3 "$out/depot/current/request-history.smt2"
z3 "$out/depot/current/request-limits.smt2"
node --test 04-bench/automatic/request-limits.test.mjs
node 04-bench/automatic/request-limit-corpus.mjs
```

In the [depot](../auto-holdout/supply/app.gamma), every move is between the order's minimum and maximum, is a multiple of six, fits the reported free space and leaves eight or more crates at the origin. These are facts about the issued quantity relative to the last reports handled. We know neither the current physical counts nor whether eight is the right reserve. The [test](request-limits.test.mjs) actually issues twelve when stock is twenty, space is twelve and both order bounds are twelve.

The [history proof](../../compiler/bin/model/limit-history.mjs) introduces variables for earlier readings. Handling a newer report replaces its predecessor, even in a self-transition. Merely receiving a deferred event leaves the earlier value in place until the event is handled. Numeric constants in the source suggest candidate margins and factors. An initial case and an inductive step have to justify each retained relationship. The [request proof](../../compiler/bin/model/request-limits.mjs) then checks every sending decision, including repeated sends. It also requires a possible send in the abstraction and a possible nonzero value before reporting a multiple. Expect `sat` then `unsat` for each file above. [An independent check](../../compiler/bin/model/request-limit-audit.mjs) uses integer arithmetic on actual generated executions.

Across 22 stripped programs, seven sent numbers. Three supplied 17 facts. Sixteen in the two payment versions overlap existing equations. The remaining one says a transfer sends at most its gross amount. Across ten additional programs, four sent numbers. The depot and radio programs supplied seven facts, including a cue duration five to eight seconds shorter than the available window. The [counter](request-limit-corpus.mjs) also accepts `--json`. These are overlapping families. A missing bound leaves that question open.

Run `node 04-bench/automatic/request-limit-radio.mjs` to [check the interval on a whole input range](../auto-holdout/radio/README.md#how-long-can-the-cue-be). `gamma review --brief` also shows up to two lines for a request with newly inferred limits. A comparison with different behavior can show both margins alongside the observed change. The inferred limits need not be tight.

### Did we lose a limit in the edit?

Run `node --test 04-bench/automatic/request-limit-comparison.test.mjs 04-bench/automatic/request-limits.test.mjs`. [The comparison](../../compiler/bin/model/request-limit-text.mjs) looks for a corresponding result at least as strong, including a stronger multiple or exact equation. A missing literal may only mean that the new source suggests a different set of questions. Gamma can try the earlier margin or factor again on the new code. Check `rechecked-request-history.smt2` and `rechecked-request-limits.smt2` under `current` when the retry succeeds. Only the question transfers. The current code has to justify the answer.

In Crates, writing eight as `3 + 5` and six as `3 + 3` preserved the earlier conclusions. With five in reserve the old limit no longer followed. The behavior check separately found offers of 78 and 84 on the same inputs. A confirmed difference and a missing proof have different meanings.

The controls queue a real request for each altered limit on its own. Stock of three also showed why the positive order minimum matters. Accepting a zero minimum permits moving zero, which leaves fewer than eight. Separate `Option` and `Result` tests check that an active value can require a measurement even though the enclosing state also exists before any measurement.

### Does the limit still match after a restart?

Run `node --test 04-bench/automatic/request-limit-replay.test.mjs` and `compiler/bin/gamma review 04-bench/auto-holdout/supply/app.gamma --recover`. [The worker comparison](../../compiler/bin/model/request-limit-recovery.mjs) starts again from each case's original arguments, then follows committed decisions and actual simulated answers. Each restart outcome gets the prefix's own readings. It must match claims, command bodies and settlement generations before counting any evidence. The depot run made 30 comparisons before a kill and 280 after restart, counting repeated paths. There were 45 comparisons in the separate generated execution.

A record of an answer without its matching delivery cannot establish a violation. The [control](request-limit-replay.test.mjs) removes that agreement and then changes both copies of the stock reading together. Only the dependent branch now violates the reserve. The same test changes the claimed multiple to five. The checker reports the real six-unit request.

This audit covers one machine. `skippedFacts` counts restrictions on ordinary caller values or runner-generated events unavailable to this audit. Zero observations can never establish the result.

### What did we actually send?

Run this with Z3 on PATH.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/exp4-payments/payout-v2.gamma --out "$out/order"
z3 "$out/order/current/induction.smt2"
z3 "$out/order/current/outgoing.smt2"
node --test 04-bench/automatic/outgoing.test.mjs
```

Expect `sat`, `unsat` and `unsat`. In [payout v2](../exp4-payments/payout-v2.gamma), the approval request, bank post, lookup and local record agree on operation, payee, currency and gross. The fee plus net equals starting gross, and the fee is gross divided by 100 with truncation toward zero. The inference needs no separate assertion of either equation. Changing the divisor to 200 preserves the sum and changes the fee rule. On 347 the [actual task and Writer](outgoing.test.mjs) produced a fee of one and net of 346 instead of three and 344.

The [inference pass](../../compiler/bin/model/outgoing-facts.mjs) checks every occurrence of an operation, including simultaneous sends and sends inside conditional borrows. It can prove a relation restricted to one state and event. An operation-wide claim must hold wherever the operation is queued. Untranslated fields stay unknown. The results apply to successful decisions, and mathematical sums need not fit in a machine integer. Check `currentInduction.outgoing.contexts` for missing field expressions and `stats.truncated` for search limits.

Across 22 stripped programs we found 235 equations in 16 programs, counting separately by scope. Of 130 handler and operation combinations, four had at least one missing scalar term. An [independent evaluator](../../compiler/bin/model/invariant-samples.mjs) compared 156,962 actual field values or equations without a mismatch. In a separate test an altered SQLite row produced a different net at dispatch. The request proof covers what the program queued. An authorization service and a bank could still interpret that order differently.

Run `node --test 04-bench/automatic/evaluation-records.test.mjs`. In the [payment Writer](../exp4-payments/writer.gamma), reaching `Complete` from `Storage.watch::Confirmed` requires the saved head's payment operation and posting in the answer, with no tail. A test substitutes the payee for the operation and compares 12 compiled decisions independently. The proof follows plain records and optional payloads up to depth four, with a limit of 64 scalar coordinates. A deeper arithmetic check can remain unsupported. A helper constructing a known named variant also checks the active argument and its refinement. The [later match](#which-destination-did-we-save) also needs a representable tag.

The same [tests](evaluation-records.test.mjs) cover [a locker](../auto-holdout/field/pickup/app.gamma). Both opening routes require agreement on the saved parcel, station, bay and lease. The guard is just `proof.slot == slot` plus a nonempty slip. The [helper comparison](../../compiler/src/refine/normalize/predicates.rs) expands a validated record using its declared fields. One unequal field suffices for `!=`. A list inside that record keeps this check open. In a stock example, dropping one field from a comparison allows division by zero, which the generated program reproduces.

## How many different requests can reach one recipient?

Run `node --test 04-bench/automatic/recipient.test.mjs`. On the stripped corpus, [the analysis](../../compiler/src/verify/coverage/automatic/recipient.rs) found an upper bound of one distinct payload for 21 of 22 remote write methods across the programs. Seven bounds improved on the queue count alone. The Indexer's `Repository.apply` still had no finite limit. This observation concerns each fresh instance separately, within the existing bounded model. It allows a wrong constant to be repeated forever.

The [input count](../../compiler/src/verify/coverage/automatic/requests.rs) uses every graph prefix. `maxHandled` includes rejected input that ran a handler. `maxSources` may discount a specific branch only when it sends nothing and saves either no value or the previous binding unchanged. It counts deferred input on replay. A handler that only emits a log can still affect control flow. The value calculation includes every syntactic send site on every branch.

The [payload calculation](../../compiler/src/verify/forward/payloads.rs) counts constants, immutable arguments and handled input occurrences. It adds alternative origins and multiplies field counts. Two copies from `Pick` can mean two different picks. `maxFromOrigins` sums those bounds across distinct expression templates. `maxFromTypes` counts a whole [finite payload type](../../compiler/src/verify/forward/payloads/wire.rs) when possible. `maxFromTemplates` uses the better bound per field before multiplying and summing. A fixed string ID and an arbitrary `Option<Bool>` have at most three combinations per instance even though the caller can send many updates. Unknown terms, open types and overflow give no bound through that route. A finite queue count can still cap the answer.

[Generated commands and separate receipt tables](recipient.test.mjs) tested five payout requests with each delivered twice. One table allowed one commit per request, one remembered each method and entire payload, and one appended every delivery. They recorded 5, 1 and 10 commits. Changing the retry key produced 5, 2 and 10. Losing the recipient's remembered keys produced two commits even with the original code. Ten is only the observed count under this schedule. Arbitrary redelivery with no deduplication has no such limit.

## Where sampling missed a changed payment

The [comparison](../../scripts/compare.test.mjs) can visit every named handler and still miss a special case. We changed a payment ID only when twice the amount equals 24,690. The search sampled other values. The [refinement check](../../compiler/README.md#checking-equivalent-decisions) instead asked whether two admitted starts can disagree for the same input. Z3 returned 12,345. The generated code queued the wrong ID in SQLite. Run `node --test scripts/compare.test.mjs scripts/refine.test.mjs` with [Z3 on PATH](../../scripts/README.md#tools).

The opposite control replaces division by 100 in the fee function with division by 10 twice. The checker proved equality over the admitted domain. Removing guards or switching an executable predicate to its opposite blocked equivalence. A private task result rename was checked with no solver. These comparisons trust compilation. A [name capture bug](../../journal/2026-12-16-two-cents.md) made that dependency concrete.

### When can a handler safely use the second reading?

Run `node --test scripts/refine-reactions.test.mjs` with Z3 installed. In the [warehouse](../auto-holdout/fresh/warehouse/app.gamma), the second count can differ from the first. Only equal quantities for the same bin reach the post. [Checking expressions under earlier tests](../../compiler/src/refine/scalar/reactions.rs) permits changing the source of both the command and the saved quantity to the second reading. Removing the equality changes which inputs can get that far.

The [controls](../../scripts/refine-reactions.test.mjs) compare compiled results with a separate table for all 32 combinations of two small numbers and a flag, across six rewrites. A short-circuit test keeps a division by zero out of one computation. Evaluating the division before the test loses the proof. When the first test itself changes, the solver can find a disagreement for inputs that never occur. A changed result still requires a real execution from a fresh start.

### Which rewrites preserve a decision?

The [camera](../wildlife/crossing.gamma) uses `if west { "east" } else { "west" }`. Negating the test and swapping the answers can preserve the decision even when evaluating the test might fail. Both versions evaluate it once and leave the unselected answer alone. Reordering tests inside a conjunction takes a stronger argument. Moving division before the test for a zero denominator can turn a successful decision into a failure.

Run `node --test 04-bench/automatic/refine-decisions.test.mjs`. The [controls](refine-decisions.test.mjs) also calculate a record field from integer literals. Compare `1 + 2` with `3`, then try a calculation with an out-of-range intermediate and a small final result. Each step must succeed in the runtime's integer range. The [comparison](../../compiler/src/refine/normalize.rs) works on private copies of the programs and rechecks both. It leaves the TypeScript used in production unchanged. A missing proof still leaves execution search available.

### Can the winner and total be calculated another way?

At the bell, give a tie to the defending song. Compare these expressions.

```gamma
let winner = if away > home { challenger } else { defender }
```

```gamma
let winner = if home >= away { defender } else { challenger }
```

The [whole handler check](../../compiler/src/refine/scalar/reactions.rs)
can compare a branching handler for the state's own alarm when the
handler does not bind the alarm payload. It quantifies the clock,
including late firings, and checks the same activation or retirement
of timers, requests and saved data. Grouping the four bounded
counts by channel instead of song also passes. Every intermediate
sum must fit. With stock allowed to reach the maximum safe integer,
adding one then subtracting one can fail at the first addition.

A new pure helper used inside a changed branch can also be compared.
The proof uses both original bodies. Removing the helper from the
common program must leave **all other code** checked and identical,
including reattached executable guards. A remaining use outside the
compared handlers can block this proof. A solver example may involve
a state unreachable from a real start. Use `review` to look for
an executable trace.

With Node 24, a release compiler and Z3, run the [warehouse controls](refine-alarm.test.mjs)
and the [original poll](../exp11-encore/README.md#can-we-prove-the-three-rewrites).

```sh
node --test 04-bench/automatic/refine-alarm.test.mjs scripts/refine-normalization.test.mjs
node --test 04-bench/exp11-encore/refine.test.mjs
```

### Can I extract the order constructor?

The [recall experiment](../exp9-field-recalls/README.md#what-a-reader-could-tell-at-b61e3e2)
had two unresolved rewrites. One named the creation of an order.
The other renamed the local `order` parameter while the shop waited
for a search.

```gamma
fn currentOrder(number: Nat, log: Log) -> Order {
  Order { notice: number, yard: log.yard }
}
```

Compare the original creation of `Order` with
`let order = currentOrder(n.number, log)`. The fresh decision check
[expands the extra call](../../compiler/src/refine/normalize/helpers.rs)
when the arguments and result are already valid by construction.
It still checks unused arguments. A division can fail even if the
constructor discards that argument. Passing an integer to a `Nat`
validator can change the first error on a negative input. A user
refinement can add another failure.

A [separate pass](../../compiler/src/refine/normalize/bindings.rs)
renames only reads of the current state parameter. A later pattern or
local declaration can shadow the name. A send uses the old value to
build its arguments before introducing its new attempt ID.

```sh
node --test 04-bench/automatic/release-aliases.test.mjs
d=04-bench/exp9-field-recalls
tmp=$(mktemp -d)
node "$d/recipe.mjs" export "$tmp/app"
compiler/bin/gamma review "$tmp/app/original.gamma" "$tmp/app/51a7.gamma" --brief
compiler/bin/gamma review "$tmp/app/original.gamma" "$tmp/app/d4e6.gamma" --brief
```

Across [44 directions](release-aliases.test.mjs) on these inputs the
checker proved all five refactors in both directions. None of the 17
changed programs received a proof in either direction. The two new
proofs use structural equality after rewriting. A stored field,
executable guard, timer, public view or reply can still differ. The
test changes a migration that reads an old label and checks that
fresh equality does not establish compatibility with that checkpoint.

### Can I name the stock record before sending it?

The [parts depot](../depot/README.md) has two matching edits that used to leave comparison open. In one, `let stock = d.stock` precedes a request using `stock.revision` and `stock.expected`. The [pass](../../compiler/src/refine/normalize.rs) can substitute the original validated record path under the selected fields. It stops at a new binder, keeps aliases that have other uses and leaves checked annotations intact.

In the other edit the helper uses `!=` and exchanges the returned alternatives. [Helper normalization](../../compiler/src/refine/normalize/predicates.rs) retains the original input and output checks and the order of both operands. A caller can receive a tagged value with a payload. The unselected arm may still fail if evaluated.

```sh
node --test 04-bench/automatic/refine-{alias-choices,structured}.test.mjs
```

The [parcel controls](refine-alias-choices.test.mjs) include a second binding with the same name, a changed recipient, different first failures and a division by zero in an inactive branch. A separate [nested option control](refine-structured.test.mjs) checks both the direct branch proof and an equivalent expression that still needs the solver. Fresh equivalence does not cover a changed database migration or a different adapter.

### Can a retry safely rebuild the order?

[Aircheck](../aircheck/desk.gamma) stores the cut in `Sending` and carries it through `Checking`. A retry can send the saved cut or compute another one from the same immutable reel, cue and interval. It matters whether any other path could have replaced that cut. Two records of the same type can carry different orders.

[The proof](../../compiler/src/refine/carried.rs) follows every incoming assignment to the saved record. It requires one agreeing constructor built from immutable arguments, literals or supported arithmetic. It follows aliases and forwarded records around cycles. A cycle alone cannot supply the constructor. Reaching the record means the earlier calculation already succeeded with those inputs. Replacing a saved field or the whole record in an outgoing argument is then a private comparison step. Both resulting programs must still check and emit the same decision code. Enforcement remains a separate obligation.

Run `node --test scripts/refine-normalization.test.mjs`. [The pricing controls](../../scripts/refine-normalization.test.mjs) combine two initial paths with three constructor choices each, five possible updates and three ways of rebuilding a price. Of 135 comparisons, six were proved equal on fresh starts. Each of the other 129 had a different actual request on at least one of four histories. We ran 720 SQLite histories including the 45 originals. In 540 paired observations, 378 differed.

The proof compares Gamma record values, independent of JavaScript object identity. It covers fresh standalone v1 machines without imports, migrations, local exchanges or service keys. A migrated price of 99 can disagree with the 6 calculated from the current parameters. An old checkpoint cannot rely on this argument.

### When does a saved field still mean the original input?

The [bird census](../field-trial/README.md) requests `Atlas.find(survey, species, ...)` after losing a receipt. Can a maintainer use `entry.survey` and `entry.species` instead? The same record includes two observers and a count that came from events. The whole record could never have been built from the launch arguments alone.

[The compiler](../../compiler/src/refine/carried/fields.rs) follows each field through constructors, copies, partial updates, stays and re-entry. If the two programs would agree after substituting a start parameter, a [separate check](../../compiler/bin/model/refine-launch.mjs) asks Z3 whether any writer in **either original program** can break that equality. It even considers writers behind a false guard. On each side at least one incoming path from outside the group of states must be admissible. That path can still be unreachable from launch.

Use `node --test 04-bench/automatic/refine-launch.test.mjs`. In `gamma refine old.gamma new.gamma --json` look for `launch-field` obligations, their `states` and the list of `writers`. The [controls](refine-launch.test.mjs) change each incoming assignment and remove a handler from the solver input. One test restores a different well-typed ID directly in SQLite. The programs then disagree. The proof requires a fresh instance created by the compared release and an intact store.

This rule handles up to 16 direct primitive fields on ordinary records in standalone v1 machines. It excludes imports, service keys, local peers, tasks, migrations and linear or sealed records.

## Which answers will the program accept?

[Check a program against its own rules](upgrade-guards/README.md#can-the-application-pass-its-own-rules). An executable guard can refuse a request on every possible start. Gamma combines a proof about every send with a real SQLite refusal before reporting that the program cannot start. A filter that only admits an unusual input can look just as broken on samples.

Run `node --test 04-bench/automatic/enforced.test.mjs`. The [controls](enforced.test.mjs) invert a print request guard and a remote answer guard without changing the number of rules. In [`gamma compare --enforced`](../../compiler/README.md#finding-a-behavior-change), one release accepts a sample that the other refuses. Separate SQLite executions check the resulting rows. Editing an operation ID also stops the print before it can enter the queue. A disposable store with the answer check removed accepts another request's response.

Self-comparison on the 22 public programs with their shipped rules gave 19 sampled results, two local workers needing queue state and one scheduler that hit the step budget. The payment task and publisher rejected some synthetic local receipts on both sides. Counting those cases separately keeps a refusal from masquerading as a successful exchange. The comparison omits the worker, its verifier and the actual recipient.

## A different value on an earlier step

Run `node --test 04-bench/automatic/revisit.test.mjs`. A guard tested only after the bank times out rejects an original payout of 12,345. [Replaying a single edit](../../compiler/bin/model/compare-revisit.mjs) finds the changed amount. The [controls](revisit.test.mjs) reproduce the refusal in SQLite. They also use a later caller event to change a nested field of an earlier event and a timer to change a previous reply. Changing the earlier value can change which timer was armed. Reusing the old firing in that case would invent a difference.

One comparison can suggest a literal value for one field. Initially two coordinated changes or a solution to `amount * 2 == 24690` evaded these samples. Across the 22 public programs, the initial comparison with earlier input revisions under the shipped rules added 128 paired decisions, all in the full payout. All 22 kept their previous classifications.

Run `node --test 04-bench/automatic/inverse.test.mjs scripts/compare.test.mjs`. [Working backwards](../../compiler/bin/model/value-probe.mjs) through the actual operations can now recover `12345` for a payment or a saved submission, also reproducing a [computed caller input that stalls the program](deadlock-replay.test.mjs). The probe can confuse unrelated quantities with the same value. It makes suggestions only. The [controls](revisit.test.mjs) still include a missed example using two inequalities in place of that equality.

### What if two fields have to change together?

Run `node --test 04-bench/automatic/caller-values.test.mjs`. The [second application](../auto-holdout/fresh/README.md) exposed six false negatives in the search for a changed decision. The earlier search never tried an eligible pair of different reviewers on those edits. [Combining scalar fields](../../compiler/bin/model/caller-values.mjs) produces examples for all six. The [tests](caller-values.test.mjs) replay all nine conference differences, including the intended one, through separate SQLite stores reopened before each event. They also shorten the depth, cut the decision budget one step early and cap a four-number record.

A sequence outside the original reference table demonstrated why a rejected score matters. The first report scores 1. A report scoring 7 gets rejected but overwrites the 1 in one version. When a valid 3 arrives, that version offers an oral presentation and the original declines. Nobody wrote an invariant forbidding this. A direct comparison can show the difference, leaving the choice of behavior to the program's owner.

## Upgrading a saved instance

Run `node --test 04-bench/automatic/ignored-upgrade.test.mjs 04-bench/automatic/upgrade-matrix.test.mjs`. The [matrix](upgrade-matrix.test.mjs) changes what happens on a timeout and an alarm. It checks 288 pairs against a hand-written compatibility table, then reopens four file-backed histories for each of the 98 compatible pairs. At `1e52e50`, the store refused 24 of those histories on a pending read and 11 on an active timer. All 392 now reopen. [A separate adapter](ignored-upgrade.test.mjs) actually times out the recovered request and checks the remaining work. The matrix covers one read, one alarm and an unchanged state layout. It allows compatible handlers to do different things.

Run `node --test 04-bench/automatic/validator-upgrade.test.mjs`. A [validator](validator-upgrade.test.mjs) behind `type Score = Int where accepted(self)` excludes a band of three integers. Move that band by three. A queued event and a delayed answer with 73,125 now fail at different points. Twelve sampled checkpoints and 54 continuations missed the change. The [structural check](../../compiler/src/compat/validators.rs) follows changed dependencies even across imported modules. It also flags a purely algebraic rewrite when it cannot tell whether the accepted values stayed the same. Unrelated code can change without blocking this check.

Even two v2 builds must still read unopened v1 tickets in the same way to qualify as a preserved edit. Run `node --test scripts/refine-migration.test.mjs`. [A payment](../../scripts/refine-migration.test.mjs) saved with the original writer returned the posting before an edit to the v2 migration, and the permit after. A changed prior schema in a filing example refused the same ticket. Fresh equivalence held for both edits. The [historical comparison](../../compiler/src/refine/migration.rs) blocks a clean `review` until it matches checked code or direct field copies. It cannot establish whether an older schema was declared truthfully.

Run `node --test scripts/refine-migration.test.mjs`. The [direct copy check](../../compiler/README.md#checking-equivalent-decisions) covered the private rename between the two payment tasks. To isolate the migration we explicitly excluded the five newer executable rules. Swapping a posting and its permit in one arm left the fresh proof and declaration comparison intact. An old SQLite instance upgraded successfully and showed the permit where the caller expected the posting. `--require-migration` blocked it. Of four ways to fill two fields from two strings only the correct one passed, even though all four agree on equal sample values.

Run `node --test 04-bench/automatic/upgrade.test.mjs` with the compiler built and Node 24. [The sampler](../../compiler/bin/model/upgrade.mjs) constructs a prefix with the old program, closes SQLite and reopens two copies. One keeps the previous release and the other upgrades. Both read the old public view versions and receive the same continuation. A candidate can add views or change its private data. [The comparison](../../compiler/bin/model/upgrade-store.mjs) observes unfinished requests, deferred messages, timers, emitted calls, replies to callers and terminal results. It keeps runtime rules enabled. An observed change has to recur after rebuilding both versions with the ordinary runtime and creating another database.

The [controls](upgrade.test.mjs) change a stored payment key without changing fresh decisions, swap two fields, lose a claimed write's recovery value, alter a completed ticket and change a deadline by a millisecond. A delayed caller can beat a due timer. A separate mutation of a disposable SQLite implementation loses pending requests on migration. The tests label differences. Whether a change is desirable belongs to the release owner.

On the 22 public programs, comparing each with itself exercised 182 distinct checkpoints and 758 continuations across 17 programs. Thirty checkpoints had a claimed batch, four had one reply and an outstanding sibling, and 49 had already completed. The remaining five programs require a local peer and returned `unverified`. The default uses two starting values, at most twelve ordinary checkpoints of up to four steps after creation, up to six extra interruptions and six paths of at most two steps per checkpoint. The runner gets synthetic replies. A clean run establishes no general upgrade guarantee.

### Can we upgrade between two replies?

A bank reports `Blocked` while a funds check is still running. The [new migration](upgrade.test.mjs) remembers that one check replied and accidentally treats that as approval. After the restart, the same `Good` reply to the funds check now queues a payment. The previous version stops. Both versions agree on fresh starts. The older comparison visited every state and missed this change.

The [sampler](../../compiler/bin/model/upgrade.mjs) tries one ordinary answer at a time in a two-request dispatch. The [store check](../../compiler/bin/model/upgrade-store.mjs) requires that exact claim to have settled and the other to remain dispatched. A guard refusal or cancellation cannot stand in for that checkpoint. Each difference must replay from a second build. See `upgrade.explored.interrupted` and `upgrade.change.prefix`. Timer races, larger groups and arbitrary reply values remain outside this sample.

Run `node --test 04-bench/automatic/upgrade.test.mjs`. On the 22 programs, switching interruptions off left 178 checkpoints and 739 continuations. Parallel payout and the parallel Pi driver supplied the four additional checkpoints.

### Which old requests and replies will the new rules admit?

[Compare the executable rules](upgrade-guards/README.md) using the same immutable context and command on both sides. Test command admission first and reply admission for a command accepted by both versions. A typed difference can involve a request the old program never sends.

### Would the new payment pass the previous fee check?

[Compare both releases](upgrade-guards/README.md#would-todays-code-pass-yesterdays-checks).
An edit to the fee helper can change every check alongside the code.
`evidence.priorRequests` uses the previous implementation of that helper
on each new construction, then requires a committed example. A changed
payment amount and an old rule refusal can both appear in the brief review.
For a [two-caller Writer](upgrade-guards/README.md#whose-record-comes-next),
this includes comparing the outgoing item to the second caller's record
after the first one resumes. [Answers have a separate check](upgrade-guards/README.md#would-the-older-release-accept-that-answer).
For example, the program can still archive the wrong digest even when
every request is correct. In a [nine-program comparison](upgrade-guards/README.md#what-if-the-next-release-keeps-only-five-checks),
five retained reply rules and the candidate code together met 35
earlier payload requirements. Removing any one of those five produced
a concrete failure. With no earlier release, [two callers](#can-the-right-caller-get-another-tickets-receipt)
and [a file archive](#what-if-the-receipt-names-a-different-file) show
possible mismatches on those same five routes. Choosing which to forbid
still takes knowledge of the service.

### Can an upgrade calculate the same saved value?

With Z3 installed, `node --test scripts/refine-migration.test.mjs` also checks [computed migrations](../../compiler/src/refine/scalar/migration.rs). A bounded count can be replaced with `(count + 1) - 1`. Removing its upper bound can invalidate the first addition. We require a nonempty starting domain and check every evaluated intermediate operation. The proof trusts the checked scalar translation, the generated reader and Z3. The same suite updates a reading inside two imported records. It swaps the readings, removes the upper bound on just one type and triggers division by zero on the last reading. A [Payout test](core-upgrade-standalone.test.mjs) distinguishes a typed example from an earlier commit that actually reached the fourth wait. The sensor example also copies the saved pair through a helper. A discarded helper result and an unused helper argument each trigger a validator on an out-of-range reading.

For a different edit the public view still says pending immediately after migration, but on settlement the filing ID can change. A second edit can divide by zero. The ordinary sample missed both. Each failed the saved field obligation at 12,345. A generated snapshot satisfying the old type need not be reachable. The [experiment](../../scripts/refine-migration.test.mjs) also starts an actual ticket at that number and independently checks the changed filing and rollback.

### Can the old program create that record?

The original typed example could combine an initial counter of zero with a saved value of 12,345. The application copies the initial counter, so that particular combination is impossible. The [search](../../compiler/bin/model/migration-targets.mjs) asks for *any* old decision path that stores a value violating the migration check. String literals keep their meanings even if the releases use different internal numbers. A missing assignment can admit an impossible candidate.

The [replay](../../compiler/bin/model/migration-history.mjs) starts with an empty database and the old executable. It reopens two copies and compares immediate results and continuations on the same inputs. A second run uses new builds and a new database. A reproduced public difference or migration failure gives `CHANGED`. Reaching only a changed private field leaves `UNVERIFIED`. The original saved-field question remains separate. `refine --require-migration` still requires every valid record to work.

Run `node --test scripts/refine-migration.test.mjs`. One case needs `File(12318)` because the old program adds 27 before storing. Only `Settle` followed by `Finish` reveals the changed answer. A timer case starts at 11,345 ms to reach 12,345 ms. Another needs a real pending read. An old reply guard that rejects the value prevents this history. The search covers up to four scalar obligations, 48 paths of nine decisions per question, twelve reached checkpoints and up to twelve continuations of three actions per checkpoint. It assumes a single instance, simulated time and ordinary single-request replies. A miss leaves reachability open.

### What if one rare reply changes the upgrade?

The general interruption sample tried three checkpoints and missed [a score of 73,125](upgrade.test.mjs). A computed migration changed its treatment of exactly that value. Once Z3 proposes the earlier steps, the old program has to commit the score while a second request is still outstanding. The last step may use a pair of pending calls with no due timer or expired cutoff. The actual calls, including both attempt IDs and generations, must agree with the proposal.

Run `node --test 04-bench/automatic/upgrade.test.mjs`. The command also tests a guard that refuses the number and an edit affecting only private memory. The first leaves no checkpoint. The second has a changed record without a public difference on the tried continuations. Neither is evidence of a payment.

### Which values would the next version reject?

With Node 24, TLC, Z3 and a built compiler, run these from the repository root.

```sh
node --test 04-bench/automatic/validator-evidence.test.mjs
node 04-bench/automatic/validator-matrix.mjs
```

[One change](validator-evidence.test.mjs) moves the excluded quotient in `accepted(self)` from 24,374 to 24,375. The type still says `Score`. A queued `Grade` can now contain a value the new version rejects. So can a reply to an earlier read. One lost value is 73,125. One newly admitted value is 73,122.

`compat` still reports `E0417` without needing a solver. When this is the only obstacle in that check, [review](../../compiler/bin/model/validator-evidence.mjs) asks three questions per changed scalar. Do both accept a common value? Is any value lost? Is any value added? The [translation](../../compiler/src/refine/scalar/validators.rs) follows supported helper calls, including their argument and result checks. An evaluated division by zero or overflow prevents admission. We repeat each positive example with the generated assertions on both builds and direct caller or reply validators where available. In the review archive, `z3 validators/validator-1.smt2` repeats the three questions on the first alias.

In the [finite exercise](validator-matrix.mjs), each of twelve predicates excludes all integers outside −8 through 8. Independently evaluating all admitted candidates for 132 ordered pairs gave two equal sets, 29 strict extensions, 90 losses and eleven empty starting sets. All classifications matched. A loss can also admit new values. An empty baseline stays unverified. The check handles up to 16 changed aliases, leaving unsupported expressions unresolved. This says which primitive values are accepted. It cannot guarantee that a particular value occurs in an actual queue.

### Could the old program really store that value?

Run `node --test 04-bench/automatic/validator-history.test.mjs 04-bench/automatic/validator-upgrade.test.mjs`. The [search](../../compiler/bin/model/validator-history.mjs) tries the lost value in stored context, caller and reply inputs. Only the old program creates jobs. We replay an old history from startup, close the database and reopen two copies. The copy reopened with the old release must work. The candidate must reject the other one at the targeted step. Confirming this twice changes `review` to `CHANGED`. The general `compat` check remains unverified. We never treat the absence of a replay as evidence of compatibility.

The search checks elapsed time between trials and stops starting work after five seconds. It also stops at six confirmed histories or 24 trials. The report lists the limits in `bounds` and records which ones stopped the search in `gaps`. One confirmed difference still counts when time runs out.

When the score is queued before the upgrade, reopening under the new release fails. In another run, only the pending read is saved. Reopening now works, but the reply with that score fails. A third case needs a `Begin` event before the service can issue a read. The search refuses to substitute an ignored event or a reply forbidden by the original executable guard.

The [input builder](../../compiler/bin/model/validator-inputs.mjs) selects a single path. For instance, `Grade.savedGrade.Ok.Some = 0` fills in a complete grade and selects both variants. A zero under `Err`, an empty list and a `None` cannot supply this evidence. The [independent check](validator-history.test.mjs) tested eight shapes in 24 histories including map keys, map values and a named sum. We check an earlier checkpoint without a queued item before blaming that item. Only persisted context can supply a startup example. An arithmetic error on a different generated input is recorded as a search gap. Ordinary execution checks still report it.

We try at most 24 target paths, 16 old prefixes with three inputs after startup, 24 trials and six histories. Collections contain a single entry. A reply needs a single pending request. No local peers or real services participate. `evidence.validatorHistories` records any successful replays, search counts and omissions.

## Restarting the program

From the repository root on a system supporting `SIGKILL`, after `npm ci` and `npm run build:compiler`, use the `scratch` tree from the baseline.

```sh
GAMMA_CORPUS="$scratch/base" node 04-bench/automatic/exercises.mjs "$scratch/runs"
node --test scripts/compare.test.mjs 04-bench/automatic/recovery.test.mjs
```

[The driver](exercises.mjs) compares each bare program with itself, then tries [real process failures](../../compiler/README.md#testing-process-failure). The first run found no difference on 21 self-comparisons. The scheduler exhausted 100,000 paired decisions and returned `unverified`. Adding [local handoff checks](../../compiler/bin/model/recover-local.mjs) to the first 17 recovery runs brought the experiment to 22 entry points. There were 256 process kills and 230 rejected duplicate or stale deliveries. The two sides of a pair can select the same configuration. Counting that configuration once gives **20 configurations, 221 kills, 201 rejected attempts**. Five configurations repeated a write and payload. They include scheduler, full payout, the drain fixture, the file archiver and the publisher with its Indexer.

For a local call, `compiler/bin/gamma review 04-bench/exp5-publish/publish.gamma --recover --peer 04-bench/exp5-publish/indexer.gamma --brief` selects the Indexer explicitly. The [CLI controls](recovery.test.mjs) keep it in another directory, remove it and substitute a Writer from a different interface. With two positional files, recovery exercises the candidate with that partner. Test the partner’s own changes separately. When the two callers match the uninterrupted run, this checks agreement with the same program under simulated replies. A wrong branch can be perfectly repeatable.

The two payment releases use one Writer. Starting from the Writer selects the latest payment release unless `--peer` selects a specific file. A synthetic repository response can send the Indexer through `Absent` and `Head` and on to another `Repository.apply` after an uncertain write. That says nothing about whether an actual repository can answer that way. The controls also change one Writer retry, corrupt the saved local answer and allow a stale read from a prior generation.

The [controls](recovery.test.mjs) also run with the shipped rules enabled. After a bank records a full payout, kill the worker before its answer. Reopening generates `UncertainCrash`. If the lookup times out, the retry timer leads to an identical request. The ordinary recipient records it twice. The unique table records it once. No inaccurate lookup reply is needed. With the file archiver, the repeated publication instead needs the synthetic `Absent` answer. That case does depend on whether the recipient can give that answer after the first commit.

The smaller introductory payout stops after a missing lookup. Editing it to send again produces the second record. A separate database change lets a stale reply settle a newer generation of the same read. The test must fail on that change. A deliberately copied transport request is recorded separately in every case.

### Which reply did SQLite commit?

Run `node --test 04-bench/automatic/recovery-settlements.test.mjs`. The [example](recovery-settlements.test.mjs) makes two concurrent reads of the same method. Processing one answer cancels its sibling and issues a third read. The second and third adapters both report the same number. Only the first and third attempts settle.

The [observer](../../compiler/bin/model/recovery-dispatch.mjs) captures the attempt, claim generation and incoming answer before each generated step. At commit it requires exactly one matching new settled row in the same instance. A [second pass](../../compiler/bin/model/recovery-settlements.mjs) checks the serialized history against its checkpoint and its own branch of adapter calls. Expiry and uncertain crash come from the runner. Local replies use the existing participant check. A saved trace cannot replace the SQLite observation on the live run.

### What if the worker needs two people to agree?

Run `compiler/bin/gamma review 04-bench/auto-holdout/fresh/warehouse/app.gamma --recover` and `node --test 04-bench/automatic/caller-crashes.test.mjs`. The [stocktake](../auto-holdout/fresh/warehouse/README.md) needs two counts from different badges for the same bin, with matching units, before expiry. Other inputs can easily reach cancellation or manual review without issuing anything.

After ordinary, reply and timer cases, [one more search](../../compiler/bin/model/caller-crashes.mjs) targets operations that still lack a send interruption. It solves for startup and caller inputs together. A fresh store enforces every rule. Only a single pending command without a due timer or buffered input qualifies. Each selected worker must reproduce the exact claim and checkpoint before dying. A write needs room for both sides of the simulated recipient commit. See `discovery.callerPaths` and the corresponding `fromCaller` cases.

The [frozen exercise](../auto-holdout/fresh/README.md) includes 13 warehouse variants. At `832867c` the worker interrupted this operation in just one, where a repeated badge was enough. Retesting the same sources reached all 13. Only `resend` repeated the write in the tested restart schedules. Two spare slots can [interrupt the final caller](../auto-holdout/fresh/README.md#what-did-we-actually-interrupt) just before and after commit. The two rows in `discovery.callerPaths.commits` must match the same input history. This lets a restarted worker receive an ordinary answer as well. The machine cannot tell if an actual recipient deduplicates those requests.

### Can the worker reach the write?

Run `compiler/bin/gamma review 04-bench/auto-holdout/supply/app.gamma --recover` and `node --test 04-bench/automatic/reply-crashes.test.mjs`. With the original input sampler the worker never issued the move. The new search replays [solver suggestions](../../compiler/bin/model/reply-crashes.mjs) through normal caller and adapter interfaces. During discovery it saves a digest of every selected checkpoint. A separate process must reproduce the trace, claims and both databases before dying. Requests still have to agree with equations about the independently recorded starting arguments. The test also changes one argument, claim, reply, attempt and checkpoint separately.

The original sampler has first choice of all 20 cases. For any missing read or write the additional pass can try up to 24 histories of at most eight events. It needs a single machine, no buffered input or due timers, and one pending call per reply with its first claim at the time of delivery. An observed response helps find the crash. The simulated service can answer differently after restart.

[One additional schedule](recovery-timers.test.mjs) can hold other reads before their timeouts. It answers reads at time zero in the observed order, including a chain where one read queues the next. The last read can arm the timer or open another read batch. The worker fires the only timer at its due time. A cutoff example or a [confirmed reply](../../compiler/bin/model/reply-crashes.mjs) can supply the inputs. Each read counts toward the depth bound. At handoff the worker must see one write and no other work. A reply example must match the whole fresh claim, including payload, attempt and cutoff. See the [print desk replays](../auto-holdout/dispatch/README.md#can-a-restarting-worker-reach-the-booking). The worker repeats the exact checkpoints in a separate process. Spare positions can change one reply field or insert the first payload-free caller between a recipient commit and the reply. Failed or missing proposals cannot establish what a service would do.

```sh
compiler/bin/gamma recover 04-bench/auto-holdout/dispatch/dispatch.gamma
node --test 04-bench/automatic/recovery-timers.test.mjs
```

The original print desk went from 11 to 16 actual process kills with 20 ignored redeliveries and 144 body comparisons. A changed order number in the booking receipt led to CheckWithPress. The [desk releases](../auto-holdout/dispatch/README.md) include a version that still reports Reserved and another that reports Withdrawn after the shop recorded the job.

### Can one read start the next before the timer?

A cold store locates a bin, inspects its seal, waits one second and archives the lot if the seal is still valid. The two reads have different attempt numbers. The second can be queued only after the first reply. An earlier recovery search tried seven more inputs and still never interrupted the archive write.

Run `node --test 04-bench/automatic/recovery-timers.test.mjs`. The [worker](../../compiler/bin/model/recovery-timers.mjs) uses real read pumps, checks both settlements and the newly armed timer, then dispatches one millisecond before expiry. It can also keep a sibling read open after a serial reply. No clock jump past a sibling timeout is allowed.

The first 12 process kills were unchanged. The extra five include a crash before recording the archive, one after recording it and three committed outcomes. Nine more redelivery checks bring the total to 20. Reissuing after a lost acknowledgment can give two ordinary archive records. [Controls](recovery-timers.test.mjs) check the cold databases and change an earlier claim generation, the settlement order and the timer identity. The existing 20-kill cap and depth limit still apply. Expiry and timeout remain unobserved on this path.

### Did the carrier take the shipment?

Run `node --test 04-bench/automatic/recovery-timer-writes.test.mjs`. A permit arrives before a one-second timer. The [test program](recovery-timer-writes.test.mjs) then asks Accounts to charge and Carrier to release. Their ordinary replies lead to Shipped. The worker claims both before committing either reply.

| Where the process dies | Charge records | Carrier records | Local result after reopening |
| --- | ---: | ---: | --- |
| Before charging | 0 | 0 | Cancelled |
| After charging | 1 | 0 | Cancelled |
| Before release | 1 | 0 | Cancelled |
| After release | 1 | 1 | Cancelled |
| After both replies settle | 1 | 1 | Shipped |

The last interruption before settlement matters. The worker handles `Accounts.charge::UncertainCrash` and leaves Sending. That cancels the local carrier attempt without hearing its answer. The separate simulated recipient still has a release. Keeping Sending on the first uncertainty lets the second uncertainty reach CheckCarrier. No business rule is supplied to `review --recover`. The reviewer decides what the recorded shipment means.

The [search](../../compiler/bin/model/recovery-timers.mjs) retains the four original kills and adds five. Each route needs a confirmed dispatch on the same history through the alarm. The test checks the cold stores with the ordinary runtime. It changes the order of claims and a timeout independently. Two named lanes can call one method even with identical bodies. The worker tracks two attempts while a recipient deduplicating by method and body sees one distinct record.

All interruptions around the recipients must fit under the existing cap of twenty. A final committed case needs room and actual settlements. Repeated identical routes, mixed reads and writes on this alarm, expired commands, delayed replies and other delivery orders stay outside the check.

### Can the worker accept a matching receipt after a crash?

```sh
compiler/bin/gamma recover 04-bench/auto-holdout/supply/app.gamma
node --test 04-bench/automatic/recovery-receipts.test.mjs
```

The first cold runs missed a route to Done. Now [try a receipt](../../compiler/bin/model/recovery-receipts.mjs) containing one whole record argument of the interrupted write and a string. Two separate restarts reach the lookup. One loses the recorded write answer. The other loses the read after a timeout and claims it again under generation two. A probe requires a single recorded write to that method, agreement on issued and claimed commands, a single lookup on the same service, and no timers or buffered callers. There can be no intervening decision. If the simulated reply doesn't pass the generated checks, it supplies no evidence.

In Crates the two sites each added nine outcomes to the original set. Two nonempty references gave Done. An empty reference or changing any one of six move fields gave Investigate. The original answers keep priority. Each restart can spend only the remaining part of its 16 nested answer trials. See `recovery.outcomes[].receipt` on the crash case for the write and lookup attempts, generation and edited field. These replies are hypothetical. The experiment cannot establish how the service identifies receipts.

### Does the request survive restart?

Use Z3 on PATH for the corpus driver above. Run `node --test 04-bench/automatic/outgoing-recovery.test.mjs` or `compiler/bin/gamma review 04-bench/exp2-payout/intro/payout.gamma --recover`. The [audit](../../compiler/bin/model/outgoing-recovery.mjs) checks operation-wide equations against the original crash input. For a Writer, the independent starting point is the recorded single-subject assignment. A method name alone cannot attribute a simulated receipt to a lane or a member of a local pair. The audit skips those receipts.

Fifteen of 22 entry points had applicable rules. All 23,636 comparisons agreed. Snapshot counts include repeated observations of the same work, across the full 22 runs.

| Observation | Before restart | After restart |
| --- | ---: | ---: |
| Active SQLite requests | 120 | 464 |
| Local calls | 34 | 1,171 |
| Adapter arguments | 249 | 4,505 |
| Simulated recipient rows | 90 | 1,304 |

The [controls](outgoing-recovery.test.mjs) change cents during persistence, the ID delivered after reboot and cents at a simulated recipient. Each contradicts an inferred equation. The earlier restart check succeeded on all three. The full request check below now fails on them too. Editing the source to add a cent changes the equation itself. All observations then agree. Compare to the previous release or check a requirement to judge the extra cent.

### Did the whole request survive?

Run `node --test 04-bench/automatic/recovery-bodies.test.mjs`. [The check](../../compiler/bin/model/recovery-bodies.mjs) takes a JSON copy of each generated request and local transfer before the store sees it. It compares the observed bodies using instance and attempt IDs. After a kill, the expected body comes from the worker's earlier decision. Both mock recipients are also compared against the observed deliveries, grouping lanes under their common method. Ordinary records count each delivery. The second table counts each distinct method and body once.

Across 22 stripped entries, 18 issued work. All 20,083 full comparisons agreed. The figures count repeated observations, including shared callers and workers. The outbox count below includes active snapshots. A separate check also inspects settled and cancelled rows.

| Observation | Before restart | After restart |
| --- | ---: | ---: |
| Active SQLite requests | 173 | 1,452 |
| Local subjects | 57 | 2,053 |
| Adapter arguments | 370 | 11,287 |
| Simulated recipient groups | 159 | 4,532 |

The [controls](recovery-bodies.test.mjs) change an optional note in SQLite, on retirement and during handoff. They also change an assigned posting and insert an extra record only in the deduplicated table. Each change is detected. Rewriting the program itself to omit the note passes. A wrong request copied faithfully remains a wrong request. The comparison excludes the separately forced copies and delayed arrivals.

### Which deadline survived the crash?

Run `node --test 04-bench/automatic/recovery-dispatch.test.mjs`. A request with a one-second timeout and an absolute cutoff at 5,000 ms is reclaimed under a new generation with those exact settings. A later decision after backoff issues a new request with a two-second timeout and a cutoff at 10,010 ms.

The [probe](../../compiler/bin/model/recovery-dispatch.mjs) copies the generated decision's values before handing them to the store. It joins each command to a committed step, then checks every outbox row, including cancelled and settled attempts, and each simulated adapter call. The child records this evidence before it dies. Reopening the same wrong value would pass a database fingerprint comparison alone. A caller and its worker can both use attempt number one. Their instance IDs keep them apart.

In the [corpus run](exercises.mjs), 18 of 22 entries exercised this check. Two used dispatch cutoffs. They covered 59 routes when summed across entries, including shared participants more than once. The 256 kills become 221 after counting identical task and worker configurations once.

[The controls](recovery-dispatch.test.mjs) include a two-day extension in SQLite, changing only a reclaimed read at the adapter, changing the checkpoint evidence alone and making an expiry decision one millisecond too late at the boundary. Each failed. Changing the timeout in the Gamma program itself works when the whole path agrees. This measures agreement with the initial decision. It says nothing about the right value, real time at the recipient or a production upgrade.

### A truthful missing receipt

Run `node --test 04-bench/automatic/delayed-write.test.mjs` or `compiler/bin/gamma review 04-bench/exp2-payout/intro/payout.gamma --recover`. The [scheduler](../../compiler/bin/model/delayed-write.mjs) keeps a single interrupted command in transit through restart. It delivers that original exactly once after a read of the same service and a later stop. A new write can get there before the first. The old results before the delivery remain in `outcome.writes`.

Across the 22 stripped programs, this produced 15 schedules in six. The scheduler, full payout and file archive each sent a second write first. The generated replies are hypothetical. A [control on the demo worker](delayed-write.test.mjs) instead saves the first debit as a message, kills the process, runs the demo's own SQL lookup and finally delivers the original. The lookup truthfully returned `Missing`. Stopping for review left one late debit. Retrying produced two debits. Retrying with a unique order constraint left one.

The service in this experiment accepts late commands. Deduplication by the whole payload and a unique index on one field answer different questions. The file archive control changes a field and defeats exact deduplication. The search excludes local peers and needs a payload-free read answer and no earlier record for that service.

### When cancellation arrives too late

Run `node --test 04-bench/automatic/retired-writes.test.mjs`. The [test](retired-writes.test.mjs) adds a second exposure to [a camera controller](observatory.gamma). The generated worker dies on either side of recording exposure 2. On restart, recovery of exposure 1 changes state and retires exposure 2 without committing its reply. The [report](../../compiler/bin/model/retired-writes.mjs) checks instance, attempt, generation, operation, payload and outbox status. It shows one example per affected crash point. The two local checkpoints match. An ordinary simulated recipient has one more record in the later crash.

A separate test uses two SQLite files. It records X alone or X and Y before reopening the same kind of worker. Both runs inspect only X, finish and leave the second attempt cancelled. The test also repeats the same payload, handles both replies on `stay` and alters the generation reported by the host. These runs establish a possibility under the tested schedule. A recipient that deduplicates on a different key can see another outcome. The finite control check still returns `E0804` on these overlapping writes.

### Can I see the choice on one page?

```sh
compiler/bin/gamma review 04-bench/exp13-radio/original.gamma --brief
compiler/bin/gamma review 04-bench/exp14-split/workshop.gamma --decisions
node --test 04-bench/automatic/allocation-brief.test.mjs
node 04-bench/automatic/allocation-brief-audit.mjs "$(mktemp -d)"
```

In the [mix desk](../exp13-radio/owner.txt), a missing sheet has
revision zero. Publishing requires positive revisions. Collecting both
facts on one page explains why an early request normally goes nowhere.
A change from `=` to `≤` can still let a stale request through.

The [short version](../../compiler/bin/model/allocation-brief.mjs) follows
one live state through optional record updates and one final calculation.
It needs checked integer inputs, the opening, all caller decisions,
committed examples, the public records and a terminal read after reopening.
A missing condition, an unexplained field or an oversized summary leaves
the usual highlights in place. Existing reported problems come first.
`--decisions` keeps the equations with the branch that evaluates them.
It also shows the comparison with competing allocations when proved.

A proof compares **the limits printed on the page**. A concrete
disagreement with a proposed limit or difference is marked as a SQLite
example. The owner can tell whether the comparison is relevant.
Even a proof that every seat was assigned optimally can omit a limit on
the number of kits.

The [audit](allocation-brief-audit.mjs) caches its reports in the directory
supplied. Use a fresh directory to run a new compiler. It compares the
bodies after removing the filename and output path. Thirteen different
texts for the seventeen radio programs and seven for the eight workshop
programs separate the chosen changes from their respective controls.
These programs informed the design. See the separate
[reading experiment](../exp13-radio/reading.md) for what readers inferred.

### What if I change only the number of kits?

```sh
compiler/bin/gamma review 04-bench/exp14-split/workshop.gamma
node --test 04-bench/automatic/input-effect.test.mjs
node 04-bench/automatic/input-effect-audit.mjs
```

Changing the number of kits can change the seating plan. Removing the
cap leaves a program that is optimal under different constraints.
[Now vary that field alone](../../compiler/bin/model/input-effect-proof.mjs).
The new decision provably ignores it. Likewise a radio edit incorrectly
uses the end of a track to constrain its entrance. The incoming limit
stops mattering and the outgoing limit starts to matter.

Make two copies of a scalar caller decision, including validation.
Hold the clock and all the other components constant. Require the first
to finish. Can the second stay open, reach another terminal state or
store a different terminal field? Check totality separately. Reject
a broken or unsupported projection, including an unchecked evaluation.
An equality on a redundant input can make varying just that input
impossible. Such a field earns no conclusion.

In `eventRules` look for a row with `inputEffects`. For each reported
field the [search](../../compiler/bin/model/input-effect-replay.mjs)
uses a real sequence of at most eight decisions including launch. It
tries to vary just one submitted value, and verifies that exactly the
requested decision field differs. A difference requires two fresh
commits. Independence also needs the universal solver result. A field
without a confirmed pair remains open. The comparison covers **one
decision**. Earlier reads and the contents of two unfinished states
can still differ. It says nothing about which inputs should matter.

The [audit](input-effect-audit.mjs) checks 25 programs, runs the saved
solver queries again, and reads the previous and final SQLite rows
after submitting each history through the store API. The 304 pairs gave 269 differences and 35 proofs of independence. A separate run checked 658 solver answers and 2,240 dispatches in 608 fresh histories. See also the
[negative controls](input-effect.test.mjs) for frozen values, a late
threshold, changing the schema, changing two inputs and changing a
stored result.

### Can a short mix count as ready?

Run `node --test 04-bench/automatic/shared-calculation.test.mjs`.
The [radio edit](../exp13-radio/edits.mjs) accepts a one-second gap.
Both programs produce the same three words. Only one can say `"Ready"`
when `drift = -1`. A fresh SQLite run reaches that edge. The same
check shows a workshop that reports `"Seated"` with one waiting.

The [range check](../../compiler/bin/model/result-bands.mjs) tries
cuts at integer constants in the label expression and their successors.
For each interval, ask which labels can coincide with it. A candidate
has to give each label one interval. The final decision query compares
membership in each interval with the original output label, in both
directions. See `bands` on the event cell and rerun its `.smt2` file.

Read a range as a test on the numbers that are produced. Packing
produces multiples of 256. A threshold at 256 says nothing about the
possibility of producing 257. If one label appears in disjoint ranges,
keep the formula. This check also cannot guarantee that `drift` itself
is the right subtraction. Compare the [separate allocation check](#could-any-other-pair-do-better).

### Could any other pair do better?

```sh
compiler/bin/gamma review 04-bench/exp14-split/workshop.gamma
compiler/bin/gamma review 04-bench/exp13-radio/original.gamma
node --test 04-bench/automatic/split.test.mjs 04-bench/automatic/shared-calculation.test.mjs
```

The workshop has one free window chair, six aisle chairs, five kits and
seven signups. The answer is one and four, with two waiting. Why? Under
these constraints there is no closer total. Among allocations at that
distance, none has a smaller difference between the two amounts.
A tie goes to the window table.

The [proposal](../../compiler/bin/model/split-proposals.mjs) starts from a
checked terminal calculation. Look for one result computed by subtracting
another from a total, and a sum of two limits among the ceilings on that
total. Compare the signed terms in a reported difference to help distinguish
a target from a shared capacity. A conditional limit stays conditional.
There is no promise that an arbitrary optimization will be recognized.

The [proof](../../compiler/bin/model/split-proof.mjs) compares the actual
amounts with two arbitrary mathematical integers. Are the amounts
nonnegative and within the stated limits? Can an allowed pair bring their
sum closer to the target? In a tie, can another pair improve on the
displayed priorities? The solver must exclude every violation, for all
inputs and saved values in the selected decision domain. It separately
checks any stated remainder. Look for `splitU` and `splitV` in the
event proof. The [SQLite check](../../compiler/bin/model/split-replay.mjs)
solves each concrete split again using integer arithmetic.

**Try to disprove the guess.** If the computed amounts can cross an
apparent bound, or another output can differ from a suggested remainder,
try to reach that case while replaying each result label. For example,
the [miscount](../exp14-split/edits.mjs) seats one person in the aisle
and puts one on the waiting list for a single signup. In `examples`
look for `comparison`. It includes the actual numbers from a fresh
SQLite history. The preference can fail on a particular path. A failed
solver guess alone produces no message. The numerical comparison is an
observation and carries no assumption about what the owner intended.

**Read the limits.** Delete the check on available kits and the altered
plan can still be optimal for the chairs alone. The displayed comparison
then has no separate total cap. Change only the meaning of `"Seated"`
and the arithmetic stays true. These properties describe the computed
answers under explicit constraints. They cannot tell us whether an
owner wanted different limits or a different label.

### When should an explanation keep the local names?

The [print workshop](../exp14-split/README.md) can compute four
outputs without exceeding the expression budget. Fully expanding them
repeats the table capacities and number of people seated. The
[calculation pass](../../compiler/bin/model/shared-calculation.mjs)
tries to keep common intermediate numbers for long formulas. If all
outputs already have proofs, the new list of equations must also be
shorter. Each moved output is checked again. If that fails, the original
answers survive. Run `node --test 04-bench/automatic/shared-calculation.test.mjs`
to compare both explanations of the workshop and check its seven edits.

### Did we actually get each answer?

A terminal state can contain several different answers. For one
[computed text field](../../compiler/bin/model/calculated-outcomes.mjs)
that selects between literals, the final proof can check that the labels
cover the whole exit exactly once. It tests the proposed labels
individually on valid input and saved data. Up to six labels fit this
check, within the existing limit on examples for a decision.

The [search](../../compiler/bin/model/event-replay.mjs) then tries to
produce each answer from startup. It prefers different positive output
numbers when possible. In the full review look for `next.status` on
the [mix desk](../exp13-radio/original.gamma). One run showed two
seconds and one second at an exact fit, eight and three on a long
publication and zero overlap on a short one. Other inputs are possible.

Run `node --test 04-bench/automatic/shared-calculation.test.mjs` with
the compiler built. A [control](shared-calculation.test.mjs) has a
positive count in the domain of the handler but never reaches that
count. The two labels pass the decision proof. Only one has a SQLite
example, so handler coverage remains partial.

### Why did this publication run long?

```sh
compiler/bin/gamma review 04-bench/exp13-radio/original.gamma --decisions
node --test 04-bench/automatic/shared-calculation.test.mjs
```

Read `Publish`. After checking three revisions, the machine adds the
durations, computes two limits and a common capacity, then chooses
two fades. A positive difference from the slot gives `"Long"`. Shorten
the slot by a second and both fades might change. To see whether a new
version counts the first fade twice, read the line for `drift`.

The [review](../../compiler/bin/model/shared-calculation.mjs) keeps
shared integer calculations once. It can do this for a terminal
caller decision with ordinary scalar fields, no requests and a supported
number of intermediate results. A proposed name comes from a checked
binding. Each line must type check, have safe arithmetic and agree with
its original term on the whole selected exit. The solver separately
checks every output, including the strings a nested decision returns.
An inconclusive proposal leaves the earlier unanswered fields visible.

The [controls](shared-calculation.test.mjs) change an intermediate,
a status, a threshold, the set of fields, the order of definitions,
a dependency and the stored answer. Each invalidates the relevant check.
An unrelated packing rule doubles a quantity eight times. An unconstrained
input would allow overflow and prevents the equation. These are facts
about one committed decision. They do not say whether its split is best.

### Which version did the update keep?

```sh
compiler/bin/gamma review 04-bench/exp13-radio/original.gamma --decisions
node --test 04-bench/automatic/event-record-choice.test.mjs
```

Look for `next.feature = input.sheet if input.sheet.revision > saved.feature.revision, else saved.feature`.
The [calculation](../../compiler/bin/model/event-record-choice.mjs) groups
assignments only when the complete layouts match and each member comes
from the corresponding field. If the outro stays behind, the line has to
say so. A test against another sheet keeps that other name. The proof
checks the individual equations and that the cases cover the decision
exactly once. An incoming sheet with the same revision and different
timing makes the tie visible in SQLite.

The [controls](event-record-choice.test.mjs) also try an update with
identical timing and a larger revision. One variant ignores it. The
search can try several edits to reach a later publication. Having a
proof of a decision and obtaining examples for all its alternatives
are separate checks. A corrupted stored member withdraws the report.

### Which fields does a validated event expose?

The mix desk takes a sheet with a positive revision. Previously the
decision model could see an ordinary saved sheet, but the refinement on
the incoming sheet stopped it from seeing even the length. The [model](../../compiler/src/refine/scalar/induction.rs)
now lists the fields of both. Existing scalar fields and constructor
flags have priority within its fixed space.

For a checked event the [input condition](../../compiler/src/refine/scalar/induction/validators.rs)
can also use the record predicate. The comparison of revisions applies
to a present sheet. A missing optional sheet has no such obligation.
Unsupported predicates widen the set of possible inputs in this model.
A separate calculation of exact numeric input ranges must account for
the entire record before reporting that a member can vary independently.

Run `cd compiler && cargo test --locked refined_fields_only_use_slots`
to exercise the space limit. From the root, after rebuilding the compiler,
run `node --test 04-bench/automatic/launch-intervals.test.mjs` to check the
independent launch rules.

### What does a record alias change?

Consider a pair of numbers and a note. Its type requires `low < high`.
A helper now returns the pair if `high > low` and erases the note otherwise.
Can anybody get the wrong note? Every admitted pair takes the first branch.
Change the condition to `high > low + 1` and the pair `(8, 9)` loses its note.

The [comparison](../../compiler/src/refine/scalar/induction/expressions/replacement.rs)
follows a local alias to list every member, even a note no test reads.
It keeps the declared predicates on the input and return. An empty domain,
a possibly invalid result or a predicate outside the supported fragment
cannot justify equivalence. The [controls](refine-structured.test.mjs)
run both versions of the generated helper and reject the invalid result.
After building the compiler, run `node --test 04-bench/automatic/refine-structured.test.mjs`.

### Can a helper change who gets a seat?

Run `node --test 04-bench/automatic/refine-total-guards.test.mjs` after building the compiler. A [choir signup](refine-total-guards.test.mjs) checks the room and time before admitting a session. Four pairs of formulas agree on 50 inputs each, including both safe integer extremes. Swapping the boundary in each new helper changes the answer at equality.

In the SQLite example a membership card names a section and seat number. Moving those checks into a helper preserves the request. Excluding seat 42719 in the helper keeps the caller waiting. Excluding it in the owner rule instead rolls back the dispatch. Neither edit earns a proof. The controls also exercise a signed number passed to a `Nat` parameter, a rebound name, an unused argument and a division hidden by short-circuit evaluation.

Run `node 04-bench/automatic/refine-guard-matrix.mjs` for the [comparison matrix](refine-guard-matrix.mjs). It varies the integer relation, operand order, Boolean equality and connector. The original generated programs run on 36 combinations of numbers and flags per pair. Of 288 pairs, 12 received a proof and agreed on every input. The other 276 each disagreed on at least one input and received no proof.

### Can the caller see a difference before the database does?

After `npm run build:compiler` with Node 24 and Z3 on the path, run from the root.

```sh
node --test 04-bench/automatic/zero-values.test.mjs
node --test 04-bench/automatic/refine-first-errors.test.mjs
node 04-bench/automatic/refine-call-matrix.mjs
node 04-bench/automatic/refine-error-matrix.mjs
node 04-bench/automatic/refine-error-matrix.mjs --nested
node 04-bench/automatic/refine-error-matrix.mjs --order
```

The [five probes](zero-values.test.mjs) pass JavaScript `-0` to generated functions, decisions, a keyed task, events and a clock. Compare the live result, emitted value or exception directly. Serializing first would hide the difference.

The [comparison](refine-call-matrix.mjs) gives a local name to one of two calls. This can reverse evaluation. It covers 54 pairs of tiny programs, both proof directions and 540 input pairs, including both JavaScript zeros. Checking the [first public error](../../compiler/README.md#can-naming-a-calculation-change-the-result) raises the number proved equal from 42 to 48. All six remaining edits change that error. The [controls](refine-first-errors.test.mjs) include an invalid first argument followed by a division by zero. The division runs before the first parameter check.

The [larger experiment](refine-error-matrix.mjs) pairs 22 helpers, including each helper with itself. Each pair runs through both generated clients on all 16 combinations of `-0`, `0`, `1` and `2`. Across 253 pairs and 4,048 paired executions, the first rule proved 38 equivalent, including 16 with two helpers that can fail. The runner distinguished 192 pairs and none received a proof. Another 23 had identical outcomes and remained unresolved.

Following the first expression that always runs and comparing rejected result paths raised that proof count to 61, including 39 pairs with two partial helpers. The same 192 differences still received no proof. The finite checks test the implementation independently. The solver checks all valid arguments, even when a helper accepts the full `Nat` range.

The [caller replay](../../compiler/bin/model/order-replay.mjs) then reproduced all six differences in the first matrix in both directions and all 192 in the second. For each reported input in the second matrix, the independently recorded client errors matched both reports exactly. In the [invoice](refine-cases.test.mjs), one payload needs zero units in the item and 100 in the policy. A control passes the same count to both calls, making their two failures mutually exclusive. Its two copies used to vary independently in the model. [Following the original read](#can-those-two-errors-happen-together) now proves that control. A second case still needs another caller event and stays unverified.

Run `node --test 04-bench/automatic/refine-first-errors.test.mjs`. One [test](refine-first-errors.test.mjs) dispatches the same event ID twice after a notification, a request and a timer. Both attempts fail without consuming the ID or changing the saved work. Another checks that `gamma review --out` retains the changed error, the solver assignment and the matching SMT file even when evaluation safety fails.

Run `node 04-bench/automatic/refine-error-matrix.mjs --nested` for another 253 pairs and 4,048 paired executions. The first rule followed only the first expression that always runs. It proved 57 pairs, reproduced 153 differences and left 43 unresolved. Checking when each operation executes raised the proof count to 99, including 77 pairs with two partial helpers. The generated clients independently confirmed all 153 reported differences.

One pair still has no verdict. Two calls to the same `Nat` helper return `p - 2`. For inputs 0 and 1 the rejected integers are −2 and −1. The current `ProtocolError` displays the same path and type. The proof requires even those rejected integers to match.

Run `node 04-bench/automatic/refine-error-matrix.mjs --order` to change which argument fails first. For example, `two(p, 12 / p)` at zero divides before checking either parameter, while `two(checked(p), 12 / p)` fails in the first argument. Across 253 pairs and 4,048 paired executions, 81 pairs were proved equal and 172 produced different first errors. The generated clients confirmed both public errors at every reported input.

### Can those two errors happen together?

Take the two calls `12 / n` and `positive(2 - n)`, where the second one rejects zero. At `n = 0` only the division fails. At `n = 2` only the positive check fails. Evaluating the calls in either order gives the same first failure on any allowed `n` in 0 through 2. Replace the second `n` with an independent input and both failures become possible together.

The [normalizer](../../compiler/src/refine/normalize/order.rs) follows validated reads through local names and field selections. Reusing the same field requires one scalar, including when another argument takes the entire record. The [solver query](../../compiler/src/refine/scalar/records/order.rs) preserves separate inputs at unrelated sites. Inside a nested call it checks each argument expression before any parameter check, then the body and return validation. A missing cause leaves a stronger obligation.

```sh
npm run build:compiler
node --test 04-bench/automatic/refine-first-errors.test.mjs
node 04-bench/automatic/refine-nested-matrix.mjs
```

The [matrix](refine-nested-matrix.mjs) has a hand-written table of results for 16 helper bodies. It runs both evaluation orders over all pairs of `-0`, `0`, `1` and `2`, with shared and independent inputs. Across 4,352 paired SQLite executions the model agreed on 32 equal and 104 different pairs with independent arguments, then 62 equal and 74 different pairs with a shared argument. The solver also handles a shared `Nat` input with no small upper limit for the `p - 2` case above.

### Which caller got the second answer?

With Node 24, a built compiler, the [verification tools](../../scripts/README.md#tools) and `SIGKILL` support, run from the root.

```sh
compiler/bin/gamma review 04-bench/exp4-payments/writer.gamma --recover
compiler/bin/gamma review 04-bench/exp5-publish/publish.gamma --recover
node --test 04-bench/automatic/batch-recovery.test.mjs
```

The [probe](../../compiler/bin/model/batch-probe.mjs) starts two calls and observes overlapping adapter claims. Both callers can have attempt 1. One Writer takes their records from the local queue in FIFO order.

For each caller, kill the process in the evidence check, inside the nested caller decision after staging the answer, then separately after commit. [Read the dead worker's file](../../compiler/bin/model/batch-recovery.mjs) before recovery can repair anything. Before commit, each interruption must leave the original waiting ticket and dispatched read. On restart, that read gets a new generation. After commit, the answer and resumed ticket must both be present. Try an old delivery and compare both results and every decision with a run without interruption.

Both payment versions, their Writer and two publisher entry points gave six stops each, with and without contracts. An edit that looked up the first payment again after its caller resumed still got two correct answers after another retry. Checking the actual intermediate command against the waiting caller caught the discrepancy.

Another edit omitted the second payment from the first write. A synthetic receipt could complete that ticket anyway. See `writeGap` in the report. The shipped `queued_batch` rule rejects the edited command. Whether any real service can return older evidence without a fresh write needs a separate requirement.

One owner, one fixed clock, one schedule and synthetic answers. These are 60 interruptions across ten entry points, including multiple ways to run the same application. See the [search](../../compiler/bin/model/batch-plan.mjs) for limits on inputs, requests and answer shapes.

## Who can finish after a change?

A form can be withdrawn with the author's name at submission. After
the first review the same message needs the reviewer's name instead.
Both versions of the handler have a way to finish and a way to stay.
Counting exits would miss the switch.

[Gamma](../../compiler/bin/model/stage-contrast.mjs) looks for two
complete equality tests on the same input and the same terminal state.
It replays two messages on either side of a third message, each time
starting with a fresh database. Both unsuccessful attempts must leave
even the saved data alone. A [deliberate code rotation](stage-contrast.test.mjs)
has exactly this behavior. Deciding whether the switch was intended
takes an independent requirement. See `evidence.stageContrast` for the
four runs, including inputs and public reads. This search tries up to
16 histories of at most eight inputs and keeps up to four examples.
It requires direct decisions with no other pending work.

## Which handle supplied both requests?

[Follow two replies](../../compiler/bin/model/handle-contrast.mjs)
from the same execution. The second request uses a field of a handle
that survived the first reply. Did that very handle supply the first
request too? Gamma matches the moving slot across the decision and
checks both actual adapter calls, both closes and the committed states.
This works when the two handles contain identical data. Reconstructing
an equal record loses the link. See `evidence.handleContrast` for one
launch followed by two immediate simulated replies to successive writes.

A library might require two different loan codes. A shop might reuse
a group code and distinguish the items by position. The [second
case](handle-contrast.test.mjs) is deliberate. A repeated argument
alone tells us neither the recipient's key nor which item it processed.

```sh
node --test 04-bench/automatic/stage-contrast.test.mjs 04-bench/automatic/handle-contrast.test.mjs
```

## Does it offer the largest quantity that fits?

Open [the bike transfer](../exp12-transfer/README.md) and
[the depot](../auto-holdout/supply/app.gamma). In the first, a van
asking for four can take two if the dock can spare them and there are
only two free racks. In the second, seven empty places can take six
crates. A minimum of seven makes that offer impossible.

```sh
compiler/bin/gamma review 04-bench/exp12-transfer/original.gamma --brief
compiler/bin/gamma review 04-bench/auto-holdout/supply/app.gamma --out quantity-review
node --test 04-bench/automatic/quantity.test.mjs
```

[Candidate limits](../../compiler/bin/model/quantity-proposals.mjs)
come from the expressions in a checked read decision. Both minimum
and maximum can suggest the very same fields. A
[separate proof](../../compiler/bin/model/quantity-proof.mjs) checks
each candidate against the original handler. Can the program decline
while *any* eligible integer fits? Can it choose an ineligible amount?
Can a larger eligible integer fit? A single counterexample to any of
these defeats the rule. The exported `current/quantity-1.smt2` also
checks that both outcomes are possible and that they partition the
input domain. Expect `sat sat unsat unsat`.

The reported rule applies at a successful decision on valid inputs,
before replay. It can include a reserve, a minimum, a multiple and
agreement of text fields. Search tries up to sixteen proposals,
considers twelve possible lower bounds and keeps at most four results.
No match leaves the question open. A [separate calculation](../../compiler/bin/model/quantity-runs.mjs)
with integer arithmetic must agree with real SQLite examples of both
outcomes. Additional examples vary a single reply field at a time.
Keeping the same record on one pair is an observation about that pair.
This cannot tell whether the depot counted accurately, whether the
quantity is right for the crew or how many crates actually moved.

## Does the worker send the original offer?

At inspection, record an order for four bikes at revision 12.
While waiting for a correct scan, a rejected scan overwrites the
revision. The worker can send exactly what it has saved at that point
and still send revision 17.

```sh
compiler/bin/gamma review 04-bench/exp12-transfer/original.gamma --decisions
node --test 04-bench/automatic/offered-record.test.mjs
```

When a verified quantity belongs to a named record also found in a
write, [remember a copy](../../compiler/bin/model/offered-record-proof.mjs)
in the proof. Start empty. On each decision of that particular read
handler store the new offer or clear it on refusal. Keep it across all
other steps. Check every place that queues the operation against this
copy, including in the same decision, on re-entry and in caller replay.
Require a possible queue, exclude a missing offer and test each field
separately. The report only credits equality when the solver rules out
a difference and an actual write reaches an adapter in a fresh store.

An inconclusive field can come from an unreachable state. To look for
a real difference [trace the path backwards](../../compiler/bin/model/offered-record-search.mjs)
from the write. Try at most 36 paths of seven decisions and eight
solver assignments. Look for an earlier offer and a different outgoing
value. The solver omits the live queue. [Run the inputs](../../compiler/bin/model/offered-record-runs.mjs)
on the actual SQLite worker and check the exact handoff. Examples
also include two queued callers before the reply. Search limits and
copies of the records are in `evidence.offeredRecords`.

The proof covers successful decisions on fresh instances. Delivery
remains separate. A worker can preserve an incorrect calculation
perfectly. The [independent depot runs](../auto-holdout/README.md#will-it-offer-every-load-that-fits)
include precisely that case.

## Can any quantity fit?

Try the [depot](../auto-holdout/supply/app.gamma). The program starts
counting with an order for one to five crates. Every offer has to be
a multiple of six. Six would fit if the maximum were six. The same
two stock and space readings lead to a real offer in that second run.
A separate test supplies space for seven and a range from seven to
twelve. Twelve is a multiple in the interval, yet the offer still fails.

```sh
out=$(mktemp -d)
compiler/bin/gamma review 04-bench/auto-holdout/supply/app.gamma --out "$out/depot"
z3 "$out/depot/current/interval-contrast-1.smt2"
z3 "$out/depot/current/interval-multiples-1.smt2"
node --test 04-bench/automatic/interval-contrast*.test.mjs
```

The [first proof](../../compiler/bin/model/interval-contrast-proof.mjs)
starts with a possible pair of launch fields from the usual induction.
It checks the saved field against both endpoints on *every* route to
the state, including transfers from another state. It checks whether
all nonterminal starts leave room for an integer between the endpoints,
allowing for strict comparisons. This first question considers only
those comparisons. A reversed range or adjacent open endpoints may be
enough to exclude the state. See `evidence.intervalContrast`.

[Divisibility](../../compiler/bin/model/interval-contrast-multiples.mjs)
is a separate proof. Factors in the code or earlier results supply
guesses. Each needs its own induction and a nonzero example. Z3 checks
that the proposed first multiple meets the bounds and the base type,
and that no eligible integer can be smaller. It checks starts both
with and without an assumption of at least one integer in the range.
[Independent enumeration](interval-contrast-multiples.test.mjs) covers
36,008 short ranges including both ends of the safe integer domain.
See `evidence.intervalMultiples`. Other refinements, later inputs and
service behavior may prevent an offer even when the arithmetic works.

The examples use fresh SQLite histories with simulated replies, up
to twelve inputs and no queued write or deferred replay. The search
limits itself to eight endpoint pairs and eight factor checks. The
proof about successful decisions from fresh starts has no such bound
on execution length. A later refusal may be exactly what was intended.

On the 181 previously analyzed programs in the
[historical comparison](../auto-holdout/README.md#run-all-eight-historical-suites),
25 variants of one depot supplied such a pair. Two allowed an empty
integer interval. All 25 admitted a range with integers but no multiple,
including six controls. The [audit](../auto-holdout/contrasts.mjs)
counts these separately under `emptyMultiple`.

## Which identifiers have to match?

A van scans a dock and a vehicle. Test all four combinations, including
a valid dock with a different van and a valid van with a different dock.
Keeping both or neither equal would miss the change from requiring
both to accepting either. Run these from the repository root.

```sh
compiler/bin/gamma review 04-bench/exp12-transfer/original.gamma --decisions
node --test 04-bench/automatic/match-contrast.test.mjs
```

[The proof](../../compiler/bin/model/match-contrast-proof.mjs) derives
one to four comparisons with start or saved fields from a checked caller
rule. It tests the original source projection on every pattern for both
the presence and absence of a particular write or state transition. One
must be possible and the opposite impossible. If a clock test is needed,
the action must also be impossible outside that window. An additional
condition such as signal strength can prevent a conclusion. The
display supports one exceptional pattern, either way round, and the
two-field tests for exactly one match or agreement of the tests.

[The executions](../../compiler/bin/model/match-contrast-run.mjs) use
the same start, earlier reads, direct caller and instant. Only the
selected fields vary. Every pattern must run in a fresh store. A
write needs a real handoff to the test adapter. Read the queue rule
as a fact about successful decisions. The actual handoffs are examples.
They do not establish delivery. The proof and the scan examples can
both describe an intentional policy.

## Can the caller move the deadline?

The same scan can arrive at the beginning or the end of an offer.
Some programs keep the saved date. Others give the adapter another
90 seconds from the scan. Run the original and the edit in
[the bike study](../exp12-transfer/README.md#why-does-the-same-scan-finish-differently).

```sh
node --test 04-bench/automatic/claim-contrast.test.mjs
```

For a caller with a saved instant and one timed write, the
[check](../../compiler/bin/model/claim-contrast-proof.mjs) tries an
equation relating the cutoff to that instant or to queue time. It
checks the date on every entry from a different state, including
initialization, and checks preservation on every step staying in that
state, even one that replaces an alarm. Then it checks every successful
queue of that operation by the handler, including deferred calls, from
a fresh start with ordered clocks. A different handler can have its
own rule. A variable window or unrelated date can leave the question
open.

The [worker experiment](../../compiler/bin/model/claim-contrast-run.mjs)
keeps the input, earlier history and outgoing command apart from its
cutoff fixed. It compares an early and a late queue. Each gets a fresh
SQLite run just before the saved date and at that date. It also tests
the later queue around its own cutoff and pauses a live claim for one
millisecond across that cutoff. `evidence.claimContrast` holds the
solver checks and the observed calls. Expiry at handoff says nothing
about arrival at the recipient or which date the business intended.

## Which value changes the call?

A warehouse accepts a count with a badge and bin number. In one
variant we could change the bin and see exactly the same state and
inventory call. Starting again and changing only the badge prevented
the call. A [gallery control](sibling-contrast.test.mjs) behaves
similarly for a completely legitimate reason. Changing a memo leaves
the exhibit unchanged. The [check](../../compiler/bin/model/sibling-contrast.mjs)
tries two fields of the same type in the same caller record. A field
absent from the printed rule suggests a test. The experiment claims
only what happened for the chosen values.

[A second comparison](../../compiler/bin/model/endpoint-contrast.mjs)
looks for two ordered launch values and a write quantity related to
one of them. In two depot variants the worker handed off six crates
with a maximum of six and again with a maximum of five. Only the
maximum changed. Starting with minimum six and maximum five stopped
the worker immediately. An [intentional threshold](endpoint-contrast.test.mjs)
can also leave the write alone but change another decision.

```sh
node --test 04-bench/automatic/endpoint-contrast.test.mjs 04-bench/automatic/sibling-contrast.test.mjs
```

Look for `endpointContrast` and `siblingContrast` under `evidence`
or use `review --decisions`. Each example uses three fresh SQLite
starts with simulated services. [The driver](../../compiler/bin/model/direct-contrast-run.mjs)
checks the committed inputs and any final write handed to the adapter.
It allows earlier reads, at most twelve inputs, no deferred replay
and no earlier writes. No claim about the recipient follows.

## Does an unused line change the answer?

This is a record of a local comparison on `cc56aa9f`. The measurement harness stayed outside the published repository. Here is the program for the third column of results with a zero divisor and a collection reply that finishes the batch.

```gamma
module Kiln
version 1
type Lot = Int where self == 211 * 19
external Yard { send readonly collect(timeout: Duration) -> Collected | TimedOut }
states v1 { Cooling(Int) terminal Done(Int) }
machine Kiln(batch: Lot) uses Yard {
  init() => {
    send Yard.collect(timeout: 3s)
    enter Cooling(0)
  }
  state Cooling(shelves) after 31d => Empty {
    on Yard.collect::{Collected | TimedOut} => enter Done(1)
    on Empty => enter Done(120 / shelves)
  }
}
contract { liveness finish: always (in Cooling ~> in Done) }
```

To inspect the progress check, save it as `kiln.gamma`. With [Z3 and TLC](../../scripts/README.md#tools) and the built CLI, run `compiler/bin/gamma verify kiln.gamma --json --require Live_finish`. For the extra comparison insert `let seen = batch > 4008` before the send. For the waiting variant replace `enter Done(1)` by `stay Cooling(shelves)`. The worker control used two fresh SQLite stores. Both launched batch 4009 at time zero. Only the prompt worker ran a pump at time zero. Both ran one at day 31. The simulated adapter replied `Collected` whenever called.

Five decisions each have four spellings of the input requirement. Write the batch number as `4009`, `3999 + 10` or `211 * 19`. Repeat the third with an unused comparison `batch > 4008`. The local comparison checked that every spelling admits exactly 4009 in the launch analysis, produces the same TLA+ within each group, and behaves as expected for both a prompt worker and a worker starting on day 31. A failed emptying leaves the same timer due. The local runs used a simulated yard.

First result at `cc56aa9f`, before changing the checker. Each column shows the progress job. A bounded pass can still have open or conditional calculations. Every variant had a clock condition.

| Saved divisor | What a collection reply does | Literal | Sum | Product | Product plus unused comparison |
| --- | --- | --- | --- | --- | --- |
| `6` | Finish | bounded | bounded | bounded | bounded |
| `0` | Stay | E0832 | E0832 | E0832 | E0830 |
| `0` | Finish | bounded | bounded | bounded | E0830 |
| `batch - 4009` | Finish | bounded | bounded | bounded | E0830 |
| `batch - 4008` | Finish | bounded | bounded | bounded | bounded |

All twelve late executions with a zero divisor failed in the runner. Three checks proved no exit and three more found a failing execution. Six showed only a bounded pass with an open calculation. The source path search had a 30-day horizon. The schedule search could jump to a later timer but could not generate the legal input without the extra comparison. The unused comparison could also replace an exit proof with a single failure in the report. See the [design discussion](../../03-designs/verification-evidence.md).

## The shared verification core

Run `node --test 04-bench/automatic/core-checks.test.mjs` to see a booking machine preserve capacity while ignoring a valid request. [Commit checks](core-checks.test.mjs) also cover malformed scopes, initial values and the difference between an explicit state invariant and a promise about one request.

The [plan controls](plan-mutation.mjs) inject incomplete terms before correspondence checking. The [input](induction-inputs.test.mjs), [string](evaluation-text.test.mjs), [request](request-limits.test.mjs) and [outgoing](outgoing.test.mjs) tests also mutate the checked plan after sealing. The latter must fail before induction. Run `node --test 04-bench/automatic/{core-domain,core-proof,induction-inputs,evaluation-text,request-limits,outgoing}.test.mjs` in Bash or zsh.

Run `npm run --silent demo:core` from the repository root with Rust, npm, Node 24 and Z3 on the path. The [prototype demo](core-demo.mjs) builds the compiler and runs the public CLI on Payout and Writer. It resets the retry counter and drops the posting comparison in temporary copies. It exits successfully only if both originals pass and each edit fails for the expected reason. For the separate TLC and Lean checks see [the CI profiles](../../scripts/README.md).

Run the following controls from the same checkout.

Run `node --test 04-bench/automatic/core-failures.test.mjs` for [three failed calculations](core-failures.test.mjs) in one handler. Two divisions have the same source line and label. Each needs its own SQLite rollback and its own Z3 check over the delivered argument and saved state. A common zero divisor keeps two candidates open. Rechecking after editing just the delivered branch must fail.

The [program tests](core-programs.test.mjs) remove Payout's whole contract and omit the policy. The command analysis can request its own refinement even if the first progress counterexample concerns a different loop. The checker then derives five for payment requests, checks all rows in Lean and reaches five in SQLite. The same test looks for five calls to the payment adapter, five payment settlements and five lookup settlements without asking for individual counts. A one-line reset breaks the command requirement. In [Radio](../auto-holdout/radio/app.gamma), the search follows a write into a later lookup. Changing the cutoff to `now` gives one queued write and one expiry with zero adapter calls. Inspect `schedule.commands` and `results[].schedule.bounds` in the sweep for aggregate and individual results.

Run `node --test 04-bench/automatic/core-pair-failures.test.mjs 04-bench/automatic/core-transactions.test.mjs` with Node 24, Z3, TLC and Lean 4.22.0. The [paired calculation mutations](core-pair-failures.test.mjs) break the second answer in Writer or the first resumption in Payout. Check the reopened claim, unchanged queue, original first publication and failing participant. The [independent adapter control](core-transactions.test.mjs) supplies an invalid field before Writer can run.

The [standalone checkpoint tests](core-checkpoints.test.mjs) repeat earlier executions in SQLite. They [back up the whole store](../../compiler/bin/core/checkpoints.mjs) between inputs and at a claim before the reply. Payout has two claims, then one remaining check with the same timer. Another backup catches a dispatched bank write. For the scale controller, changing a checkpoint, claim generation or reply must invalidate reproduction. Run `node --test 04-bench/automatic/core-checkpoints.test.mjs` with the built compiler, Node 24 and Z3.

The [two-caller controls](core-linked.test.mjs) compose two copies of the task schedule with its worker in [one store](../../compiler/bin/core/linked.mjs). Inspect publication, rejection, a late post during an active batch and a shared restart. In the [late caller experiment](../../journal/2026-12-19-when-the-second-caller-arrived.md), moving the worker's claim before the other caller even starts changes the joint match while the endpoint decisions still agree. One variation issues another call while resuming the first. It checks the new queue order in SQLite as well as in the graph. The [shared history reader](../../compiler/bin/core/joint-history.mjs) must reject eleven independent changes to recorded data and a graph missing one joint publication, even with both endpoint graphs intact. Two [joint loop replays](../../journal/2026-12-19-one-worker-two-live-histories.md) test a late admission and a partially answered batch. The [TLA+ model](../../compiler/bin/core/Linked.tla.in) constructs its own product from the endpoint tables. Changing which caller resumes, an action label, the number of completed temporal branches or the service assumption has to break the comparison. With two extra observation rules, several Worker decisions can project to the same edge. Removing or adding just one occurrence in the [graph](../../journal/2026-12-19-how-many-of-the-same-arrow.md) must fail too. Run `node --test 04-bench/automatic/core-linked.test.mjs` with Node 24, the built compiler, Z3 and TLC.

The [fairness controls](core-fair.test.mjs) compare the [independent cycle search](../../compiler/bin/core/fair.mjs) to direct enumeration on 4,096 three-state graphs. Each directed edge between distinct vertices can be absent, optional, weakly fair or subject to an additional strong fairness test. A continuously enabled action must eventually run under weak fairness. Strong fairness also applies to an action enabled over and over with gaps. Run `node --test 04-bench/automatic/core-fair.test.mjs` with Node 24.

The [count controls](core-counts.test.mjs) compare [weighted paths](../../compiler/bin/core/counts.mjs) with independent enumeration on all 19,683 directed three-cell graphs whose edges are absent, free or cost one. A positive cycle must have a prefix from launch and a return path. Finite answers need an attaining path and an upper bound checked at every edge. Mutating an initial send, an unreachable component or a rank must break the Lean proof. The [worker argument](../../compiler/README.md#how-far-does-a-command-count-travel) fails if given a read in place of a write or one extra issued request. Each operation mode is checked against the executable. Run `node --test 04-bench/automatic/core-counts.test.mjs` with Node 24 and Lean 4.22.0.

The [protocol controls](core-protocol.test.mjs) check the [transaction and queue theorems](../../compiler/bin/core/Protocol.lean). Two tickets have equal payloads and different routes. Five altered proofs must fail on separate premises covering uniqueness, ownership, receipt, acceptance and the new queue head. Four changes to the [live request proof](../../compiler/bin/core/Requests.lean) test the first hidden position, removal at the chosen index, placement of a new issue and the condition on an appended value.

The [paired policy experiment](../../journal/2026-12-19-the-observations-were-already-there.md) puts false rules on both parties. Running without TLC must still report the first failure in each history. On Git a rejected reply cannot satisfy a witness for a newly received decision. The earlier lookup remains observable.

The [caller controls](core-callers.test.mjs) and [command line checks](core-cli.test.mjs) require a Lean queue instance for each captured worker or joint cycle as well as each ordinary paired run.

The [live transaction controls](core-transactions.test.mjs) compare [SQLite observations](../../compiler/bin/core/queue.mjs) to the same relation. They admit a third caller while two are assigned, reopen between answers, then complete a second batch. Lean must reject eight independently changed observations, including a lost waiting caller on reopen. A separate test intentionally accepts a forged receipt. Both the refusal and the dishonest acceptance follow the queue law under different evidence callbacks.

The [generation proof](../../compiler/bin/core/Outbox.lean) keeps one immutable attempt and maps its changes to the coarser worker counts. The [controls](core-protocol.test.mjs) weaken one transition at a time, including a stale reply. They also feed Lean a recorded sequence with an older answer, a wrong reopened row or a missing adapter entry. The [public profile](core-cli.test.mjs) checks that every measured row of Payout, Writer and its callers maps to audited theorems. Run `node --test 04-bench/automatic/core-protocol.test.mjs` with Node 24 and Lean 4.22.0.

The [worker tests](core-transport.test.mjs) lose the first reply, close the store and run recovery on a second boot. A read reaches the adapter twice but settles only once. A write can settle as uncertain after just one call. At expiry, an already claimed write settles with no call. The [SQL observer](../../compiler/bin/core/outbox.mjs) catches an adapter changing the timeout and immediately restoring it, while a savepoint rollback leaves no change. A late first reply is rejected while a replacement owns the read. The [common driver](../../compiler/bin/model/measured-store.mjs) records the whole reservation group and the revision at each action. A missing handoff or changed revision must disagree with the journal. The [gate controls](core-gate.test.mjs) drop, duplicate or move requests to another execution or subject while preserving the summary maximum. The [public CLI checks](core-cli.test.mjs) also require a fifth lookup reply in Payout and refuse a call maximum for a reclaimable read. Run `node --test 04-bench/automatic/core-transport.test.mjs 04-bench/automatic/core-pump.test.mjs 04-bench/automatic/core-cli.test.mjs` with the built compiler, Node 24, Z3 and TLC.

The [backup test](core-backup.test.mjs) takes SQLite copies after committed actions and reads the queue and outstanding work together. Editing a claim generation, timeout, allocation counter or published answer in a copy changes the comparison. With the built compiler, Node 24 and Z3 run `node --test 04-bench/automatic/core-backup.test.mjs`.

The [evidence tests](core-archive.test.mjs) compare `program.ts` with a separate ordinary build. A comment in a transitive import changes its source identity while leaving the executable identity unchanged. The report retains the module names and digests. It omits source bodies and checkout paths. [Rechecking](../../compiler/README.md#rechecking-saved-evidence) reruns the program and checks the entire evidence folder. Editing an obligation or a published receipt and its adjacent digest fails. The tests also cover missing questions, changed profiles, the linked [Lean proof](../../compiler/README.md#transaction-laws) and its axiom log, TLC traces and reproducible failures. The [shared schedule](../../compiler/README.md#one-queue-for-a-task-and-its-worker) has its own checks for changed endpoint tables, missing questions and an altered log with a matching digest.

```sh
npm ci
npm run build:compiler
node --test 04-bench/automatic/core-*.test.mjs
node 04-bench/automatic/core-sweep.mjs > /tmp/gamma-core-sweep.json
node 04-bench/automatic/core-sweep.mjs --link-callers --temporal --monotone-time > /tmp/gamma-schedules.json
```

The full suite needs [TLC and Lean 4.22.0](../../scripts/README.md#tools). The last command needs TLC and assumes nondecreasing samples. Omit `--monotone-time` for the default clock. Inspect `schedule` and the per-file failures even on a nonzero exit. `schedule.work` counts reservation groups, handoffs, resets and crash or reopen actions matched on primary decision paths. `schedule.joint.work` counts the matched worker actions across both callers and the worker in the joint replays. These totals can cover the same actions. At `c39944af`, 69 of 72 programs had schedules. The three callers waiting on local workers were unsupported. [History matching](../../journal/2026-12-19-following-one-history.md) accounted for 236 recorded traces with 633 commits. Of 82 temporal checks, 32 held on their model and 50 admitted a counterexample. Distinct loops can account for multiple checks. There were 31 finite repetitions, eight prefixes, two divergent replays, two unresolved and two skipped. These counts can vary with search budgets and the counterexamples TLC selects.

The [sweep](core-sweep.mjs) enumerates tracked benchmark sources declaring a machine or task. By default it runs each alone, without companion policies, linked callers or release requirements. `--link-callers` adds a worker if exactly one matches the operation, request, reply and answer type. Ambiguity fails the sweep. A worker run as primary still has no assumed caller. This keeps the per-program question inventory comparable across both runs.

Add `--joint` to the linked temporal sweep to check all uniquely linked task and worker pairs under the selected clock profile. The `schedule.joint` totals distinguish actual commits from the decisions inside them. In a local nondecreasing run on three pairs, nine responses held in their models and six had counterexamples. Four distinct loops replayed. The ordinary and loop histories accounted for 82 decisions in 76 commits. The 72 endpoint results and the 92 command proofs remained separate from those totals.

Add `--audit-bounds` to the last command with Lean available. The [command audit](../../journal/2026-12-19-freeze-the-list-before-checking.md) collects every finite limit on the primary subjects before asking Lean to check them. It runs the affected programs again, checks the same inputs and projected table, compares the full list of operations and limits and requires a checked theorem for each. It also compares the [declared delivery modes](../../compiler/README.md#how-far-does-a-command-count-travel) with the worker theorems. Inspect `schedule.audit` alongside `schedule.commands`. A linked run with `--joint --monotone-time --audit-bounds` rechecked 92 command bounds on 50 primary subjects. Of those, 89 covered remote operations with settlement bounds. All 46 writes had call bounds. Three local posts use the separate queue law.

`schedule.audit.attained` counts maxima actually seen in reopened SQLite histories. With [automatic worker search](../../journal/2026-12-19-two-ways-to-finish-a-write.md) the primary runs reached 91 of 92 command ceilings, 88 of 89 settlement ceilings and 45 of 46 write call ceilings. The single missing operation in each column was `Storage.write` in the unpaired Writer. A worker needs a real assigned batch. Look under `schedule.linkedAudit` for separate checks per caller version and `results[].schedule.peerBounds` for the actual observations. Both Payout versions got Writer to its checked maximum of one write, one adapter call and one settlement. These two runs concern the same worker, so they stay outside the primary totals.

With linking and nondecreasing time, the sweep at `b49cf16a` plus this script found schedules for 72 of 72 programs. Across 96 questions on primary schedules there were 36 positive model answers and 60 counterexamples, including separate questions with and without [local reply fairness](../../journal/2026-12-19-which-end-promised-an-answer.md). The 236 primary replay files and eight caller histories recorded in their peers' files matched 659 observed decisions. The scalar inventory stayed at 1,934. Fourteen possible starts or exits acquired executable evidence. One open copy question was refuted. The publisher deliberately returns a revision and status instead of forwarding the full record. An inferred regularity is optional. Compare the same file and question ID across reports. Look for missing sites, changed results and failed source checks before comparing totals. An unpaired worker can lack an executable start. An inferred pattern that a real trace contradicts can be useful information about the program. Neither constitutes a failed business rule on its own.

The [fixed inputs](core-cases.mjs) come from the [adoption criteria](../../03-designs/verification-core/adoption.md#first-cut-with-no-new-language-features). The [boundary test](core-domain.test.mjs) inspects validation and branch membership. The [proof test](core-proof.test.mjs) runs four spellings of six integer loops and four spellings of five kiln decisions. It also reruns exported queries, corrupts an invariant and removes a calculation.

The [Horn search](../../compiler/bin/core/horn.mjs) asks for one relation per state. The [decoder tests](core-predicates.test.mjs) reject incomplete models, extra commands, free variables and sort errors. A relation returned this way is a proposed invariant. The [transfer controls](core-horn.test.mjs) try false invariants and broken source edits, and rerun the stronger checks. See the [full comparison](../../journal/2026-12-19-what-survives-a-transfer.md) on 1,934 questions.

The [graph](../../compiler/bin/core/graph.mjs) keeps all reaction exits. A successful step must pass its known checks. At a calculation the proof allows extra prefixes, including ones on which earlier work could have failed. This makes proving safety harder. An abstract counterexample requires execution. A second pass [checks the invariant](../../compiler/bin/core/proof.mjs) on every edge before it can answer [any question](../../compiler/bin/core/questions.mjs). The queries for launch, initial commit, calculation and possible departure have separate results.

An excluded departure says every successful reaction from this state stays in it. It says nothing about whether the state was reached. A possible departure is even weaker evidence for eventual progress. It could be available forever and never happen.

[Replay](core-replay.test.mjs) asks for a bounded prefix for each possible failure. The solver chooses an entire route with shared context, saved values, fresh event arguments and clock readings. The search bounds steps. There is no fixed number of days after which it stops considering a timer. The generated executable can choose a different branch or reject a proposed input. Only an observed failure with a matching executable prefix and a real SQLite replay counts as a failure. A second check reopens the database and reads the resulting state, command records and timers.

In a local run the twelve faulty loops and twelve late kiln failures all raised division by zero. In all twelve kiln runs the timer remained active after reopening. The four spellings with no possible departure retained that independent result. Simulated time and scripted adapters make these tests repeatable. An unsuccessful bounded search leaves the question open.

The [Payout controls](core-payout.test.mjs) read the owner's existing policy through the same Rust parser as `gamma verify`. The [history observer](../../compiler/bin/core/policy.mjs) counts committed instructions independently of the saved fields. It learns that the command total equals `attempts` in the payment states and is at most four while waiting to retry. All five program and seven policy invariants passed the local fresh-start induction. Four progress questions remain separate. All five witness formulas held on actual runner histories with simulated services. Resetting the counter admitted a sixth payment instruction. The [history reader](../../compiler/bin/core/history.mjs) reports when that first happens, even if the final state is different. It sees an intervening committed instruction before automatic expiry and excludes rejected proposals from published totals. A [later unsuccessful input](../../journal/2026-12-19-the-twenty-fourth-event.md) no longer hides a prefix that already demonstrates the violation. Disabling retries preserved the ceiling and excluded the fifth request.

The [runtime projection](../../compiler/bin/core/world.mjs) counts outstanding operations independently of cumulative issues. Pending calls survive stays, except for retirement of an input. Entering a state cancels old work. Explicit cancellations and ignored replies can leave only an upper bound in this projection. In that case exact pending claims remain open. The [runtime controls](core-runtime.test.mjs) check two simultaneous requests and the one-shot timer rule.

[First-issue comparisons](../../compiler/bin/core/observe.mjs) record selected scalar fields and cutoff values at the first command, then compare each later proposal. Changing the key reached `authorized_payment` and rolled back. This still [refutes key stability](core-payout.test.mjs). The second proposal cannot establish a repeat. A [two-write initializer](core-runtime.test.mjs) does count twice because there are two stored attempts. Changing the cutoff by one second published a second deadline. Replacing the retry comparison `>=` by `>` allowed a command exactly at the cutoff. SQLite then recorded expiry during the same pump. The test reads both committed snapshots and the final state after reopening. An instruction at the deadline is a failure of an issue-time rule even when nothing reached the adapter.

Replaying a finite prefix of a loop can also [test the owner's rules](../../journal/2026-12-19-one-execution-several-questions.md). Add an upper limit of two watches and a witness for a third in Writer. The loop replay must refute the limit, reach the witness and update the observed count from the same SQLite rows. In [Payout](core-defer.test.mjs) an ordinary approval and a queued approval reach the same state at different observation boundaries. The rollback control must contribute neither decision.

The [release controls](core-acceptance.test.mjs) check the candidate rules on typed data, previous proposals and worker answers. They test [the dependency between a request and its reply](../../journal/2026-12-19-a-guard-on-yesterdays-ticket.md) with edits to the old sender, the new fee and the worker. The [public release tests](core-upgrade.test.mjs) alter a saved posting, an imported helper file and an archived proof. Run `node --test 04-bench/automatic/core-acceptance.test.mjs 04-bench/automatic/core-upgrade.test.mjs` with the built compiler, Node 24 and Z3.

The [restart comparisons](core-upgrade-live.test.mjs) take copies after each action on the earlier pair. They change the payment caller and then, in the publishing example, the worker. One cut distinguishes the two saved strings. Another needs both tickets to be assigned and still unanswered. Writer can rebuild its optional second entry from the two arms of a `match`. Replacing both arms with `None` fails the typed proof and the two-ticket replay. The [exhaustive controls](../../scripts/refine-migration.test.mjs) compare generated migrations with the proof for 174 combinations of a saved vote and an independent initial vote, including an uninhabited payload type. A separate test surrounds the computed owner ID with two unsupported arms. The first unsupported expression must leave the next decision's example and solver file intact. Run `node --test scripts/refine-migration.test.mjs`. Run `node --test 04-bench/automatic/core-upgrade-live.test.mjs`. See [what each release requirement covers](../../compiler/README.md#checking-an-earlier-release).

The [committed frame controls](core-upgrade-frames.test.mjs) compare every map on a three-value signal with the old constructor and generated migrations. One map preserves every typed value. Three preserve everything the old code can save. A separate case changes the string literal table between versions and edits the archived implication. The [SQLite check](../../compiler/bin/core/frames.mjs) also catches a private change that leaves every public restart unchanged. Both a false proof and a wrong stored result must conflict with the generated migration. Changing only the saved number 73,125 requires finding an earlier input of 73,098. The test compares all other run digests and rejects an edited targeted trace. In the relay example the solver must also get through `Open(4319)` and `Pick(7011)` to turn a private change into a public result. Earlier and later builds assign different numbers to strings. Run `node --test 04-bench/automatic/core-upgrade-frames.test.mjs`.

The [standalone tests](core-upgrade-standalone.test.mjs) create a third version of Payout and a second version of the parcel scales in temporary directories. Run `node --test 04-bench/automatic/core-checkpoints.test.mjs 04-bench/automatic/core-upgrade-standalone.test.mjs`. On a dispatched payment the first action after restart is an uncertain outcome followed by a lookup. The two interrupted scale reads both return to the adapter at generation two. Changing a key with both applications' contracts removed still changes the first lookup. A one-millisecond cutoff change waits for the retry alarm to become visible.

Run `node --test 04-bench/automatic/core-upgrade-schedule.test.mjs 04-bench/automatic/core-upgrade-standalone.test.mjs` to include [both releases' schedules](core-upgrade-schedule.test.mjs). The cue meter compares two queued audio edits and rejects a 100 ms change to the settling alarm. Modifying just the earlier TLC log also fails recheck. On Payout both the earlier schedule and the [paired search](../../compiler/bin/core/frame-product.mjs) without TLC can supply a wait after four commands. A counter reset there reaches [the sixth command](../../journal/2026-12-19-sixth-command-after-migration.md). The test inspects the candidate's timer, command row, actual adapter invocation and key, and checks that the earlier run stopped.

The [ticket comparisons](core-callers.test.mjs) use repeated commands on one queue head. In Writer, one watch per request can give two watches per batch. A separate retry actually exercises all eight projected comparisons. With the batch equality removed from the sender guard, changing the batch ID on retry still fails the inferred comparison. In the Git publisher a retry can change the observed revision and the decision while retaining all four edit fields. The edit identity can change after a reply advances the queue. See [the two comparisons](../../journal/2026-12-19-same-ticket-different-issue.md).

The [delivery controls](core-delivery.test.mjs) vary an echoed number, the rule that admits it, the order of two same-operation replies and the validity of a Git decision. The verifier proves [division by the difference](../../journal/2026-12-19-the-other-live-request.md) of two distinct replies safe in either order. A repeated argument or a weaker echo rule causes division by zero on the second reply. Compare the transfer against ordinary array removal and append. For lengths zero through four every symbolic outcome must match a concrete choice. At five and six all concrete choices must remain possible. A zero in position five still produces a real failure. The [unbounded example](../../journal/2026-12-19-twenty-five-requests-four-slots.md) compares an induction proof with a 25-request SQLite execution, two source changes, a forged invariant and the rejected finite schedule. Run `node --test 04-bench/automatic/core-delivery.test.mjs`.

The [exchange test](core-exchange.test.mjs) and [batch test](core-batch.test.mjs) check the same contracts as the generated ports. The [observer](../../compiler/bin/core/batch.mjs) keeps one head and an optional successor independent of the worker's saved state. The caller rule is checked for every context admitting the original request. The outbound command in a reply step is checked against the advanced prefix. This induction covers proposed values for one assignment. Distinct store tickets, atomic publication, recovery, eventual answers and the authority of storage are separate questions. See [two heads in one step](../../journal/2026-12-19-two-heads-in-one-step.md).

[Whole-value copying](../../compiler/bin/core/copy.mjs) asks separately whether the worker forwards its entire input and a direct task return preserves that answer. This is an inferred regularity. A task can legitimately return a projection. [Paired replay](core-transactions.test.mjs) runs the compiler output on the real queue with an independent recipient database and a [second reader](../../compiler/bin/core/tickets.mjs) at transaction boundaries. It compares a valid run, rejected proposals, a permissive callback, a resumed task that traps, obsolete and current claim generations, and a write lost before handoff. See [who believes a receipt](../../journal/2026-12-19-who-believes-a-receipt.md).

The [finite table](../../compiler/bin/core/finite.mjs) records joint observations on program edges. Each row must be locally feasible. Each original edge needs a separate proof that no allowed combination is missing. [Tests](core-finite.test.mjs) drop a payment transition, change a timer, change a destination and remove a ticket answer. They also require explicit failure when two calls would share the same modeled operation slot. The [sibling controls](core-siblings.test.mjs) exercise a two-read checklist and three writes. They corrupt retirement, change a remembered reply, and [compare the model with SQLite](../../journal/2026-12-19-which-call-is-still-live.md). Run with `node --test 04-bench/automatic/core-finite.test.mjs` from the repository root. A locally feasible row need not continue the concrete prefix leading to its source.

A [separate scheduler](../../compiler/bin/core/schedule.mjs) reads that table and follows claims, replies, abandonment, timers and host inputs. [Fair cycle checks](../../compiler/bin/core/fair.mjs) look for an unanswered trigger with a reachable infinite continuation. [Tests](core-schedule.test.mjs) exercise a clock enabled intermittently and a worker that watches forever after a lost write.

The [temporal controls](core-temporal.test.mjs) need JDK 21 and the [pinned TLC build](../../scripts/README.md#tools). Run `node --test 04-bench/automatic/core-temporal.test.mjs`. They compare every initial state, state and labelled action of [a generated TLA+ model](../../compiler/bin/core/Core.tla.in) with the scheduler, then check each temporal verdict and the reported cycle. Removing read recovery changes an edge. Removing weak fairness for claiming work can leave the graph untouched and change a verdict. Both edits have to fail. See [the measurements](../../journal/2026-12-19-what-does-watching-promise.md).

[Automatic paired search](../../compiler/bin/core/pair-search.mjs) finds one or two callers, lets SQLite assign their actual values, and binds the next search to those values. The [controls](core-batch.test.mjs) check both a successful drain and refused or misdirected transfers against the reopened rows. If the first run stops at a veto it also searches for a route through the supported predicates. The [caller checks](core-callers.test.mjs) compare the unchanged waiting callers with two committed answers in another run. This fast scenario supplies synchronous synthetic replies and permits evidence on the main path. For each published answer the [controls](../../compiler/bin/core/publication.mjs) replay the very same claimed reply on separate copies. Writer and the Git indexer both publish two answers in a sampled run. Tests make the adapter approve despite a veto, then separately leak a generation update after interrupting the second caller. Each edit must fail review even when the ordinary run still succeeds. Keep the independent recipient controls above when assessing the truth of a receipt.

[The scheduler proof](../../compiler/bin/core/Wake.lean) compares the earliest eligible time with the observed answer. Run `node --test 04-bench/automatic/core-protocol.test.mjs 04-bench/automatic/core-cli.test.mjs`. The [negative controls](core-protocol.test.mjs) move a deadline in each direction, change a held generation, activate a cancelled timer and alter the rule for a previous boot. [The archive](core-archive.test.mjs) ties each ordered observation to its checked proof. The [sweep](core-sweep.mjs) with `--audit-bounds` freezes these records too, even when an instance has no finite command ceiling. Compare `schedule.wakes` for both sides combined with `schedule.audit.wakes` and `schedule.linkedAudit.wakes` separately. The 72-program linked run with monotone time matched all 6,808 snapshots in 487 histories. These comprised 6,622 on 70 primary programs and 186 in three linked worker runs. The two workers run on their own lacked callers.

A [refused launch](core-text.test.mjs) produces an empty outbox and no instance to schedule. [Wake observations](../../compiler/bin/core/eligibility.mjs) compare raw rows and held adapter calls with the recovery scans and scheduler advice. The [station](core-runtime.test.mjs) loses one of two overlapping calls with the same lease and timer deadline. At 999 ms the timer names the tie. At 1000 ms just the lost call is recoverable, and the alarm is due too. The [Payout race](core-races.test.mjs) requires identical eligible work just before an approval or the pump runs first. A [sweep](core-sweep.mjs) counts every sampled instance, including peers, separately from the primary program questions.

[Pump observations](core-pump.test.mjs) compare SQLite revisions, original attempt IDs and the scheduled wake after expiry. The same pump can commit the timer response and then another transaction for an already late request. In Payout, removing the actual first handoff while keeping the reverse order must reject the path even when every decision still fits. Other controls split a single reservation group and reorder the final handoff after the last decision. The [stalled checklist](core-siblings.test.mjs) has no timer or request left and remains blocked across reopen.

[Outstanding work](core-population.test.mjs) checks that the child and its probe cannot be outstanding together, even though each is possible in `Running`. It checks the same property for Pi's replacement of a fast request while a slow sibling can still run. An unbounded stream of new calls gets no finite population certificate.

[Whole program controls](core-programs.test.mjs) compare the embedded Payout settlement clause without a policy file, grain intake, their broken retry variants and three standalone tasks. Run `node --test 04-bench/automatic/core-programs.test.mjs`. See [the measured difference](../../journal/2026-12-19-payout-without-the-extra-policy.md).

[Separating a path](core-separate.test.mjs) asks for conditions between decisions. The [temporal tests](core-temporal.test.mjs) corrupt one proof, delete a transition, exercise two counter limits and pass a Boolean between states. Both terminating and stuck versions run. See [the refinement experiment](../../journal/2026-12-19-when-a-loop-is-impossible.md).

[Loop controls](core-temporal.test.mjs) replay the decisions in each of three finite schedules through the real SQLite runner. They also [compare a loop with a hidden counter](../../journal/2026-12-19-how-many-turns.md) whose decisions cannot repeat indefinitely. Run `node --test 04-bench/automatic/core-temporal.test.mjs`.

[Alarm and caller controls](core-races.test.mjs) solve for an input prefix from each competing decision and timer band. Both orders must start from matching SQLite rows, match two continuous paths and survive a fresh connection. An [ignored cancellation](../../journal/2026-12-19-recorded-without-being-handled.md) can increment the version. Only a handled cancellation can establish `seen(Cancel)`. In Payout, approval can queue a request at or just after the due time. In the camera workflow, changing a single comparison moves the successful shot from neither sampled time to exactly one of them. Run `node --test 04-bench/automatic/core-races.test.mjs` from the root.

### Can a state disappear inside a commit?

The [queue test](core-defer.test.mjs) runs on SQLite and TLC. Run `node --test 04-bench/automatic/core-defer.test.mjs` from the root. To try the Payout question directly, use a separate experimental policy. This example is expected to exit nonzero.

```sh
d=$(mktemp -d)
cat > "$d/checks.policy" <<'EOF'
contract {
  liveness before_approval: always (pending(Checks.run_budget) ~>
    (!pending(Checks.run_budget) && !pending(Checks.run_compliance) && !seen(Approve)))
}
EOF
compiler/bin/gamma verify 04-bench/exp2-payout/payout.gamma --core \
  --policy "$d/checks.policy" --temporal --monotone-time --fifo 2 \
  --require model/Live_before_approval --require model/committed/Live_before_approval \
  --out "$d/result"
```

After the budget request there must be a point with both checks finished and no approval yet handled. The ordinary decision response holds in this model. The committed response fails. In one [observed run](../../journal/2026-12-19-after-the-first-replay.md), the final passing check, a bad approval and a good approval advance the envelope from revision 2 to 5 in one transaction. The separate reader misses the entire wait. Inspect `subjects[0].temporal.transactions` in the report. Each successful sample has a corresponding interruption and reopen check.

With a queue bound of two and nondecreasing time, seven programs declaring caller deferrals yielded 36 matched transactions. Each had a rollback control. The [same-clock tests](core-defer.test.mjs) exclude two paths that needed 90 seconds to pass within one transaction in a bike transfer. Reversing the guard makes the early scan expire in the real store. On the equipment desk a checked predicate reveals a history starting with a loan, followed by a return and a deferred close. The sampler tries up to 24 groups per program. These experiments preserve the exact queued payloads in SQLite. The graph carries their kinds and positions until replay. No run determines an upper bound for a deployed inbox.

The [field recall](../exp9-field-recalls/main.gamma) termination loop ran for three turns through one store with three separately queued moves. In a separate ten-decision prefix the [rollback test](core-defer.test.mjs) stops during the third release. The first two releases survive and the database retains the third message. Another test sends `Unload` before `Cut`. An intermediate state still defers `Unload`. After `Cut` changes state, `Unload` runs. Replaying events in handler order would miss this case.

The [checkpoint reader](../../compiler/bin/core/checkpoints.mjs) uses the recorded inputs to the worker as well as the decisions. The mill receives `Unload`, `Cut` and `Start` in that order. Its handlers run `Start`, `Cut` and `Unload`. Only the first order reconstructs the two queued messages on restart. For Payout the reader verifies both approval records against a second SQLite connection and checks that revisions 3 and 4 inside the transaction supply no restart point.
