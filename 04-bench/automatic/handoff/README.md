# When can a reservation reach the adapter?

> To reproduce the commands including `write-starts.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/handoff/README.md) at `374f09b4`. The rebuild retired those review scripts.

## Can the worker see a rolled-back command?

The [seat browser](browse.gamma) can preview availability or reserve the seat. A preview consumes an attempt ID without reserving anything. A [generated client](commit.test.mjs) runs against two SQLite files. The provider records each hold before replying, so rolling back the worker cannot erase the observation.

Use Node 24, npm and Rust. From the root run

```sh
npm ci
npm run build:compiler
node --test 04-bench/automatic/handoff/commit.test.mjs runtime/tests/transaction.test.ts
```

Begin five reservations one at a time inside transactions. Try starting the worker in each callback and returning its promise. The store already rejects asynchronous callbacks. That check alone comes too late. JavaScript runs the start of the worker immediately, before the callback can return. The two [pump methods](../../../runtime/src/runner.ts) now refuse the call synchronously. Commit one final reservation and pump after commit.

| Intervening previews | Committed hold ID | Attempt IDs at the provider | With the pump check disabled |
| --- | --- | --- | --- |
| None | 1 | 1 | 1, 1, 1, 1, 1, 1 |
| One between tries | 6 | 6 | 1, 2, 3, 4, 5, 6 |

Each worker has one committed hold. A private copy with one disabled check reproduces the earlier behavior. Deduplicating by attempt ID would miss the second case. This experiment assumes a single local owner and the stock runner. A host using raw SQL or calling its own adapter in the callback can still cause outside effects.

The [store tests](../../../runtime/tests/transaction.test.ts) also cover synchronous notifications. A committed callback may fail after the data is durable. See [how transaction hooks run](../../../runtime/README.md#shared-stores-and-hooks).

## Can a restart send the same text twice?

The [cleanup organiser](../../litter/BRIEF.md) wants to avoid sending a second text when the first reply goes missing. The program queues at most one `Phone.text`. Across restarts of **one fresh SQLite history** the supplied worker starts the write adapter at most once. The phone service may still receive duplicates.

Use Node 24, Rust, Z3, TLC and Lean 4.22.0 as in the [tool guide](../../../scripts/README.md#tools). After the build above, run from the root

```sh
compiler/bin/gamma review 04-bench/litter/cleanup.gamma --brief
node 04-bench/automatic/handoff/claims.mjs
node --test 04-bench/automatic/handoff/write-starts.test.mjs
node 04-bench/automatic/handoff/write-limits.mjs $(git grep -lE '^(machine|task) ' -- '04-bench/*.gamma' 'compiler/starter/*.gamma')
```

The [last command](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/handoff/write-limits.mjs) audits one fresh instance per tracked example. In 46 programs the report found 40 program and write-method pairs. It bounded 27 by one call each and `Bank.bank_payout` by five. The other 12 have no total from this check. A method may have a tighter limit if it also has a deadline.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/handoff/write-starts.test.mjs) exit a child process without closing either database. Each run starts with the same nine people. The [adapter](cleanup-worker.mjs) records entry and message separately. These are totals after reopening.

| Exit just after | Adapter calls | Messages saved | Board |
|---|---:|---:|---|
| Queue | 1 | 1 | Text sent |
| Claim | 0 | 0 | Check phone |
| Adapter entry | 1 | 0 | Check phone |
| Message save | 1 | 1 | Check phone |

**Check phone** can mean either zero or one saved message. Changing the handler to retry after a lost reply queues another attempt and saves two messages. Declaring the operation `readonly` also allows two messages, this time for one attempt. The worker can retry an unanswered read. Restoring only the worker to an earlier snapshot duplicates even the original write's attempt and generation.

Across 51 programs the same audit now finds 44 method and program pairs in 37 programs. Thirty have a bound of one, one has a bound of five, and thirteen totals remain open. All 44 write routes have [dispatch rules](#did-the-score-leave-the-worker). Twelve require a cutoff and 32 can wait without one.

### Why does the bound transfer?

A [SQLite claim](../../../runtime/src/sqlite-store.ts) moves a row out of `Pending` in a transaction. Only a read can return. The [runner](../../../runtime/src/runner.ts) invokes each returned write at most once. A missing write reply leads to `UncertainCrash` on recovery. The program chooses whether to queue new work. Reply acceptance needs a matching retirement. Six claims of one read in the tests authorize only one follow-up write.

[Lean](../../../compiler/bin/core/Claims.lean) counts committed changes to one operation. Each successful claim creates one possible call. Dropping the call or starting it consumes that opportunity. A cancellation or reply can retire a row while a worker is still running. The proof even allows that worker to start late. It gives an upper bound without a clock or progress premise. The [audit](claims.mjs) checks six declarations for axioms and rejects four changes to the rules.

[Review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/worker-calls.mjs) combines these rules with source induction. Named lanes share an adapter, so their bounds add. An open lane leaves the total open. This relies on the generated program and supplied worker following the model. Lean checks the abstract rules in CI. SQLite tests exercise the implementation. Use one recovery owner and no migration, manual queue edits, store replacement or fork. Nothing here checks a provider's deduplication.

### What if four workers recover the same file?

[This optional experiment](owners.mjs) intentionally exceeds the single-owner deployment rule. Run `node 04-bench/automatic/handoff/owners.mjs` at the root after building. Each process has a separate SQLite connection. A second database records adapter entries, returns and committed replies by worker. Each run queues one text in each of 96 independent instances. Twelve are already claimed without a call when the workers start.

With one owner, 84 calls started and the organiser saw **Text sent** 84 times. In one run with four distinct boot IDs, 83 calls started. Ten organisers saw **Text sent**. For the other 73 calls an independent worker committed `UncertainCrash` before the first worker could commit `Accepted`. One further fresh claim never reached the adapter.

The counts vary by schedule. `late` counts calls whose committed reply came from another worker. `missing` counts additional instances without an adapter call beyond the twelve preclaimed. The two other trials share a boot ID, with a 90-second or one-millisecond lease. A shared ID cannot tell one process which calls are still active in another.

Run `node 04-bench/automatic/handoff/owners.mjs --retry` to try [h01](../../litter/edits.mjs), which issues a fresh text on `UncertainCrash`. The adapter saves a message in SQLite on every call before returning `Accepted`. In one run the single owner saved exactly 96 messages. Four owners with distinct boot IDs saved 152. The organiser saw **Text sent** for all 96 instances, including 43 with multiple messages and one or more with four. Every call still used a distinct attempt within its instance.

Repeating the four-owner experiment gave 224 saved messages. Of the 96 boards, 79 had more than one. The [repeatable test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/handoff/write-starts.test.mjs) holds the first answer until the second worker has pumped. With the same boot ID before expiry it leaves the call alone. Changing the boot ID or reaching the lease limit lets it retire the live command. A second message then arrives before the first answer can return. Only the controlled schedules run in CI.

### What does exclusive recovery prevent?

[Enable one owner](../../../runtime/README.md#choosing-one-recovery-owner) with `exclusiveRecovery: true`. After building, run `node --test runtime/tests/recovery-owner.test.ts 04-bench/automatic/handoff/recovery-owner.test.mjs`.

To race four workers, run `node 04-bench/automatic/handoff/owners.mjs --exclusive` and repeat with `--retry` as well. Only setup requests ownership. All contenders omit the option. One opens and three report busy. With 12 claims already recorded and no recipient saves yet, one worker saved 84 texts in the original program and 96 with the retry edit. Neither run saved a repeat.

The [first worker](recovery-owner.test.mjs) saves a text in the phone database and pauses before answering. A second process tries to open the same worker file with a different boot ID. It can only recover after the first process closes or exits.

| First worker | Program | Attempt IDs saved by the phone | Board |
|---|---|---|---|
| Answers and closes | Retry on uncertainty | 2 | Text sent |
| Exits without an answer | Original | 2 | Check phone |
| Exits without an answer | Retry on uncertainty | 2, 3 | Text sent |

Disable either the SQLite lock or the durable requirement in a private runtime copy and the rival can trigger attempt 3 while attempt 2 is still running. Skipping the final ownership check lets a connection opened before activation start an adapter after the requirement changed.

Even with the lock, an adapter that ignores shutdown can finish after `close()`. The last test holds attempt 2 before the phone saves it, then starts a new worker. With the retry edit the phone saves **3, then 2**. One active owner cannot tell a replacement whether an earlier request reached the recipient.

## Did the score leave the worker?

The [race](../../sprint/README.md) has five seconds to hear back from the board. A worker dies just as a score becomes ready. Another worker opens the same file ten seconds later. What happens depends on one durable distinction.

| Last durable step before exit | Records at the board | Next healthy pump after restart | Total records in this experiment |
| --- | ---: | --- | ---: |
| Queue the score | 0 | Claim the current request and call the adapter | 1 |
| Claim the score, before the call | 0 | Deliver `UncertainCrash` to the application | 0 |
| Board saves, before the reply commits | 1 | Deliver `UncertainCrash` to the application | 1 |

For the last two rows we compared every worker table, before and after reopening. Only the second database distinguishes them. Returning to Check desk can leave a score absent. Changing the program to queue another write on uncertainty leaves one or two saved scores and the same Posted screen. A second original route, the race alarm, and [gallery consent](../../gallery/README.md) exhibit the same ambiguity.

```sh
node --test 04-bench/automatic/handoff/restart.test.mjs
node 04-bench/automatic/handoff/restart.mjs
compiler/bin/gamma review 04-bench/sprint/packet/baseline.gamma
```

The [child process](restart-worker.mjs) exits without closing either store. The [tests](restart.test.mjs) reopen under another boot ID before the old lease ends. They advance a controlled clock through 4,999 and 5,000 milliseconds **after dispatch**. The reply timer in the managed client starts there. Independently, `safe_until` can prevent a pending call. Adding a cutoff to the gallery turns a late pending call into `Expired`.

The [Lean model](Restart.lean) uses signed times and considers one committed write that survives to selection. It characterizes when an uninterrupted pump starts a current pending write and what the recovery scan does with a claim left by another boot. A program can still cancel work, stop pumping or issue a new request. Use one recovery owner and one continuous store. A new boot must really mean the previous owner stopped. The proof is about the worker rules. The tests exercise their implementations.

The last two lemmas explain why a blind retry cannot guarantee both delivery and uniqueness here. Assume future sends add one record and may return the same replies under either prior count. Every finite local continuation from zero records has a corresponding continuation from one with one extra record. If one continuation delivers the missing score, its counterpart leaves a duplicate. Durable recipient deduplication or an authoritative observation can invalidate a premise. No progress or delivery assumption creates those features.

The [Lean runner](restart.mjs) checks five declarations without axioms and rejects five edits to the model. `review` uses the [generated protocol](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/write-dispatch.mjs) to distinguish dated and undated routes. It does not invoke Lean on each program.

## How many attempts can leave the worker?

The [ticket desk](ticket.gamma) deliberately retries even when the runner answers `Expired`. It sets one deadline 12 ms from the first queue. Every retry must cross a fresh four-millisecond timer.

| Decision at | 0 ms | 4 ms | 8 ms | 12 ms | 16 ms |
| --- | --- | --- | --- | --- | --- |
| Queued hold | 1 | 2 | 3 | 4 | 5 |
| Prompt worker, immediate negative answers | handed off | handed off | handed off | expired | expired |

The program can keep queueing. At most **three distinct attempts** can reach the standard adapter. For a positive offset `D` and guaranteed spacing `S`, retry number `k` cannot queue sooner than `k × S` after the first issue. To pass the gate, `k × S < D`. Counting from zero gives `1 + floor((D - 1) / S)` in integer milliseconds. A launch can issue fewer. No minimum network latency is credited.

[Review](../../../compiler/bin/model/elapsed-counts.mjs) checks the first cutoff, its preservation across all lanes and the minimum delay on every return path. Inspect `evidence.currentCutoffs.eligible`. The separate `elapsed` result counts all queues and needs a source guard against late ones. The assumptions cover one fresh instance in one build, a single SQLite recovery owner, committed commands, nondecreasing decision clocks across restarts, durable timers that never fire early, and a dispatch clock at least as late as that attempt's queue time. The runner uses that clock to expire ties before the adapter call. The proof concerns that check, with no guarantee about the instant a provider sees a message.

### Reproduce

In addition to the tools above, install Z3 and [TLC](../../../scripts/README.md#tools). Use a new output directory for each run.

```sh
app=04-bench/automatic/handoff
out=$(mktemp -d)
compiler/bin/gamma review "$app/ticket.gamma" --brief --out "$out/review"
node "$app/exercise.mjs" "$out/cases"
node "$app/sweep.mjs" "$out/grid"
```

[The 23 scenarios](exercise.mjs) use the ordinary generated client and a [separate provider](service.mjs). See `summary.json`, the per-build `analysis.json` files and the SQLite files in each case.

* An immediate negative reply permits handoffs at 0, 4 and 8 ms. Spending the full 3 ms on each timeout permits two in the tested schedule, at 0 and 7. A first pump at 12 ms permits none.
* The process can exit after claiming the first request or after recording its effect. Reopening at zero then gives two or three total handoffs respectively. The store recovers the missing answer in both runs.
* Eight queued requests led to three handoffs. Changing the provider yielded zero, one, three or six stored holds. A delayed provider can still record an earlier handoff after the deadline.
* Adding a strict source guard caps queues at three. Allowing equality caps them at four. Refreshing the cutoff or skipping the alarm removes the handoff proof.
* Rewinding **only** the dispatch clock let all eight attempts through in the deliberately skewed run. A one-line [runner mutation](commit.test.mjs) permitting equality gives four calls. Both controls violate an explicit premise.

[Have Lean check the limit](../bounds/README.md#can-a-later-queue-still-be-dispatched) using the program and the review report. The proof explicitly allows later queues and out-of-order handoffs. No owner-written theorem is needed.

The separate [sweep](sweep.mjs) compiles 96 deadline and timer combinations. Across 2,016 fresh SQLite schedules, each reached every integer from zero through the derived maximum. The test obtains the actual endpoints before asking the verifier for its answer.

### Can the worker enforce the clock assumption?

A ticket with a 12 ms deadline can queue at 0, 4, 8, 12 and later. If the clock always reads 11 at the final check, all eight test requests can leave the worker. Opt into [ordered decisions](../../../runtime/README.md#ordering-decisions-and-deadline-checks) at creation. The worker refuses the last five checks. A claim at 12 and a final reading of 11 also fail for earlier work, even if the decision that queued it happened at zero.

After building, run `node --test runtime/tests/clock-order.test.ts 04-bench/automatic/handoff/clock.test.mjs`. The [ticket tests](clock.test.mjs) use a separate provider and real worker exits. An exit between the first claim and handoff permits calls at 4 and 8. Exiting after the first save permits calls at 0, 4 and 8. Moving the cutoff forward on retry permits eight calls with ordered clocks. Removing the last check also lets all eight through with a stale reading.

The saved time concerns committed decisions for this instance. It cannot detect a clock that advances too slowly in real time. A refused final reading can leave a claim whose adapter never ran. Recovering a write can then report `UncertainCrash`. A clock that cannot catch up may stop progress.
