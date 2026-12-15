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
  --policy 04-bench/exp2-payout/payout.policy --out "$out/owner"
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
counts, including the values missing from the reachable graph. The decoder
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
