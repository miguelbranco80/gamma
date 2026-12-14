# What a wake proof covers

The worker graph deliberately forgets milliseconds. A strict comparison can be wrong for just one instant. The graph cannot tell us whether we will schedule that same instant repeatedly.

I asked a smaller question in [Lean](../04-bench/exp7-pi/driver/model/README.md#which-deadline-should-the-worker-report). Freeze one nonterminal instance's rows and local tokens. At any integer time, is the selected phase the first eligible phase? If the worker would wait, is the deadline the earliest possible time, or will the clock alone never help?

The proof goes through for arbitrary finite lists. I then changed each of five rules. Lean proved five concrete counterexamples. SQLite returned the predicted wrong answer in all five, including waiting until 30 at time 30. Shifting the clock argument while leaving the SQL intact exposed a different risk. I added a check that rejects that edit at translation time.

The trusted part is substantial. We interpret SQL predicates over typed rows, abstract the sorted scan by its minimum and depend on an accurate record of active calls. We also freeze exactly what a running system can change. A reply can release a token between the decision to block and the next callback.

I'd keep this proof alongside the process tests. It gives a precise answer about time and ordering, while the tests can expose a worker that computes the right answer and never acts on it.
