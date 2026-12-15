# Can the same worker drive four generated models?

I ran a shared [TLA+ worker](Managed.tla.in) with four unmodified application models. Each application retained its generated transitions. I replaced the application's scheduling assumptions with a worker that can claim work, wait, wake up, crash and resume. The experiment lives here. Ordinary `gamma verify` still checks the original abstraction.

## Reproduce

Run at the repo root with Rust, npm, Node 24.3+ in the 24 series and Java 21. Use the [pinned TLC jar](../../../../scripts/README.md#tools) or point `TLC_JAR` at a local copy and skip the download.

```sh
npm run build:compiler
npm run tools:tlc
node 04-bench/exp7-pi/driver/model/check.mjs
node 04-bench/exp7-pi/driver/model/tiny.mjs
```

Give `check.mjs` an unused directory as its sole argument to keep the generated models, configurations, logs, DOT graphs and `results.json`. Without an argument it works in temporary storage. The separate [two-state probe](Tiny.tla) compares versions of TLC.

The repository's [CI checks](../../../../scripts/README.md#read-a-result) run `check.mjs` and `prove.mjs`, audit the graphs and proofs and retain the results under `worker/` and `wake/`.

## What was checked

[The builder](build.mjs) runs `gamma tla` and `gamma build` on the same source. It reads timer names, handlers and possible replies from the binding and extracts literal read and write modes from the emitted protocol layout. It checks those names against the exported event relation. The worker extends the generated module and uses `Init`, `StepForEvent`, `TypeOK` and the named claims. Its configuration selects `ManagedSpec`. The application's `Spec` and `Fairness` are never conjoined with it.

The application outbox names the requests that still matter. Of these, `live` are executing locally and `lost` need recovery when eligible. The rest can be claimed. A reboot forgets live execution and immediately permits recovery under a fresh boot. Recovering a read requeues it. Recovering a write delivers the application's uncertainty event. One alarm tracks whether the driver is watching deadlines. A separate retry can rescue an unobserved rejection of the last local call.

| Application | Distinct states | Additional progress check starts in |
|---|---:|---|
| [Deadline](../deadline.gamma) | 92 | Waiting |
| [Pi parent](../../proposal.gamma) | 232 | Delaying, Recording or Looking |
| [Payout](../../../exp2-payout/intro/payout.gamma) | 126 | Paying or Checking |
| [Parallel](../parallel.gamma) | 556 | Waiting |

All four finite searches passed. `Settles` means eventual arrival in any terminal state from the listed states. `Clears` checks that each outstanding operation name eventually disappears and an armed application timer eventually goes away. No approval is assumed. The Pi parent may wait for a human forever. The run also checks both original `Live_settles` claims and Proposal's `Inv_has_receipt`.

`NoEarlyRecovery` forbids recovering an active call. `Covered` says that when the online driver has no scan pending it cannot leave a pending command and must be watching any timer or lost call. The consistency check includes the application's types, the separation of live and lost calls and the absence of local activity while offline.

## Whose cooperation is needed?

The [fairness experiment](fairness.mjs) holds `Start`, `Run`, the application and the claim `Settles` fixed. It removes groups of weak fairness promises. A continuously enabled action with such a promise must eventually run. Without it, the action remains available but the worker can wait forever. This asks which promises are sufficient *within each model*. It gives no time bound.

All four need the driver to run (`Drive`), notifications to arrive (`Notify`), an offline worker to restart (`Restart`) and crashes and adapter rejections eventually to stop (`Stabilize`). The other three groups cover the application timer becoming due (`TimerDue`), claim leases expiring (`LeaseDue`) and a live call eventually returning or timing out locally (`Reply`). The last two each group all operations.

| Program | Additional promises needed to settle | Sufficient combinations out of 128 |
|---|---|---:|
| Deadline | Timer alone, **or** lease expiry together with a reply or timeout | 5 |
| Proposal | Timer, lease expiry and a reply or timeout | 1 |
| Payout | Lease expiry and a reply or timeout | 2 |
| Parallel | Lease expiry and a reply or timeout | 2 |

For Deadline every single omission of the three additional groups passes. Removing timer progress **together with** reply progress leaves a live request that can wait forever. Removing timer progress and lease progress leaves a lost request whose lease never expires. For Proposal the claim starts only in `Delaying`, `Recording` or `Looking`. No promise makes a human approve.

TLC ran 12 additional searches for Deadline and eight each for the other programs. The remaining answers follow from inclusion. Adding fairness can only remove behaviors. Every superset of a passing set passes, and a counterexample remains possible under every subset of its assumptions. Each minimal passing set and each maximal failing set has a direct run. Both TLC versions produced identical classifications. For the earlier control experiments below, we instead changed the worker steps.

The `cooperation/` directory under each application contains `report.json`, the individual specifications, configurations and logs. For example, `Deadline/cooperation/Fair55.log` shows the waiting live request and `Fair87.log` the lost one. The [CI audit](../../../../scripts/worker-evidence.mjs) checks the expected minimal sets and requires a supporting verdict for all 512 combinations across the four programs.

## Try to break it

[The harness](check.mjs) checks failed property names or temporal verdicts and the final counterexample states. All nine additional runs gave their expected results.

| Edit | Result |
|---|---|
| Omit the scan after claiming the Deadline call | `Live_settles` still passes. A response or timeout can end the job. `Covered` fails immediately. |
| Wait for all Parallel replies before rescanning | `Covered` fails with the next command queued and the slow request still live. |
| Reclaim an expired live Payout attempt | `NoEarlyRecovery` fails. |
| Leave only the delayed error retry for Payout | `Settles` still passes. This says nothing about how long it takes. |
| Drop both rejection signals for Payout | The worker can sleep forever over an expired claim. |
| Disable restart or allow faults forever, in separate Payout runs | One run stays offline. The other can keep cycling. Both violate `Settles`. |
| Stop alarm delivery for Proposal | The generated `Live_settles` fails. |

The [managed Payout experiment](../README.md#what-if-both-notifications-disappear) links the same generated application to three runtime variants and records when the worker actually notices a rejection.

## Does SQLite agree?

[The graph reader](graph.mjs) groups TLC states by the fields visible to one sweep. It keeps the state tag, outstanding operation names, live calls, lost claims, expired leases and whether the application timer is due. For every online group it follows the worker edges from scan-ready states. It checks that those representatives agree, even when two lost reads can be requeued in either order.

[The executable comparison](conform.mjs) finds one history per tag and outstanding set by walking the compiled program. It creates real calls with held transports and stages synthetic claim and lease combinations in SQLite. It checks wake kind, first phase, the events and sends of a forced sweep, and the resulting projection. Each possible handled input, live reply and transport rejection also runs in its own fresh fixture. The possible deliveries from the fixture and the model must match in both directions.

| Program | Online projections checked | Separate deliveries checked |
|---|---:|---:|
| Deadline | 12 | 12 |
| Proposal | 25 | 27 |
| Payout | 12 | 14 |
| Parallel | 62 | 132 |
| Total | 111 | 185 |

All matched. The graph, predictions, observed results and [four controls](controls.mjs) are available in `graph.dot` and `comparison.json` per program when you keep the output directory.

- Reading the clock one millisecond early started a request when the model fired an alarm.
- Recovering an active write started a lookup when the model parked.
- Routing a found receipt to review produced a different state.
- Replacing `Bank.pay(id, cents, ...)` with `Bank.pay("other", cents, ...)` **passed all 12 Payout projections and 14 deliveries**. Only the independent check of the actual request caught the changed ID.

[The subsequent experiment](../../../exp8-outcomes/README.md) catches the ID change with an existing request predicate and checks actual commits independently.

This is exhaustive for the enumerated projection of the four graphs. The replay fixes one payload sample, uses operation names in place of attempt identities and sets up representative database rows. It omits numeric wake times, the actual JavaScript event loop, in-memory alarm registration and process failure. See the independent [live-client and restart tests](../README.md#current-results). Agreement on these rows cannot prove that every execution of the implementation is admitted by the model.

## Which deadline should the worker report?

The [Lean rule](Schedule.lean.in) asks about one existing, nonterminal instance with a fixed set of database rows and local execution tokens. For **every finite list of such rows and every integer clock value**, [`schedule_sound`](Sound.lean.in) proves that the translated choice has the following meaning.

- If any work is ready, choose the first available phase in the order recovery, alarms, sends. A live call in this boot stays protected even after its lease expires.
- Otherwise, a reported time is strictly in the future. At that time work is ready and at every earlier time none is.
- If the answer is `Blocked`, changing the clock alone cannot make work ready. A call ending, a restart or an external event can change the rows or tokens.

Run this separately from the root with Node 24 and Lean 4.22.0. Skip the install step if `LEAN` points to that executable.

```sh
npm run tools:lean
node 04-bench/exp7-pi/driver/model/prove.mjs
```

Pass an unused directory to keep `Schedule.lean`, `lean.log`, the five controls and `report.json`. [The translator](prove.mjs) reads the pending status, lease and timer predicates, live-call guard and ready-phase priority from [the store](../../../../runtime/src/sqlite-store.ts). It checks selected call sites and rejects an edit that passes a clock one millisecond early. Lean checked the proof with `propext`, `Classical.choice` and `Quot.sound` in the axiom report.

I changed each of five rules independently. Lean proved a concrete violation in each changed definition. A copy of the actual SQLite store with the same edit returned each wrong answer at 30 ms.

| Edit | Correct | Observed |
|---|---|---|
| Strict timer comparison | Fire | Wait until 30 |
| Strict lease comparison | Recover | Wait until 30 |
| Invert the boot comparison on a live call | Blocked | Recover |
| Test for dispatched instead of pending | Send | Blocked |
| Put timers first with an abandoned call also ready | Recover | Fire |

The translator is trusted. It represents ordered SQL scans by a minimum, assumes valid integer fields, correct parameter binding, an accurate live-token set and one owner. It omits timer names, claim identity, JavaScript arithmetic, the transaction that follows the choice and the mechanism that wakes the worker. A proof of the first eligible time says nothing about whether a callback runs then.

## Can the query give Lean the wrong rows?

Yes. Limiting the dispatched query to its first row preserved **every translated predicate**. The extractor produced identical Lean code for both stores. A live call at the front can now hide an expired claim, or a later lease can hide an earlier one.

[The capture harness](observations.mjs) runs a second, different check. It stages two calls independently in eight conditions each. They can be closed, pending, from another boot, overdue, due now, due in 3 ms, due in 80 ms or still executing. Seven timer arrangements include ties, reversed insertion order and an inactive timer. The 448 fixtures rotate through three clock values, including one near JavaScript's largest safe integer. Live calls use held transports. Other rows include synthetic combinations.

A separate unfiltered query reads the complete fixture. The test records local calls at adapter entry, captures both versions of `wake()` and verifies that their inputs agree. [Lean](Observations.lean.in) proves that there is at most one sound action for each such input, ignoring names and retaining the numeric wake instant. Its kernel checks the following claim about the recorded data.

- All 448 original answers are sound.
- For the modified store an answer is sound exactly when it matches the original. **68 changed answers were wrong.** In three cases the worker reported `Blocked` when recovery was due. In three others it picked a later deadline.

I substituted `Blocked` for one original recovery answer. Lean rejected the certificate. The CI archive includes the sample table and proof under `wake/observed/`. [The audit](../../../../scripts/worker-evidence.mjs) checks the input hash and regenerates the Lean declarations from the archived observations.

This gives finite evidence about query results that the general theorem cannot supply. It depends on the fixture, measurements and encoding of each answer and row. The proof covers the recorded data. SQLite itself runs outside Lean.

## What we still assume

Weak fairness applies to the drive loop, alarm delivery, restart, passage of modeled time and a response or local timeout for each continuously live call. A separate fair action eventually disables crashes and adapter rejections. Any finite number may occur before then. Fairness makes no promise of a particular successful response. The approach follows the distinction between environmental assumptions and progress in [our Anvil review](../../../../02-studies/protocols-recovery-and-progress.md#tla-and-anvil--why-does-anything-happen-next).

One instance runs under one recovery owner. An unrelated scan can interrupt a parked driver over an expired live call. The model tracks order, omitting numeric time, event-loop latency and real SQL errors. It treats a provider result and its reply commit together. It ignores externally visible effects of locally cancelled requests. [Process kills with an independent ledger](../README.md#restart-matrix) address a different question.

These four programs have no deferred replay, local calls, numeric guards controlling scheduling, simultaneous attempts of the same operation or timer resets on same-state reentry. The model assumes those restrictions. The builder is tied to these examples and the generated formats. Conformance outside the tested projection remains open.

## A toolchain control

TLC 2.19 (TLA+ tools v1.7.4) reported a temporal violation for `FALSE ~> TRUE` in [Tiny](Tiny.tla). It passed the equivalent expression using an impossible predicate over a variable. The local build `2026.12.06.053005` passed both. Both rejected `TRUE ~> FALSE`. The [probe](tiny.mjs) prints the observed result for the constant case. For worker models we wrote the timer condition as membership of the state in the set of timed states, including when that set is empty. The same property then ran across all four programs. Both tools agreed on the original 13 searches and the 36 fairness searches.

The expanded probe checks 13 answers. The old release also reported violations for `FALSE ~> FALSE`, `FALSE ~> bit` and `bit ~> TRUE`. Both the local build and [TLA+ tools v1.8.0](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0) agree with all 13 predictions. Without fairness the bit can stay false forever, or rise once and stay true. With weak fairness of `Flip` it must keep changing. This turns the two progress failures into successes while `bit ~> FALSE` still fails.

Run `node 04-bench/exp7-pi/driver/model/tiny.mjs` to check the selected jar. CI saves each expected answer, observation and tool version in `temporal-controls.json`. A negative case requires a temporal violation after exploring the two states. An interrupted search or a parse error fails the probe.
