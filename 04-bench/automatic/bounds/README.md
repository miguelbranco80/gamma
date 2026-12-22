# How often can this program queue the same operation?

> To reproduce the commands including `check.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/README.md) at `374f09b4`. The rebuild retired those review scripts.

[check.mjs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/check.mjs) independently checks every request count in one `gamma verify --automatic` archive. The program supplies the operations. The checker takes no expected limit, policy or example trace.

For instance, the [small payout](../../exp2-payout/intro/payout.gamma) queues at most one payment. A path reaching its lookup queues one lookup too. If a timeout handler instead queues a new payment and returns to the same snapshot, no finite number bounds all possible payment requests. The outbox can still contain just one entry at a time.

## Run

From the repository root use Node 24, Rust, a JDK and Lean 4.22.0. The corpus and source induction tests also require Z3. The [tool instructions](../../../scripts/README.md#tools) cover offline installation. A local installation can also supply absolute `TLC_JAR` and `LEAN` paths. The tests accept an absolute `GAMMA` path for a separately built compiler.

```sh
npm ci
npm run build:compiler
npm run tools:tlc
npm run tools:lean

out=$(mktemp -d)
compiler/bin/gamma verify 04-bench/exp2-payout/intro/payout.gamma --automatic --out "$out/model"
node 04-bench/automatic/bounds/check.mjs "$out/model" "$out/proof"
node --test 04-bench/automatic/bounds/bounds.test.mjs 04-bench/automatic/crosscheck.test.mjs
node --test 04-bench/automatic/induction.test.mjs
node 04-bench/automatic/bounds/corpus.mjs "$out/corpus"
```

Use fresh output directories. The checker reads an existing archive without invoking Gamma or rerunning TLC. It writes the translated `graph.json`, generated `Bounds.lean`, Lean's `lean.log` and finally `report.json` with operation names, theorem names and SHA-256 hashes. A model with no request sites gets `no-requests`, a graph and a report only. A failed check exits nonzero without publishing a success report.

When a timer can be deferred the archive must include the corresponding [timer capacity check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/deferred-review.test.mjs). The reader checks both parts of that shared queue.

The [corpus driver](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/corpus.mjs) uses [the stripped programs](../bare.mjs). A local run on 22 machines covered 429 snapshots and 1,450 labelled edges, including alternatives needed to distinguish public answers. Four machines had no request sites. Of 51 program and operation pairs, 25 had finite maxima and 26 allowed arbitrarily large finite counts. Lean checked 76 theorems without axioms.

The corpus driver compares each finite answer against [an independent induction over source decisions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-stays-true-across-any-number-of-steps). See `model-*/induction.json` and replay `z3 model-1/induction.smt2` from the resulting corpus directory. The original payout is number 1. Expect `sat` and `unsat`. That proof infers an upper bound. The separate Lean job checks tightness on the graph.

The independent [source repetition check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-handler-keep-running) also records a status and the assumptions used, including any delivery premise. Its solver certificates use the induction facts above. It is separate from the Lean request bounds.

The driver also checks [sample executions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-model-follow-the-real-program) before running Lean. See `model-*/executions.json`. The separate `check.mjs` command still needs only the archive. Reading a certificate by itself does not run the source.

## What if the deadline is the only limit?

[elapsed.mjs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/elapsed.mjs) takes a [review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-deadline-limit-retries-if-the-counter-breaks) and the **program itself**. It needs Z3 and Lean in addition to the built compiler. No application theorem is required.

```sh
out=$(mktemp -d)
app=04-bench/exp2-payout/payout.gamma
compiler/bin/gamma review "$app" --out "$out/review"
node 04-bench/automatic/bounds/elapsed.mjs "$app" "$out/review/report.json" "$out/proof"
node --test 04-bench/automatic/bounds/elapsed.test.mjs
```

The ordinary payout has a tighter counter limit of five. The independent clock argument still permits **103,680** queued payments. The [broken counter experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-six-day-bound-actually-be-reached) reaches that many. In both builds, the first issue opens six days, every later issue must precede expiry and every path back to the issue site costs at least five seconds.

The report suggests the numbers, saved date fields and time already spent at each state entry. The reader recompiles, checks every proposed timer against the entry instructions and excludes caller or deferred firings. It constructs a **new** Z3 query for each method in `dates-0.smt2` and so on. Every possible first issue must set the original cutoff. Every subsequent route must preserve the proposed saved copies. For a `queued` theorem every later issue must satisfy the claimed strict or inclusive comparison with that original date, even after a change of lane. A `handoffs` theorem rechecks that later issues retain the date and permits late queues. This check can decline a claim. It never loads saved solver commands or answers.

Read `graph-0.json` alongside [the theorem](Elapsed.lean.in). Its paths start at any first issue, include all entry alternatives and allow any additional delay. A stay without an issue leaves the entry clock alone. After `n` retries, the elapsed time covers `n` minimum intervals plus the time already earned toward the next retry. Lean checks the proposed credits at every edge and the resulting limit for paths of any finite length. Each generated `queued` theorem counts the first issue too. Check `Elapsed.lean`, `lean.log` and `report.json` for the statements, axiom audits and input hashes.

The result relies on the compiler's route and scalar projection, the reader, Z3, nondecreasing integer millisecond clocks across restarts and faithful durable timers. It applies to a fresh instance in one build. Queue bounds include cancelled and expired writes. A maximum the business wants, delivery and recipient effects require separate evidence.

### Can a later queue still be dispatched?

Try the [ticket desk](../handoff/README.md#how-many-attempts-can-leave-the-worker). From the repository root run

```sh
out=$(mktemp -d)
app=04-bench/automatic/handoff/ticket.gamma
compiler/bin/gamma review "$app" --brief --out "$out/review"
node 04-bench/automatic/bounds/elapsed.mjs "$app" "$out/review/report.json" "$out/proof"
```

Expect `handoffs0 · BoxOffice.hold at most 3 handoffs`. No theorem caps all queued writes here. The worker expires late commands but the application tries again after expiry.

The `Handoffs` relation marks a committed attempt once if it reaches the adapter. The dispatch clock must be at least its queue time and strictly below the shared deadline. A first attempt counts at most once, even if the worker never claims it. Additional entries can take any amount of time above their minimum delay. They include late, cancelled and unclaimed sends. This lets Lean count distinct attempts even if the worker dispatches them out of order.

Check the `measure` in the proof report. A program with both properties gets two statements and two date checks. The [negative controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/elapsed.test.mjs) try an impossible tighter number, reuse the handoff ceiling for all queues, and renew a deadline while keeping the old claim. No conclusion extends to calls made inside an adapter.

## What gets checked

1. [The importer](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/control-archive.mjs) checks a successful TLC run with at least one initial state, an empty final queue and matching state and edge totals. It reads raw labelled edges so parallel actions survive. It orders snapshots by signed 64-bit fingerprint, checks reachability and follows each action's TLA+ state and outbox updates. It counts every occurrence in the list of fresh additions at initialization, assignment and set union. The kernel also checks this multiplicity, so duplicating a request in an action while keeping its old bound fails. A reply can remove an operation and immediately add it back.
2. [The certificate reader](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/certificates.mjs) compares the derived issue sites with the report. Each startup alternative must fit the bound when its initial requests and remaining budget are added. Two alternatives can have the same snapshot. A finite count has a remaining budget at every snapshot. Each edge must leave enough budget to pay for its issues and the destination's budget. Every snapshot must have a path spending its full budget. An unbounded witness must close a loop at the same fingerprint and queue more work on the loop. The reader also checks the separate write-after-loss examples against reachability after a timeout or uncertain crash.
3. [The generator](render.mjs) instantiates [the pinned Lean template](Bounds.lean.in) using numeric IDs. Lean proves the upper bound by induction over paths of arbitrary finite length and checks a path attaining it. For an unbounded count, Lean checks a path to the loop and proves that repeating it can exceed any natural number. Every public theorem must pass `#print axioms` with an empty dependency list. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/bounds.test.mjs) change program decisions, corrupt archives, and bypass the reader to give Lean a false rank and nonexistent witness edges.

