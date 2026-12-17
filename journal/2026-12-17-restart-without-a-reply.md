# What if the worker dies before sending?

17 December 2026

Readers of the race asked a precise question. Will an unsent score reach the board on restart? I compared [three abrupt exits](../04-bench/automatic/handoff/README.md#did-the-score-leave-the-worker) using the two ways of posting a score and a separate gallery service.

With the request still pending, the next healthy pump made a call. More than ten seconds had passed. The five-second reply timeout only started at dispatch. Adding a separate dispatch cutoff made the gallery command expire. These results assume the request stays current as the pump reaches it.

Two other exits left identical rows in every worker table, before and after recovery. In one the worker had claimed the score and never called the adapter. In the other the board had already saved it. Recovery handled uncertainty without retrying the attempt. A source edit that retries produced one or two saves with the same Posted screen.

Run `node 04-bench/automatic/handoff/restart.mjs` and `node --test 04-bench/automatic/handoff/restart.test.mjs`. [Lean](../04-bench/automatic/handoff/Restart.lean) checked five declarations with no axioms. Five edits failed. The impossibility argument assumes a recipient that appends on every send and can return identical replies. The worker tests use real SQLite and a simulated board. Gamma now reads each checked write route’s dispatch policy from the executable protocol. The model remains an explicit assumption about the worker.
