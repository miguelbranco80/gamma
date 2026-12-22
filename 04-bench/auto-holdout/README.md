# What can Gamma find from source alone?

The history runner below still reconstructs the exact 191 inputs. The current score checks schema 2 declarations, proofs and replays. Use [the previous revision](https://github.com/miguelbranco80/gamma/tree/374f09b4/04-bench/auto-holdout) for the old formatter, `plain`, `read` and feature comparisons. Their scores belong to the versions named below.

If a program says “all clear” while the library still has a loan on file, can Gamma tell? Here the application, compiler and test each answer a different question. The compiler receives ordinary Gamma source. The test separately watches what the library actually filed and what the caller saw.

The [frozen corpus](freeze.json) was built and run against `5a59ac6` before evaluating the new commands. There are 40 distinct source programs across six applications. Three applications are new and three come from [the first-use exercise](../exp6-first-use/README.md). This is a deliberately selected challenge set. It cannot estimate the rate of errors in typical applications.

[Pocket Copy](pocket/README.md) combines image sizing and a lost save reply. Comparison exposed all six mistakes. Both initial readers missed an incorrect final rejection when the library had no record yet. [Two fresh readers](pocket/README.md#second-reading-at-51923e3) each flagged all 11 changes to behavior on the disclosed cases. One refactor still looked unclear from a single file. Comparing releases proved all four.

[Print dispatch](dispatch/README.md) has two concurrent quotes, a timer, a changing budget and a booking receipt. In the first test the short report was identical on 16 different programs. In the [second reading](dispatch/README.md#second-reading-at-d30432b), both new readers flagged all 11 mistakes. One missed a change to the public wording.

[The community radio desk](radio/README.md) is an independent 17-program test of selection, scoring, public feedback, upgrades and a playout console. It records one-file, restart and release comparisons separately.

[The museum loan desk](museum/README.md) tests approvals, custody, humidity, reminder dates and receipt routing. A host-only edit changes six outcomes with the same fifteen Gamma requests.

## Run all eight historical suites

[history.mjs](history.mjs) reconstructs 191 distinct programs from this directory and the fresh, measure, field, radio, supply, dispatch and pocket experiments. These are familiar cases. Several have directly influenced the compiler. Treat a rerun as a regression check. The later museum experiment is separate.

Use Node 24, Rust, npm, Z3, Java and TLC as in [the tool setup](../../scripts/README.md#tools). From the root after `npm ci` and `npm run build:compiler`, choose a fresh directory. The three review commands can run concurrently in separate terminals using the same directory. Score after all three finish.

```sh
h=04-bench/auto-holdout/history.mjs
out=$(mktemp -d)/runs
node "$h" plan "$out"
node "$h" single "$out"
node "$h" pair "$out"
node "$h" recover "$out"
node "$h" score "$out" > "$out/score.json"
node --test 04-bench/auto-holdout/history.test.mjs
```

For a shorter run, plan once and append the same case prefix such as `dispatch/1b8b2c` to each command after `plan`. Only radio, supply, dispatch and pocket have a separate `recover` run. A subset scores as `complete: false`. CI regenerates the manifest and checks one self-comparison plus incomplete and altered evidence. The full 460 runs are separate.

The manifest pins both source hashes, category, historical verdicts and modes. Cases run in individual directories. Only source files go to Gamma. The scorer rechecks source bytes, arguments, report hashes, exits and the evidence supporting the verdicts, including decision proofs for `preserved` and replayed failures for `failed`. It stops on a new kind of failure. The `brief` field uses the formatter in the scoring checkout. The CLI's full text stays beside the JSON. This does not rerun each author's tests or establish that a previous implementation was right.

### What the rerun found at `dbaf297`

All 460 commands finished in a clean build at that revision. Of 191 single-file reviews, 75 included recovery and 116 used plain `review`. Another 84 recovery reviews covered four suites. The two invalid programs stopped before recovery. All other requested recovery runs reached sampling. Nine of the 185 pairs compared a source to itself.

| Author's label | One file | Alongside the earlier program |
| --- | --- | --- |
| 58 originals, controls or refactors | 58 analyzed | 51 preserved, 1 changed, 6 without a pair |
| 104 faults | 8 failed, 95 analyzed, 1 unverified | 8 failed, 95 changed, 1 incompatible |
| 26 deliberate changes | 26 analyzed | 24 changed, 2 incompatible |
| 2 static errors | 2 invalid | 2 invalid |
| 1 environment case | 1 analyzed | 1 changed |

Four failing programs stopped with no work, three exceeded arithmetic limits and one broke a declared value constraint. The one unverified program was a parallel return. The separate recovery runs repeated three failures and analyzed the other 81. Recovery samples do not establish that every restart is safe.

The biggest practical distinction appears in the middle two rows. All 104 faulty versions drew attention next to an earlier version. So did **all 26 intentional edits**. And a checklist refactor reversed two reads while keeping the required answer. A comparison exposes a change on the boundary being checked. It takes another source of information to decide which behavior to keep.

Of the 121 `changed` pairs, 88 had a difference from executable comparison, three had both that and a targeted request-count replay, and 30 had a difference from source-guided replay. Of the 51 `preserved` pairs, 42 had different source bytes. The proof concerns fresh decisions and executable guards. Both versions could share a bug. `analyzed` alone does not settle any author's requirement.

### Can we observe a difference without the earlier program?

Use [the eight-suite instructions](#run-all-eight-historical-suites)
above. With the `plan` and `single` runs complete, rerun only the
new comparisons against the saved inputs.

```sh
node 04-bench/auto-holdout/contrasts.mjs "$out"
```

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/contrasts.mjs) checks the frozen manifest, source and
report hashes. It gives each check the candidate and its own
single-file evidence. The check runs the candidate again in
SQLite. The audit groups results by label afterward. A root here
is a distinct hash of the previous program. Related edits of one
root are correlated.

Using the 191 source runs at `2fd36b2`, 181 had status `analyzed`.
The [clock comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-happens-at-exactly-the-deadline)
tried 63 of the 96 known faults in that group. It produced examples
for 16 edits on seven roots, including both lanes of one edit.
Of the 58 controls and 26 policy changes, 31 and 16 respectively
gave a clock to try. None yielded this particular contrast. The
remaining program changed an environmental assumption.

These are retrospective observations on known examples. Many of
the older reports already described the relevant guard or timer.
The new examples connect them to a committed outcome. Deliberately
allowing check-in at the last millisecond gives the same contrast.

The [stop comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-same-answer-mean-two-different-things)
found six eligible faulty edits on six roots. All six gave the
same public answer before and after a write. One policy was
eligible and had no such example. No control was eligible.
Together the two checks produced examples for 22 of 96 edits
on eight of 15 roots. There was no overlap between the two sets
of edits.

All six older full reports already showed a handoff with either
zero or one record. Four briefs did too. The new information is
the matched early stop at the same time. A screen that promises
only to close a local view deliberately produces this pattern
in the tests. These counts measure example coverage. They cannot
estimate a false alarm rate.

[Reversing two distinct caller submissions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-if-two-people-submit-at-once)
gave four more examples from two programs. The check tried pairs
on 15 faulty edits, seven controls and two policy changes. All
four examples came from the first group. The other 157 analyzed
inputs supplied no eligible pair. Recomputing handler inputs for
all 24 programs gave the same outcomes. A deliberate first-wins
rule in the tests also produces a difference.

[Trying a different start on retry](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-field-changes-on-retry)
gave four examples on three roots. Both loan returns changed the
code on the second write. The supply and photo programs used a
different key on the second lookup. In those two, an earlier
request also varied. The replay held replies fixed. Another 73
programs had an eligible timeout without such a pair. The
remaining 104 supplied no eligible history.

[Delivering a receipt directly and after a timeout](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-recovered-receipt-change-the-answer)
on 87 eligible programs gave four differences. Earlier reviews
already showed all four. A second pair of runs now isolates one
field for all four, up from three. The new one is `move.origin`.
With it changed, only the direct reply sent the move to manual
review. This [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/receipt-selection.mjs) reuses archived
prefixes and checks each new record and typed response. The five
comparisons together gave examples on 34 of the 96 faulty edits.

[The same input on either side of a change](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#who-can-finish-after-a-change)
adds one. [Following two handles](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-handle-supplied-both-requests)
adds two examples, one on a program with an earlier example.
[Checking the endpoints](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-any-quantity-fit)
adds two more. The eight comparisons together reached 38 distinct
edits across 11 previous programs. Count a separate observation
about divisibility under `emptyMultiple`. All 25 depot versions
allow a range without a multiple, including the six controls.
Neither count measures how many bugs can be diagnosed automatically.

[Varying one value](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-value-changes-the-call)
adds three examples involving two fields and two examples of writing
six when the maximum is five. One program already had an example.
The ten comparisons gave examples on 42 of 96 faulty edits on the
same 11 roots, with none on the other 85 analyzed programs. These
programs helped us design the searches. The separate gallery memo
and print threshold controls both give legitimate examples.

[Inspect all 96](cases.md) to see each observation and what it
leaves open. The inventory checks all 460 archived runs. A separate
[SQLite driver](case-replays.mjs) exercises six of the cases outside
the ten comparisons, including the original alongside each edit.

### What happens if only one identifier matches?

[All combinations](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-identifiers-have-to-match)
produced 93 examples across 71 programs using the archived `2fd36b2`
inputs. There were 43 programs with faults, 20 good versions and
eight intentional policies. Together with the older ten checks, 62 of
the 96 faulty programs have at least one example.

**That is a measure of coverage.** Most examples describe a rule
that survived the edit. [The inventory check](cases.mjs) finds just
seven faulty and four policy edits where the new example lines differ
from the original, including one in each group with no example left.
Some differences involve timing or which inputs the search reached.
Two useful single-program cases are 35, where a different patron
can take the loan, and 131, where matching the load alone suffices
at the wrong dock. Run [the inventory commands](cases.md#reproduce-the-checks)
to check both the old and new counts.

### When can a later caller extend the cutoff?

[Changing the queue time](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-caller-move-the-deadline)
at `bf14d55` gave 43 examples on the same set of inputs. They cover 27
faults, eleven good versions and five deliberate changes. Only two
faults and three deliberate changes had different example lines from
the original. One deliberate change lost its example. In A99 and A141
the caller can nearly double the time to hand off the write. These cases
already had clock examples. The new result proves how the cutoff moves
for that handler and shows what happens if an already claimed request
only reaches the worker's final check at expiry.

### Will it offer every load that fits?

Run `node 04-bench/auto-holdout/offers.mjs "$out"` after `plan` and
`single`. [This audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/offers.mjs) uses archived verdicts only to
choose 181 analyzed programs. It runs the read checks again, generates
[candidate rules](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-it-offer-the-largest-quantity-that-fits)
and regenerates each successful proof from the checked decisions.

All 28 depot versions yield an exact rule at the offer. One checks
for more than eight crates but can offer the entire stock. Another
allows three above the tightest limit and can offer 24 for 21 free
spaces. The [SQLite controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/quantity.test.mjs)
exercise both. A Pocket Copy edit suggests limits on width and height
but the rule does not follow. The other programs offered no candidates.
The exercise uses known edits. A proved rule can describe a mistake.

The [same audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/offers.mjs) now changes one field of a reply.
It found 19 [groups of examples](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-part-of-the-reply-changed-the-decision)
in 62 fresh SQLite runs. Seven programs had a record field that could
change without redirecting the decision and another field that did
redirect it. Five reservation programs each had two examples of a
scalar comparison. Only one of those five reversed the intended test.
All counts come from running the read check again on the 181 analyzed
programs. They measure which comparisons ran.

Running [the receipt check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-makes-a-receipt-count)
over the same 181 archived programs gave 89 exact tests in 87 programs.
Of these, 63 tests combine an immediate receipt and a later lookup.
Four tests name omitted fields. B84 omits the lease, A120 keeps only
the track, A147 keeps only the transfer and B168 omits the order.
A120 and A147 concern the lookup after loss. A direct receipt and a
lookup can have different rules. The omitted field is absent from
the test for the stated result. A separate field of the result may
still use it.

The [record check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-worker-send-the-original-offer)
also found a named offer in all 28 depot programs. Each of their six
fields was preserved at the queue. An [independent runner](audit-records.mjs)
sent the inputs through 112 fresh SQLite instances, with 224 reads and
672 field comparisons at the adapter. All agreed. In particular, a
program can choose 24 crates for 21 free spaces and send 24 unchanged.
The history here includes no buffered writes. The [crew trials](../exp12-transfer/README.md#what-happens-between-offer-and-handoff)
supply those.

### Which answers can a write loss rule out?

After collecting the single-file history, run
`node 04-bench/auto-holdout/loss-answers.mjs "$out"` with the same
directory. The [script](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/loss-answers.mjs) verifies the archived reports
and sources, rebuilds each eligible [loss proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-later-refusal-erase-an-earlier-loss)
and runs Z3 again on the saved certificate.

The capture at `9d13d2de` includes 185 reports with an executable sample
among 191 programs. The later proof selected 151 programs and 798
questions. It ruled out 235 terminal values and left 563 questions open.
All 1,100 answers matched, including the two induction checks per program.
The 16 Pocket Copy versions needed the tag stored in a public variant.
Removing those questions would hide 32 exclusions. These totals count
programs with related edits and include programs with other findings.
They measure conditional exclusions, with no estimate of how often the
events occur or whether a business requirement was met.

### Can a caller actually see the other 563 values?

With the same `plan` and `single` results, run the [SQLite audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/loss-histories.mjs).

```sh
node 04-bench/auto-holdout/loss-histories.mjs "$out" > "$out/loss-histories.jsonl"
tail -1 "$out/loss-histories.jsonl"
```

We found all **563** in 128 programs. We ran 777 histories. Of those,
749 finished after the selected loss. One terminal read can supply several
examples. The audit repeats the 1,100 solver answers and 506 answers
for [conditional checks](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-action-and-its-explanation-disagree),
including 420 repeated steps. It rejects any history giving an excluded
answer. Each terminal example has to survive a fresh read of the worker
database. The [observer](loss-history-store.mjs) compares the request at
handoff with the durable claim and accepted reply. Seventeen edits to
that evidence must each defeat the audit.

| Example that reached an open value | Questions |
| --- | ---: |
| [Crates](loss-history-supply.mjs) used a reference or identifier as text, or reported a successful move | 280 |
| A receipt had an empty reference | 26 |
| A receipt identified another transfer | 2 |
| A refusal gave a stopped phase and zero units | 56 |
| [Other apps](loss-history-run.mjs) with scripted replies | 196 |
| Two independent fields happened to agree | 2 |
| A reply named a different file | 1 |

We wrote the schedules by hand. The automatic part derives the exclusions
and the questions. In Crates the [recipient](supply/sqlite.mjs) keeps its
own SQLite record. Both revisions deliberately have the same text, which
can hide a mix-up. The other apps use typed mocks.

Pickup `acfa61` can continue when the lease equals the parcel. Radio
`c9fe69` needs the track and slot to coincide for this echoing schedule.
Captions `5949d3` requires distinct names and asks for the English file on
the French lane. Echoing the request gives `held` before the write.
A typed reply naming the French file lets the write time out and gives
`audit`. The distinction matters when deciding what a real adapter can do.

This accounts for the selected values individually across these related
edits. The result leaves other combinations, real provider behavior and
eventual completion open.

### What can change after the same reply exit?

Start with `plan` and `single` as above. [Rebuild the conditional proofs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/request-echoes.mjs)
and run Z3 again on both sets of saved checks. Omit `--continuations` for
proofs alone or use `--histories` for just the first SQLite comparison.

```sh
node 04-bench/auto-holdout/request-echoes.mjs "$out" --continuations > "$out/continued.jsonl"
tail -1 "$out/continued.jsonl"
grep '"observedAt"' "$out/continued.jsonl"
node 04-bench/auto-holdout/inspect-continuations.mjs "$out/continued.jsonl" "$out"
```

Using the single-file history captured at `9d13d2de`, 185 of 191 programs
had an executable sample. The [fresh read check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-file-did-the-program-ask-for)
selected 100. Count one common field per source exit. The [older analysis](../../compiler/bin/model/answer-fields.mjs)
compares all exits from the same handler to one destination together.
Repeat that result for each exit being compared here.

| Earlier result | Must agree | Must differ | Match needs two equal inputs | Either seen | Exit impossible |
| --- | ---: | ---: | ---: | ---: | ---: |
| Equal | 268 | 0 | 0 | 0 | 2 |
| Different | 0 | 30 | 0 | 0 | 0 |
| Open | 118 | 29 | 2 | 481 | 2 |

[SQLite histories](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/echo-histories.mjs) exercised every one of the 928
remaining cases. In all 481 open cases we saw both a match and a mismatch
take that very exit. Changing one field could also switch exits in 636 cases.
These questions overlap. We ran 1,314 accepted histories and 912 paired
comparisons, pinned decisions with 3,504 solver answers and counted two
cancelled attempts separately.

In 140 pairs the same exit stored different data. [Resume both stores](echo-continuations.mjs)
under one schedule. Of those pairs, 138 are from 23 related PrintDesk versions.

| Next write | Pairs | Different final display on success | Different final display on refusal |
| --- | ---: | ---: | ---: |
| Only the matching quote books | 127 | 127 | 0 |
| Same operation, changed value | 3 | 0 | 0 |
| Neither books | 9 | 0 | 0 |
| Identical crate move | 1 | 0 | 0 |

PrintDesk `19f44bcc` sends 100 or 101 copies in each of two lanes.
Pickup `a7aca2e1` sends `desk` or `desk?`. Returning the same receipt for the
original station in both Pickup runs changes the displays to “Opened”
and “Ask staff”. Cancelling immediately erases every difference on these
schedules. The 982 resumptions include a repeat of every base success.
[Separate expectations](inspect-continuations.mjs) reject 560 altered
observations. The service answers and schedules here are hand-written.
A matching requirement can be intentional. These related examples tell us
what reached a local adapter and what the user saw. They cannot measure
the rate of defects, prove a provider applied an operation or settle intent.

### Which stored differences reach an adapter?

After `--continuations`, run the [paired check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/reply-influence.mjs).

```sh
node 04-bench/auto-holdout/reply-influence.mjs "$out" "$out/continued.jsonl" > "$out/influence.jsonl"
tail -1 "$out/influence.jsonl"
```

The earlier 140 differences choose the questions. The [solver and
runner](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-quote-change-the-booking-without-changing-the-screen)
choose new starting data and replies. Each comparison keeps the user's
order fixed and varies one field in the service's answer. The two
executions always take the same first exit and initially look the same.

| What reached the adapter later | Pairs |
| --- | ---: |
| Only the matching answer led to a write | 135 |
| Only the altered answer led to a write | 1 |
| Both wrote with different arguments | 3 |
| Later write and public read differences excluded on matched steps | 1 |

Six comparisons needed a previous quote from the competing press.
In two others, a second field differed from the request on both sides.
For PrintDesk, in 90 of 92 artwork and quantity comparisons, when both
sides book on a common step the chosen field must agree. In `19f44bcc`
either lane can change the quantity sent to the adapter while every
public read on matched successful steps remains equal. In Pickup a
changed station also reaches the adapter. Giving both runs the same
later receipt can change the display. In Crates a different depot
drops out of the calculation. A different stock count from that depot
would be a different question.

The runs from `9d13d2de` and `24869476` produced identical output.
Each covered 25 related programs, 293 reply fields counting each exit,
4,553 independently repeated Z3 answers and 280 SQLite runs. Two of
the runs test the common receipt. A changed adapter call alone says
nothing about successful delivery or the meaning of the new value.

### How far can the quantity move?

After `plan` and `single`, run
`node 04-bench/auto-holdout/request-direction.mjs "$out"`.
This [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/request-direction.mjs) compares one booking with the
quantity saved at selection. It repeated 1,277 Z3 answers on 23
PrintDesk programs. The previous record comparison already showed
matching artwork in all 23 and matching quantities in 22. The
[direction check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-press-increase-the-order)
proved the same 22 equalities. Both additional retry handlers in
`80008537` also preserve their own saved quantities.

On `19f44bcc` the old review showed one increase. Either press can
actually hand off 0, 1, 2, 3 or 9,007,199,254,740,991 copies on a saved
order of two. Other runs attain the largest possible increase and
decrease. We held the other inputs fixed within each comparison. These
are simulated answers with real local handoffs. We have no evidence
that a particular printing service would provide them. The earlier
90 of 92 counts two lanes and two fields per program and compares
pairs of writes. Here each file contributes one initial comparison.

### Can a receipt confirm another request?

After `plan` and `single` run the following at the repository root.

```sh
node 04-bench/auto-holdout/receipt-origins.mjs "$out"
```

[Regenerate the proofs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/receipt-origins.mjs) from the sources,
including all entries to the selected result. [Replay the examples](audit-origins.mjs)
from their inputs using a separate SQLite driver. Compare all durable
requests with the ones in the report. The driver closes and reopens
the store for an abandoned claim. It uses the stored context in
later decisions. An argument needed only during initialization
need not be there.

At `a15a7240` the [receipt check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-request-does-an-accepted-receipt-match)
recognized a result in 87 of the 181 analyzed programs. The audit
reran all 87 scripts and checked 1,267 solver answers. For all 87
it excluded other routes to that result. This is a fact about the
selected state and, where present, a particular constant in it.
It says nothing about someone using a different state to display
the same message.

| Count | Finding |
| ---: | --- |
| 149 of 152 | Routes requiring exactly one earlier queue of the write |
| 676 | Receipt fields proved equal to a field of that write |
| 15 | Comparisons with a concrete difference in SQLite |
| 11 | Comparisons left aside where uniqueness was unproved |

The 15 differences occurred in six programs. Two come from a
reversed owner comparison, two from an omitted lease, four from
checking only a track on lookup and five from checking only a
transfer on lookup. One print shop omits the order check. The other
checks the starting order but sends the press ticket in its place.
A change in the program can be intentional. The trial compared
values and never consulted a fault label.

The remaining three routes are in a locker that can release again
and a printer that can book again. The replay used 159 fresh histories,
435 claims, 413 replies including 70 timeouts, 23 alarms, 161 caller
inputs and one restart. Repeated checks on actual data gave 710 equal
pairs and 15 differences. The count of equal pairs in those examples
differs from the number of general equalities because a comparison
can run more than once.

With the [arbitrary earlier write](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-request-does-an-accepted-receipt-match)
the same 87 scripts give 1,419 solver answers. All 152 routes require
a prior request. The count requiring a unique one stays at 149. All
eleven comparisons on the other three routes hold for every earlier
queue, bringing the total to 687 proved equalities and 15 reproduced
differences out of 702 proposed comparisons. These are the selected
questions in the 87 eligible reports.

The separate replay used 167 stores for 162 histories, including three
with repeated writes. It checked 448 claims, 425 replies including 74
timeouts, 24 alarms, 163 caller inputs and one restart. The histories
gave 743 equal field observations and 15 differences.

### Can the input lead to another write?

Use `node 04-bench/auto-holdout/later-writes.mjs "$out"` after
`plan` and `single`. This [source audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/later-writes.mjs) rebuilds
the exchange questions for all 189 compiling sources. A second driver
uses the public store, a manual clock and its own SQL checks to
replay both sides of each [inserted input](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-booking-follow-a-refusal)
pair. It checks attempted and cancelled calls as well as the final write.
The replies are simulated. Only the programs come from the archive.

After allowing an additional input on a confirmed route, 466 of 467
rows had examples. Of these, 443 showed different writes with the
original exchange fixed. The remaining row has a proof excluding a
write during the French reply itself. All 467 separately rule out
an earlier queued write surviving. These two exclusions have different
meanings. We had counted an earlier-write result toward later reachability
in an initial reading. The complete recount at `74fbf44` was 374
confirmed and 93 open, with zero later-write exclusions.

The new examples included 331 pairs on 92 rows. Independent replay
checked 662 starts, 980 replies, 662 timer firings and 1,994 handoffs,
including 352 cancelled calls. This still left 767 open questions
about individual fields. One changing field tells us little about
another field in the same request.

### Can the same input give different values in that write?

A [second search](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-same-count-precede-two-different-totals)
resolved those 767 fields. It changed 759 fields across 170 more
pairs. In 168 pairs every input through the selected occurrence was
identical. In one warehouse example a previous count differed.
In one image example the options at launch differed. A separate
proof establishes eight equalities. The audit above now independently
replays those 340 new runs too, and checks 34 solver answers including
the original result required for a retained value.

This brought the 467 rows to 446 with differences. Among 2,571 fields,
2,079 varied and 463 were fixed by the selected exchange or caller.
The remaining 29 had a result under an extra condition such as equal
starts. Check the condition before relying on an equality. Neither a
constant field nor a varying one tells us which value is authorized.

### Which answers still require a fixed start?

[Change one starting value](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-answer-depend-on-the-starting-values)
and allow matching later inputs to change with it. Twenty-seven new
pairs varied 28 of those 29 fields. These preserve the earlier
implications under equal starts or service keys. A proof removed the
condition on the remaining subtitle field. It must agree with the
reply that permits publication. The request can still name the wrong
file. See the [three SQLite controls](../../journal/2026-12-17-when-the-start-matters.md).

The complete [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/later-writes.mjs) now reports **2,107 varying
and 464 determined fields**. Its [separate SQLite driver](audit-all.mjs)
reproduced 896 pairs and 23 single examples, or 1,815 fresh instances.
It checked 5,205 handoffs, 2,490 replies including six timeouts, 1,061
timer firings, 900 cancelled calls and 5,824 field comparisons. It also
reran 193 solver files and matched 5,777 expected answers with no
unknowns. The tests alter the adapter and the store independently.

This accounts for all 2,571 scalar questions the search selected in
these versions. A new send, composite payload, uncovered handler or
another relationship between fields can introduce a new question.
The audit assumes fresh instances, valid inputs and simulated services.

### Ordered replies at `f5c527b`

A fresh build ran the same 460 commands. The scorer validated all 191 single reports, 185 comparisons and 84 separate recovery runs. Only one verdict changed. The parallel returns case `a63b22` moved from unverified to analyzed. The [ordered queue model](../parallel-replies/README.md) can follow the attempts and still permits an endless fair run.

The one-file totals are now 181 analyzed, eight failed and two invalid. Of 104 known faults, 96 were analyzed and eight failed. The comparisons and recovery totals did not change. This measures the verdict at `f5c527b`. For a different measure, [two readings of the grain exercise](../grain/README.md#second-reading-at-0aa5f9a) compare what readers could conclude from the text.

### Do the verdicts change with better examples?

We [rebuilt and scored](#run-all-eight-historical-suites) all 460 commands
at `5676342`. Each program and mode kept its classification from `2fd36b2`,
including the reasons for the eight failures. One-file totals were 181
analyzed, eight failed and two invalid. Of the 185 comparisons, 51 were
preserved, 121 changed, three incompatible, eight failed and two invalid.
Separate recovery gave 81 analyzed and three failed. The checklist
refactor still changed the order of two calls.

The examples can differ even if the verdicts agree. To
[check the inventory](cases.md#reproduce-the-checks) from the later run,
add `--between` to the `cases.mjs` commands. In row 167 the adapter
starts at 10,002 ms, strictly after ready and before expiry. At that
same instant in the older fixture it had already expired. The compiler
found a wider pair of input dates. The application did not change.

A further clean run at `24869476` matched all 460 classifications
at `5676342`, including the reasons for each failure. The intervening
run at `9d13d2de` had left two decisions open on one program, `a63b22`.
The [ordered batch check](../parallel-replies/README.md) now covers the
two open loans. The one-file review is analyzed again. Comparing it with
the earlier program shows a second `Desk.return_item` already pending at
launch. The earlier version had only one. The whole-program equivalence
proof stays open. The two SQLite queues suffice to establish a change.

We also [replayed the replies](#what-can-change-after-the-same-reply-exit)
on both sets of 191 programs with the same checker. The entire JSONL
record, including the 140 continuations, was byte-identical. The
remaining 481 conditional questions with both a matching and a mismatched
answer are genuine observations under simulated services. They do not mean
481 faults.

### Which differences survive a shorter view?

In the 191-source rerun at `2fd36b2`, the compiler could show
`--decisions` for 181 programs. Two invalid programs and eight with
confirmed failures fell back to a summary. Across the 181, the middle
line counts were 11 for `--brief` and 61 for `--decisions`. The longest
decision view had 102 lines. Compare a different source only when its
exact predecessor was also among the 191 inputs.

| Edit | Comparisons | Both have a view | Identical briefs | Identical decision views |
| --- | ---: | ---: | ---: | ---: |
| Mistake | 104 | 96 | 26 | 0 |
| Control or rewrite | 43 | 43 | 31 | 23 |
| Policy | 26 | 26 | 10 | 1 |
| Invalid | 2 | 0 | 0 | — |
| Environment | 1 | 1 | 0 | 0 |

All 26 mistakes hidden by identical briefs produced different decision
views. None of those differences disappeared on removing line labels
and normalizing whitespace. Fourteen controls with identical briefs
also had differing decision views. The one policy change producing
identical views was `dispatch/e37c0c`. The shop picked the earliest
pickup, breaking ties on price, instead of the cheapest offer with time
as tiebreaker. The brief showed both precedence orders. The decision
view only said the saved and sent quotes agreed.

This counts text differences. A differing view can still omit the cause,
and a rewrite can change the text without changing the behavior. See the
[separate reading trial](../exp9-field-recalls/README.md#what-a-reader-could-tell-at-b61e3e2)
for examples. The 26 here and the 25 below come from different experiments.
The comparison here uses ordinary one-file evidence throughout.

After the `single` command above, use the same compiler and renderer.
The [reader](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/readings.mjs) reruns the 75 programs that previously used
`--recover` because that mode excludes `--decisions`. It checks those
transcripts and reuses the 116 plain reports for the rest. Both views
come from each identical report with the evidence path omitted.

```sh
node "$h" plain "$out"
node "$h" read "$out" > "$out/readings.json"
```

To reproduce the older numbers, use a fresh archive of `2fd36b2` and
copy the current `history.mjs` and `readings.mjs` into its
`04-bench/auto-holdout` directory before installation and the
`plan`, `single`, `plain` and `read` commands.

### Where two short reports say the same thing

At `6039b84` we reran all 460 reviews. The verdict counts matched `f5c527b`. Each of the 104 faulty versions has its actual predecessor among the 58 controls. For 25, the one-file `--brief` text matched that predecessor byte for byte. **All 25 differed on at least one checked expression for the same decision or read.**

| Edits against a known control with different source bytes | Total | Same short report | Of those, a shared question had a different expression |
| --- | ---: | ---: | ---: |
| Faults | 104 | 25 | 25 |
| Intentional changes | 26 | 9 | 9 |
| Controls, including rewrites | 43 | 34 | 15 |

Twenty of the 25 involved a caller or alarm, two a read, two a reply table, one a reply assignment and one a start. One edit changed both a reply table and an assignment. In `supply/e274f0c5f543` the earlier rule stopped a transfer if both depots were the same **or** the bounds were inverted. The later rule required **both** faults. A transfer between identical depots with valid bounds could now proceed. The startup rule showed the change.

The [scorer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/overlap.mjs) uses matching source hashes to find predecessors. It compares the formatter's entire output including whitespace. It then compares checked claims for corresponding states, events, views or operations, excluding source line numbers, examples and proof identifiers. Caller rules need complete coverage. A missing rule alone cannot count as a changed expression. The `overlaps` section of the score includes case IDs. Run the commands above in one revision. To reproduce the original measurement, use a fresh archive of `6039b84` and copy `history.mjs` and `overlap.mjs` from this experiment into its `04-bench/auto-holdout` before scoring.

A different expression is a place to look. Fifteen controls also changed expression with identical short reports, including a rewrite of the same arithmetic. The count measures information left out by the formatter. It says nothing about how reliably a reader can judge a requirement.

## Reproduce

Run from the repository root with Node 24, Rust and npm. The original replay used Node 24.3.0.

```sh
npm ci
npm run build:compiler
node --disable-warning=ExperimentalWarning 04-bench/auto-holdout/run.mjs baseline > /tmp/gamma-baseline.json
node --disable-warning=ExperimentalWarning 04-bench/auto-holdout/run.mjs probe > /tmp/gamma-probe.json
```

Use `baseline` with the original compiler for the historical numbers. Set `GAMMA` to another built compiler path to change the executable. The runtime always comes from this checkout. The original compiler lacks the two commands used by `probe`. The probe deliberately captures errors verbatim, so inspect the resulting statuses and output even if the runner exits normally.

```sh
node -e 'const r = require("/tmp/gamma-baseline.json").results.find(x => x.id === "returns/parallel"); console.log(r.trials.find(t => t.issue))'
node -e 'const r = require("/tmp/gamma-probe.json").results.find(x => x.id === "returns/parallel"); console.log(r.automatic, r.compare)'
```

Each CLI invocation has its own temporary directory. For `verify app.gamma --automatic --json` it contains only `app.gamma`. For `compare previous.gamma app.gamma --json` it also contains the original release. [Source assembly](subjects.mjs) strips existing contracts and checks edit anchors. No owner assertions, fixtures, policy, expected verdicts, adapter code or test traces are supplied. A change in source, labels, oracle or runner invalidates the pinned digests. To reproduce the original manifest from the baseline, run the following command without overwriting the pinned file.

```sh
node --disable-warning=ExperimentalWarning 04-bench/auto-holdout/run.mjs freeze | diff - 04-bench/auto-holdout/freeze.json
```

The corpus digest hashes the ordered JSON serialization of source, previous release, ID, group, application and expected issue. The trace digest hashes the ordered list of trial arrays. Both use SHA-256. The manifest also hashes the oracle and runner files directly. After inspecting a result, future tuning on this corpus is regression testing. It ceases to be a blind evaluation.

## What the labels mean

| Group | Sources | What the independent check demands |
| --- | ---: | --- |
| control | 15 | Six original programs and nine refactorings or harmless variants must meet the observed requirements. |
| change | 2 | Intentional new behavior must still meet the stated requirements. |
| static | 2 | One missing recovery branch and one dropped handle must fail ordinary checking. |
| stuck | 4 | A reachable workflow in these closed scenarios has no pending work and no way to reach the expected answer. |
| protocol | 8 | An actual trace violates a timing, request or resource relationship. The required relationship may depend on application intent. |
| meaning | 8 | A deadline, identity, public answer or decision disagrees with the independent business rule. |
| environment | 1 | The same source produces one or two physical results under different recipient behavior. |

The labels describe the runtime evidence, with the exception of the two static cases. They do not prescribe which facts a sound verifier should infer. A declared model limit, a changed release and a demonstrated error are separate outcomes. A claim about a specific defect should correspond to a relevant program path and explain its assumptions.

## Independent observations

The [oracle](oracle.mjs) runs generated decisions through the real SQLite runner. It uses a separate in-memory recipient ledger where needed. It checks at least one witness of the named failure on each negative program. The 17 valid programs must satisfy every ordinary schedule. The tests check concrete finite runs. They provide no proof that all other schedules succeed.

- [Badges](badge.gamma) must use the rendered caption, print once when the seven-second wait ends and return the press receipt. Refreshing the display must preserve the original wait. A delayed clock observation is allowed. The press either appends on every write or deduplicates by order. Both retain receipts across the simulated Gamma restart.
- [Returns](returns.gamma) must file two distinct loans before showing “All clear”. The desk records each code at most once. The first call for A can time out without filing, after B already answered. In the parallel mutant the application then files B again, closes both handles and reports success with only B on file.
- [Checklist](checklist.gamma) requires both catalog entries. Either reply may arrive first. Two concurrent calls to one operation are harmless when their order cannot change the answer. One missing entry must block clearance.
- [Appointments](../exp6-first-use/appointments/main.gamma) must honor their published deadline. The duration may change. A check-in exactly at the deadline is late even when the host dispatches it before pumping the expiry.
- [Lending](../exp6-first-use/library/main.gamma) only allows the patron holding the book to borrow it. Message wording can change. A quiescent machine waiting for the next patron is expected.
- [Rooms](../exp6-first-use/rooms/main.gamma) must book the requested slot for the requested customer or report a conflict when it already belongs to someone else. After a lost acknowledgement, the recorded reservation remains visible. A separate adapter fault changes only the stored customer. The same source then returns success for a different recipient record.

Each trial rolls back an initial transaction and reopens the database, then commits creation and reopens before dispatch. Selected trials lose a write reply after recipient commit and restart with another boot ID. Others redeliver stale and duplicate read replies and vary the clock around expiry. Reopens and thrown errors model failure boundaries in one process. They do not test operating-system crashes, independent database restores or multi-worker interleavings.

## Baseline at `5a59ac6`

Across 134 trials, five exercised the extra room adapter fault. These five are excluded from scoring source defects. The two intended static cases failed `check`. All 38 well-typed inputs returned `unverified` from `verify` for missing claims (`E0805`). Five also reported overlapping calls (`E0804`), including two valid programs. Of the 38 validly typed release pairs, `compat` marked one incompatible (`E0415`). Its scope was declaration and handler comparison.

## First run at `852961c`

We [froze the protocol](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#first-assessment-protocol) before opening the examples. The [machine results](first.json) include every source. A pair such as `["changed",1]` records a status and process exit code. A null field means a step did not run. Five extra room adapter trials have identical source to their counterparts. Keep these separate.

| Check | Observed failure | Valid control | Intentional change |
| --- | --- | --- | --- |
| `check` | Both static errors, none of 21 runnable cases | 15 accepted | 2 accepted |
| `review` on one runnable file | 3 failed, 3 unverified, 15 analyzed | 1 failed, 2 unverified, 12 analyzed | 2 analyzed |
| `compare` with prior version | All 21 differed | 1 differed, 14 sampled equal | Both differed |
| `review` with prior version | 3 failed, 18 changed | 5 preserved, 8 unverified, 1 failed, 1 changed | Both changed |

The two static failures are excluded from the last three rows. The three real deadlocks involved an ignored result, a spent timer and a missing retry. The false one requires `person == person` to be false. All five unsupported cases queue two calls to the same operation. All 38 runnable files got crash samples, 11 with coverage gaps. Neither a sample nor `analyzed` certifies the program.

The equalities are just as interesting. Reversing the two reads changes the order of outgoing requests while preserving the answer the checklist requires. A proof covering the full outbox should decline to call those versions identical. Seven ordinary rewrites had no observed change and no proof. Even the unchanged checklist was blocked by the model.

Three separate agents saw anonymized evidence without labels or answers. [Their classifications and proposed diagnoses](readers.json) came from the one-file text, the two-release text and the one-file JSON respectively. They volunteered 4, 14 and 20 diagnoses including the two static failures in each set. The second reader repeated the impossible deadlock. The other readers called no valid case a failure. These are individual judgments with unequal amounts of information. They neither measure human reading time nor turn a plausible guess into a verified result. The JSON reader still missed the early print, lost receipt in the public answer and the exact instant of expiry.

### Reproduce the machine results

Use Node 24, Z3, Java and [the verification tools](../../scripts/README.md#tools) on a system with `SIGKILL`. Run the following at the root after `npm ci`. To use the current compiler instead, build it and omit the archive, subshell and `GAMMA` export. Subsequent runs on these examples are regression tests.

```sh
(
  set -e
  work=$(mktemp -d)
  mkdir "$work/old"
  git archive 852961c | tar -x -C "$work/old"
  (cd "$work/old" && npm ci && npm run build:compiler)
  export GAMMA="$work/old/compiler/bin/gamma"
  export TLC_JAR="${TLC_JAR:-$PWD/tools/tla2tools.jar}"
  bench=04-bench/auto-holdout
  for mode in baseline probe; do
    node --disable-warning=ExperimentalWarning "$bench/run.mjs" "$mode" > "$work/$mode.json"
  done
  node "$bench/readout.mjs" single "$work/single"
  node "$bench/readout.mjs" pair "$work/pair"
  node "$bench/score.mjs" "$work/baseline.json" "$work/probe.json" "$work/single" "$work/pair" > "$work/result.json"
  echo "$work"
  diff "$bench/first.json" "$work/result.json"
)
```

The machine summary omits timestamps, trace ordering, local paths and other incidental details. Inspect `read.txt` and the reports in each output directory to see specific paths. The [CI replay](replay.test.mjs) checks that the program and adapter edits still produce all frozen observations with the current implementation.

## Repairing the checklist

From the root with a built compiler and the same tools, run the [regression checks](checklist.test.mjs).

```sh
compiler/bin/gamma review 04-bench/auto-holdout/checklist.gamma
node --test 04-bench/auto-holdout/checklist.test.mjs 04-bench/automatic/booleans.test.mjs
```

Four snapshots and eight possible steps are sufficient for this checklist. The model keeps the number of pending reads and the saved flag. A yes followed by `stay` leaves one answer due. Replacing `stay` with `enter` cancels the second read. The resulting deadlock happens with the flag set. Entering `Cleared` immediately instead lowers the required number of `Listed` answers from two to one. Comparison shows the missing request as well. These are properties of the program that the owner can judge without writing any assertions.

After repairing the projection and the comparison, we reran all 40 pairs. Fourteen controls passed, reversing the checklist queue changed the first request, both intentional changes differed and both malformed programs were rejected. Four runnable failures produced deadlocks. Seventeen more had different behavior. An observed difference can be useful even when the verifier has no basis for calling it wrong. This is a second pass over a known set.

## Reading the evidence

Run `node --test 04-bench/auto-holdout/readable.test.mjs`. [These tests](readable.test.mjs) require a time and an answer for the appointment, a value for a changed receipt and a causal sequence for the repeated print. They use known cases after the first evaluation. The original scripts and results stay fixed.

For example, changing `>=` to `>` in the appointment changes the answer at exactly three seconds. The text names the public field, input and source line. In the printing case the sampled process dies after the recipient writes. A second send by the program and a duplicate in transport are two separate observations. The former can occur even when no extra transport copy is supplied.

## Second reading at `c476f67`

The same [programs, labels and schedules](freeze.json) are now familiar. The [machine results](second.json) record this regression run. In the [reproduction steps](#reproduce-the-machine-results) substitute `c476f67` for `852961c` and `second.json` for `first.json`. No changes to the oracle, source assembly, official runner, reporting script or scorer were needed.

| Command | 21 runnable faults | 15 controls | 2 intentional changes |
| --- | --- | --- | --- |
| One file with `--recover` | 4 failed, 1 unverified, 16 analyzed | 15 analyzed | 2 analyzed |
| Both versions | 4 failed, 17 changed | 14 preserved, 1 changed | 2 changed |

Both commands separately reject the two static errors. Of the 38 runnable programs, all got crash samples, 11 with explicit gaps. All four reported stops replayed in SQLite. The simultaneous loan returns still lack a complete model (`E0804`). A separate execution did show the wrong loan being closed. There is no generic prohibition on the six-second print or on omitting the badge code from the public view.

Two fresh agents read only the corresponding anonymized text. [Both marked 18 cases as likely defects](readers-second.json), including both static errors. None was in the control or intentional group. They disagreed on which to call faults. The reader who saw both versions spotted the changed library result and the premature checklist decision. The reader with one implementation and process failures was more confident about the deadline. Several explanations depend on assumptions absent from the program, especially which ID a calendar returns. These are judgments, separate from verifier conclusions. We have no human reading-time measurement.

## Next independent evaluation

Freeze the compiler and runtime at `c476f67` before inspecting the next two applications. Separate authors get the public starting documentation and `check` and `build` at `5a59ac6`. Each supplies a complete baseline, at least two equivalent edits, one intentional change and at least five runnable faults. The expected failure must occur under an independent SQLite schedule. All accepted cases must satisfy all schedules. Retain compiler rejections, missing evidence and tool failures.

Give the frozen compiler only the source in a fresh directory, then both releases. Capture the one-file review with process kills and the ordinary comparison without extra assumptions. Keep the two text streams separate from the labels until read. Score failures, evidence of behavioral differences, unverified programs and reader judgments separately, as in the [first protocol](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#first-assessment-protocol). Preserve this result before acting on findings.

[The first reading](fresh/README.md) includes all 25 programs and 1,518 independent executions, including the six conference regressions on which the frozen comparison found no example.

## A print desk with arithmetic and optional inputs

[Ten further programs](measure/README.md) have 150 independently specified SQLite histories. Two frozen comparisons found four and six of seven faults, respectively. Both proved the rounding rewrite and reported the intentional restocking change. A print job with exactly enough paper exposed the remaining miss.

## Pickup and podcast publishing

[Two further applications](field/README.md) supply 32 sources and 2,106 independent executions. At `fd6595e` comparison exposed concrete changes in 16 of 18 faults and all four deliberate edits. None of the eight intended refactors received an equivalence proof.

[Replaying the same inputs](field/README.md#second-reading) after extending the checks reproduced all 22 differences and proved the other eight edits preserved fresh decisions. All program changes were visible to the developers by then.

## A radio desk

[Seventeen programs](radio/README.md) supply eight errors, three deliberate changes, five refactors and the original. The first comparison left three equivalent edits and two policy changes open. A [second reading](radio/README.md#second-run-at-582cd63) proved the five refactors and showed changes to the desk's actual display. The one-file verdicts were unchanged.

## Empty crates between depots

[The depot trial](supply/README.md) added 28 programs with 38 independent schedules each. At `b955d14` every one-file verdict was `ANALYZED`, including the 18 mistakes. Two blinded readers marked four and seven respectively. Comparing versions showed all 22 intentional and unintended differences and proved three of the five refactors.

## What did the short report leave out?

The first formatter is at `49f119f`. We took 49 one-file inspections from the [locker and podcast](field/README.md) and [radio](radio/README.md) experiments. These familiar programs include 26 faulty changes, three originals, thirteen refactors and seven policy changes. Each reader received the same neutral instructions, hashed IDs in the same order, no answer key, source or owner requirements. Each could compare their own reports. One agent saw only the first version of `--brief`. Another saw only the full text.

Choose `inspect` for a specific likely implementation mistake and identify the discrepancy. Choose `question` for a concrete unusual policy choice for the owner. Use `open` for everything else. The same difference can be welcome in one program and unwanted in another. There was no quota.

| Reading | Lines excluding separators | Inspect among 26 faulty cases | Inspect among 23 others | Questions on all cases |
| --- | ---: | ---: | ---: | ---: |
| First short report | 353 | 9 | 0 | 21 |
| Detailed report | 3,524 | 16 | 0 | 6 |

The [recorded judgments](brief-readers.json) count **cases**, including one where both readers identified an overflow and the author objected to a late dispatch. The full reader saw a cancelled request after a successful handoff. The short reader noticed two one-millisecond changes that the full reader left as questions. Neither reading establishes author intent. Different agents can differ even on identical evidence. We have no measurement of human speed or accuracy.

To reconstruct the reading material, use the prerequisites of both experiments and run from the root after `npm ci` and `npm run build:compiler`. The [formatter](reader.mjs) uses the current compiler for the short report and the stored CLI text for the full one. Run both on the same revision when comparing today's views. Give a new reader only one text file. Keep the index and [score](score-readers.mjs) private until they answer.

```sh
lab=04-bench/auto-holdout
work="$(mktemp -d)"
node "$lab/field/run.mjs" prepare "$work/field"
node "$lab/field/run.mjs" single "$work/field"
node "$lab/radio/prepare.mjs" "$work/radio/sealed"
node "$lab/radio/review.mjs" single "$work/radio"
node "$lab/reader.mjs" "$work/field" "$work/radio" "$work/reading"
node "$lab/score-readers.mjs" "$lab/brief-readers.json" "$lab/brief-second.json"
```

## A second short reading

After seeing the answers we changed [the selection](../../compiler/bin/model/brief.mjs). For example, instead of just the field name the reader can now see that switching the order of two replies changed the subtitle offset from −1 to 1. We kept the 49 saved reports and the instructions unchanged. Two fresh agents separately read only the revised short text, 362 lines. [Their judgments](brief-second.json) concern the same known cases.

| Reader | Inspect among 26 faulty cases | Inspect among 23 others | Questions on all cases |
| --- | ---: | ---: | ---: |
| First | 14 | 0 | 5 |
| Second | 15 | 0 | 4 |

Both found that the radio lookup used the track in the slot field. Neither called out the changed subtitle offset as an obvious mistake without a statement of what the offset should mean. Both flagged the arithmetic problem in the late cue. A reader can interpret the evidence differently even when they have the exact same examples. The score records which cases got attention. It cannot tell us how much time a person needs to decide whether to ship.
