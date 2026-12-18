# Leave room for the order

18 December 2026

We froze [nine cold store programs](../04-bench/automatic/cold-store/README.md) and a private scoring key separately. The [shuttle checker](../04-bench/automatic/shuttle/README.md) was already pushed at `1e5d41fe` before I read either. A second reviewer then ran the new check and its previous baseline against the same programs.

The grower can revise an order while the depot checks space. Picking the smaller quantity sounds simple. Split that decision over two sites, discard a revision, remember only increases or take one crate off on a tie. How much of the answer can the checker now recover?

The [scoring test](../04-bench/automatic/cold-store/key/README.md#results-at-1e5d41fe) has 27 owner questions. The new rules and earlier space bounds account for 15 of the 17 true conditions. Four programs lack a direct equation. The stored examples expose seven of ten violations. There were 405 recipient histories, with 25 policy failures in each group of 81.

All five new short examples were about a growing order that still fits. In a follow-up the reviewer changed the ordering of the quantities. Four schedules then exposed all ten violations. A few deliberately different relationships are worth trying before adding more syntax. Everything after this point on these nine programs is development against a known test.
