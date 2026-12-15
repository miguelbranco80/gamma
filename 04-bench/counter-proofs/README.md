# How many payments can this graph request?

The [owner](../exp2-payout/payout.policy) asks for a fifth payment and rules
out six. CI checks the same question a second way on the ordinary Payout
graph. It has neither the owner policy nor its `sent` observer. The search
does not read `attempts`. A pending bank payment appearing in the outbox
counts once. The first request counts toward five.

Run from the repository root with Node 24, Rust, Java 21 and the
[CI tools](../../scripts/README.md#tools) for TLC and Lean 4.22.0.

```sh
npm ci
npm run build:compiler
npm run tools:tlc
npm run tools:lean
out=$(mktemp -d)
compiler/bin/gamma verify 04-bench/exp2-payout/payout.gamma --out "$out/PayoutFlow"
compiler/bin/gamma verify 04-bench/exp2-payout/payout.gamma \
  --policy 04-bench/exp2-payout/payout.policy --fixed-window Bank.bank_payout=6d --out "$out/owner"
node 04-bench/counter-proofs/verify.mjs "$out/PayoutFlow" "$out/owner" "$out/proof"
cat "$out/proof/report.json"
```

[The importer](graph.mjs) checks final TLC counts, a single initial state
without a payment, every labelled edge and its outbox assignment. It keeps
fingerprints as strings. A transition retaining a pending payment must
explicitly preserve the outbox. Replacing a payment while one is pending
would require a richer observation. An implicit stutter never adds a request.

[The certificate](Graph.lean.in) separates the graph from the proposed
numbers. Each edge must increase the number by at least its cost and stay
within five. Lean checks every edge, proves the bound for walks of arbitrary
finite length and checks the indices along one walk with cost five. The
[search](graph.mjs) can propose bad numbers. Its correctness is unnecessary
for these theorems. See the [argument](../../02-studies/verification-coverage.md#checking-a-result-without-repeating-the-search).

The first run had 82 states, 279 edges and a 15-step path to request five.
Both theorems reported no axioms. CI preserves `graph.json`, `Graph.lean` and
logs under `counter-proof/`. `Loop.lean` and `BrokenPath.lean` must fail at
the expected checks. Three further controls exercise the importer.

The graph, meaning of each payment edge, and translation into Lean remain
trusted. This check says nothing about elapsed time, the count of adapter
calls after restarts or how many payments the bank commits. See the
[SQLite comparisons](../counts.test.mjs) and the [recipient experiment](../exp8-outcomes/README.md).

## Can the generated counter handle a sixth request?

The owner model also has a saved attempt number and a separate send
counter. Both distinguish 0 through 5 exactly. Code 6 stands for every
larger value. Code 7 on the saved field means unknown. Both branches of a
comparison remain possible for that code.

[Counter.lean.in](Counter.lean.in) proves that saturating after each
nonnegative increment gives the same answer as saturating after the full
sequence. It proves preservation of the six comparisons below the cap and
checks the one-step send increment. [The decoder](counter.mjs) additionally
reads the actual Payout updates and numeric guards from the owner TLA+.
Lean checks those functions against independent expectations at all natural
counts, including the values missing from the reachable graph. A retry
refusal at attempt two must lead to review. Both guards at this decision
are checked, in addition to both guards at the five-attempt limit. The decoder
accepts only these forms and numbers of sites. Refactoring the example can
require updating it.

CI pins the proof templates and checks the output of `#print axioms`.
For the arithmetic lemmas the allowed standard dependencies are `propext`,
`Quot.sound` and, for the comparisons, `Classical.choice`. The graph proofs
still report none. The decoder, association of variables to source fields
and host numeric representation are outside the proof. Negative numbers,
arbitrary arithmetic and host overflow have no precision claim here.

## When one bit is enough

The [generation theorem](Generation.lean) applies to arbitrary infinite
sequences of eligible steps, deliveries and cancellations. One expression
checks weak fairness for each of two marks on a waiting slot. Another
requires a continuously eligible slot eventually to be served or have its
current item replaced. [The suffix argument](../../02-studies/verification-coverage.md#fairness-and-replacement)
explains why these agree under two conditions.

* An eligible item that stays eligible without service or cancellation keeps its mark.
* Replacing an eligible item without serving it flips the mark if the next item is eligible.

An actual delivery may also flip the mark. A proof of the equivalence and
two counterexamples to dropping the conditions use no axioms. The command
above also checks these proofs. CI stores `Generation.lean` and its log
with the other certificates.

The [Rust progress check](../../compiler/src/verify/coverage/progress.rs)
uses the actual handler and commit to identify delivery and replacement.
The [TLA+ generator](../../compiler/src/codegen_tla/attempts.rs) uses turns.
The [edge audit](../../compiler/src/verify/coverage/effects.rs) separately
checks the bit updates. The theorem is conditional and does not certify
the Rust implementation, eligibility calculation or environmental promise.

## How long can a copy be delayed?

The [retention theorem](Retention.lean.in) covers a single immutable key
and intent on one reliable millisecond clock. Time zero is the first
authorized issue. Every copy leaves at or after zero and strictly before
the fixed cutoff. Processing can take a different amount of time for
each copy. The recipient checks and records the key atomically with
each posting. It can forget the record exactly at expiry.

For a positive sending window, a maximum total delay and a retention
duration, Lean proves the following equivalence.

```text
Every legal list of copies results in at most one posting
    if and only if
sending window + maximum delay ≤ retention
```

The bound is sufficient for any finite list, including arbitrary
duplicates and reordered sends. If the inequality fails, two copies
suffice. Post one immediately and process a last-millisecond send after
the maximum delay. The counterexample is in time order. The statement
concerns a guarantee over all such histories. An individual run outside
the bound can still be fine.

[The importer](retention.mjs) takes the sending window from the verified
`Bank.bank_payout` entry in the owner report. CI requires the reviewed
text of `A4_bank_retention` and uses seven days as an external minimum.
`payment_budget` yields exactly one day for a six-day window. Increasing
the window by one millisecond or admitting sends at equality breaks the
proof under the same budget. `payment_cutoff` gives another solution
for arbitrarily long delays. Require the recipient to check the same
trusted cutoff atomically on every commit, including after pruning.
This can reject every copy.

Lean uses `propext` and `Quot.sound` here. CI checks the declared
dependencies of each theorem. The link to the compiler, faithful clocks,
delivery bounds, key identity and the actual recipient remain premises.
Include queueing, internal retries and any delay before the atomic check.
A ten-second client timeout supplies no such bound. See the
[SQLite history and two ledgers](../delivery-audit/README.md#one-history-two-ledgers).
