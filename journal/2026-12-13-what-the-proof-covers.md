# 2026-12-13 — What would a human have to read?

We asked whether TLA+ can express an opaque capability or a dependent type. In an earlier disposable model, two users and three tokens (one unissued) were enough to exercise the grant relation. TLC caught the wrong amount, the wrong holder and use of an unissued token. Refusing all payments satisfied authorization. Adding eventual payment under a fair opportunity exposed that refusal. This records the discussion, with no preserved run artifact. Even “some payment happens” would let one customer's success mask another's starvation.

The [distributed systems reading](../02-studies/protocols-recovery-and-progress.md) moved the question. We can write the relation in several logics. Where does a person check that the program respects it? Disel's query hook connects a response to another protocol. Perennial shows why recovery needs its own argument. Grove separates information safe to retransmit from authority over a mutation. Anvil makes the assumptions needed for progress visible.

The striking detail in Grove was a 52-line top-level bank specification above thousands of lines of verification work. That is a reason to investigate proof reuse. It gives us no estimate of review time. A tiny theorem can hide a bad definition of “same request” or an assumption that every bank response arrives.

I would count changes to the definitions, the observer and the trusted adapters alongside edits to the theorem. Even if an agent writes the whole proof, somebody must recognize which execution the assumptions excluded.
