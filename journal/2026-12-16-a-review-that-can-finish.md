# A review that can finish

16 December 2026

A [passing job](https://github.com/miguelbranco80/gamma/actions/runs/49897861759) finished in 34 minutes. A [later job](https://github.com/miguelbranco80/gamma/actions/runs/49902513082) reached delivery tests at the 45-minute cutoff. No verdict. Increasing one timer would leave every push waiting for unrelated work.

Using the first log, three contiguous groups of checks accounted for about 682, 626 and 676 seconds. The [workflow](../.github/workflows/verify.yml) can run them in parallel. Each gets a fresh compiler, the same pinned tools, its own time budget and an evidence archive. The grouped [driver](../scripts/verify.mjs) keeps dependent steps together. A partial summary names the missing groups. Local `npm run verify` runs all groups. The final hosted check requires every one to succeed.

An independent local run also found a [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/matching-examples.test.mjs) expecting a successful verdict for a service that always queues lane one while its guard requires lane two. Its original purpose was to ensure no example used a refused send. Keep that check. Also require a failed verdict, replay the solver file, confirm the refused launch, and require the neighboring correct send to pass.
