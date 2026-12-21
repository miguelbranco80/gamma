# Can Gamma compute inside a single decision?

The compiler, runtime and verifier are frozen at `df0615f7`. [Twelve ordinary Gamma functions](pure.gamma) implement integer square root, lower bound, insertion sort and inventory with a variable number of holds. All four execute without events. A [machine](wrapper.gamma) also calls the root function in its initial decision. Only book operations model inventory, with the most recent hold released or shipped first. This isolates conservation from the harder question of who owns a hold.

A [subsequent review](review.md) composes the search with a changing collection and checks whether the proposed stock and payment rules distinguish different implementations. [Which answers could change?](strength.md) measures what those rules leave open. [Paired histories](strength.md#can-we-fix-stock-without-specifying-every-answer) check that changing a reply can leave all later inventory fixed on the same requests. [The same TLA+ model, opposite answer](review.md#identical-model-opposite-answer) tests a change in an imported validator. [Repeat these controls](reproduce.md) separately from the original trial.

## Run the experiment

Use Node 24, npm, Rust and Z3. Run `npm ci` once at the checkout root if the workspace dependencies are missing. From the root run

```sh
npm run build:compiler
node 04-bench/exp17-computation/run.mjs --cost
```

The [driver](run.mjs) creates a fresh folder under `gamma-reports/trial17`. Omit `--cost` for quick regression tests. Here are the local results on Node 24.22.1.

| Program | Independent check | Trials |
| --- | --- | ---: |
| Integer square root | Exact BigInt inequalities including square boundaries and the largest safe integer | 4,236 |
| Lower bound | First position at least the key, or length. Linear scan of every sorted input of length 0–6 on four values, five keys | 1,050 |
| Insertion sort | Exact sequence against a numeric host sort, all inputs of lengths 0–6 on four values including duplicates | 5,461 |
| Inventory | Check held sequence, fulfilled and remaining counts after every prefix of five choices through depth five from six starting quantities | 23,430 transitions |

The [six edits](cases.mjs) also passed compilation. Running them reproduced a wrong perfect square, a position after equal keys, a missing duplicate, a lost refund, a recursive call with no progress and overflow in an algebraically redundant intermediate. The last one matters when using provers with mathematical integers.

## Where it costs

The tested `List<Nat>` round trip works. The parser rejected indexing with brackets and the tested `while` expression. We used a recursive tagged list. Binary search halves an interval but walks from the front for each probe. Even with ideal validation that loses the speed of random access.

There is a second cost. Generated helpers call [value validation](../../runtime/src/protocol.ts) which snapshots the argument before inspecting it. For a key above every element, the optional run timed ordinary calls. A separate run counted chain cells submitted to the original `structuredClone` by wrapping it temporarily.

| Elements | Cells copied for size alone | Cells copied for lower bound including size | Uninstrumented lower bound |
| ---: | ---: | ---: | ---: |
| 64 | 2,080 | 14,421 | 13 ms |
| 128 | 8,256 | 64,533 | 60 ms |
| 256 | 32,896 | 287,829 | 260 ms |
| 512 | 131,328 | 1,275,477 | 1,194 ms |
| 1,024 | — | — | 5,201 ms |
| 2,048 | — | — | Stack exhausted |

These are single observations with a host-dependent failure point. Computing the length alone snapshots each suffix, giving n(n+1)/2 nonempty cells. A getter on the original input would have missed subsequent copies. The direct library call and the internal recursive call both pay for protection from changing host values.

The native Lean export refused the six public computations with E0810. The machine returned 9 for 81 in SQLite, while `verify --core --require calculations` left its arithmetic open. These are results for this fragment and this compiler revision.

## What the proof covers

Put Dafny 4.11.0 on PATH (tested with its bundled Z3 4.12.1). After the build above, run from the root

```sh
node 04-bench/exp17-computation/prove.mjs
```

The [driver](prove.mjs) runs Gamma's public checker on each source. A [small projector](project.rs) reuses the Rust parser to render the twelve function bodies, records and tagged values in Dafny. The [mathematics](contracts.dfy.in) comes from a person. It includes preconditions, postconditions, what gets smaller, views of a chain as a sequence or a sum, and two lemmas. A caller can use a function's contract without unfolding its body. The first transparent version also timed out in the caller of an intentionally broken square-root helper. Keeping bodies opaque to callers made that failure local.

| Computation | Claim under the stated preconditions | What decreases |
| --- | --- | --- |
| Square root | For every Gamma natural n, r² ≤ n < (r+1)². The implementation uses division to avoid squaring large values. | Width of an interval bracketing the answer |
| Lower bound | On ordered input of representable length, all earlier values are smaller than the key and all remaining values are at least the key | Interval width, chain suffix for indexing and counting |
| Insertion sort | Output ordered with exactly the same multiplicities on any finite chain | Remaining chain for sort and insert |
| Inventory | Starting total within range. Each operation preserves free + held + shipped and changes the specified fields. Undoing a successful reservation restores the exact book. | Remaining chain for the mathematical sum |

The [separate Dafny control](loop.dfy) uses the very same partition predicate as the recursive search. A client proves that sorting satisfies the input conditions and both searches agree, including at duplicate keys. That loop is handwritten in Dafny. Gamma still has no corresponding loop in this trial.

Locally Dafny reported **27 verified, zero errors** for the original and its clients. These are verification tasks, including well-formedness checks. Audit reported zero findings. The driver also checks the particular failed condition in each changed program and rejects timeouts.

| Edit | Which obligation failed |
| --- | --- |
| Strict comparison in square root | Preserve the square bracket on the recursive call |
| Move past equal keys | Preserve the left partition |
| Collapse equal values | Preserve multiplicities |
| Drop a refund | Conserve units |
| Recur on the same interval | Strictly decrease the interval |
| Add one then subtract one before a debit | Stay in range at the addition |
| Advance the loop to mid instead of mid + 1 | Strictly decrease the loop interval |

Two intentionally weakened specifications are tested in isolation on the corresponding faulty bodies. Keeping order and bidirectional membership while dropping both multiplicity clauses **verified the duplicate loss**. Removing the intermediate range requirement **verified the overflowing debit**. Each gave 23 verified and a clean audit. Both omit the separate clients, just as the corresponding failing mutations do. Audit cannot judge whether a claim expresses the intended behavior.

## What remains trusted

This is a bench translation for these files, outside the compiler. It models nonnegative division by a positive divisor, bounds the result of each addition and subtraction to the signed safe range, and bounds natural arguments and results to 0 through 2⁵³−1. Compare [runtime arithmetic](../../runtime/src/arithmetic.ts). The proof assumes finite mathematical values, ideal stack space and the correspondence of two different translations. It says nothing about elapsed time, SQLite or external events. The independent executable tests above still matter.

A typed book can have the maximum free count and one held unit. The normal Gamma entry point accepts its shape and release raises an arithmetic error. The proof excludes this book. Gamma neither enforces the handwritten preconditions at public entry nor restricts helper access here. The inventory result covers anonymous holds in a stack. It does not establish ownership, or conservation across two independently committing stores.

## Back to the two desks

Does the same idea work on the [earlier warehouse](../exp16-transfer/stock/app.gamma)? The command above also runs the [original cases](../exp16-transfer/stock/cases.mjs), including their independent SQLite observer, without editing the program or the old study. The claims here were written **after** seeing the earlier errors. This measures expressibility and fault attribution. It provides no blind estimate of detection rates.

The [single-state projection](step.rs) generates the initial record and one pure step from the parsed handlers, with the same expression translator and [numeric limits](numbers.dfy) as the functions. It includes the input refinements. The step precondition bounds the [total defined by the author](stock.dfy). The [shared proof](step.dfy.in) uses the initial guarantee and checks that condition after each event. It then applies the step to any finite sequence of typed inputs. There is no bound on the number of events.

```text
available + fulfilled + held(first) + held(second) = initial
```

Only a ticket whose status is Held contributes units. The quantity on a refusal can exceed the entire stock. The [three extra conditions](tickets.dfy) say that a newer eligible request gets its ticket, a newer request too large for a free desk leaves a refusal ticket, and a cancellation for another order leaves the selected ticket intact.

| Source change | Conservation and range | With ticket conditions | Independent SQLite observation |
| --- | --- | --- | --- |
| Original and two equivalent rewrites | Proved | Proved | All passed |
| Refund the first desk's quantity | Both can fail | Same failures | 5 available instead of 8 |
| Replace the running fulfilled total | Conservation fails | Same failure | 4 fulfilled instead of 10 |
| Refuse an exact fit | Proved | Acceptance fails | Short instead of Held |
| Forget a refusal | Proved | Ticket missing | Empty instead of the refused order |
| Accept an old cancellation | Proved | Wrong ticket changed | Cancelled instead of Unknown |
| Additional edit changing only the busy answer | Proved | Proved | Short instead of Busy |

Each of the nine versions ran eight scenarios, reopening SQLite between steps. The original had 13 verified tasks for quantity and 19 with ticket checks. Every passing model had zero audit findings. Failing rows required specific diagnostics and independent executable mismatches. The driver also requires both a range and a conservation diagnostic for the incorrect refund.

The first handwritten quantity proof used 35 lines including the induction over history. After extraction the owner supplies five lines. The ticket file adds 24. Count the cost of those claims separately from the one-off translation code. The projection covers this one-state shape and its pure updates. It omits the public view, persistence, dispatch, host callbacks and concurrency. A proof about the ticket ignores an incorrect answer even when the answer is present in the translated record. The last row demonstrates that distinction.

## Can the author skip the induction?

In the bench, yes for a specific family of claims. Select conservation on a machine with one natural initial quantity, one data-carrying state and pure handlers. Supply a mathematical function named `total` over that state. The translator emits the initial guarantee and the step precondition. It fills in the state type and event cases of the same induction template for each machine. The generated proof still needs to succeed. The driver stores the full Dafny input next to each log.

The [hourglass](hourglass.gamma) has different fields and events. Its entire [quantity definition](sand.dfy) is one line. Ten tasks verified and the audit was clean. Dropping all the grains at initialization fails the initial guarantee. Losing grains during a transfer fails the preservation step. Reversing the flip condition keeps the total, so that proof succeeds. The separately written execution trace expects the upper and lower quantities to swap from (6, 4) to (4, 6). The changed implementation stays at (6, 4).

During development the empty initializer produced a timeout when the initial guarantee lived in a separate lemma. Moving the same equality onto the generated constructor gave a specific failed postcondition. This also changes the warehouse task counts from 14 and 20 to 13 and 19. The driver rejects timeouts. Neither a smaller task count nor a completed audit tells us whether an author chose a useful claim.

This is a deliberately small experiment. The single-state projector assumes the naming and binding conventions of the fixtures. It neither translates arbitrary Gamma nor infers what is conserved. See the [decision brief](../../03-designs/computation.md) for the design implications.
