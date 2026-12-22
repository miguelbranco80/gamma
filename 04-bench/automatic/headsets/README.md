# How many headsets are left?

> To reproduce the commands including `reply-balances.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/headsets/README.md) at `374f09b4`. The rebuild retired those review scripts.

A desk opens with ten. Someone asks for six but the locker hands out
two. The next customer returns two, of which the locker takes one.
The desk should have nine now. Subtracting the request leaves five.
Adding the whole offer instead leaves ten.

[The program](desk.gamma) takes reservations, accepts partial loans and
returns, and defers closing until the reply. There is no owner rule or
second release. From the repository root after the regular setup
(Node 24, Rust, Java, TLC and Z3), run

```sh
npm ci
npm run build:compiler
d=$(mktemp -d)
cp 04-bench/automatic/headsets/desk.gamma "$d/desk.gamma"
compiler/bin/gamma review "$d/desk.gamma" --brief --out "$d/review"
z3 "$d/review/current/reply-balances.smt2"
node --test 04-bench/automatic/reply-balances.test.mjs 04-bench/automatic/reply-balance-review.test.mjs
```

The [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-balances.mjs) finds the
opening balance minus all dispensed amounts plus all received counts.
Only replies that commit the indicated transition back to `Ready`
count. Pending loans split the balance across `free + reserved`.
Pending returns keep it in `before`. Refusal preserves it. `Closed`
retains it. Observation ends at `Audit`.

Z3 should answer `sat sat sat unsat`. The first three answers admit an
abstract start and a positive amount on each change. They do not prove
a route reachable. The last excludes any violation of the balance,
its ceiling or the supporting inequalities on the checked decisions.
In particular, the proof has to establish `before + offered ≤ stock`
on every entry to the return wait. The search allows 128 candidate ways of representing a balance, 4,096 combinations of candidates and routes and up to 96 extra inequalities. A missing proof leaves the calculation open.

In ordinary review, a [second calculation](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-balance-audit.mjs)
counts debits and credits with integers on the generated execution
prefixes, including deferred inputs. `--brief` names the changes if
each was seen and they return to a common state. The full review
explains the other states and where observation stops. A failed
refinement takes priority.

[The edits](cases.mjs) test what the arithmetic actually means.
Charging a reservation or crediting an offer can still preserve the
ceiling. Dropping a field while waiting is safe for this calculation
when every entry proves zero. Even one branch entering with one
headset left defeats that argument. Physical stock, the accuracy of a
reply and which calculation the desk wants require separate evidence.

## Checking the real stores

```sh
node --test 04-bench/automatic/reply-balance-review.test.mjs \
  04-bench/automatic/headsets/ledger.test.mjs
```

The [review test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-balance-review.test.mjs) changes the debit,
credit, sign and two waiting amounts. Generated executions contradict
all five claims and reproduce the disagreements. The
[separate ledger](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/headsets/ledger.test.mjs) uses its own inputs, reads the
generated public view after reopening SQLite, and inspects settled
commands and final envelopes directly. It collects histories before
reading the inferred law.

These are controlled store inputs. They include injected timeout and loss events. The ten programs each run eleven schedules. In 110 stores and 505
reopens, four programs had proved equations. All 93 observed waits and
78 counted replies in those four agreed with the corresponding
equations. Two of the four use different amounts from what the desk
expects. Six other programs left the equation open.

In `lost`, lending three instead of four makes the desk show seven
instead of six. Now return one in each run. Both reach the same
`Returning` state without a number, queue the same deposit, and receive
`{count: 1, available: 8}`. Both finish with eight. Adding one to the
last displayed amount called for eight and seven respectively.

A separate edit admits returns up to the room left under 32. Starting
with ten and returning one now leaves eleven. The equation still
holds. The proof of a ceiling at ten disappears. Another edit that
simply admits up to the opening stock can reach 33 from 32. Ordinary
review catches the failing `Units` check.

Two final adapter controls separate program accounting from physical
delivery. A locker issuing two and reporting six leaves four on the
screen and eight on the shelf. A return of one reported as three
leaves seven on the screen and five on the shelf. Both satisfy the
proved equations. The devices are simulated and the reopens are clean.

## What can a restarted desk know?

Run `node --test 04-bench/automatic/headsets/handoff.test.mjs`. The
[test](handoff.test.mjs) starts six [workers](handoff.mjs) in separate
processes. Each customer requests six and then closes the account.
The simulated locker has its own SQLite database. Compare each result
with the locker storing ten and with the locker handing out two.

| Observation at the desk | After reopening | Independent locker count |
| --- | --- | --- |
| Process exits while the call is outstanding | `Audit` | 10 or 8 |
| Adapter returns `TimedOut` at the deadline | `Audit` | 10 or 8 |
| Adapter says it handed out two | `Closed(8)` | 10 or 8 |

For each row, every logical row in all seven desk tables matches across
the two trials, both before and after reopening. In the exit pair the
write is still dispatched, the six reserved and the close deferred.
The new owner recovers one abandoned write and issues no new command.
The third pair includes an inaccurate adapter claim.

No calculation on these desk rows alone can always tell which locker
count is correct. Here an independent read of the locker distinguishes
them. The simulated action has finished by then. This does not cover
a command that may still arrive later.

## When can the desk no longer recover the previous number?

```sh
d=$(mktemp -d)
node --input-type=module -e '
  import {variants} from "./04-bench/automatic/headsets/cases.mjs"
  process.stdout.write(variants.lost)
