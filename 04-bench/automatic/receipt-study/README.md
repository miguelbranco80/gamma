# Would these three checks be worth asking for?

> To reproduce the commands including `all-pairs.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/README.md) at `374f09b4`. The rebuild retired those review scripts.

**Keep the ranking out of ordinary reviews.** The two new programs in the second round received one suggestion each. Both suggestions were wrong. The missing guard survived.

One coding agent wrote a pair of programs and kept the expected behavior private. A separate agent froze the ranking procedure before reading the programs. We repeated this with two new examples after revising the procedure. These are small, deliberately chosen tests. They give no estimate of human review time or a population error rate. The [ranker](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/propose.mjs) sees no policy, older release or adapter. It asks at most three questions per program, each about a single equality. We count exact missing requirements. Asking about a smaller piece of a record earns no extra credit.

| Round and program | Questions shown | Exact hits / missing | What happened |
| --- | ---: | ---: | --- |
| 1 · [Captions](captions.gamma) | 3 | 2 / 4 | Both whole feeds. A nested duplicate took a slot. Neither enabled bit surfaced. |
| 1 · [Exchange](exchange.gamma), either policy | 0 | 0 / 3 | No suggestion for the missing permit guard. Both stops have the same type. |
| 2 · [Cutting](cutting.gamma) | 1 | 0 / 1 | The receipt was already checked on direct success. The replay held both panes for review. It missed the unchecked scan. |
| 2 · [Dub](dub.gamma) | 1 | 0 / 0 | The source reference and newly produced clip are supposed to differ. |

After seeing round one, we collapsed nested questions and tried reusing a condition already needed by one path on another path to the same terminal. This raised the earlier results to 3/4 and 1/3. Those are retrospective. Cutting showed how easily a different condition can keep both sampled inputs on the wrong branch.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/propose.test.mjs) also run the 22 executables from the [stripped corpus](../bare.mjs). Round one produced six questions across three programs. Round two produced five across two. In both, four questions recovered known equalities in Publish and Archive. The suggested publication decision compared the receipt bit with a prior request bit. An independent SQLite adapter produced all eight truth combinations of that suggestion and the two original receipt conditions. The substitution fails even when the receipt identifies the right ticket.

## Does one route accept what the other refuses?

A different question needs no guess about the programmer's policy.
Find two identical replies that take the direct and recovery routes
to the same terminal and public answer. Now change **one field** in
both copies. The field must violate a proved condition for entering
that terminal on one route. That route must produce another terminal
and a different public answer. The other must keep both.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-edit.mjs) asks about
four decisions at once. It holds the start, the saved data and each
route's clock fixed across the edit. The two routes may see different
clocks. The [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-asymmetry.mjs)
requires the same service, a unique shared reply type and at least
one launch field proved and observed on both commands. It replays
all four histories through the generated program, including runtime
guards. For a timeout, the adapter deadline passes. For an uncertain
crash, a new owner opens the file with the write in flight.

| Example | One changed field | Route requiring the condition | Other route |
| --- | --- | --- | --- |
| [Cutting](cutting.gamma) | Pattern, tint or thickness | Direct answer requires the ordered design | Scan still packs |
| [Exchange](exchange.gamma) | Permit | Direct answer requires the original permit | Reprint still issues |
| [Weigh](weigh.gamma) | Vehicle | Lookup requires the original vehicle | Direct answer still clears |
| [Gallery](gallery.gamma) | Marked bit | Printed release requires the mark | Lookup still allows travel |

The first two programs were already known when we designed this
experiment. Weigh and Gallery were targeted tests of the two directions.
These six edits each survived both kinds of loss, for 48 SQLite runs.
A digital release may legitimately need a different check. The
examples establish what happens under simulated answers. They do
not prove that both services mean the same thing by the shared field.

[Ordinary review](../night-plan/README.md#can-a-reviewer-see-the-exact-boundary) now shows the proved condition alongside the four runs. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/asymmetry.test.mjs) include a refusal at an executable
guard, a hidden tag difference, two alternative approvals and an
unrelated lookup. The search stops at 8 candidate paths, 6 prefix
assignments, 24 scalar fields, 192 questions or 16 examples. The last
limit rises to 24 when a candidate receipt has three Boolean fields.
Silence
leaves the question open. A check missing from *both* paths cannot
be found this way.

## Two flags and every pair of rules

The [generator](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/all-pairs.mjs) makes all 16 possible binary decisions
on two flags. Choose one decision for the direct reply and independently
choose another for the lookup. That gives 256 programs with one write,
one lookup and two terminal strings. The expected answer for each of
the four inputs is a bit in an integer. An independent adapter checks
the compiled machine on all eight direct and timeout inputs per program.

For each pair, start at any receipt where both routes produce the
same outcome. Flip either flag. Count a distinction once per original
outcome, changed route and changed field. There are 480 such distinctions
in 224 programs. The other 32 programs split evenly between identical
answers everywhere and opposite answers everywhere.

| One-file entry rules | Programs with a confirmed distinction | Distinctions confirmed on both loss paths |
| --- | ---: | ---: |
| Before mixed Boolean clauses (`ee54665d`) | 212 / 224 | 416 / 480 |
| Also try `if left then right` and its converse | 224 / 224 | 480 / 480 |

For example, one exit accepts three of the four combinations. It
excludes just `left = true, right = false`. The [source proof](../../../compiler/bin/model/prerequisites.mjs)
now tries both directions of implication using the remaining question
budget. The [CI check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/implication.test.mjs) compares both exit conditions
for all 16 tables with the integer oracle. It swaps the implication in
each of two solver scripts and requires a counterexample. The full
run adds 2,048 adapter runs and 3,840 SQLite histories for the matched
comparisons. These counts are exhaustive only for this two-flag family.

Run the full comparison from the repository root with
`node 04-bench/automatic/receipt-study/all-pairs.mjs`.

## Can two flags at a time explain three?

A lock accepts a reading with exactly one active sensor. Why is the
reading with no active sensors refused? Look at any two sensors and
you can find an accepted reading where both are off. A necessary
condition about those two alone cannot explain the refusal.

For a terminal reply with three relevant Boolean input fields, the
[source check](../../../compiler/bin/model/prerequisites.mjs) tries
excluding each of the eight combinations. It uses spare proof capacity
after the existing checks. It removes conditions already implied by
a smaller one. Every remaining condition must hold on all routes into
that exit for the named handler, including any bypass. This establishes
necessary conditions. Other guards or earlier events may still prevent
a particular combination from reaching the exit.

The [three-sensor experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/three-flags.mjs) generates all 256 rules.
An independent integer calculation specifies the answer to each of
the eight readings. Each rule appears in the direct and lookup handlers
of separate programs. The 4,096 SQLite runs check the generated machines.

| What the conditions describe exactly | Up to two flags | With three |
| --- | ---: | ---: |
| Terminal exits | 332 / 512 | 512 / 512 |
| Rules with both exits exact | 118 / 256 | 256 / 256 |
| Pairs with every available distinction, by projection | 32,208 / 65,024 | 65,024 / 65,024 |
| Projected distinctions | 251,064 / 325,440 | 325,440 / 325,440 |

The last two rows combine results mathematically across 65,536 pairs.
A distinction identifies a starting answer, the one route that changes
its answer and the flag changed on both routes. Identical rules and
opposites have no such distinction. The separate end-to-end comparison
ran 18 whole programs and 552 matched SQLite histories across timeout
and restart. One pair needs 12 distinctions per kind of loss. The
short report names the other two flags held fixed. The full report
groups long lists and keeps all histories in the JSON.

[CI](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/three-flags.test.mjs) inverts each of the three tests in each of
eight parity conditions. All 24 false proofs admit a counterexample.
Changing the simulated lookup adapter instead flips the answer on all
eight readings even with identical rules. The service still has to
supply the same reading.

Run `node 04-bench/automatic/receipt-study/three-flags.mjs` from the root
to repeat the full experiment. Four or more relevant flags, earlier
callers or guards can leave further cases open.

## When does one flag reverse a release?

[Compare two releases](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/release-flags.test.mjs). Each refuses one
reading, but they disagree about the top sensor. In an observed case
only the top sensor was on. The previous release opened and the next
closed. Turning on either other sensor made both open. Turning off
the top one exchanged the answers.

This check starts with a difference already found by the paired
review. If requirements and matching request fields supplied no
second example, try flipping individual flags on the final receipt.
Keep all prior calls, earlier responses and clocks fixed. Recheck
both programs with the same changed input. Accept only the complete
terminal answer from one side on both, or an exact exchange of both
answers. The search shares the existing allowance of 12 attempted
edits. A runtime guard can rule out an otherwise useful flip. See
`evidence.pairedAnswer.switches` under `--out`.

## What if the two answers never agree?

Let a lock display “Open” when its left sensor is on. A second route
does the opposite. We cannot start a four-run comparison with a receipt
both accept. We can still ask whether **any** receipt produces the same
display on both routes. Z3 rules that out for these two decisions.

The [public comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-view-proof.mjs)
uses the projected views. Both decisions start in the same saved state
with the same arguments. They handle the same payload, once directly
and once after the named loss and immediate read. We allow independent
clocks and require both paths to commit and return their views. The question concerns the
fields the caller sees. In a [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/views.test.mjs), opposite states
both say “Hold”. In another the sign always differs and the lane always
agrees.

The full run checked 3,960 solver answers against a separate integer
calculation, covering timeout and owner loss. Of 256 rule pairs,
16 always agree and 16 always disagree. For the other 224 the proof
leaves both possibilities open. All four real input combinations in the
independent timeout runs establish which answers occur. The proof also
asks both directions for each shared display observed. For example,
requiring both flags directly and either flag on lookup means every
direct “Open” also opens after lookup. A single lit sensor defeats the
converse.

This says nothing about whether the lock should open, whether the two
operations refer to the same physical lock, or whether a reply arrives.

In a single-file `gamma review`, inspect `evidence.receiptViews` and
`current/receipt-views-0.smt2` under `--out`. Guarded SQLite executions
select the questions. Each answer is checked against those histories.
The [review tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/review-views.test.mjs) cover damaged evidence, a
contradictory replay and two ways of displaying opposite decisions.
The same lock can open on lookup after timeout and stay closed on
lookup after owner loss. `--brief` prints the path and its guarantee
together, including the loss kind and the lookup state.
See the [observatory](../night-plan/README.md#can-a-reviewer-see-the-exact-boundary)
for an example where the reverse direction fails.

## What changes while the reply is on the way?

A [ceramic studio](intervening/README.md) stores three pieces. With
the request, receipt and clocks fixed, a recount to four changes Filed
to Check. A dishonest slip reporting four changes the other way. The
[32 independent runs](intervening/kiln.test.mjs) include a timeout, a
restart and a worker interruption after the receiver commits. Run
`node --test 04-bench/automatic/receipt-study/intervening/kiln.test.mjs`.

When the first receipt hides a difference, [a second search](intervening/README.md#what-if-the-original-receipt-never-shows-the-difference)
can propose another start, slip and caller. Each proposal has to survive
validation and real dispatch. A manual campaign checks 16 programs and
both kinds of loss with `node 04-bench/automatic/receipt-study/intervening/matrix.mjs`.

## Is a missing count the same as zero?

In [Census](../../field-trial/packet/baseline.gamma), `v1.birds` is an
optional count. The comparison checks whether both paths give a count
and, when present, whether its values agree. `Some(0)` differs from
`None`. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/optional.test.mjs) also cover conditional presence.
Changing the hidden payload of an absent count preserves equality.
Making that same change when present loses the proof. A missing
payload term is accepted only for an explicitly absent value.

The [one-file test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/terminal-amount-review.test.mjs) subtracts one
from positive counts on both paths. The two displays still agree.
A separate check compares the count with the original submission.
Move the subtraction to lookup only and equality stays proved for
the stage and accession, while the count remains open. These comparisons
cover options containing a scalar, including a refined count. A nested
option or a record inside an option needs a further check.

## How do we test the display proof?

Run `node 04-bench/automatic/receipt-study/display-audit.mjs` from the
repository root after building. The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/display-audit.mjs) checks
four public fields, comparing the compiled client with the solver.
No input comes from the solver. There are 24 programs initialized from
a machine parameter and 24 with a separate starting snapshot. Each
gets 16 examples, once directly and once after timeout.

At `6ba0685c` the audit classified 18 displays as equal, six as
different and 24 as open. Across 1,536 SQLite histories, 2,350 solver
answers were rechecked. The audit checked 1,632 proved directions
against the observed values. These were 816 symmetric pairs. We
exercise one-way implications separately. No observed pair contradicted
a conclusion. A missed proof included regrouping a concatenation.

The [text comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/text-equations.mjs)
now keeps the order of the pieces and can ignore grouping and empty
literals. A second run proved equality for 22 of 48 programs. Six
always differed and 20 remained open. It repeated 2,350 solver
answers and checked 1,640 directions. All four gains came from
regrouping or dropping an empty literal. Swapping the words still
has both agreeing and disagreeing examples.

[Lean](../TextAssembly.lean) checks the underlying equalities for
arbitrary lists of code units. The [regression](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/text.test.mjs) removes
the regrouping equations and loses the proof. It also tests a common
prefix followed by two different suffixes. Removing the prefix lets us
prove the titles differ. An arbitrary split of the same title would
still be ambiguous. Expansion stops at 64 pieces per expression and
64 KiB of extra equations before copying the model.

[Three incorrect translations](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/view-witness.test.mjs) force the same
clock, forget a saved flag or transpose the pieces of a label. Each
produces a false equality and each conflicts with an actual display.
Reversing the words also produces a false implication. CI runs these
controls. The larger experiment runs separately. The proof and the
compiled client share a compiler, and the service is simulated.

## Which proof used this string?

The [certificate test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/view-certificates.test.mjs) gives a lock a staff
override and a fixed lane. Previously, compiling public expressions
separately could assign a different number to “staff”. All the strings
now belong to one decision plan. Display-only terms follow the
entire decision table. The test requires identical handlers and the
same term and string IDs throughout the original prefix. It replays `source-guards.smt2` and
`source-assignments.smt2` and checks that substituting either script
for the other invalidates the displayed claim. The view expression
still needs its own source comparison in `source-views.smt2`.

## Reproduce

Use Node 24, Rust, Z3 and [TLC](../../../scripts/README.md#tools). Run these commands from the repository root.

```sh
npm ci
npm run build:compiler
node --test --test-concurrency=1 04-bench/automatic/receipt-study/{propose,asymmetry,implication,three-flags,release-flags,views,review-views,view-certificates,view-witness,text,optional}.test.mjs
```

See the [protocol and frozen predictions](PROTOCOL.md). These are bounded experiments with simulated services. No result certifies a provider or establishes business intent.
