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
node 04-bench/counter-proofs/verify.mjs "$out/PayoutFlow" "$out/proof"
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