' > "$d/desk.gamma"
compiler/bin/gamma review "$d/desk.gamma" --brief --out "$d/review"
node --test 04-bench/automatic/balance-contrast.test.mjs
```

[The search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/balance-contrast.mjs) starts
from one file and generates two fresh runs. Both open with two, request
two, then return one. Change only the first reply from one dispensed
to two. The screen now says one in the first run and zero in the
second. In `lost`, the seven checked SQLite tables match as soon as the
desk queues the deposit. Their contents alone cannot distinguish those
previous counts. In `stale` the rows still differ at that point. The
same deposit reply then leaves identical rows and views.

See `evidence.balanceContrast`. Each side has committed inputs, both
handoffs, the stored requests, views and three images. The tables in
each image are the envelopes, outbox, timers, deferred inbox, consumed
events, machine owners and runtime requirements. An external record
may still distinguish the earlier values. The report checks the
stored state, the pending second call, both settled calls and each
reply’s attempt against the recorded histories. The tests drop the
same table on both sides and recalculate the checksum. The comparison
then disappears.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/balance-contrast.test.mjs) find this pattern on four
of ten versions. A calibrated meter that deliberately replaces each
reading has the same pattern. Changing the second request or hiding
the earlier number defeats the example. A miss leaves the question
open. The search tries at most twelve paths of two request cycles with
small positive natural inputs, one worker and simulated time zero.

## Can either change be nonzero?

Suppose the desk only reserves one and accepts a count strictly below
that reservation. Then the only accepted debit is zero. The same
change can be made for a return. The signed balance equation holds,
but it no longer demonstrates that stock can go up or down.

[The regression](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-balances.test.mjs) runs both directions
with every reply count from 0 through 32. The two zero replies keep
the balance unchanged. The others stop at Audit. A candidate for a
nonzero debit or credit must now respect the [state facts](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-balances.mjs)
already proved by induction. The universal checks of the arithmetic
keep the original, wider domain. A satisfying assignment in this
projection still cannot establish real-world reachability.

Run `node --test 04-bench/automatic/reply-balances.test.mjs`. The test
also refreshes the JSON checksum after changing a field, a sign or a
source answer. The original archived solver script must no longer
support that report. Rerun review to regenerate older archives. A
digest detects a mismatch between files, with no protection against
someone replacing the entire archive.

## Which changes did the generated runs exercise?

Run `node --test 04-bench/automatic/reply-balance-review.test.mjs`.
In the [execution audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-balance-audit.mjs),
`updates` counts matching transitions, `positive` counts positive
amounts per transition and `both` counts prefixes with a positive
increase and decrease in the same history. Two independent runs do
not establish the last condition.

For the short review, every named change needs a positive observation.
A displayed calculation requires one shared history. The full report
can give a proved equation and explain which changes received only
zeros or no examples. A control permits zero and 19 while the generated
samples miss 19. Dispatching that case explicitly in SQLite takes the
balance from 24 to 5 and back to 24.
