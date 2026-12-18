# How many headsets are left?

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

The [proof](../../../compiler/bin/model/reply-balances.mjs) finds the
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

In ordinary review, a [second calculation](../../../compiler/bin/model/reply-balance-audit.mjs)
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
