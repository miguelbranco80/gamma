# What happened in the seven programs?

A timer that keeps moving, a rejected publication that looks successful and a bank that records a second debit require different evidence. We went back to the [seven examples from 15 December](../verification-results.md#what-changed-automatically) and ran the code with the owner rules removed. These are local tests of Gamma's generated programs.

## Check the behavior first

The [independent script](original-controls.mjs) uses the ordinary compiler, generated TypeScript, SQLite, a simulated clock and separate adapters. It has no dependency on the review code. It asserts 25 results across the seven examples and their controls. The test restores the owner guard for two final launches.

| Edit | What happened in the independent run |
| --- | --- |
| Replace `stay` with `enter` on `Reset` | With one reset every 29 ms, 100 alarms were cancelled. The next alarm was due at 2,930 ms. Keeping the original alarm let the run finish. |
| Replace a live read on `Restart` | Each response took 9 ms. After 100 on-time responses, 100 attempts were cancelled and one request was pending. Once restarts stopped, the next answer finished the run. |
| Leave `Idle` | `Begin` entered `Busy`. At 999 ms the pump fired nothing. At 1,000 ms it reached `Done`. The invented comparison that stays in `Idle` had no alarm. |
| Reverse the publication decision | With a real local worker and a simulated repository, a refusal read back as `Published` after reopening. An acceptance read back as `Conflict`. |
| Save `attempts = 1` on retry | After seven sends the program was still willing to retry. The original stopped at five. With one recorded debit, a lost answer and a subsequent refusal, the edit reported `Rejected` and the original required reconciliation. |
| Ask compliance to check 1 | The budget check and bank received 100. Restoring the original compliance guard blocked creation and queued nothing. Launching for 1 still worked. |
| Change the cutoff from six to eight days | A retry queued on day five reached the adapter after reopening just past day seven. The simulated bank with seven days of memory recorded a second debit. The six-day version suppressed the handoff. |

### Where the recipient matters

The bank has its own SQLite file. Retention starts at the first recorded debit. The example bank forgets the key **at** the boundary. With 30 days of memory the eight-day version recorded one debit. We also handed the original six-day version's retry to the adapter one millisecond before expiry. A day in transit gave one debit. Adding one more millisecond gave two. The Gamma code, request key and answer shown by Gamma were unchanged.

In the retry count experiment each timeout consumed the declared time. A ten-second write, a five-second lookup and a five-second delay put successive sends twenty seconds apart. An immediate negative lookup instead of a timeout shortens that interval. These are distinct schedules.

## Reproduce

From the root with [the repository tools](../../scripts/README.md#tools), run

```sh
npm ci
npm run build:compiler
work=$(mktemp -d)
node 04-bench/automatic/original-controls.mjs "$work/seven"
cat "$work/seven/observed.json"
```

The destination must be new. It contains the generated fixtures, SQLite files and observations. Only the two guarded launches restore user declarations. No live bank, remote repository or customer data is involved.
