# Checking Gamma programs in CI

Try the [payout crash](../04-bench/exp2-payout/intro/README.md) to see a counterexample or the [parcel project](../FIRST_15_MINUTES.md) to make a change that violates a policy. Use the full suite here when changing the compiler, runtime or benchmark applications. Run every command in this guide at the root of a checkout.

[Release comparisons](compare.test.mjs) use the [two-program command](../compiler/README.md#finding-a-behavior-change) and replay selected differences using SQLite. One preserved example demonstrates a missed calculation even after every named handler ran.

The [caller tests](refine-reactions.test.mjs) and [two application suites](../04-bench/auto-holdout/fresh/README.md) check the use of earlier tests in scalar proofs. The [saved payload controls](refine-migration.test.mjs) exercise a private rename and a real payment upgrade with two strings exchanged. The [equivalence controls](refine.test.mjs) compare private task renames, a shared fee calculation, a changed payment ID and actual SQLite commands. They check numeric edge cases against independent generated executions. The archive retains an equivalent fee rewrite under `fee-equivalence/`. Run `z3 obligation-1.smt2` there and expect `sat` followed by `unsat`. `npm run verify` requires Z3, even when local unit tests would skip the solver cases.

For the 22 programs without owner rules, CI [compares generated decisions to TLC paths](../04-bench/automatic/README.md#can-the-model-follow-the-real-program) before checking the request bounds in Lean. A replayed disagreement stops the job even if a certificate would be valid on that graph.

The `applications` group checks [saved and issued quantities](../04-bench/automatic/README.md#can-the-press-increase-the-order) against seven edits, including an arithmetic check that a short circuit can skip.

The `applications` group also runs [the greenhouse](../04-bench/greenhouse/README.md) with two charging mistakes and a faulty adapter. CI compares both solver files for each version, the settled SQLite commands and the independent meter readings. The saved report includes the four source files and the meter traces.

The generated crash tests run up to four files in parallel, fewer on
small machines. Each test still exercises the original worker deadlines
and process kills. To isolate the [two overlapping callers](../04-bench/automatic/README.md#which-caller-got-the-second-answer),
run `node --test 04-bench/automatic/batch-recovery.test.mjs`.

The [hosted workflow](../.github/workflows/verify.yml) runs five groups in parallel. Each has 45 minutes for setup, verification and archiving. The final `verify` job requires every group. Individual solver and execution limits still apply. An interrupted or incomplete run has no passing verdict.

## Tools

Install Node 24.3 or later in the 24 series, npm, Rust with Cargo, Git, curl and a JDK. CI uses Java 21 on Linux x86-64. The TLC downloader uses curl with `--retry-all-errors`. If the release host refuses the download, use a local copy of the checked archive.

- [TLC](prepare-tlc.mjs) accepts two checksummed builds of [TLA+ tools v1.8.0](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0), from 15 and 16 December 2026. A local file in `TLC_ARCHIVE` also works. The [upstream job](https://github.com/tlaplus/tlaplus/blob/7c00e6c4f31e587b17fdd8a9a619ddd150d2bd6e/.github/workflows/main.yml#L271-L297) moves that tag. **CI uses `npm run tools:tlc -- --source`** with Git, Apache Ant 1.10 and JDK 21 to compile [revision 7c00e6c](https://github.com/tlaplus/tlaplus/commit/7c00e6c4f31e587b17fdd8a9a619ddd150d2bd6e) directly. Use this once in a fresh checkout if the release bytes change. Both methods create `tools/tla2tools.jar`. The installer refuses to replace a different `tools/tla2tools.jar`. To use an existing jar, set `TLC_JAR` to its absolute path and skip the install step. Java needs permission to open a local listener. The [two-state controls](../04-bench/exp7-pi/driver/model/README.md#a-toolchain-control) must pass with the selected jar. See `temporal-controls.json` in the verification archive. The older v1.7.4 release fails four cases.
- [Z3 4.16.0](https://github.com/Z3Prover/z3/releases/tag/z3-4.16.0) must provide `z3` on PATH for the full suite. Unpack the release for your platform and add its `bin` directory to PATH. CI checks the published Linux archive hash before extraction. Without Z3 a single machine can still build, run and receive a review. The [induction check](../04-bench/automatic/README.md#what-stays-true-across-any-number-of-steps) then remains unverified. CI requires that check on the stripped corpus.
- [Lean](prepare-lean.sh) uses Bash, curl, shasum, zstd and tar on Apple silicon or Linux x86-64. It verifies a roughly 380 MB archive and installs under the ignored `tools/` directory. Use `LEAN_ARCHIVE` for an offline archive. To skip installation, provide Lean 4.22.0 on PATH or set `LEAN` to its absolute executable path.

```sh
npm ci
npm run tools:tlc
npm run tools:lean
z3 --version
npm run verify
```

[The workflow](../.github/workflows/verify.yml) uses the same [verification script](verify.mjs). Each run writes a fresh `gamma-reports/verify-*/` directory. Read `summary.md` locally or in the GitHub job summary. Each group uploads its own `gamma-verification-<group>` artifact with reports, models, traces and available logs. A missing tool or an incomplete search leaves the claim unverified.

`npm run verify` runs the full sequence. To investigate one group on its own, choose one of the commands below. Each builds the compiler and labels its output as partial.

| Command | Includes |
| --- | --- |
| `npm run verify -- --group models` | Program and policy models, proof controls, builds, runtime tests and applications built from the guides |
| `npm run verify -- --group applications` | Release comparisons, guard checks, independent application traces and receipt studies |
| `npm run verify -- --group inference` | Answer identity, ownership, source facts, request bounds and public calculations |
| `npm run verify -- --group reviews` | Automatic reviews of executable Gamma programs |
| `npm run verify -- --group recovery` | Trace replay, request and repetition proofs, recovery, diagnostics, delivery tests and TLC mutations |

The previous commands remain available. `npm run verify -- --group programs` runs `models` and `applications`. `npm run verify -- --group analysis` runs `inference` and `reviews`. Both commands list what remains unchecked.

A test file can start multiple solver and worker processes. Direct `node --test` groups under `npm run verify` run at most four files at once and leave one core free where possible. The tests keep their original time limits. Run `node --test scripts/verify-groups.test.mjs` to check selection and scheduling.

The models group also runs the [verification core checks](core-checks.mjs) on Payout and the linked Writer. It retains `core-payout` and `core-writer` under the run directory, then repeats the same requirements with [`--recheck`](../compiler/README.md#rechecking-saved-evidence). Both checks require [command maxima](../compiler/README.md#counting-commands-on-a-decision-table) from the decision table, Lean and SQLite. The [worker checks](../compiler/README.md#how-far-does-a-command-count-travel) require both handoff and settlement maxima for the bank and storage writes. For the reclaimable lookup only the settlement maximum is required. Payout also has to issue two committed payment instructions, preserve the amount and key on every proposal and satisfy its authorization rule. A rejected attempt can expose a changed key but cannot establish repetition. Writer also checks the [queue law](../compiler/README.md#transaction-laws) in Lean on its recorded local history. CI requires a watch retry while the same request leads the queue and [stable identifiers](../compiler/README.md#the-verification-core) for the batch, posting and payment. The finite response requirements cover settlement and starting a watch. In [the joint model](../compiler/README.md#one-queue-for-a-task-and-its-worker) CI requires pickup and the caller's response to posting. The unanswered-ticket counterexample remains visible. CI does not assume successful publication. Mandatory termination, eventual external confirmation and an authoritative receipt need separate evidence.

A third independent run, `core-upgrade`, opens [the earlier payment caller](../04-bench/exp4-payments/payout.gamma) with the same Writer. It requires the [release comparison](../compiler/README.md#checking-an-earlier-release) for declarations, frames, decisions and earlier guard acceptance. It also requires every sampled restart to match, including at least one between the two answers. CI rechecks the archived builds, queries and histories. General wire inclusion stays open.

The recovery group builds the payment and publisher bindings in its own checkout. [Ticket ownership](../04-bench/authority.test.mjs) and [backup restoration](../04-bench/restore.test.mjs) load them before any test runs. The other jobs do not share a working directory.

[Group checks](verify-groups.test.mjs) compare the workflow selection with the complete local list, reject unknown names and check that a failure in the last group propagates. Run `node --test scripts/verify-groups.test.mjs`.

For ordinary single-machine checks and their owner policies, `Control.dot` is the raw TLC graph. The [input check](../compiler/src/verify/coverage.rs) reads labels before a viewer can merge parallel edges. It checks each enabled alternative of a handler as well as the input itself. Unresolved choices appear in `inputCoverage.openGuards`. CI compares archived counts with the final TLC log and requires the [exporter mutations](../compiler/src/verify/coverage/tests.rs) to fail for the expected reasons. For Payout, the archive must show five separate increases in the request count on the expected approval and retries. [CI](policies.mjs) also checks the three timer durations and requires the first request and retry source locations from [fixed-window verification](../compiler/README.md#keeping-the-original-payment-deadline). The [source evaluator](../compiler/src/verify/coverage/claims.rs) checks every state invariant against the graph and follows witness actions to their final snapshots. The [progress evaluator](../compiler/src/verify/coverage/progress.rs) reconstructs the delivery assumptions and checks for infinite paths violating the source formulas. CI requires the corresponding counts in `inputCoverage`. See `control-mutations.log` for changes to formulas and event history that still pass ordinary TLC. The Cargo control needs Java. The default Rust-only suite skips it and `npm run verify` explicitly executes it.

### Can we check a bound without stating it first?

CI runs the [automatic request proofs](../04-bench/automatic/bounds/README.md) on 22 programs stripped of claims. Open `automatic-bounds/report.json` in the job artifact. Each row links a model to a proof directory. The checker independently extracts the charges for each action, then Lean checks the walk argument. A count concerns queued requests in the exported graph. Delivery and effects are separate questions.

## Does adding a policy change the program?

The [CLI](../compiler/README.md#keeping-a-public-policy-outside-the-implementation) checks preservation automatically on each otherwise successful `--policy` run. CI requires its graph sizes and fairness group counts to match a separate calculation for five programs. The two calculations use different mappings.

[This comparison](policy-graphs.mjs) reads both `Control.dot` graphs for each of the five reviewed policies. It removes only the extra history, counts and result tags listed for that example. Every observed state must correspond to an ordinary state. Check its complete list of actions and destinations there. The two possible answers to `Catalog.publish` must both remain available under one fairness condition. A fair step that only changed the extra history would also fail the comparison.

A successful run adds `policy-graphs.json` to the archive. To check a saved run from the root, pass its directory.

```sh
node --input-type=module -e 'import {comparePolicies} from "./scripts/policy-graphs.mjs"; console.table(comparePolicies(process.argv[1]))' gamma-reports/verify-EXAMPLE
```

The [experiment](../journal/2026-12-15-policy-observer.md) changed the compiler in a disposable copy. Switching the two handlers during policy attachment preserved both JSON reports byte for byte. The policy model now reported rejection after cancellation. CI also checks four changes to the graphs in memory. The script is deliberately specific to the shipped models. The CLI derives its mapping from source choices and the original observations. [Compiler controls](../compiler/src/verify/coverage/tests/policy_mutants.rs) change an attachment, a destination, a single history and fairness. Errors shared by both exports require a separate oracle.

### What actually ran for a witness?

For every witness already named by [the five policy runs](policies.mjs), CI also requires `Example_NAME`. The sixteen questions use their existing formulas. A failure to supply a committed example blocks this build. [The archive check](witness-evidence.mjs) checks input values and times against the delivered history, reply generations against settled outbox rows, lost replies against database reopens, and pending and sent operations against all the rows. A claimed replay must agree with the reported model path and final projected answer. An alternative path may satisfy the same formula. Inspect `witnesses[].execution` for the actual history and `witnesses[].trace` for TLC's path.

Run `node --test scripts/witness-evidence.test.mjs` for [changed archives](witness-evidence.test.mjs). The check covers these policy examples. Agreement within an archive cannot establish that a recipient committed anything.

## Run a smaller check

After `npm ci` and the tool setup, choose the relevant command.

```sh
npm run build:compiler
npm test
npm run test:app
npm run verify:tla
cargo test --locked --manifest-path compiler/Cargo.toml verify::coverage::tests::mutate_exported_relation -- --ignored --exact --nocapture
node 04-bench/exp7-pi/driver/model/tiny.mjs
node --test 04-bench/windows.test.mjs 04-bench/delivery-audit/*.test.mjs
node --test scripts/compare.test.mjs scripts/starter.test.mjs 04-bench/outcomes.test.mjs 04-bench/outcome-controls.test.mjs 04-bench/outcome-graph.test.mjs
mkdir -p gamma-reports
node scripts/verify-outcomes.mjs gamma-reports/verified-outcomes
node 04-bench/exp7-pi/driver/probe.mjs
node 04-bench/exp7-pi/driver/restart.mjs
node 04-bench/exp7-pi/driver/model/check.mjs
node 04-bench/exp7-pi/driver/model/prove.mjs
node --test 04-bench/exp8-outcomes/*.test.mjs
node 04-bench/exp8-outcomes/decisions.mjs
node 04-bench/exp8-outcomes/model.mjs
node 04-bench/exp8-outcomes/histories.mjs
node 04-bench/exp8-outcomes/prove.mjs
node 04-bench/exp6-first-use/verify.mjs
npx gamma verify 04-bench/exp2-payout/payout.gamma --policy 04-bench/exp2-payout/payout.policy --require Reach_can_issue_payment --require Inv_payment_limit --require Reach_fifth_payment_request --fixed-window Bank.bank_payout=6d
```

`npm run test:app` exercises HTTP, SQLite and process termination. `npm run verify:tla` runs the scheduler and payout checks with trace replay. The [starter tests](starter.test.mjs) check the generated TLA+ action, reproduce the README’s payout traces, catch a one-cent error in the bank adapter and exercise the documented mistakes and the JSON from `gamma run --help`. The [six projects](../04-bench/exp6-first-use/README.md) distinguish a changed program from a changed host.

## Check requests before they leave

[Compare the original and updated checks](../04-bench/verification-results.md) and try sending the wrong amount on a temporary copy of payout.

```sh
compiler/bin/gamma verify 04-bench/exp2-payout/payout.gamma \
  --require Send_compliance_order --require Send_authorized_payment
node --test 04-bench/send-rules.test.mjs scripts/evidence.test.mjs
```

[CI](send-evidence.mjs) names the operations, fields, lowered construction counts and expected expressions independently of the application. Seven programs currently have twenty [source checks](../compiler/README.md#checking-each-construction). A retry can make one line appear twice. The thirty-nine constructions have sixty-six comparisons in total. A record equality counts once. In the program’s `report.json` look for `runtimeChecks[].sendCheck` equal to `matched`, then read `sendAgreements`. CI compares both against its review list and checks that older consumers see the same runtime rules.

This check assumes a fresh instance, successful evaluation and faithful execution. The runtime still enforces the predicate. The [fee theorem](../04-bench/exp4-payments/proof/Rule.lean.in) independently states the amount due. An edit to the fee helper can preserve every equality between callers and guards yet fail that theorem and CI’s expected expression.

## Check the order, commit and receipt

[The outcome checks](verify-outcomes.mjs) run `gamma verify` on both terminal and resumable Payout, the Pi approval workflow, the parcel starter and room reservations. The standalone command above expects a new directory. The full run stores these results in `verified-outcomes/` beside the independent [original experiment](../04-bench/exp8-outcomes/README.md) in `outcomes/`.

CI pins the owner files, control policies and recipient model template. For each order it compares the submitted request, the live claim at interruption, the committed row, the recovery boot and the terminal result. It rechecks both TLC logs, the argument origins, the write bound and each archived history. Seven changes to private copies of each archive must fail, including a missing pre-restart row, a missing transition graph and a lookup attributed to the original boot.

[Resumable payout](../04-bench/exp2-payout/intro/review.gamma) also requires `Resume_Recheck`. Its third history per order has two negative lookups, a late bank commit and a successful recheck. CI inspects all three snapshots of each database. It rejects three more edits that mark the waiting client terminal, insert an early debit or remove the last change of worker.

CI also builds `outcomes/cli/` from the original experiment's orders, terminal states and recipient rows. It uses the job launch order to identify each caller, even when two orders have the same amount or one order has two jobs. The public `gamma audit` command must reproduce all 23 verdicts and attribute every violation to the expected operation. To replay two expected failures, set `REPORT` to the evidence directory printed by `npm run verify`. Both commands should exit with status 1.

```sh
compiler/bin/gamma audit 04-bench/exp2-payout/intro/payout.outcomes.json "$REPORT/outcomes/cli/wrong-id.json" --json
compiler/bin/gamma audit 04-bench/exp7-pi/proposal.outcomes.json "$REPORT/outcomes/cli/pi-repeat.json" --json
```

[Graph controls](../04-bench/outcome-graph.test.mjs) run TLC on a hand-written client table. Removing a late arrival after a negative lookup leaves 42 states reachable. The [second calculation](../compiler/bin/model/outcome-graph.mjs) rejects the loss of two edges. CI repeats the comparison on each archived `Outcome.dot` using the supplied orders and saved frames.

For Pi, CI opens three copies of the armed timer database at the deadline minus one millisecond, the deadline and the deadline plus one. It requires `LeanConcat_approved`. [A second reader](verify-concat.mjs) reconstructs the left-hand sides from `origins.json` and uses its own statement of the expected text. It pins the proof template, compares each theorem and requires an axiom-free log. Four edited timer databases and two incomplete Lean archives must fail.

[Independent controls](../04-bench/outcome-controls.test.mjs) compare the audit with a small ledger oracle, the write bound with transitive closure over three-state graphs and the string comparison with evaluation on 9,360 expressions.

The evidence includes the example inputs and SQLite files. Each model assumes one authorization and the supplied recipient behavior. [The process tests](../04-bench/outcomes.test.mjs) also exercise a real worker exit and changes to a local ledger. A live service still needs trustworthy evidence from its own recipient.

## Read a result

| Question | Evidence | Boundary |
|---|---|---|
| Can a forbidden step happen? | [Model checks](../compiler/README.md#checking-a-contract) and [required rules](evidence.mjs) | `BOUNDED` covers the finite model and its assumptions. Runtime checks are reported separately. |
| Could an implementation pass by never doing useful work? | [Owner policies](policies.mjs) in `policy-*/` require reachable paths. | A check-in event can still end in a [no-show](../journal/2026-12-14-late-arrival.md). Read the end of the trace. |
| Do previous callers see the same behavior? | [Public observations](../compiler/README.md#checking-the-public-promise) in `public-*/report.json` | Finite request and reply examples. Review any change to the pinned contract or example hashes. |
| Can two clients both win? | [Composition](../compiler/README.md#checking-a-task-and-a-worker-together) in `pair-*/` and [pair inputs](pairs.mjs) | The supplied recipient model is an assumption. Required histories are also replayed through SQLite. |
| What if a request is always replaced? | [The fairness proof](../04-bench/counter-proofs/README.md#when-one-bit-is-enough) under `counter-proof/` and the [in-flight restart controls](../04-bench/attempts.test.mjs) cover cancellation. |
| How many payments can Payout request? | [Lean path proof](../04-bench/counter-proofs/README.md) on `PayoutFlow/Control.dot` under `counter-proof/` checks a maximum of five and a path reaching it. The initial payment counts. A second proof checks the owner model’s counter arithmetic, including unused inputs. |
| Are payment amounts calculated and supplied correctly? | [Lean payment proofs](../04-bench/exp4-payments/README.md#prove-the-payment-calculation) and [request proofs](../04-bench/request-proofs/README.md) | Check the generated definitions, axiom audits, actual arguments and named assumptions. A proof about a helper alone cannot establish which value was sent. |
| Does the managed worker make progress after a kill? | [Schedules and restarts](../04-bench/exp7-pi/driver/README.md#restart-matrix) archive 49 histories plus a blind retry in `managed-restarts.json`. | One worker at a time, independent SQLite recipient, scripted replies and clock. |
| Does one worker drive different applications? | [Four finite models and SQLite replay](../04-bench/exp7-pi/driver/model/README.md) under `worker/`. [The audit](worker-evidence.mjs) checks the claims, controls and agreement with the archived graph. Each `cooperation/report.json` gives the [minimal sufficient assumptions](../04-bench/exp7-pi/driver/model/README.md#whose-cooperation-is-needed) for eventual termination. | A wrong request ID survives the projection. The separate request observer catches it. |
| What is the first eligible time? | [Lean proof and five SQLite controls](../04-bench/exp7-pi/driver/model/README.md#which-deadline-should-the-worker-report) under `wake/`. | Fixed rows and local tokens. [448 recorded SQLite answers](../04-bench/exp7-pi/driver/model/README.md#can-the-query-give-lean-the-wrong-rows) add finite evidence about the translation. Alarm delivery remains outside the proof. |
| Does the compiled program recover the right record? | [Outcome evidence](verify-outcomes.mjs) in `verified-outcomes/` | The static copy and send checks range across the compiled program. The model and executions use the declared orders. |
| Did the right operation commit once? | [Payout and Pi](../04-bench/exp8-outcomes/README.md) record decisions, [a sampled TLA+ recipient](../04-bench/exp8-outcomes/README.md#can-tlc-catch-both-before-deployment), recipient histories and payment proofs under `outcomes/`. [The evidence check](outcome-evidence.mjs) rereads the recipient databases. [Controls](outcome-controls.mjs) require rejection of 18 altered copies of the archive. | Trusted orders and correlated local statements. Lean covers fixed approvals and atomic payment insertion. SQLite comparisons and recovery tests are finite. |
| Do adapters store the right value? | [First-use controls](../04-bench/exp6-first-use/verify.mjs), local database checks and independent test expectations | Actual runs cover the tested cases. Model checking a protocol cannot detect every host error. |

For a counterexample, start at the reported source line and replay the listed command. Use `--out NEW_DIR` with an unused directory to keep the full trace. Review changes to required names, formulas and fairness assumptions separately from changes to implementation. See [the missing cancellation promise](../journal/2026-12-14-an-answer-isnt-a-promise.md) and [the two-store comparison](../04-bench/generalization.md).
