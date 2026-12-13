# 2026-12-13 — Which part deserves a rebuild?

The choice between statecharts and direct flow no longer seems like the decisive one. We could keep the same statechart syntax and change the checker substantially. We could also build an elegant functional frontend and still lose an in-flight obligation in an upgrade.

The [comparison](../03-designs/protocol-core-decision.md) recommends exploring a small indexed protocol underneath the existing handlers. The case for changing the core is strongest when relating an earlier fact to a later decision, particularly when two values were obtained independently. The case for general dependent programming is strongest when the relation itself becomes a reusable program or proof. Payout has a convincing example of the first. It is a weak test of the second.

I would keep the option of a radical rebuild open. Imagine a release that ships its own representation, decision function and proof of compatibility with the old public contract. An agent can replace the representation wholesale. A reviewer can ask whether the contract, assumptions and trusted boundaries really stayed fixed. That is interesting enough to sketch before committing to another year of compiler work.

The deciding evidence should include readers spotting a deliberately weakened assumption in a passing proof. Verification time and code size alone tell us little about the cost of understanding what survived.
