# Measure the alarm twice

16 December 2026

Testing the delayed handoff meant changing the verifier's simulated clock. That creates an obvious risk. If the clock advances at an impossible point, the example could be entirely of our own making.

The [independent test](../04-bench/auto-holdout/dispatch/clock-oracle.mjs) compiles normal clients from the frozen releases. Its clock consults the database for a durable claim. It has no access to a model, a solver proposal or the replay driver's hooks. We supply both orderings of pickup and expiry. The shop quotes the same print run and answers through the ordinary callback. We follow a booking all the way through its receipt.

Each of three programs ran 140 schedules. With the original, eight reached Reserved. The inclusive Hill edit doubled that count. The expiry-only edit reached fourteen. At a pickup of twelve seconds and expiry at fifteen we can see why. The worker delivered a booking to the simulated adapter at twelve in the edited version. The original skipped handoff entirely.

The counts are characteristics of [this finite grid](../04-bench/auto-holdout/dispatch/README.md#the-alarm-and-the-handoff). They do not estimate how often production workers pause, or what an actual shop does.
