# Can Gamma compute inside a single decision?

The compiler, runtime and verifier are frozen at `df0615f7`. [Twelve ordinary Gamma functions](pure.gamma) implement integer square root, lower bound, insertion sort and inventory with a variable number of holds. All four execute without events. A [machine](wrapper.gamma) also calls the root function in its initial decision. Only book operations model inventory, with the most recent hold released or shipped first. This isolates conservation from the harder question of who owns a hold.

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
