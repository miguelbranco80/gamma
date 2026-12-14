# Who wakes the worker?

The [Pi restart experiment](../README.md#pi-scheduler-on-cold-open) required a second program to decide when to resume work. Does every Gamma author have to write one too?

**The runtime now schedules recovery.** Gamma code decides what to do when the outcome of a write is unknown. No handler can help if the host never calls it. In three original tests the store identified runnable work while the managed client was idle or awaiting unrelated I/O.

| Question | What we can check |
|---|---|
| Can it run while another call is unresolved? | [Controlled schedules](#current-results) and [three clients on a real clock](#one-store-with-a-wall-clock) |
| Does it recover after a process dies? | [49 histories with a separate recipient ledger](#restart-matrix) |
| Which environmental promises does progress require? | [Four generated models, seven groups of assumptions](model/README.md#whose-cooperation-is-needed) |
| Does SQLite agree with the model? | [Projected decisions agree even when the payment ID is wrong](model/README.md#does-sqlite-agree) |
| What did Lean prove? | [When work becomes eligible](model/README.md#which-deadline-should-the-worker-report) and [which recorded answers meet the rule](model/README.md#can-the-query-give-lean-the-wrong-rows) |

## Run locally

From the repo root with Node 24.3+ in the 24 series, npm, Rust and Cargo, run the first three commands. The restart test uses SIGKILL on its own child processes on macOS or Linux. For the model checks add Java 21 and [TLC](../../../scripts/README.md#tools). Skip the download if `TLC_JAR` points to a local jar. No Pi checkout or model provider is required.

```sh
npm run build:compiler
node 04-bench/exp7-pi/driver/probe.mjs
node 04-bench/exp7-pi/driver/restart.mjs
npm run tools:tlc
node 04-bench/exp7-pi/driver/verify.mjs
```

The historical results below are from `acd8443`. The model checks include two expected TLC counterexamples. The [probe](probe.mjs) compiles real programs, runs their TypeScript clients with in-memory SQLite, controls time and holds replies open. It edits disposable copies for the experimental variants. One worker, one instance per test. The [parent experiment](../README.md) covers process death.

## Current results

The [managed client](../../../runtime/src/client.ts) observes commits, claims and the release of each local reservation. The [live-call tests](../../../runtime/tests/live.test.ts) add a second job at lease expiry. The [scheduler tests](../../../runtime/tests/driver.test.ts) also force a failed scan and a rolled-back claim.

| Host | Alarm before response | First call threw | Final write saved then threw | Fast reply queued work | Live write |
|---|---|---|---|---|---|
| Managed | Expired | NeedsReview | Done | Done | Done |
| Transitions only | Waiting | Starting | Recording | Done | Done |
| Claims only | Expired | Starting | Recording | Waiting | Done |
| Both | Expired | Starting | Recording | Done | Done |
| Managed without release notification | Expired | Starting | Recording | Done | Done |

A live call no longer advertises a lease alarm. Its end can make a future lease relevant even if no reply was committed. The [mutation](prototype.mjs) removes that notification. The table samples errors at lease expiry (200 ms). Without the release notification, the two failed calls were still waiting at 999 ms. A separate error retry recovered both at 1000 ms. The three small test hosts required a manual sweep.

The probe also adds a 30 ms alarm to [Parallel](parallel.gamma) and runs every order of the three reply releases and the alarm. All 24 start with both reads alive past a 10 ms lease. If the next reply was released before its call started, it resolves immediately upon dispatch. Each prefix checks the state and actual calls. A completion requires both the fast and the next answers before the alarm.

## What if both notifications disappear?

[The same probe](probe.mjs) runs the [introductory Payout](../../exp2-payout/intro/payout.gamma) against three copies of the managed runtime. The bank records one payment and throws before returning the answer. The lookup reports a receipt. I sampled at 199, 200, 999, 1000 and 5000 ms with a controlled clock.

| Signals after the exception | At 200 ms | At 1000 ms | At 5000 ms |
|---|---|---|---|
| Both | Paid | Paid | Paid |
| Only the delayed retry | Paying | Paid | Paid |
| Neither | Paying | Paying | Paying |

Whenever Payout stayed in `Paying` after expiry, `wake()` already said `RunnableNow`. One manual sweep at 5000 ms recovered the last variant. All three paths made exactly one payment call and one lookup. [The shared TLA+ worker](model/README.md#try-to-break-it) predicts eventual recovery in the first two cases and permits the third to stutter forever. The live test measures a finite wait. It cannot establish an infinite execution.

## One store with a wall clock

From the repo root after `npm run build:compiler`, run `node 04-bench/exp7-pi/driver/wall-clock.mjs`. This [opt-in trial](wall-clock.mjs) needs no Pi checkout. Each round uses a fresh SQLite file shared by three generated clients. A separate read-only connection records the actual lease expiry. It needs a responsive event loop and a stable clock. The 2.5 second sampling limit leaves room before the application's five-second timeout.

I ran ten rounds each on Node 24.3.0 and 24.22.1. Every round started 48 payments. Half lost a reply, half remained open past a 25 ms lease. While those calls were still open, the 24 failed requests completed by lookup, a 30 ms alarm expired and a Parallel job finished with its slow reply withheld. Releasing the remaining calls left all 48 payments marked paid. There were 960 payment calls across both versions, 480 lookups and no duplicate calls.

The shortest interval between entry to `pay` and entry to `lookup` was **24 ms**. The earliest lookup relative to the persisted lease expiry was **0 ms**. The claim precedes the adapter call. Measuring the lease from adapter entry can make a valid lookup look early. These are observations at adapter entry. They give no upper bound on latency and say nothing about remote bank behavior.

## Restart matrix

[The restart test](restart.mjs) kills the managed client at a committed transition or inside an adapter. Each fresh process opens the same database and calls `start()`. There is no manual pump. An independent SQLite file records calls, effects and receipt queries without deduplication. In addition to the final tag, the test checks the entire operation sequence, text, elapsed time since approval and absence of outstanding timers or commands.

| Cuts per history | Histories | Worker kills |
|---|---:|---:|
| None | 1 | 0 |
| One at each normal cut | 10 | 10 |
| Two at every reachable pair of listed cuts | 36 | 72 |
| Three including two interruptions during receipt lookup | 2 | 6 |

Of these 49 histories, 32 reached `Done` with one final record and 17 reached `NeedsReview` with none. The 88 kills are counts of processes, not distinct protocols. A separate edit sends the final command again after a lost reply. It reaches `Done` and writes twice. CI keeps the histories in `managed-restarts.json`. To generate a local copy, pass an unused output filename to `restart.mjs`.

The clock advances 31 ms per restart. The tester delivers approval on reaching the wait. These results cover the listed cut points and a single owner. Power loss, concurrent owners and an independent remote service that outlives the caller require other tests.

## Can application code fix a missed alarm?

[Deadline](deadline.gamma) asks for a response and starts a 30 ms timer. If the response arrives at 29 ms it wins. At 30 and 31 ms, the original managed client still reported `Waiting` with `wake()` returning `RunnableNow`. Releasing the response then produced `Received`. A timer becoming eligible does not give it priority.

For a strict cutoff, the probe also compiled this version with `Waiting(Instant)`. The author saves the deadline on entry.

```gamma
enter Waiting(now + 30ms)
```

```gamma
state Waiting(limit) after 30ms => Alarm {
  on Alarm => { enter Expired }
  on Api.fetch::Ready => {
    if now >= limit { enter Expired } else { enter Received }
  }
  on Api.fetch::TimedOut => { enter Expired }
}
```

That guard rejected the response at 30 ms. Changing `>=` to `>` accepted it again. **In both runs the machine was still waiting before I released the response.** The guard determines which replies count. The host determines whether the machine can expire in their absence. Keep the guard if the cutoff matters even when another event arrives before the host runs.

## Change only the host

The original managed client scanned for work, then launched a [pump](../../../runtime/src/runner.ts) if work was ready. A pump can claim several requests and wait for all their adapters. The next scan normally followed a successful round. A rejected round could report an error without scheduling another scan.

I added two opportunities to ask `wake()` again. One follows a claim, when the runner has reserved work until a lease expires. The other follows a committed transition, when a single reply may have queued more work. The [test host](host.mjs) uses existing APIs and knows no application states. It relies on claims happening before the first await. The original runtime prototype signalled the managed client directly at both points.

| When to rescan | [Alarm](deadline.gamma) before response | [First call](../proposal.gamma) threw | [Final call](../proposal.gamma) saved then threw | [Fast reply](parallel.gamma) queued another request |
|---|---|---|---|---|
| Original managed client | Waiting | Starting | Recording | Waiting |
| Add transitions only | Waiting | Starting | Done | Done |
| Add claims only | Expired | NeedsReview | Done | Waiting |
| Add both | Expired | NeedsReview | Done | Done |
| Runtime prototype | Expired | NeedsReview | Done | Done |

The table samples the unguarded timer at 30 ms, errors at the 200 ms lease boundary and parallel work while the slow reply is withheld. For both errors, the original client reported the exception and then had runnable abandoned work at expiry. One manual `pump()` reached `NeedsReview` for the first call and `Done` for the final call. The latter found the receipt with exactly one final record. The transitions-only host also got this case right because the timer transition just before the final call happened to schedule a scan. The first call has no such transition after startup.

## Why the prototype stays here

Hold the final write open instead of throwing. With a 200 ms lease and a five-second request timeout, every extra-scan variant queried the receipt at 200 ms, got `Missing` and entered `NeedsReview`. I then let the write succeed. One record existed, yet the machine stayed in review. The original client happened to wait and reached `Done`. With a six-second lease all five reached `Done`.

An expired lease says the worker's reservation ran out. The external operation may still finish. The [driver](../../../runtime/README.md#when-is-a-claim-recoverable) now distinguishes a live local call under a single owner. A longer lease alone gives no guarantee about a remote commit. The application still chooses how to handle uncertainty based on the recipient's guarantees.

## Can the next action be derived once?

The [SQLite store](../../../runtime/src/sqlite-store.ts) now shares the timer selector, lease test and pending condition between advice and execution. The [comparison](eligibility.mjs) asks two independent questions at the exact deadline. Does `wake()` advertise work? Does a forced `pump()` fire the timer?

| Timer comparison at 30 ms | Advertised | Fired |
|---|---|---|
| Both use `<=` | Yes | Yes |
| Advice samples a millisecond early | No | Yes |
| Execution samples a millisecond early | Yes | No |
| Shared `<` | No | No |

All four gave two noes at 29 ms and two yeses at 31 ms. Sharing the query removes one way to disagree. A separately written expectation at 30 ms still matters.

The [combination tests](../../../runtime/tests/eligibility.test.ts) force a sweep even if advice says to wait. They check both paths against the initial conditions. A host must still deliver alarms and rescan on restart. These tests assume a single recovery owner.

## What does TLC see?

The [combined experiment](model/README.md) now drives four generated programs with the same worker model. The smaller check below isolates one lease.

[The check](verify.mjs) verified `Live_settles` within the generated bounds for Deadline (6 distinct states) and Proposal (26). Proposal's claim starts at `Delaying`. It cannot say anything about a stuck `Starting`. Neither generated check runs the managed client or measures a 30 ms response time.

[Host.tla](Host.tla) is a separate handwritten model of one claim whose adapter throws. The clock advances and enabled driver steps, rejection and enabled alarm delivery are weakly fair. The property asks whether every lost call eventually reaches recovery.

| Watch claim | Deliver armed alarm | TLC result |
|---|---|---|
| No | Yes | Stutters forever with an expired lease and no alarm |
| Yes | Yes | Progress holds in this finite model |
| Yes | No | Stutters forever with an expired lease and an armed alarm |

The model omits the slow live write and competing owners. It demonstrates which assumption changed the result. A useful CI extension would check the generated machine together with a driver model, name the required delivery assumptions and replay counterexamples against the real client. A host can fail to run even a perfectly derived action.
