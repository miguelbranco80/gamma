# Would these three checks be worth asking for?

**Keep the ranking out of ordinary reviews.** The two new programs in the second round received one suggestion each. Both suggestions were wrong. The missing guard survived.

One coding agent wrote a pair of programs and kept the expected behavior private. A separate agent froze the ranking procedure before reading the programs. We repeated this with two new examples after revising the procedure. These are small, deliberately chosen tests. They give no estimate of human review time or a population error rate. The [ranker](propose.mjs) sees no policy, older release or adapter. It asks at most three questions per program, each about a single equality. We count exact missing requirements. Asking about a smaller piece of a record earns no extra credit.

| Round and program | Questions shown | Exact hits / missing | What happened |
| --- | ---: | ---: | --- |
| 1 · [Captions](captions.gamma) | 3 | 2 / 4 | Both whole feeds. A nested duplicate took a slot. Neither enabled bit surfaced. |
| 1 · [Exchange](exchange.gamma), either policy | 0 | 0 / 3 | No suggestion for the missing permit guard. Both stops have the same type. |
| 2 · [Cutting](cutting.gamma) | 1 | 0 / 1 | The receipt was already checked on direct success. The replay held both panes for review. It missed the unchecked scan. |
| 2 · [Dub](dub.gamma) | 1 | 0 / 0 | The source reference and newly produced clip are supposed to differ. |

After seeing round one, we collapsed nested questions and tried reusing a condition already needed by one path on another path to the same terminal. This raised the earlier results to 3/4 and 1/3. Those are retrospective. Cutting showed how easily a different condition can keep both sampled inputs on the wrong branch.

The [tests](propose.test.mjs) also run the 22 executables from the [stripped corpus](../bare.mjs). Round one produced six questions across three programs. Round two produced five across two. In both, four questions recovered known equalities in Publish and Archive. The suggested publication decision compared the receipt bit with a prior request bit. An independent SQLite adapter produced all eight truth combinations of that suggestion and the two original receipt conditions. The substitution fails even when the receipt identifies the right ticket.

## Reproduce

Use Node 24, Rust and Z3 on PATH. Run these commands from the repository root.

```sh
npm ci
npm run build:compiler
node --test --test-concurrency=1 04-bench/automatic/receipt-study/propose.test.mjs
```

See the [protocol and frozen predictions](PROTOCOL.md). These are bounded experiments with simulated services. No result certifies a provider or establishes business intent.
