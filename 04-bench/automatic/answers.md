# What happened in the seven programs?

> To reproduce the command for `original-review.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/answers.md) at `374f09b4`. The rebuild retired that script.

A timer that keeps moving, a rejected publication that looks successful and a bank that records a second debit require different evidence. We went back to the [seven examples from 15 December](../verification-results.md#what-changed-automatically) and ran the code with the owner rules removed. These are local tests of Gamma's generated programs.

## What can I learn from one file?

**All twelve programs were analyzed. None of the seven edits was rejected from bare source alone.** Each edited program contains a coherent choice. The [short report](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/original-review.mjs) must describe its consequences. Compare with a second version and all seven changes are visible. To require one answer in CI the owner must choose which behavior is acceptable.

| Question | Evidence from the implementation alone | With the original requirement |
| --- | --- | --- |
| Does `Reset` keep the deadline? | `stay` preserves it. With re-entry, one reset every 15 ms can keep postponing a 30 ms timer. | TLC shows a loop that violates eventual completion. |
| Which answer counts? | Each committed `Restart` replaces the live read. Three older replies arrived on time and had no effect. | TLC finds a loop despite replies being possible. |
| Can the program leave `Idle`? | Every committed `Begin` enters `Busy`. If `Elapsed` commits next it enters `Done`. | `always (in Idle)` fails on the first call. |
| What does refusal mean? | On the changed decision, `accepted=false` leads to `Published` and `true` to `Conflict`. | The publication policy fails. A rule requiring only eventual completion still passes its bounded check. |
| Is the retry counter effective? | SQLite saw 1 at five checks, then a sixth send. The [clock and timer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-deadline-limit-retries-if-the-counter-breaks) give a conditional ceiling of 103,680 queued payments. | TLC violates the five-request limit. A separate policy rejects losing track of an earlier debit. |
| What amount was checked? | Compliance checks 1 and the bank receives 100 in one run. [Every pair](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-the-two-services-see-the-same-amount) of these amounts in a fresh run differs exactly when `start.amount != 1`. | Requiring `Send_compliance_order` reports `E0825` at the call site. |
| Which deadline does Gamma give the adapter? | Every queued payout carries the same cutoff, eight days after the first queueing decision in the edit. | Requiring six days reports `E0822`. The bank's retention is a separate input. |

The first five owner checks returned counterexamples. The last two stopped with specific diagnostics. The general payout policy alone passed its bounded check on both of those versions. The reader still needs the intended compliance rule and the retention agreement. No theorem or hand-written TLA+ was needed to obtain the middle column.

The comparison for `Idle` is a constructed version that stays put. The other rows compare a small edit with a reference program. These are regression tests selected after inspecting the old reports. They cannot measure how often an unfamiliar program will yield a useful answer.

## Check the behavior first

The [independent script](original-controls.mjs) uses the ordinary compiler, generated TypeScript, SQLite, a simulated clock and separate adapters. It has no dependency on the review code. It asserts 25 results across the seven examples and their controls. The test restores the owner guard for two final launches.

A [second check](original-amounts.mjs) varies the launch amount, check order and approval timing across four payout versions. Of 144 launches, 48 stopped at cancellation. The others gave 288 payment commands, including retries. In the edited compliance case, 60 of 72 were for a different amount. The remaining twelve started at 1. All 216 comparisons in the other versions agreed.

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
cat "$work/seven/amounts.json"
```

The destination must be new. It contains the generated fixtures, SQLite files and observations. Only the two guarded launches restore user declarations. No live bank, remote repository or customer data is involved.

In the same shell, use [the review script](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/original-review.mjs) after installing TLC and Z3. Each command writes to a different new subdirectory.

```sh
npm run tools:tlc
node 04-bench/automatic/original-review.mjs single "$work/seven"
node 04-bench/automatic/original-review.mjs pair "$work/seven"
node 04-bench/automatic/original-review.mjs recover "$work/seven"
node 04-bench/automatic/original-review.mjs owner "$work/seven"
cat "$work/seven/single/reset/brief.txt"
```

`single` checks the visible short answers and the evidence behind them. `pair` checks that each comparison reports a change. `recover` adds restart samples and supplies the generated local worker for publication. `owner` checks the declared rules in a separate copy of each program. The last command intentionally requires counterexamples and diagnostics as well as bounded controls. CI runs the independent schedules and the twelve single-file checks.
