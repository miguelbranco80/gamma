# Maintainability Benchmark (`04-bench/`)

[Three independent builds](exp19-rebuild/independent/README.md) test the public documentation, new owner files and eight one-line faults on a ferry, a festival and a workshop.

[Rebuild results](exp19-rebuild/results.md) compare all ten goals with the evidence, including the checks we lost. [Run the examples](exp19-rebuild/README.md) with the same requirements inline and in an owner file.

[Prototype acceptance](exp18-prototype/README.md) checks the frozen criteria against executable Gamma programs. [The scored run](exp18-prototype/results.md) records the one failed job and missing human measurements. [Three independent applications](exp18-prototype/independent/README.md) record what agents built using the public guides.

[Gamma, Part 2 — Every unit accounted for. Wrong order cancelled.](gamma-part-2.md) is a draft account of the experiments and their limits.

[Can two correct implementations disagree?](exp17-computation/review.md) tests the proposed design with two successive searches, a shipment that puts goods back on the shelf and a lost early approval. [Measuring what the contract leaves open](exp17-computation/strength.md) uses 37 actual state changes and separate proofs for the whole answer and [the inventory over time](exp17-computation/strength.md#can-we-fix-stock-without-specifying-every-answer). [The Payout observer](exp17-computation/review.md#what-the-observer-can-see) compares submitted and handled approvals in TLC and SQLite.

[Ordinary computation](exp17-computation/README.md) tests recursion, variable-length inputs, sorting, search and inventory inside pure functions. [A Dafny comparison](exp17-computation/README.md#what-the-proof-covers) separates the claims needed to catch six edits. [The original two-desk warehouse](exp17-computation/README.md#back-to-the-two-desks) tests those ideas on a persistent machine.

[Three new applications](exp16-transfer/README.md) compare the previous verifier and the new core on reservations, charging and distributed builds.

[Current verification controls](automatic/README.md) compare source, executable decisions, models and replays. The [historical evaluation](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md) includes the earlier report experiments on 22 bare programs.

[Replay 191 programs](auto-holdout/README.md#run-all-eight-historical-suites) from eight historical suites. Compare single versions, updates and restarts while keeping original author judgments separate from the review verdict.

[Forty programs](auto-holdout/README.md) compare the compiler's original answers with 134 separately specified runs and three blinded readings. [A second evaluation](auto-holdout/README.md#second-reading-at-c476f67) keeps the cases fixed after tuning. [A warehouse and a conference](auto-holdout/fresh/README.md) add 25 new programs and 1,518 independent runs.

[Parallel replies](parallel-replies/README.md) test whether repeated service answers imply progress for each request. TLC produces a counterexample and checks a stronger delivery assumption against two queue models.

[Greenhouse irrigation](greenhouse/README.md) asks whether a 10-litre allowance permits 16 litres of meter readings. Four one-file reviews share an independent SQLite test.

[North Yard](grain/README.md) asks two independent readers to judge grain intake from the same short reports. Try 16 frozen edits against 98 SQLite scenarios each.

[Choir print counter](exp15-counter/README.md) tracks one order while two singers change parts and pickup details. In the [first reading](exp15-counter/reading.md) both decision-table readers missed an edit that cancels the pending request. Both short-report readers caught it.

[Print workshop](exp14-split/README.md) splits a class between two tables with limited chairs and a shared supply of printing kits. The independent check tries all 10,829 inputs on each of eight versions.

[Radio mix desk](exp13-radio/README.md) fits three revised recordings into a broadcast slot. An independent oracle ranks every legal pair of fades. It also checks which revisions the producer actually published. [The first reading](exp13-radio/reading.md) found identical decision tables for all 16 edits. In the [repeat on those known questions](exp13-radio/reading.md#repeating-the-known-questions-at-afc257f3), both new readers of each format got all sixteen right.

[City bikes](exp12-transfer/README.md) asks when a van can load two bikes. [Ten readers](exp12-transfer/README.md#first-reading-at-7e6d9f4) tried 16 edits. Compare the original and a candidate, then see how much the candidate alone tells you.

[Radio encore](exp11-encore/README.md) gives listeners a minute to choose the next song. Two producers can claim the same slot. [Ten blind readers](exp11-encore/README.md#what-readers-could-tell-at-7652e42) tried to tell which of 16 edits still met the station's rules.

[Cue meter](exp10-cue-meter/README.md) measures a second of audio. It buffers seeks and relative moves, survives a restart and reads an actual PCM file. [A sealed trial](exp10-cue-meter/RESULTS.md) compares 15 edits and a separate host mistake.

[Equipment recalls](exp9-field-recalls/README.md) follows a compressor between yards while orders are in flight. One worker exits after a crew saves a ticket in a second database. [Ten blind readers](exp9-field-recalls/README.md#what-a-reader-could-tell-at-b61e3e2) tried the source and four compiler views.

[The bird census](field-trial/README.md) checks 736 histories. Can a correct receipt hide the wrong pair of observers in the atlas?

[The parts depot](depot/README.md) checks 414 histories. Two counters agreed on 38 parts. Did the register name both of them?

[The oral history gallery](gallery/README.md) asks whether a late consent can publish the wrong excerpt. Check the public listing and the recipient’s own rows in 506 cases.

[The robot sprint desk](sprint/README.md) scores two runs before a deadline. Replay 621 cases including a crash between the board commit and its reply. Compare [one file with two](sprint/README.md#first-reading-at-435acb8) and [what both new readers found](sprint/README.md#second-reading-at-1877d99).

[The tint bench](tint/README.md) checks the colour of one paint chip under two lights. Run 378 SQLite histories and two host controls with `node 04-bench/tint/run.mjs .` after building the compiler. [The first reading](tint/reading.md) compared 20 anonymous reports with the shop's expectations. In the [repeat](tint/reading.md#second-reading-at-390fced) both new agents flagged all 13 departures, up from seven each. Use the [shared reading scripts](reading.py) to check the frozen evidence.

[A radio station](aircheck/README.md) asks who can sign off a live recording and how many seconds go to playout. Replay 342 SQLite histories and compare [two readings](aircheck/README.md#second-reading-at-2aff719) of the same edits.

[The wildlife camera](wildlife/README.md) exercises two deadlines, sensor order and a crash after saving a photograph. Two readers compare 20 short reports to the survey brief.

[The museum](auto-holdout/museum/README.md) combines a custody handoff, an environmental limit, a reminder and a lab report. The trial compares single-file review, paired review and actual SQLite observations.

[Pocket Copy](auto-holdout/pocket/README.md) resizes a photo, saves it and lets the owner check again when the library is late. Test 15 edits against the first compiler and reader assessments.

[The print desk](auto-holdout/dispatch/README.md) takes concurrent quotes and lets an editor revise the job before the booking. Compare 22 blind changes with the independent SQLite tests.

[Moving empty crates](auto-holdout/supply/README.md) tests whether the compiler can distinguish deliberate changes, mistakes and refactors across 28 programs and 1,064 independent schedules.

[Which mistakes does Gamma catch now?](verification-results.md) compares both compilers on the same inputs, separates the changes that need stronger policies, and reproduces a compliance check with the wrong amount.

The original experiments compare explicit Gamma and TypeScript state machines on the same SQLite runner. [Which changes would the checks actually stop?](safety-attribution.md) reports edits that were rejected, caught only in execution, or missed by every existing payout test.

[Shared TLC test runner](tlc.ts) for the scheduler and payout runs the full configuration first. [Completion](../compiler/tlc.mjs) requires a final empty queue and a successful exit. An intermediate progress report is insufficient. For releases that omit the violated temporal property name, it repeats the failure with each candidate in isolation and retains the original verdict. Run `npm run verify:tla` at the root with `TLC_JAR` set to the absolute jar path or use `tools/tla2tools.jar`.

[Command tests](verify-cli.test.mjs) exercise success, counterexamples, missing coverage and missing tools. Run `node --test 04-bench/verify-cli.test.mjs` from the root after building the compiler and installing TLC.

[Ticket ownership controls](authority.test.mjs) compare the same approval in two amount contexts and two owners of a single payment or publication. The [host experiment](ticket-directory.mjs) reserves a store before accepting a ticket. Two [child processes](reserve-ticket.mjs) race, then die before creating the ticket. Separate tests restore just one database to an earlier snapshot. This uses local SQLite, one recovery process per store and a trusted host. All callers must go through the directory. There is no replication, reassignment or protection against stale backups.

[Commands in transit](restore.test.mjs) delay an actual command across a restore. The test compares a recipient lookup with a separate permanent choice between cancellation and execution. Both paths must consult the same decision before acting. [The control](../journal/2026-12-14-not-yet.md) assumes that decision survives recovery and that replaying the same operation at the recipient is safe.

Run from the root with Node 24, Rust and Git.

```sh
npm ci
npm run build:compiler
npm run check:ts
npm --workspace gamma-exp2-payout run build:gamma
node --test 04-bench/authority.test.mjs 04-bench/restore.test.mjs
```

[Progress formulas](progress.test.mjs) check the scope of `always` after the first event in a small workflow. The [independent oracle](../compiler/src/verify/coverage/progress/tests.rs) compares all 4,096 labelled three-state graphs in its domain and 297 applications of nested formulas. Run `cargo test --locked --manifest-path compiler/Cargo.toml verify::coverage::progress` from the root. Run `node --test 04-bench/progress.test.mjs` with the same tools.

[Resource presence](resources.test.mjs) acquires a lease after startup and checks the obligation through a restart, timeout and release. Run `node --test 04-bench/resources.test.mjs` with the same tools.

[Attempt replacements](attempts.test.mjs) compare unlimited reentry, one replacement and an uninterrupted sibling. Run `node --test 04-bench/attempts.test.mjs` with the same tools.

[Delivery audit](delivery-audit/README.md) compares the compiled decision, committed trace, saved SQLite rows and adapter arguments on Payout and Pi. Run `node --test 04-bench/delivery-audit/audit.test.mjs` with the same tools.

[Payment window tests](windows.test.mjs) use a bank that forgets operation keys after seven days. The worker commits the next request locally on day five and reopens its database after day seven. Run `node --test 04-bench/windows.test.mjs` with the compiler, installed workspace and TLC.

[Clock comparison](compare-clocks.mjs) reads two complete archives from `npm run verify`. With the same installed dependencies and TLC release, run `node 04-bench/compare-clocks.mjs BEFORE AFTER` from the root. Use `0d2a15e` for the first archive and its child for the second. For every completed control model with no tracked cutoff, each older state must have the same labelled successors as its projection. The comparison also checks the initial state, remaining fairness conditions, claim verdicts and witness results.

[Deadline tests](deadlines.test.mjs) check the runner’s automatic replies and reopen pending requests just before, at and after a cutoff. Run `node --test 04-bench/deadlines.test.mjs` with the same tools.

[Payment path proofs](counter-proofs/README.md) use Lean to check a fifth request and rule out a sixth on the ordinary Payout graph without the owner counter. A [separate lemma](counter-proofs/README.md#when-one-bit-is-enough) checks when a single bit suffices for weak fairness.

[Send counts](counts.test.mjs) compare the number of commands issued with both the archived graph and the SQLite outbox across seven Payout variants. Separate paging controls compare all six operators before and after the modeled counter saturates. Run `node --test 04-bench/counts.test.mjs` with the same tools.

[Repeated attempts](rounds.test.mjs) retry an obsolete Git proposal and skip a second payout lookup. Run `node --test 04-bench/rounds.test.mjs` from the repository root with Node 24, Git, installed dependencies, the built compiler and TLC.

[Protocol policy tests](policy.test.mjs) omit an entire prerequisite from the original payout, remove all successful outcomes and compare what the task policies can observe. Run `node --test 04-bench/policy.test.mjs` with installed dependencies, compiler and TLC. [Concurrent runs](../journal/2026-12-14-shared-modules.md) use private directories for TLC standard modules. The full verification archive keeps the refusal model and both unreachable searches under `policy-refusal/`. Both must be unreachable. A missing verdict or a tool failure fails this test.

[Policy preservation](policy-preservation.test.mjs) exercises a deferred timer, a caller guard, a changing counter threshold and a reply that splits the final answer. It includes an intentionally refused comparison. Run `node --test 04-bench/policy-preservation.test.mjs` with installed dependencies, the built compiler and TLC.

[Public contract controls](observations.test.mjs) rename private checkpoints and alter caller-visible behavior in both applications. Run `node --test 04-bench/observations.test.mjs` after building the compiler.

[Composition controls](pair-controls.mjs) change a command, queue order, recipient result or progress assumption and check the exact failure. Run `node 04-bench/pair-controls.mjs` with Node 24, installed dependencies, the built compiler and TLC as above. The last line gives the evidence directory.

[Outcome checks](outcomes.test.mjs) exercise the ordinary CLI, SQLite restart evidence and the guarded [payment](exp2-payout/intro/README.md#stop-a-bad-request-before-it-reaches-the-bank) and [Pi](exp7-pi/README.md#stop-a-second-tool-call-on-restart) clients. [Small exhaustive controls](outcome-controls.test.mjs) independently check the auditor, write bound and normalization of string expressions. The outcome tests require Lean 4.22.0 and reject a changed argument in the emitted proof. [Graph controls](outcome-graph.test.mjs) remove transitions and weaken a model predicate with TLC still running. After [tool setup](../scripts/README.md#tools) and `npm run build:compiler`, run `node --test 04-bench/outcomes.test.mjs 04-bench/outcome-controls.test.mjs 04-bench/outcome-graph.test.mjs` from the root.

[Timer checks](timers.test.mjs) compare TLC with real SQLite resets, cancellation and consumption under a controlled clock. The [deferred firing controls](deferred-timers.test.mjs) check queue order and the identity of a replayed timer through state changes and upgrades. After the same build, run `node --test 04-bench/timers.test.mjs 04-bench/deferred-timers.test.mjs`.

## Controlled experiments

- [What did the recipient do?](exp8-outcomes/README.md) changes payment identity and repeats writes in Payout and the Pi parent. It compares policies and command checks with recipient commits, caller receipts and an independent audit.

- [Pi Durable on restart](exp7-pi/README.md) replays the original QuickJS and djs approval workflow, kills a worker inside the final tool, and runs a Gamma startup decision against Pi’s four SQLite scheduler fixtures. [Who wakes the worker?](exp7-pi/driver/README.md) tests Gamma’s own scheduler while a call is in flight. A [worker model](exp7-pi/driver/model/README.md) drives four generated applications.

- [One payout, two recovery decisions](exp2-payout/intro/README.md) crashes a worker after a bank debit. Both versions end in `Paid`. The bank records different totals.

- [First use from public documentation](exp6-first-use/README.md) runs six small applications outside the workspace, including a deadline, competing bookings and a file archive. It checks deliberate changes to the Gamma code and its callers.

- [Request predicates and publication histories](request-proofs/README.md) proves which values the command checks permit, including a history of arbitrary finite length and two counterexamples.

- [Payout and publishing](generalization.md) compares operation identity, independent policies and two deployments. It includes a verdict on each question, the cost of writing the checks and the [remaining recovery problem](generalization.md#what-i-would-build-next).

- [Competing file publishers](exp5-publish/README.md) stores bytes in Git and races two editors against the same revision. Read the [caller](exp5-publish/publish.gamma) and [shared indexer](exp5-publish/indexer.gamma).

- [Two payments and one compiled Writer](exp4-payments/README.md) runs both halves from Gamma source, compares both deployments and [checks the shared handoff in TLC](exp4-payments/README.md#model-the-participants-together).

- [One Writer serving two payouts](exp3-embedding/README.md) compares Rust and TypeScript decisions through SQLite restarts, checks the composed model with TLC and uses Lean and Z3 for smaller claims. [Five scripted releases](exp3-embedding/README.md#five-scripted-releases) expose a client error invisible to that model.

- [Ordinary functions and module boundaries](writer-module.md) tests Writer attribution, effect restrictions and SQLite receipt decoding. Includes the runnable experiment.
- [Direct code and explicit handlers](handlers-and-replay.md) compares both on one replay driver and then changes the recovery method. Includes the runnable experiment.
- [Five releases maintained by agents](agent-maintenance.md) compares six cumulative histories on real SQLite databases. [Reproduce the submitted changes and checks](agent-trial-replay.md).
- [Can a proved reservation still pay twice?](proof-to-outbox.md) connects a verified function to TLC through commands observed after SQLite storage. Includes eight negative controls.
- [Can a task and a machine run the same payout?](payout-translation.md) tests two restricted translations on SQLite, loses a retry distinction and separates missing invariants from missing model data. Includes the runnable experiment.
- [One decision table for two programs](decision-core.md) generates and checks TLA+ for payout and Writer, compares both state graphs with execution and tests recovery and owner substitution in a separate SQLite harness. Includes the experimental compiler. [Read both generated TLA+ modules](decision-models.md).

---

## Shared ground rules (anti-blind-spot protocol)

1. **Shared durable SQLite runner:** Every compared stack runs on the **exact same** transactional-outbox SQLite runner:
   - **Unified persistence (`create()` and `dispatch()`):** `create()` persists initial state, initial `deadline_at` timers, and initial outbox intents through the same transactional path as `dispatch()`.
   - **One atomic transaction in `dispatch()`:** checks/marks inbound `eventId` consumed, retires `(AttemptId, claimGen)` (`Dispatched → Settled`, fencing out both duplicates and late replies from reclaimed `readonly` claims), buffers `defer`red events into durable `deferred_inbox` (replaying FIFO on state transitions), commits `nextState` + updated timers, cancels obsolete intents, and inserts new `Pending` outbox rows (with optional absolute `safe_until`).
   - **Explicit abandoned-`Dispatched` recovery & fresh pre-send cutoff in `pump()`:** rows left `Dispatched` by a dead `bootId` or expired lease reset to `Pending` if `readonly` (next claim increments `claimGen`), or synthesize `UncertainCrash(attemptId, claimGen)` if non-`readonly`. Right before `execSend`, `pump()` samples a fresh clock against `safe_until` (delivering `Expired` if past cutoff) and exposes `safeUntilMs` to the adapter. Provider-side expiry requires a separate agreement. See the [delayed delivery example](../03-designs/payout-contract.md#three-ways-a-locally-sensible-decision-can-fail).
   - **Derived `wake()`:** returns `RunnableNow | DueAt(Instant) | Blocked` from persisted state, pending/abandoned/expired outbox rows, deferred inbox events, and due timers.
2. **Independent behavioral oracle:** Expected traces and safety/liveness assertions are authored *independently* of any compiler IR or generated simulator (preventing shared-IR blind spots).
3. **Held-out faults & adapter mutation gate:** Every suite must survive crashes *before commit*, *after commit / before dispatch*, and *after dispatch / before reply*, plus duplicate/stale `AttemptId` replies and clock jitter — **and** must catch deliberate 1-line mutations in both the application logic **and** the SQLite/host adapter.

---

## Experiment 1 — Library vs. Checker Gate (Start Here)

**Scope.** The scheduler exercises cancellation, recovery, timers and stale replies. The [Pi incidents](https://github.com/miguelbranco80/sloppy-pi-proofs/blob/68a654d/03-experiments/04-scheduler-ownership-recovery/report.md) involved abandoned parked tasks, restart limits with missing definitions and missing migrations before resume. The [runner tests](exp1-scheduler/tests/runner.test.ts) use some of the same labels for related scenarios. They do not reproduce those three incidents. [Experiment 7](exp7-pi/README.md#pi-scheduler-on-cold-open) uses the original Pi reproduction. Writer batch attribution is a separate problem.

**Both implementations share one SQLite runner.**
1. **`ts-baseline/task-scheduler.ts`** — strong, idiomatic TypeScript reducer using **exhaustive discriminated-union `switch` (`never`)** and **exhaustive `v1 → v2` migration** on `@gamma/runtime` (zero new language).
2. **`scheduler.gamma` -> `src/generated/task-scheduler.ts`** — minimal **flat** Bet 1 machine checked and compiled by the packaged `gamma` CLI (`compiler/`) targeting the exact same `@gamma/runtime`, wired into a real HTTP service in `src/`.

*Attribution rule:* Because both stacks share the SQLite runner, passing durable timers, `wake()` classification, and stale/duplicate `AttemptId` filtering validates the **runner**, not a language checker. Experiment 1 specifically tests what a static checker adds **beyond** a strong exhaustive TypeScript library.

**Maintainability stress edits applied to both stacks:**
1. **Obligation-dropping cancellation edit (the sharpest deciding test):** Add a new cancellation or timeout branch that accidentally drops a live child task or unsettled in-flight write obligation — testing whether static `linear type` checking rejects that realistic mistake at edit time where exhaustive TypeScript compiles cleanly.
2. **Refactor:** Restructure internal state fields without changing external traces.
3. **Live upgrade & crash:** Upgrade persisted `v1` state to `v2`, crash mid-recovery, and deliver duplicate/stale replies.
4. **Sloppy-agent PR:** Have a coding agent add a small feature clumsily (skipping `Draining`, forgetting an obligation, mishandling already-recorded receipts on timeout, or smuggling `Date.now()`).

**Explicit pass & decision criteria:**
- Both stacks must pass **100%** of the independent trace oracle, held-out fault schedules, and **100%** of planted logic + SQLite-adapter mutants.
- **Decision rule:** Flat Bet 1 earns its keep as a checker/language **only if** it rejects realistic obligation-dropping or lifecycle bugs earlier (at edit time) **without** adding trusted glue or noticeably raising ordinary edit cost compared to exhaustive TypeScript on the same SQLite runner. *(Note: `linear` checks obligation completeness, not outcome values — wrong settlement values like failing receipted parts still require contracts/tests.)* If the typed TypeScript library delivers comparable protection and maintenance cost, keep the runner as a library.

---

## Experiment 2 — Payout checks and live upgrades

The implemented comparison uses flat states in both arms. [Direct flow](../03-designs/gamma-guide-bet2-syncflow.md) and hierarchical states remain proposals. The tests below exercise specific behavior and give no estimate of the cost of those alternatives.

- **Matched trace contract:** Fail-fast cancellation when `Budget` fails while `Compliance` hangs; durable `Draining` before terminal `Cancelled`/`Rejected`; explicit `defer Approve` buffering during `Checking`; explicit benchmark bank key-retention (`>= 7d`) + `lookup(key)` contract; bounded retries (`<= 5`) **and** absolute `safe_until` (`< 7d`) expiry into durable `NeedsReconciliation`.
- **Mandatory torture tests:**
  1. *Upgrade + crash + duplicate reply around deadline:* Suspend on `v1::Checking` *after* `Budget` finishes (`Pass`), deploy `v2`, crash, then deliver `Compliance`’s old `v1` reply **twice** right around the **original** (non-reset!) 30s deadline.
  2. *Long outage past key retention:* Commit `bank_payout` remotely, crash before saving reply, recover after **8 days** (`> 7d` retention, past `safe_until`), and verify `NotFound` / `Expired` routes straight to `NeedsReconciliation` with **zero** second payout.

---

## Five releases of PayoutFlow

The [original protocol](payout-evolution.md) describes the full comparison. The [pilot](agent-maintenance.md) covers interrupted work and first submissions. Human review time and a complete provider ledger remain unmeasured.

## Experiment 3 — Distributed Fenced Lease Client (Brooker Part I + Part II)

Multi-node fenced lease client under network partitions, clock skew, timeouts, `UncertainCrash`, and cancellation — testing **both** core liveness coverage and boundary timeout/error mapping.

*(Status: **Experiment 1** verified in [exp1-scheduler/](exp1-scheduler/README.md) — 45/45 tests passing incl. `ForceCancel` `E0204` vs strict `tsc`, TLC + SQLite trace validation, and real HTTP + `SIGKILL` recovery. **Experiment 2** verified in [exp2-payout/](exp2-payout/README.md) — 20/20 tests passing incl. Torture Tests A/A2/B, `sealed type` `E0503`, `E0110` expression type-checking, `where` refinements `E0109`/`RefinementError`, parallel leak `P4` `E0204` vs `tsc`, borrowing `if let` soundness `P6` (`E0209`), and multi-send TLC + SQLite trace validation.)*