The [branching read test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/bounds.test.mjs) can queue one or three requests to `Catalog.exists` at creation. On the first success it cancels any remaining attempts and queues two fresh ones. The proof gives a maximum of five. The graph shows up to three pending at a time. A timeout leaves any siblings in place. Replacing the count in Lean with a membership test, losing one call in the initial state or retiring the wrong token must all fail.

## Scope

These statements concern requests queued in **one exported control graph**. A finite prefix can end anywhere. Progress and fairness are separate questions. A path through an open data guard can be impossible for real payloads. Issuing a request does not establish delivery, distinct business intent or a recipient commit.

The proof trusts the source projection, TLC graph and fingerprints, and the translation of the archive into Lean. The reader checks the files for consistency. It cannot authenticate the archive and does not evaluate every TLA+ guard. Source lines and operation modes originate in the compiler. The reader cross-checks local metadata and rejects a remote read whose reply name `UncertainCrash` makes the mode ambiguous. The Lean count itself depends only on which operations each edge adds. The suffix tightness and write-after-loss checks run in JavaScript.

The checker rejects unknown update forms and inputs beyond its [size limits](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bounds/archive.mjs). Each file is limited to 8 MiB. A graph may have 512 vertices, 2,048 edges, 32 operations and at most 8,192 edge and operation pairs. Maximum witnesses may total 2,048 snapshots. Lean has a 60-second timeout per archive. Larger cases require a separate review of resource costs.
