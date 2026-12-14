# `gamma` ($\gamma$)

A long-lived CS, programming-languages, and systems-engineering lab by [Miguel Branco](https://github.com/miguelbranco80).

Named after the **Euler–Mascheroni constant** ($\gamma \approx 0.5772156649\ldots$) — a foundational constant linking discrete harmonic sums and continuous logarithms whose irrationality remains an open question nearly three centuries after Euler introduced it.

## Try it in a new directory

[Your first 15 minutes](FIRST_15_MINUTES.md) takes you from a working program to a change that compiles but breaks the contract.

From the checkout on macOS or Linux, use Node 24 with npm and Rust with Cargo. The [parcel desk](compiler/starter/README.md) stores a label, loses the reply, closes both SQLite databases and recovers the label.

```sh
npm run hello -- ../my-desk
export PATH="$PWD/compiler/bin:$PATH"
cd ../my-desk
npm test
```

`npm run hello` alone runs in a temporary directory. Both paths work without a package install, Java or Lean. Use `gamma new --machine ../pickup` for a [program that handles events](compiler/starter/machine/README.md) from a JavaScript caller. The [language reference](QUICKSTART.md) covers the syntax.

## Guiding question

> When AI coding agents make writing code cheap, what language primitives, module boundaries, effect rules, failure models, and verification mechanisms keep a software artifact genuinely maintainable over time — resisting entropy across refactors, feature additions, live upgrades, and sloppy changes?

**[Gamma is a standalone language](03-designs/standalone-gamma.md) for writing safe software.** Write a program in `.gamma`, call it from an existing application or run it as the main program with typed external integrations. The compiler and CI tools should explain which guarantees hold, what they depend on and how to reproduce a failure.

Try the [same payment service from TypeScript](04-bench/exp4-payments/README.md#call-from-typescript) or [run Gamma as the main program](04-bench/exp4-payments/README.md#run-gamma-as-the-main-program). Both use the same source and local test recipients.

[What carried over from payments to a Git-backed file publisher?](04-bench/generalization.md) The same checks caught omitted prerequisites, crossed requests and two errors visible only with independent workers. [A restore experiment](journal/2026-12-14-not-yet.md) shows why a caller can still see cancellation followed by a real effect.

[Require both checks before payment](04-bench/exp2-payout/payout.policy) in a separate owner file with `gamma verify --policy`. A required `witness` stops an implementation that never pays from passing by default. [Try the omissions](journal/2026-12-14-unasked-question.md).

Check [public promises](compiler/README.md#checking-the-public-promise) against the compiled task with `gamma observe`. A counterexample shows the sequence of replies an existing client would see.

[Check both halves together](compiler/README.md#checking-a-task-and-a-worker-together) with `gamma compose`. It generates a TLA+ model from two compiled participants, checks it against a supplied recipient model and replays required histories in SQLite. Add `--independent` to give each client its own worker and store.

## Layout

```text
gamma/
├── README.md           # Overview and repository map (kept short)
├── QUICKSTART.md       # Implemented γ language concepts & syntax in isolation
├── AGENTS.md           # Rules for coding agents maintaining this repository
├── ISSUES.md           # Open compiler, language, verification, and runtime gaps
├── package.json        # Root npm workspace (`compiler`, `runtime`, `04-bench/exp1-scheduler`, `04-bench/exp2-payout`, `04-bench/exp4-payments`, `04-bench/exp5-publish`)
├── compiler/           # Rust crate & `gamma` CLI (`gamma check | compat | explain | build | run | tla | lean | verify | observe | compose`)
├── runtime/            # `@gamma/runtime` transactional-outbox SQLite runtime
├── journal/            # Short dated notes capturing shifts in thinking and findings
├── 01-foundations/     # Hand-worked math, logic, type theory, papers, and Lean 4 exercises
├── 02-studies/         # Comparative studies and hands-on probes of languages & systems
├── 03-designs/         # Architectural thesis, candidate guides (Bet 1 / Bet 2), core designs
└── 04-bench/           # Isolated experiments and host apps using `gamma` CLI + `@gamma/runtime`
```

## Quickstart

```bash
npm install               # links `@gamma/cli` (`gamma`) and `@gamma/runtime` workspaces
npm run tools:tlc         # once with curl, or point TLC_JAR at an existing jar
npm run tools:lean        # once on Apple silicon or Linux x86-64, or set LEAN to Lean 4.22.0
npm run verify            # full local and CI checks, needs Lean, Java and TLC (see below)
npm run build:compiler    # compiles Rust `gamma` binary in compiler/
npm test                  # compiler, runtime and application tests
npm run test:app          #  3/3 HTTP + SQLite + real OS `kill -9` integration tests (exp1-scheduler)
npx gamma verify 04-bench/exp2-payout/payout.gamma --policy 04-bench/exp2-payout/payout.policy --require Reach_can_issue_payment
npm run verify:tla        # TLC safety and progress checks plus SQLite trace replay (JDK + tools/tla2tools.jar)
```

[Local and hosted verification](scripts/verify.mjs) uses Node 24, Rust, Lean 4.22.0, a JDK and `tools/tla2tools.jar` or an absolute `TLC_JAR`. The [workflow](.github/workflows/verify.yml) checks the SHA-256 of both tool archives. The [Lean installer](scripts/prepare-lean.sh) uses Bash, curl, shasum, zstd and tar, downloads about 380 MB and installs inside the ignored `tools/` directory. Supply `LEAN_ARCHIVE` for offline installation. An existing `lean` 4.22.0 on PATH or an absolute `LEAN` executable path also works.

The [payment proof suite](04-bench/exp4-payments/README.md#prove-the-payment-calculation) checks the calculation and the arguments supplied to approval, posting, lookup and the ledger for every admitted amount in both releases. Its generated definitions, proofs, axiom audits and concrete bank orders are under `proofs/`. Each `npm run verify` writes a fresh `gamma-reports/verify-*/` directory with the gate summary, models, [bounded results](compiler/README.md#checking-a-contract) and available counterexamples. The [combined payment model](04-bench/exp4-payments/README.md#model-the-participants-together) and its required failure controls run alongside single-machine checks. Find their reports under `payments/`. Start with `summary.md` in the results directory or the GitHub job summary. [The evidence check](scripts/evidence.mjs) reads each archived single-machine report and checks its source path, bounds, property names, required [runtime rules](QUICKSTART.md#enforcing-an-exchange) and verdicts. Runtime rules are counted separately from model properties. The required names and exact set of explicit `fair` assumptions live outside the examples. Review [what happens without a cancellation promise](journal/2026-12-14-an-answer-isnt-a-promise.md). The [verification script](scripts/verify.mjs) also checks the hashes of the public contracts and data in `public-*/report.json`. Review changes to those hashes as changes to the promise or its coverage. Review changes to the formulas separately.

[Request proofs](04-bench/request-proofs/README.md) check the executable predicates for the original payout and publisher. The history theorem identifies the two recipient guarantees needed to keep a base revision from winning twice.

The [owner policy checks](scripts/policies.mjs) cover the original parallel payout, both payment releases, the publisher and its indexer. The `policy-*/` directories retain the checked rules, source locations, witness traces and TLC logs. Read those results alongside the client views and the runtime checks.

[Shared composition checks](compiler/README.md#checking-a-task-and-a-worker-together) run [payment and publication](04-bench/generalization.md) through the same queue, TLC and SQLite path. CI checks one store with a shared worker and two stores with independent workers. Each `pair-*/` report contains a verdict, reachability traces, progress assumptions and replay counts. The [evidence checks](scripts/pairs.mjs) pin recipient, policy and input files. The [negative controls](04-bench/pair-controls.mjs) must reproduce specific failures, including the case where neither editor can ever win.


## Where to start

[Six small independent applications](04-bench/exp6-first-use/README.md) exercise booking conflicts, file publication, repair approvals, check-in deadlines, lending and print jobs. Each has a CLI, tests and recorded onboarding problems.

[Two payments and one Writer](04-bench/exp4-payments/README.md) compiles a payout task and a shared machine from Gamma source. The [receipt test](04-bench/exp4-payments/handoff.test.ts) restarts after a partial confirmation and deliberately returns a different customer's entry.

[A first executable task](04-bench/exp2-payout/tests/fixtures/transfer.gamma) uses named waits for approval, payment and recovery. [The test](04-bench/exp2-payout/README.md#task-suspension) loses an acknowledgment and restarts twice.

**[One payment service inside TypeScript](03-designs/composition-and-embedding.md)** pairs proposed Gamma and TypeScript code with the contract old and new callers see during a partial ledger write. [Run the SQLite comparison, composed model and proofs](04-bench/exp3-embedding/README.md). [The first compiler milestone](03-designs/standalone-gamma.md#first-compiler-change) takes a real payout refactor through execution and TLA+ generation.

**[Gamma’s core, from code to durable decisions](03-designs/decision-core.md)** follows payout and Writer from proposed application code through two runnable, bounded machine examples to generated TLA+. [Read both TLA+ modules](04-bench/decision-models.md) or [run the experiment](04-bench/decision-core.md) and compare both graphs with the interpreter.

**[Gamma from scratch](03-designs/gamma-from-scratch.md)** sketches what a programmer would write. [Could the old machines be syntax sugar?](03-designs/machines-and-tasks.md) explains which parts of the old design survive. [What a green build would mean](03-designs/gamma-verification.md) describes the proposed proof, model-checking and deployment gates. All three are design studies.

**[What helps people write safe code?](03-designs/safe-changes.md)** The [three experiments](04-bench/README.md#controlled-experiments) cover ordinary functions, recovery and repeated agent edits. The [evidence review](02-studies/what-the-evidence-covers.md) describes what prior work establishes.

- **Language quickstart:** [QUICKSTART.md](QUICKSTART.md) — all 10 implemented `γ` language concepts & syntax in isolation (no big examples mixed in).
- **Compiler & Runtime packages:** [compiler/](compiler/README.md) (`gamma` CLI with [contract verification](compiler/README.md#checking-a-contract)) · [runtime/](runtime/README.md) (`@gamma/runtime`: `SqliteGammaStore`, `createRunner`, `createManagedMachine`).
- **Experiment 1 — Isolated Scheduler App & Benchmark (verified):** [04-bench/exp1-scheduler/](04-bench/exp1-scheduler/README.md) — pure consumer of `gamma` CLI + `@gamma/runtime` with `scheduler.gamma`, `sqlc`-style generated `createTaskScheduler(...)` client, live HTTP service + worker (`src/`), exhaustive TS baseline, and **43/43 passing tests** (incl. boundary-drift `tsc` tests, TLC + SQLite trace validation, and real `kill -9` recovery).
- **Experiment 2 — `PayoutFlow` Stress Test & Core Language Evaluation:** [04-bench/exp2-payout/](04-bench/exp2-payout/README.md) — multi-module `use "./approval.gamma"` (`sealed type ApprovalToken`), `where` refinements (`E0109` + `RefinementError`), pure `fn` + expression type-checking (`E0110`), borrowing `if let` (`E0209`) on parallel `Checking`/`Draining`, Torture Tests A/A2/B (`v1 -> v2` mid-flight upgrade + 8-day outage cutoff), and TLC + SQLite trace validation including the [drain helper regression](04-bench/exp2-payout/README.md#drain-destination). [Two wrong-amount edits passed the original 20 tests](04-bench/safety-attribution.md).
- **Open issues & known gaps:** [ISSUES.md](ISSUES.md) — live checklist of missing type-checker, language, verification, and host-integration pieces.
- **[One payout, three ways to write it](03-designs/payout-languages/README.md)** compares functions with contracts, declarative rules and dependent types through the same payout decisions. [Review the same changes side by side](03-designs/payout-languages/side-by-side.md).
- **Type system proposal.** [Should Gamma be rebuilt around dependent types?](03-designs/protocol-core-decision.md) Read the [payout contract](03-designs/payout-contract.md) and [language sketch](03-designs/gamma-payout-protocol.md) together. These are proposals.
- **Design thesis & candidate guides:** [Evolution decisions](03-designs/evolution-decisions.md) · [03-designs/gamma-thesis.md](03-designs/gamma-thesis.md) · [Bet 1: Statecharts + P](03-designs/gamma-guide-bet1-statechart.md) · [Bet 2: Synchronous Direct Flow](03-designs/gamma-guide-bet2-syncflow.md) — our falsifiable four-pillar hypothesis plus two trace-matched Go-style execution-model candidates.
- **Studies & references:** [Evaluating maintenance](02-studies/evaluating-maintenance.md) · [What the safety evidence covers](02-studies/what-the-evidence-covers.md) · [Protocols, recovery and progress](02-studies/protocols-recovery-and-progress.md) · [Authorization and linear types](02-studies/authorization-and-linear-types.md) · [Evolution and identity](02-studies/evolution-and-identity.md) · [02-studies/systems-and-languages.md](02-studies/systems-and-languages.md) (13 active systems incl. Reliable State Machines + 5 historical pillars) · [02-studies/execution-models.md](02-studies/execution-models.md) (7 control-flow models from Statecharts and Céu to algebraic effects and choreographies).
- **[Research journal](journal/README.md)** follows the work from the [original question](journal/2026-12-10-starting-point.md) through [counterexamples](journal/2026-12-12-falsification-review-and-evolution-pivot.md) to [what keeps a change safe](journal/README.md#13-december--what-keeps-a-change-safe).
- **Controlled experiments** cover [ordinary functions](04-bench/writer-module.md), [direct code versus handlers](04-bench/handlers-and-replay.md) and [five releases maintained by agents](04-bench/agent-maintenance.md). [Replay all 24 submissions](04-bench/agent-trial-replay.md).
- [What a local proof misses](04-bench/proof-to-outbox.md) exercises a proposed CI check with Dafny, SQLite and TLA+.
- [Can a task and a machine run the same payout?](04-bench/payout-translation.md) compares 436 SQLite scenarios, then breaks the translation with a change to the retry policy.
- **Benchmark overview:** [04-bench/README.md](04-bench/README.md) — shared SQLite runner protocol, implemented comparisons, proposed experiments, torture tests and the [full five-release protocol](04-bench/payout-evolution.md).
