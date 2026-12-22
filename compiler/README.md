# `compiler/` — The `gamma` CLI (`@gamma/cli`)

Zero-crate Rust compiler for standalone `.gamma` programs. A [task](src/task.rs) translates to an ordinary machine before checking. Both forms use the same generator, verification command and SQLite execution model. Try `npx gamma explain 04-bench/exp2-payout/tests/fixtures/transfer.gamma Paying` after building below.

## What it does

Use `gamma --help` for the command list, then `gamma verify --help` or `gamma help verify` for one command. Help works without a program or proof tools.

- **`gamma new <new-directory>`** creates a [parcel desk](starter/README.md) with a task, SQLite adapter, executable tests, outcome rule and separate policy. Use `gamma new --machine <new-directory>` for a [pickup counter](starter/machine/README.md) with event payloads and a generated client. Both refuse existing directories.

- **`gamma check <file.gamma>`** — Parses (including recursive relative `use "./lib.gamma"` imports and optional-`machine` pure library modules) and statically checks expression types (`E0110`), `where` refinements (`E0109`), `sealed type` capability firewalls (`E0503`), `linear type` flow, `Option<linear>`/`Result<linear, E>` destructuring, & read-only borrowing `if let` (`E0204`–`E0209`), closed purity (`E0101`/`E0102`), no `null` (`E0107`), `send` timeouts, arguments and automatic replies (`E0311`/`E0312`/`E0318`/`E0320`/`E0321`), total linear-preserving `migrate v1 -> v2` (`E0401`/`E0402`), state-scoped & enum-match exhaustiveness (`E0602`–`E0607`), and `contract` formulas (`E0701`, `E0704`).
- **[`gamma refine <previous.gamma> <candidate.gamma>`](#checking-equivalent-decisions)** checks identical fresh decisions, private task renames and selected scalar rewrites.
- **[`gamma compare <previous.gamma> <candidate.gamma>`](#finding-a-behavior-change)** looks for a public difference under the same generated inputs.
- **[`gamma compat <previous.gamma> <candidate.gamma> [--json]`](#comparing-releases)** — Compares the saved protocol and public declarations of two versions.
- **[`gamma lean <file.gamma> <function>`](#exporting-a-pure-function)** — Prints a pure Lean definition and safety conditions for a checked function.
- **[`gamma lean <file.gamma> --enforce External.operation`](#checking-request-rules)** exports the conjunction of matching request predicates.
- **[`gamma lean <task.gamma> --argument External.method.parameter[.field]`](#checking-an-outgoing-argument)** — Exports the selected argument at its actual task call sites.
- **`gamma explain <file.gamma> [state]`** — Prints the checked control flow, source lines, ordered external operations with parameter types, closes, destinations and entry timers. Supply a state such as `Checking` to focus on its handlers.
- **`gamma build <file.gamma> <out.ts> [--local | --runtime-import <specifier>]`** — Emits readable TypeScript (`<machine>Machine`, imported pure `fn` modules, branded `sealed type`s, `assert<Type>()` runtime refinement checks, and `sqlc`-style typed `create<Machine>(opts)` client with zero `as any`) importing from `@gamma/runtime` by default.
- **[`gamma recover <file.gamma>`](#testing-process-failure)** generates crash tests for one machine or one local task and Writer using SQLite and synthetic recipients.
- **[`gamma run <task.gamma> --db <file> --adapters <module> [--writer <writer.gamma>] [--manual]`](#running-a-service)** — Starts a compiled ticket service with local JSON lines on stdin and stdout.
- **[`gamma audit <outcomes.json> <history.json>`](#checking-an-archived-history)** compares observed commits and results with independently recorded authorizations.
- **[`gamma verify <file.gamma> --automatic`](#inspecting-an-implementation)** looks for stalled work, retired requests, unused answers and timer changes with no assertions.
- **[`gamma verify <file.gamma>`](#checking-a-contract)** runs TLC and relates its counterexample to Gamma source lines. A sibling `<file>.outcomes.json` also checks [argument copies, recipient commits and recovery](#checking-a-business-outcome).
- **`gamma tla <file.gamma> <out_dir>`** — Emits `<Module>.tla` and `<Module>.cfg` from the shared decision tree (supporting both single-send and multi-send / `Option<linear>` machines) for TLC model checking and runtime trace validation.

The [ownership tests](src/ownership_tests.rs) cover event and attempt bindings hiding a live handle. A deferred event can outlive the workflow, and a send or notification need never reach a recipient. `E0204` rejects transferring a handle through those paths. A guaranteed external handoff would require evidence beyond the command itself. Grouped handlers share one binding. `E0606` rejects inconsistent names or payload types.

Ownership follows full paths through plain records. For example, moving `s.group.first` leaves `s.group.second` available and makes the whole `s.group` unavailable. The layout is limited to 32 nested levels and 2,048 tracked components per binding. Explicitly linear records and enums remain indivisible. A consuming match on such an enum would lose the handle by inspecting its tag. A plain enum with linear case payloads can still be matched. Aliases cannot add `linear` or `sealed`.

The [decision tree](src/decision.rs) resolves each command argument to a declared parameter, each commit to a destination in the current schema and each entry to its timer. Both backends traverse the same branches. Pure expressions still refer to checked syntax. The finite projection has [known coverage limits](../ISSUES.md#verification--backends). `gamma explain` also shows the origin of named enum fields. `gamma tla` fails with `E0802` when it cannot resolve an assigned tag, including data-dependent helpers with different outcomes. `gamma explain` shows known `Some` and `None` assignments to direct optional linear fields. The same analysis follows local aliases before model generation. A direct transfer between differently named optional fields or an unknown option tag blocks export with `E0812`. Ordinary compilation remains available. Reading an explanation does not run TLC.

The TypeScript backend [reads back each emitted expression and next state](src/codegen_ts/readback.rs) against its input. [A fault in the printer](../04-bench/automatic/README.md#what-if-the-compiler-prints-a-plus) changed a final statement from 495 to 505 while every active assignment still passed its solver check. A mismatch now stops generation with the Gamma line and a compiler error. The [command check](src/codegen_ts/readback/commands.rs) also pairs each value with its parameter, including the timeout and cutoff. The [dispatch reader](src/codegen_ts/readback/control.rs) checks which handler and branch owns each rendered body. It checks local declarations, helper branches, `if let` arms and which queues and timers reach the runner. Runtime operations and owner requirements have separate checks and limitations.

[Local calls](../QUICKSTART.md#calling-a-local-writer) compile to ordered transfers. Both ends carry the same operation, response tag and structural payload signature. The host cannot implement the channel by supplying an ordinary external callback. The [compiler tests](src/local_tests.rs) check direction, arity, payload types and the emitted interface. A single-machine TLC invocation treats a local reply as an environmental input.

[Public views](../QUICKSTART.md#public-views) cover the current schema with read-only expressions. Their result types and generated functions define the supported answers. The checker detects missing and repeated cases. Generated views validate the complete return type, including nested aliases and selected variants. [A read that fails](../04-bench/automatic/integer-admission.test.mjs) leaves the stored state untouched. [View replay](bin/model/view-replay.mjs) can retry a proposal refused inside a guard. It confirms the failure by reading the actual committed state on a fresh store with the original rules. The low-level reader expects a valid input state. Compare the actual values across releases in tests.

[Keyed tasks](../QUICKSTART.md#keyed-tickets) also generate `open<Task>`. This is the application binding. Give it an authenticated scope, declared adapters, and for local calls a Writer and a synchronous evidence verifier. Use the lower-level `create<Task>` only for trusted runtime integration.

Generated helper calls use private identifiers beginning with `$fn$` and imported libraries with `$lib$`. A helper named `alloc_attempt_id` cannot accidentally invoke the runtime's attempt allocator. Consumers can still import `allocAttemptId`. JavaScript reflection sees the private function name. Overlapping public exports and a callable `then` (invoked during dynamic import) are rejected with `E0111`. See the [module controls](../04-bench/modules.test.mjs).

Generated arithmetic calls the [runtime integer operations](../runtime/src/arithmetic.ts), including inside pure functions. The parser rejects integer literals and durations outside the safe integer range. Generated pure functions also check a detached copy of each object argument and validate each result. [The library test](../04-bench/verify-cli.test.mjs) exercises this without opening a store. Compiled libraries with functions need `@gamma/runtime` or an explicit `--runtime-import`.

The [TypeScript generator](src/codegen_ts/protocol.rs) emits `machine.protocol` from the same declarations. The [runtime](../runtime/src/protocol.ts) uses it to validate values at SQLite and adapter boundaries. The [boundary tests](../04-bench/exp4-payments/boundary.test.ts) cover malformed replies, invalid nested field values and recovery across a release.

Generated `machine.source` records each explicit handler and source line, deferred inputs and timer declarations from the same decision tree. A [migration regression](../04-bench/exp4-payments/release.test.ts) uses this table to reject a pending post migrated to a lookup wait. This is a runtime check of the current handlers. For a static comparison supply both source releases to `gamma compat`.

## Build & invoke

For [your first 15 minutes](../FIRST_15_MINUTES.md) with Node 24, npm and Rust, use `npm run hello -- ../my-desk` from the checkout. Set `export PATH="$PWD/compiler/bin:$PATH"` in that shell before leaving the checkout. In any new directory, `gamma new example` generates another [independent project](starter/README.md). `cd example` and run `npm test`. Run `node --test scripts/starter.test.mjs` from the checkout with TLC installed to check the complete exercise.

`gamma build main.gamma generated.ts --local` writes a relative import of this checkout's runtime. Rebuild after moving either directory. The default package import is for installed workspace packages. Use `--runtime-import` to supply your own module specifier.

From the repository root:

```bash
cargo test --manifest-path compiler/Cargo.toml  # compiler tests only, also run by root npm test
npm run build:compiler    # runs `cargo build --release` in compiler/
npx gamma explain 04-bench/exp2-payout/payout.gamma Checking
npx gamma --version       # verifies workspace CLI wrapper (`compiler/bin/gamma`)
```

Inside any workspace package (such as `04-bench/exp1-scheduler/`), `gamma` is on `PATH` inside npm scripts (`gamma check ...`, `gamma build ...`, `gamma tla ...`).

## Required specifications

A machine or task can include one [specification](../QUICKSTART.md#a-required-specification-file). The parser accepts the same `checks` and `contract` declarations inline and in the named file. A companion adds to the program. A separate `--policy` file still has its narrower public observation rules. Verification with `--core` binds the companion text into the input identity, so even changing a comment requires new evidence.

## Running scenarios

`gamma test FILE.test.gamma [--json]` compiles the referenced program and drives the actual runner. See the [scenario language](../QUICKSTART.md#a-test-runs-particular-inputs). Status 0 means all listed orders passed, 1 gives a failing example and its source line order, and 2 means the input could not be run. Every order has a separate temporary SQLite file. The adapter supplies test answers. External effects and emitted notifications are outside these assertions. To stop an owner the runner abandons adapter calls and reopens the database. Separate runtime tests exercise process death.

## Running CI

`gamma ci FILE.gamma [--test FILE.test.gamma] [--require NAME] [--out DIR | --recheck DIR] [--json]` uses the [verification core](#the-verification-core). It requires the following evidence.

- Inline and required companion `checks`, invariants, executable witnesses and finite temporal claims. Liveness turns on TLC. External `--policy` declarations enter the same list. A pure loop module has proof obligations and no scenarios.
- Outgoing enforcement and, for a local call, the linked worker's implication for guarded replies. An external answer guard remains a runtime boundary. A machine without any required claims fails. Keep critical names pinned independently with repeated `--require` options so deleting a declaration cannot silently drop its obligation.
- One test file for the same build and optional `--peer`. The default is a sibling with the suffix `.test.gamma`. The scenario file for a pair names the caller first. Both generated digests must match.
- `--upgrade-from OLD.gamma` requires schema, frames, decisions, admission and restart samples. `--joint` requires linked flush. Use other [core options](#the-verification-core) to pin tighter bounds, additional temporal results or Lean checks.

A green run means the listed requirements held in their stated scopes. Other open or conditional questions remain visible. Use `--require calculations` for all evaluation sites. A machine with `checks` already requires those sites when present. `--out` writes a new evidence directory. Repeat the same command with `--recheck` instead to regenerate the proofs and run the scenarios again. The CLI compares the manifest, test contents and build evidence. The checkout supplies the commands and requirements.

## Checking the translation

The [decision tree](src/decision.rs) resolves command arguments,
destinations and timers once. Execution and verification both depend on
those choices. A separate [walk](src/decision/validate.rs) checks this
tree against the typed source before either backend receives it. For
example, two arguments of type `Int` can be silently interchanged by a
broken translator. The check looks up the exact parameter declaration,
checks the original label or positional index and compares the borrowed
expression with its original occurrence.

It checks each statement and branch in order, including matches,
resource closes on the same line, and the timer attached to an entry.
A disagreement stops compilation with `E0801` at the affected source.
This is an internal consistency error. Check the compiler build before
changing a valid application.

The walk starts after parsing, task translation and type checking. It
does not prove those steps, the computed projection annotations, or
the meaning each backend gives an expression. See [the compiler
experiment](../04-bench/automatic/README.md#can-a-proof-and-a-test-agree-about-the-wrong-program).
Run `cargo test --locked --manifest-path compiler/Cargo.toml decision::validate`
for the [direct controls](src/decision/validate/tests.rs).

For the scalar proof in `gamma review`, a [separate reading of the
source](src/decision/guards.rs) also recovers selected `if` conditions
and `match` alternatives. A payload must meet its refinements whenever
its alternative is present.
The [comparison](bin/model/guard-query.mjs) asks Z3 whether the solver
could select different exits or exclude an input where the original
condition evaluates. Calls to supported helpers use each function's
parameters, locals and defining module, even when the result selects
another branch. For assembled strings we compare the same computation
on both sides under consistent concatenations and constrain evaluated appends by their UTF-16 contents and lengths. The comparison assumes
neither that a provider sent the right text nor that it will accept it.
Plain aliases of `Option` and `Result` preserve the active tag and its payload. A [predicate on a record](../04-bench/automatic/README.md#where-does-the-record-rule-apply) uses its own members, including checked arithmetic, only when the enclosing value is present. A predicate on a whole sum or an unresolved call in a predicate can still leave the comparison open.
A disagreement stops review. An empty domain earns
no credit. See `evidence.currentInduction.guards` for the number of
branching handlers checked and [the experiment](../04-bench/automatic/README.md#could-a-test-be-wrong-by-one).
For [saved and outgoing fields](../04-bench/automatic/README.md#can-the-right-exit-carry-the-wrong-quote),
see `evidence.currentInduction.assignments`. Each `checked` position has an
input for the relevant source calculation and no disagreement with its
projected value. `inactive` includes paths that cannot complete that
calculation. `open` counts enumerated fields left unchecked. `unlisted` counts
destinations or operations for which the source shape was unavailable.
When `assignments.task` is true, the [comparison starts at generated checkpoints](../04-bench/automatic/README.md#what-does-a-task-comparison-start-from). [The compiler](src/task/check.rs) also checks each checkpoint against the original `await` and its handlers before discarding the task. This structural check covers the current encoding, which retains all prior wait results.
`evidence.currentInduction.viewProjection` compares [the public result](../04-bench/automatic/README.md#does-the-model-show-the-right-amount) for each transition and view. It assumes the saved fields and counts successful calculations only.
[Earlier statements](../04-bench/automatic/README.md#which-calculations-can-actually-run) can stop a branch from running. Remote timeouts and the declared constraints on a local reply can then stop the save.
For [local replies](../04-bench/automatic/README.md#who-receives-which-receipt), `evidence.currentInduction.localReplyValues` compares the item and answer with the source at each reply site. The same decision projection used for state induction and mandatory proofs keeps the values and how many sends came first. See `current/source-local-replies.smt2` for the replay. This comparison makes no decision about whether a host should accept the receipt.

The [coverage audit](../04-bench/automatic/README.md#which-projected-values-are-still-open) includes projected strings assembled from multiple pieces. Each append has a fresh value. Only a comparison that relates it to its ingredients may rely on that relationship.
These are checks of the translation on local inputs. Reaching the handler,
admitting the decision and delivering a request still need separate evidence.

## Exporting a pure function

From the repository root after building, with Lean 4.22.0 on PATH or an absolute `LEAN` path, reproduce the payment proof in a fresh directory. If you used `npm run tools:lean`, set `export LEAN="$PWD/tools/lean-4.22.0/bin/lean"` first. The [complete verification suite](../04-bench/exp4-payments/README.md#prove-the-payment-calculation) finds this local installation automatically.

```bash
app=04-bench/exp4-payments
out=$(mktemp -d)
compiler/bin/gamma lean "$app/payout.gamma" payment > "$out/Payment.lean" &&
  cat "$app/proof/Rule.lean.in" "$app/proof/Preserve.lean.in" >> "$out/Payment.lean" &&
  "${LEAN:-lean}" -DwarningAsError=true "$out/Payment.lean"
```

The [exporter](src/codegen_lean.rs) emits `Gamma.compute` and `Gamma.safe` in positional parameter order. Prove `safe` **as part of the conclusion** under an independently specified input domain. It checks input and output refinements, integer range at each intermediate step and nonnegative dividends for agreement with truncating division. A successful export alone makes no claim about the result.

The fragment includes integer and string parameters, simple integer bounds on aliases, lexical lets, local nonrecursive scalar helpers, `+`, `-`, `*`, division by a positive integer literal and a scalar or flat record result. Only string passthrough is supported. Unhandled syntax, recursion, excessive unfolding and unsupported types fail with `E0810`. The exporter uses the checked syntax and trusts the parser and translation. There is no proof of equivalence with generated TypeScript, use at a particular call site, or external side effects.

### Checking request rules

Run `compiler/bin/gamma lean 04-bench/exp5-publish/indexer.gamma --enforce Repository.apply` from the repository root after building the compiler. [The exporter](src/codegen_lean/enforce.rs) produces `Gamma.permits`, the conjunction of every `enforce` predicate on that command. It takes the immutable context, request fields in declaration order and the queue head when a rule uses it. Replies, timeouts and cutoffs are outside this projection. The output lists the source lines and targets.

[The request proofs](../04-bench/request-proofs/README.md) combine this projection with a separate mathematical model of publication and inspect the transitive assumptions of each theorem.

The fragment admits scalar and flat record inputs, field reads, equality, inequality, Boolean conjunction and disjunction, record construction for input types and string concatenation with a simple printable ASCII literal. Parameters of type `String` range over Lean strings. Numeric equality widens integers, naturals and refined types to Lean `Int`. Records include every declared field. The result describes the predicates on already typed inputs. It proves nothing about how a token was obtained or whether a predicate executes. A helper, a tail binding or any unsupported predicate in the selected group prevents the entire export (`E0815`).

### Checking each construction

The [payout](../04-bench/exp2-payout/payout.gamma) says `enforce compliance_order on Checks.run_compliance(owner, units) => owner == req && units == amount`. To check the decision before it reaches the runtime, use

```sh
compiler/bin/gamma verify 04-bench/exp2-payout/payout.gamma --require Send_compliance_order
```

For each `--require Send_NAME`, Gamma checks the corresponding `enforce NAME` on **every** construction of that remote send or local call, including retries. A machine or task may use a request field on either side of `==` and combine equalities with `&&`. The other side must resolve to a known expression of immutable machine parameters and literals. Helpers, aliases, complete records, field reads and matching arithmetic expressions are supported. The [analysis](src/verify/forward/rules.rs) follows saved values through joins and loops. A record can have known fields without being known as a whole. A `match` handler and a borrowing `if let` can read the payload of a known constructor, even after a suspension. Two `Some` values must agree on a field to keep that fact. `None` does not contribute a value. Helpers in a library resolve calls against their own imports. The analysis stops expanding large or recursive terms and cannot rely on properties of an arbitrary incoming reply.

One unmatched field, an unknown value, an operation without a construction, a queue or reply rule, or a condition outside this fragment stops the requested verification with `E0825`. For example, adding zero to one side can defeat the structural comparison. A missing rule gives `E0806`. [Tests](../04-bench/send-rules.test.mjs) compare real executions before and after a refresh and change only the retry.

The claim concerns equal **values when evaluated** on fresh instances. It assumes well-typed inputs, successful evaluation and the saved values produced by the program. It does not establish reachability, absence of arithmetic errors, correctness of a shared helper, migrations, storage or delivery. Use a witness and an independent statement of the business rule where needed. The executable checks still run. Inspect `runtimeChecks` in `report.json`. Each executable predicate has a `sendCheck` value.

| Value | What the source checker established |
|---|---|
| `matched` | The requested comparisons succeeded. Look up `Send_NAME` in `sendAgreements` for fields, expressions and source lines. |
| `not-requested` | No `--require Send_NAME` was supplied for this predicate. This says nothing about whether the checker could establish it. |
| `unverified` | A comparison was requested but the batch did not establish all requested rules. Read `diagnostics`. |

Multiple lowered sends can refer to the same line in a task. Agreement concerns source expressions and can hold even when a separate temporal property fails. Always check the overall `status` too. For existing schema 1 clients, `runtimeOnly` retains the original name, target and line of **every** executable predicate outside TLC, including those also checked in source.

### Checking an outgoing argument

A proof of `payment` uses the function's parameters. To check the order sent to the bank against the **original task inputs**, use the same business rule on a different export. Run from the root with the same prerequisites as above.

```bash
app=04-bench/exp4-payments
out=$(mktemp -d)
compiler/bin/gamma lean "$app/payout-v2.gamma" --argument Bank.post.order > "$out/Order.lean" &&
  cat "$app/proof/Rule.lean.in" "$app/proof/Preserve.lean.in" >> "$out/Order.lean" &&
  "${LEAN:-lean}" -DwarningAsError=true "$out/Order.lean"
```

The first line shows the matched edges as `L<handler>->L<send>`, including initialization, retries and local calls. Other payment selectors are `Approvals.check.order`, `Bank.lookup.order` and `Ledger.record.item.payment`. The [exporter](src/codegen_lean/argument.rs) checks every matching construction in the lowered task. It requires one uniform direct helper call, optionally inside a record literal. Arguments may depend on immutable task parameters. Missing operations or fields, nonuniform constructions, shadowed parameters, general machine branches and unsupported expressions fail with `E0811` or `E0810`.

This is a conditional guarantee about the value constructed if a selected send runs. It omits reachability, timing, serialization, other fields and adapter behavior. [The experiment](../journal/2026-12-14-which-amount.md) changes just the argument to one send.

## Reviewing a program

From the root, build the CLI and install the [verification tools](../scripts/README.md#tools). Inspection needs Node 24 and TLC. Installing Z3 adds automatic source proofs and enables additional equivalence proofs. For the sample below the third command is an intentional incompatible release. Use a fresh directory for the report.

```sh
app=04-bench/exp2-payout/intro
compiler/bin/gamma review "$app/payout.gamma" --recover --out inspection
compiler/bin/gamma review "$app/payout.gamma" "$app/review.gamma"
node --test 04-bench/automatic/review.test.mjs
```

[Corrections during a read](../04-bench/automatic/shuttle/README.md#read-a-single-program) can relate a queued quantity and the answer that follows it to the initial or latest handled count. `evidence.corrections` records the derivation. `current/correction-1.smt2` contains the first induction, comparisons and sufficiency checks. A simulated dispatch supplies the example. A rule concerns only committed steps in the listed handlers. For a queued amount, [`relations`](../04-bench/automatic/cold-store/key/README.md#compare-the-amounts-separately) checks upper and lower bounds against the latest amount and each numeric reply field. `oneOf` means the quantity equals at least one of those two numbers. False means unproved. The [extra SQLite runs](../04-bench/automatic/cold-store/key/README.md#reading-the-new-reports) under `contrasts` vary one reply field or start a new history to test these comparisons. Follow-up receipts in `trials` refer to the first history only. A [quiet reply](../04-bench/automatic/worker-pool/RESULTS.md#what-if-the-reply-queues-nothing) in `contrasts` has exactly one settled read and no new request. Its destination comes from the completed SQLite decision. It gives no value for the missing command.

A [paired replay](../04-bench/automatic/shuttle/README.md#what-fits-in-the-paired-brief) can include the complete short input history. `evidence.search.change.replyTo` records a common pending command only when both guarded executions have the same attempt and contents before the final reply. The [formatter](bin/model/paired-path.mjs) checks the replay digest and both program references. Neither the pending row nor the simulated reply proves that a service received anything.

For a short first reading, add `--brief` to either command. For example, `compiler/bin/gamma review 04-bench/exp2-payout/payout.gamma --recover --brief` can show how often the program queues a payment and what a simulated recipient recorded after restart. The [selection](bin/model/brief.mjs) normally shows up to eight lines of findings. A [computed result](../04-bench/automatic/README.md#from-the-first-input-to-the-posted-number) can use a ninth line to keep a separate saved or alarm value and one more for a concrete mismatch. With `--recover` it allows up to two extra restart findings to keep a [whole decision sequence](../04-bench/automatic/README.md#who-can-sign-or-withdraw) visible. A [read and its replies](../04-bench/automatic/README.md#does-the-exact-threshold-count) can also appear together. A [two-way event decision](../04-bench/automatic/README.md#what-exactly-triggers-the-camera) can show its tests, both exits, saved dates and request fields together. A single-file arithmetic error can include a short replay of the inputs that produced it. Longer examples tell you when earlier steps are missing. It can omit important evidence. The command still runs the same checks and keeps the same exit codes, `--out` files and `--json` output. Detailed text remains the default. See the [reading exercise](../04-bench/auto-holdout/README.md#what-did-the-short-report-leave-out).

For a [two-part allocation](../04-bench/automatic/README.md#can-i-see-the-choice-on-one-page), try `compiler/bin/gamma review 04-bench/exp13-radio/original.gamma --brief`. Follow the revisions, publication condition, fade limits, tie rule and displayed result. Optimality applies to the printed constraints. A SQLite comparison is an example. The owner decides if the constraints are right.

For [a timed choice between two totals](../04-bench/automatic/README.md#how-did-the-station-choose-that-song), `--brief` can show how corrections feed the write, what happens on a lost answer and when the screen displays a result. The summary requires complete checked cases and the same write bound across restarts.

For a single file, try `compiler/bin/gamma review 04-bench/depot/packet/baseline.gamma --decisions`. Read the [rules grouped by state](../04-bench/automatic/README.md#which-decision-produced-that-answer) to follow a caller through its tests, saved values, queued requests and public answers. A reply can have a checked destination while its other effects remain open. This mode shares the regular verdict and JSON. Use it separately from `--brief`, `--recover` and release comparison.

**Can it start?** The [guard check](../04-bench/automatic/upgrade-guards/README.md#can-the-application-pass-its-own-rules) can show that every initial path needs a request which the program's own rules always refuse. After SQLite confirms the refusal, review fails even if the two builds have a proof of equal fresh decisions. `evidence.guardDomain` separates that result from a sample rejection and from checks on later sends or replies. Use `--out` to keep the solver queries.

**Can this service call get an answer?** [Check every ordinary reply to a concrete request](../04-bench/automatic/upgrade-guards/README.md#can-any-ordinary-reply-pass-for-this-request) with `gamma review app.gamma --brief`. See `evidence.guardDomain.refusedReplies.examples` for the sent body, refused examples, solver answers and a possible separate timeout. This finding by itself leaves the verdict unchanged. Another request or a recovery action may still make progress.

**Can an accepted reply commit?** The [outbound check](../04-bench/automatic/README.md#can-a-valid-reply-still-leave-its-request-unsettled) can prove a reply cannot finish at one concrete claim. The reply passes admission, then a mandatory request fails. `evidence.blockedReplies` keeps the solver file, claim and restart trial. A confirmed finding returns `REVIEW`.

**One file.** [The driver](bin/review.mjs) runs `verify --automatic` and checks [generated executions against the graph](../04-bench/automatic/README.md#can-the-model-follow-the-real-program). `ANALYZED` (exit 0) means the inspection completed. It can show an endless loop, a lost answer or another request. The automatic model and its execution samples omit owner rules. On fresh instances, [input origins](bin/model/connections.mjs) show which values reach a request. Equal literals alone do not count as common input. A shared argument cannot establish that the recipient validated it.

**Requirements in the program.** If the last file includes invariants, liveness clauses or witnesses, `review` also runs a [separate bounded check](../04-bench/automatic/README.md#what-if-the-code-stays-the-same-and-the-contract-changes). See `evidence.currentContract`. An invariant or liveness counterexample stops a review even if executable behavior matches. An unreachable witness blocks a pass. When comparing two files the first supplies an inventory only. A change to these declarations, assumptions or fairness conditions calls for review. Reordering or moving a declaration is harmless. Logical equivalence of the formulas is outside this comparison. External owner files and sibling `.outcomes.json` files require separate verification.

[Terminal results](../04-bench/automatic/README.md#is-returned-a-public-result) follow the declaration. A task exposes its return value alongside its views. For a machine with views, an internal state named `Returned` adds no public result. A machine without views exposes its terminal state in this comparison. Lower-level callers can still inspect stored data.

[Public answers](../04-bench/automatic/README.md#what-will-the-caller-actually-see) are compared on committed states, including literal strings and Booleans selected by a returned constructor. A separate `.tag` records a visible variant such as `Some` even when the value inside is unknown. For direct copies, `projection.viewCopies` links saved fields to the actual answer on committed snapshots. See `explored.viewCopies.byRow` for sample counts. `projection.viewConstants` records direct literal fields including integers. `explored.viewConstants.byRow` counts comparisons of those literals with actual reads. Those checks can cover values outside the TLC graph. `evidence.currentExecutions.publicCoverage` lists paths, open states and mapped answers seen only in the model. A disagreement on a sampled path must replay before the report attributes it to the executable.

On completed instances, [ticket comparisons](../04-bench/automatic/README.md#do-both-clients-get-the-same-receipt) look for different answers on a common record field. `evidence.currentExecutions.ticketAnswers` tries up to three differing traces per pair of versions, for up to 64 pairs of fields, with the program's guards enabled during replay. `--recover` also checks the corresponding task's SQLite outcomes in `evidence.ticketRecovery`. A difference asks for review and leaves the verdict alone.

On each sampled decision, [saved counters](../04-bench/automatic/README.md#do-the-counters-actually-match) must agree with the same candidate path as the other fields. See `explored.savedCounters` for exact comparisons, values in the final bucket and unknowns. [Optional handles and saved enum fields](../04-bench/automatic/README.md#is-the-same-work-still-outstanding) give separate `explored.savedSlots` counts for presence and constructors. Neither establishes identity inside a handle.

For a timed write, [move the caller](../04-bench/automatic/README.md#can-the-caller-move-the-deadline) and keep its input fixed. `review --decisions` separates the cutoff equation for that handler from SQLite examples that delay a worker claim or pause before calling the adapter. See `evidence.claimContrast`.

The [event comparison](../04-bench/automatic/README.md#can-the-graph-follow-a-stock-report-with-no-paper) supplies another 216 inputs at most from checked SQLite examples. `explored.eventPaths.additionalEndings` records any new terminal states. One dispatch can replay several buffered inputs before a public read. The graph must match those steps in order. [Startup examples](../04-bench/automatic/README.md#was-the-timeout-possible-at-startup) supply at most eight more inputs from fresh stores. `explored.startPaths.additionalInitialStates` lists newly matched initial labels, even if the same state already occurred later.

Where [reply comparisons](bin/model/answer-replay.mjs) reach deeper states, the [execution check](bin/model/crosscheck.mjs) also tries those exact inputs on the generated graph. Look for `explored.replyPaths.additionalEndings` in `evidence.currentExecutions`. The first set of examples and a second search for missing reply outcomes each get up to 216 extra inputs. The checker translates each stored timer number to the corresponding active timer, checking its name, due time and position before using it. Restart histories stay separate. [The depot experiment](../04-bench/auto-holdout/supply/README.md#an-accepted-scan) shows how the same input improved three different checks.

The [execution samples](bin/model/crosscheck.mjs) spend any remaining allowance on combinations of small caller records. `evidence.currentExecutions.terminalCoverage` separates reached endings from `modeledOnly`. A missing execution can mean insufficient samples or an impossible branch left open by the model. Even a sample of every ending can miss a wrong intermediate step.

For [concatenated text](../04-bench/automatic/README.md#can-two-inputs-give-the-same-text), `evidence.currentExecutions.textAssemblies` distinguishes a field that identifies one immutable input, different accepted values giving identical text, and an open question. Inspect `samePayload` to see whether the rest of the request also matched.

[Can one token fit two amounts?](../04-bench/automatic/README.md#can-the-same-token-accompany-two-amounts) Open `evidence.currentExchanges.tokenPairs`. Two starts can supply different accepted inputs and still queue the same token and key. A proved implication covers immediate sends from one handler. [The separate write check](../04-bench/automatic/README.md#does-that-hold-on-the-fifth-payment-too) follows every issuing site including retries. In `evidence.currentExchanges.tokenWrites`, `within` compares whole payloads in one run. `across` asks whether matching records force a separate value to match in different runs. Earlier requests or the service response can differ. The proof assumes the checked source projection and Z3.

For a nested field such as `order.gross`, [the proof](../04-bench/automatic/README.md#which-payment-fields-actually-fix-the-gross-amount) can show which other projected fields suffice to fix it. See `heldFields` and the saved query. The comparison never assumes equality of the target or the record containing it.

Where a write copies a field from an answer, [two guarded runs](bin/model/authority-pairs.mjs) may show that the same exchange can precede different writes. The search holds a selected service request and reply constant. For a caller input only the input is held constant. It varies one starting argument and reports other earlier requests that differed. See `evidence.currentExecutions.authorityPairs`. These are synthetic decisions. A missing pair is inconclusive.

A [handler](../04-bench/automatic/record-conditions.test.mjs) or [helper](../04-bench/automatic/evaluation-records.test.mjs) can compare two whole records. For a direct comparison, review can follow all scalar fields, including nested records, when both shapes are fully known. The projection visits at most 128 nodes through four levels and uses at most 64 scalar fields. A list or another unsupported member keeps this comparison open. The caller still has to satisfy every argument check.

A terminal calculation can also have [`inputEffects`](../04-bench/automatic/README.md#what-if-i-change-only-the-number-of-kits). The solver compares two copies of the decision. A field whose independent variation cannot affect completion or terminal data has a proof and two committed runs. Changes are shown by example. A missing field is inconclusive.

When an output label follows one numerical result, [`bands`](../04-bench/automatic/README.md#can-a-short-mix-count-as-ready) gives the tested ranges in a terminal calculation. For instance `-1 to 0 → "Ready"`. The proof checks both directions for actual results. Some numbers in a range may never occur.

A terminal decision can have a [proved allocation](../04-bench/automatic/README.md#could-any-other-pair-do-better). Read the constraints, target, tie break and optional remainder under `split` in the event cell. The proof uses two arbitrary competing integers. Changing a limit can change the statement that holds. A `comparison` on an example shows a concrete disagreement with a possible bound or remainder. The numbers are from the stored decision. Treat the suggested comparison as a question for review.

The [inductive search](../04-bench/automatic/README.md#how-can-a-weaker-bound-survive) shares a premise within one solver round. It keeps weaker bounds among the questions even if a stronger one is still being considered. See `stats.unresolved` for candidates dropped without an answer.

The full review can [exercise each literal result](../04-bench/automatic/README.md#did-we-actually-get-each-answer) of a computed terminal label. A proof about a possible saved state and a complete execution reaching it are separate results.

For [shared calculations](../04-bench/automatic/README.md#why-did-this-publication-run-long), `--decisions` names intermediate results once. [Long expressions](../04-bench/automatic/README.md#when-should-an-explanation-keep-the-local-names) can use the same layout even if the inline version fits. Each displayed equation has its own comparison with the original term inside the event proof. The SQLite replay recomputes the results using integer arithmetic. The [ordered reply checker](../04-bench/parallel-replies/README.md) validates the names map separately. Names never decide which routes it examines.

For a [conditional record update](../04-bench/automatic/README.md#which-version-did-the-update-keep), `--decisions` can show which version wins, any fields that stay behind and the comparison that selects the source. A reversed order of tests can produce the same line.

The [checked decision model](../04-bench/automatic/README.md#which-fields-does-a-validated-event-expose) can use members of a record alias. Parent predicates on caller data apply only under the relevant constructor. The general primitive domain still permits invalid combinations.

[Which branches did the solver receive?](../04-bench/automatic/README.md#did-every-branch-reach-the-proof) A second traversal of the lowered decisions must agree with the solver input on handlers, exits and request structure. A mismatch prevents that projection from supporting a proof. This checks coverage separately from the meanings of the expressions. Before proving caller matches, quantities or dispatch dates, Gamma also checks that this projection still contains the same terms and effects.

With Z3 on PATH, [source induction](../04-bench/automatic/README.md#what-stays-true-across-any-number-of-steps) also checks what remains true over successful fresh steps, independently of the finite graph. For example, Gamma can prove that `attempts` equals the number of payments queued. Inspect `evidence.currentInduction` for facts by state, omitted expressions and any assumption about reply dispatch. Replay `z3 inspection/current/induction.smt2` and expect `sat` then `unsat`. A missing solver or exhausted budget leaves this part unverified. Losing a proof can trigger a comparison finding without proving a violation. [Numeric candidates](../04-bench/automatic/numeric-thresholds.test.mjs) include signed bounds, shifted values and comparisons between fields. Check `stats.thresholds` for missed suggestions. Even a proven limit can be out of reach for callers.

[Match analysis](../04-bench/automatic/README.md#which-arm-supplied-the-value) follows selected `Option` and `Result` constructors and their bindings. In JSON, `#isSome` and `#isOk` are Boolean tests. `#Some`, `#Ok` and `#Err` read the indicated payload. A condition using such a payload must prove all the enclosing tags select it. These paths belong to the proof report only.

[When do two amounts differ?](../04-bench/automatic/README.md#did-the-two-services-see-the-same-amount) `evidence.currentExchanges.requestConditions` can give the exact input condition for direct integer copies and constants across all queue sites in a fresh instance. Gamma still needs a requirement to decide if the difference is acceptable.

[A saved number and an actual retry](../04-bench/automatic/README.md#what-does-the-retry-counter-count) can tell different stories. `evidence.afterRead.retryCounts` compares a handler’s numerical condition with the bound inferred from the rest of the program and records the writes, clocks and saved values from a fresh SQLite execution.

[Eligible attempts](../04-bench/automatic/handoff/README.md#how-many-attempts-can-leave-the-worker) can be bounded even if late requests keep getting queued. See `evidence.currentCutoffs.eligible`. The strict handoff gate needs a dispatch clock no earlier than the queue time. For fresh instances the [ordered-clock option](../runtime/README.md#ordering-decisions-and-deadline-checks) refuses a regression instead of trusting that comparison. A refusal can delay recovery. The bound concerns distinct write attempts, with the standard runner pumping after commit. The adapter can make further calls.

[A deadline and a minimum retry delay](../04-bench/automatic/README.md#does-the-deadline-limit-retries-if-the-counter-breaks) can still bound the number of queues after a broken counter. See `evidence.currentCutoffs.elapsed` for the timer paths, inclusive or strict deadline and required clock behavior. The short report prefers a stronger unconditional bound when available.

[Repetition checks](../04-bench/automatic/README.md#can-the-handler-keep-running) use saved integers and control flow to exclude routes that cannot recur forever. For example, the payout retry increments its counter only while the old value is at most four. Inspect `evidence.currentInduction.ranking` for the scope, assumptions, remaining routes and proof digest. When exported, run `z3 inspection/current/ranking.smt2` after the named induction certificate and expect `unsat`. Even a proof that handlers stop committing permits an endless wait.

[Missing answers](../04-bench/automatic/README.md#what-must-go-missing-for-handlers-to-run-forever) appear under `ranking.absence`. If handlers keep committing, at least one listed group must eventually stop matching, even though its operation keeps recurring in that state. Each number bounds matching responses on any successful prefix. Check `level` for caller and request accounting assumptions. No provider promise is assumed.

[Outstanding work](../04-bench/automatic/README.md#if-handlers-stop-where-can-the-instance-be) is a second, independent question. The proof follows the minimum live work after each successful decision. Only requests with handlers for **all** replies count. See `evidence.currentExecutions.liveWork` for alternative delivery conditions, caller waits and coverage. With `--out inspection` run `z3 inspection/current/live-work.smt2` and expect `unsat`. The file checks preservation of that minimum across decisions. Combining it with a finite handler count requires eventual successful handling on the selected routes. It cannot prove a provider answers, a clock advances or a transaction commits.

[Which call can move it?](../04-bench/automatic/README.md#which-call-would-actually-work) When `evidence.callerStrategies` is proved, the report gives a possible call for each fresh idle state. Follow the field and timing conditions. Check whether the action finishes the instance, starts work or only moves to another wait. One input can have several proved outcomes. The search tries up to 128 groups of assignments. Each solver call has a separate timeout. Synthetic values exercise the protocol and establish no authority to act.

[Caller limits](../04-bench/automatic/README.md#what-happens-after-the-largest-notice) check whether a valid input can put the machine in a wait no caller can leave. A witnessed wait may still accept calls and update data.

[Outside a closed wait](../04-bench/automatic/README.md#what-works-below-the-limit), `callerExits.rows[].otherwise` can give a sufficient single call for every idle checkpoint satisfying the displayed comparison. A separate proof and a SQLite execution support it. Sending and completing the work remain separate.

A handler can also refuse every call. A [caller wait](../04-bench/automatic/README.md#can-the-caller-get-out-of-this-wait) in `liveWork.callerExits` can include an actual idle SQLite snapshot and a proof covering all future calls. A `closed` example cannot change the state tag, queue a request or start a timer by caller input alone. The program can still update fields and emit notifications. [A wider proof](../04-bench/automatic/README.md#which-other-orders-are-stuck-for-the-same-reason) in `closed.wider` can identify a whole class, such as every odd amount once idle at this wait. A [relationship between fields](../04-bench/automatic/README.md#what-if-the-amounts-keep-moving) in `closed.relation` can explain why repeated calls never make the total sufficient. Replay `closed.proof.file` with Z3 and check each answer in `closed.proof.expected`. A [closed group](../04-bench/automatic/README.md#can-several-waits-form-a-trap) in `callerExits.cycle` has its own replayable proof. Compare `sample.trace` with `exit.trace` to see how different starting data let a caller out.

[Timer comparisons](../04-bench/automatic/README.md#when-is-the-timer-due) relate active due dates to saved instants. See `evidence.currentTimers` and `previousTimers`. A difference can be intentional. Replay `z3 inspection/current/timer-alignment.smt2` when present and compare with `proof.expected` in that report. A timer may be delivered after its due date. [Caller choices](../04-bench/automatic/README.md#who-wins-after-the-deadline) before, at and after the saved instant appear under `currentBoundaries` and `previousBoundaries`. In `timer-boundaries.smt2` each check addresses one potential next tag. The sampled orders compare actual outcomes. Use `alignmentTrace` to find the prefix in the matching timer report.

[Views and migration](../04-bench/automatic/README.md#could-reading-an-old-value-fail) use declared inputs, including valid values the current program never saves. See `evidence.currentInduction.snapshotEvaluation`. When a proof is present, run `z3 inspection/current/snapshot-evaluations.smt2` and expect `unsat`. These questions cover evaluation of selected expressions. A change to a public answer or to the meaning of a stored order is a separate comparison.

[Validated caller numbers](../04-bench/automatic/README.md#could-a-saved-track-have-zero-duration) can sharpen state induction. CI checks that each additional premise follows from input validation. The premise applies to a fresh event or deferred caller replay under the generated protocol. A saved bound still needs a proof from every way to create or update that state.

Look under `evidence.currentEvaluations` in `review --json` for the [decision check summary](bin/model/evaluation-summary.mjs). A proof after admission depends on the earlier executable rule. A failure outside SQLite's attempt capacity still requires a limit on the store. Clock and string margins stay conditional. A proof applies only to the listed checks.

[Expression checks](../04-bench/automatic/README.md#can-this-expression-fail) use facts available **before** selected calculations run. See `evidence.currentInduction.evaluation.sites`. Where there are proved, conditional or unreachable rows, replay `z3 inspection/current/evaluations.smt2` after the named induction proof and expect `unsat`. A clock margin is a condition on the decision time. A [string margin](../04-bench/automatic/evaluation-text.test.mjs) gives the maximum length allowed for each input string, in UTF-16 units. Both can apply at once. [Checks at the destination](../04-bench/automatic/evaluation-validators.test.mjs) include refined values carried inside records and active optional results, even after editing a draft. An unresolved site might be unreachable. If `requiresQueued` is present, failure of that expression requires at least that many earlier requests queued in this fresh instance. A separate check in the same certificate rejects smaller counts. [Computed matches](../04-bench/automatic/README.md#what-if-the-match-is-inside-a-calculation) can include a supported helper returning `Option` or `Result`. Only the selected arm runs, but evaluating an unused argument can still fail. An opaque text comparison can leave a helper's choice open while the [selected payload](../04-bench/automatic/evaluation-projections.test.mjs) still has checkable fields. [Nested records](../04-bench/automatic/evaluation-records.test.mjs) can supply values through depth four. A known named constructor checks its payload, even when the tool cannot follow its tag through a later handler.

For a [read after a successful commit](../04-bench/automatic/README.md#can-a-customer-read-a-completed-ticket), inspect `evidence.currentViews` or `previousViews`. `FAILED` can mean the transaction committed and a public view on the saved state threw an error. Review reports the view, inputs and failure separately from a decision that rolled back. The [fresh read proof](../04-bench/automatic/README.md#which-values-can-a-fresh-run-store) in `currentViews.safety` or `previousViews.safety` checks every incoming route. A formula can be safe after fresh decisions even when arbitrary stored inputs defeat the separate view check. A proof marked `requiresStartGuards` also depends on [executable startup rules](../04-bench/automatic/README.md#can-a-check-at-startup-protect-a-later-read). Run `z3` on the listed file to check both answers.

A [whole-record refinement](../04-bench/automatic/README.md#does-the-whole-record-meet-the-promise) can compare direct fields, even when the value comes through a local binding, update, option, helper or task resume. The checker keeps member constraints and inherited predicates. It can use a validated record at the root of a fresh view input.

A [validated state](../04-bench/automatic/README.md#what-did-the-store-check-before-commit) can protect a fresh read even when the exact assignment is unknown. The `committed` predicate records supported conditions on fields checked before storage, including inherited scalar bounds and present option payloads. Neither the raw snapshot check nor the check of an earlier computation uses this later success. Review groups five or more successful type checks on the same view. Calculations and additional guard requirements keep their own lines. See `evidence.currentViews.safety.checks` for each field and proof.

[Excluded reply exits](../04-bench/automatic/README.md#which-reply-exits-are-impossible) appear under `claim.fresh.admission` in `evidence.remoteRules`. An exit that accepts typed values but fails the exchange check for every issuing site is labelled with its guard and line. That exclusion is specific to this reply on fresh instances.

[Follow-up requests](../04-bench/automatic/README.md#can-a-reply-pass-and-still-produce-a-rejected-command) appear in `evidence.followupAdmission`. On fresh instances the full review identifies ordinary reply handlers whose active sends pass all payload checks and request guards, assuming the reply passed its own checks and the arguments evaluate. For a local call this covers the subject passed to the Writer. For [a Writer answering one caller](../04-bench/automatic/README.md#which-caller-owns-the-next-write) it can prove that a second caller exists on the sending path and check the request against that caller. Assignment, Writer startup and nested caller decisions are checked in fresh SQLite examples. Open cases have a reason.

[Checks after admission](../04-bench/automatic/README.md#which-earlier-guards-protect-this-calculation) can use the immutable arguments from a successful launch and the checks on the reply currently being handled. They only protect calculations that run later. When the rule reads the original request, [all possible issuing decisions](bin/model/request-alternatives.mjs) can contribute. Each decision has its own earlier state, clock and event. Only its immutable arguments and request body connect it to this reply. Look under `currentExpressions.afterAdmission` and `replies.sites[].requests`. For [public reads after commit](../04-bench/automatic/README.md#can-an-accepted-reply-leave-an-unreadable-result), see `currentViews.safety.checks[].proof`. The extra assumptions appear as `requiresStartGuards` and `replyEvents`. A fresh write may satisfy a stronger condition than an arbitrary stored value.

When a calculation might fail, a single-file review also asks [whether the first state has a working exit](../04-bench/automatic/README.md#can-any-decision-leave-the-first-state). Look for `evidence.openingExits.closed`. A counter that takes steps of three can skip a value that a simple upper bound permits. Where available, `closed.residues` records the proved remainder. Both source and decision checks must rule out all exits, and SQLite must accept a launch. A later hypothetical input can illustrate the arithmetic without a replay to that point. The brief leads with this result and omits bounds that would only apply if the command could be queued.

For unresolved expressions the [path search](../04-bench/automatic/README.md#can-the-solver-find-a-failing-input) solves for starting arguments and later events together. A matching failure in generated decisions and guarded SQLite stops the job. Inspect `evidence.currentExpressions` and `previousExpressions` where present. On a run with no caller events after launch, `deadlines` can follow a [single timer or unanswered read](../04-bench/automatic/forced-timer.test.mjs) at exact due times even beyond 30 days. It stops at competing work or the remaining budget. The listed source site guided the search. The error could occur earlier on the same step. This check can produce evidence even without a TLC graph. When a comparison assembles text, `withText` records a separate bounded attempt using pieces of a literal. The [timer example](../04-bench/automatic/evaluation-text.test.mjs) reaches a terminal state in the control model and repeatedly rolls back on a valid input in SQLite.

The [prerequisites](../04-bench/automatic/README.md#which-conditions-must-hold-at-this-point) in that evidence apply to one state and event. In payout, both routes from cleanup to `Cancelled` require the [saved choice](../04-bench/automatic/README.md#which-destination-did-we-save) `ToCancelled`. A match can use fields only on the selected alternative. In `Matching on Count → Inventory.post`, `Count.units = saved.units` means every successful post by that handler uses an input that agrees with the stored count. The post could still send a different quantity. The [outgoing equations](../04-bench/automatic/README.md#what-did-we-actually-send) in `evidence.currentInduction.outgoing` address that question separately. A handler row applies to one state and event. An operation row applies to every issue of that operation. A [direct equality between two arguments](../04-bench/automatic/README.md#did-we-send-the-same-value-twice) can also appear in `--brief`. When present, check `outgoing.smt2` after `induction.smt2` and expect `unsat`. A change in proof coverage can also add or remove a comparison finding.

[A balance](../04-bench/automatic/README.md#does-the-balance-subtract-every-reading) can be the original allowance minus every accepted reading, just the latest reading, or the requested amounts. `evidence.currentInduction.replyTotals` names the counted step and fields. The proof checks every committed step from a fresh start. The generated example on a repeated step is separate. The claim concerns the reported values.

When replies both add and subtract, [the headset desk](../04-bench/automatic/headsets/README.md) illustrates `evidence.currentInduction.replyBalances`. A balance can be split across two saved numbers. Rerun `z3 current/reply-balances.smt2` in the saved report. The [execution check](bin/model/reply-balance-audit.mjs) separately tracks each reported change over actual prefixes and checks what is stored while a reply is outstanding. The arithmetic and the upper limit are separate claims. The [short example](../04-bench/automatic/headsets/README.md#which-changes-did-the-generated-runs-exercise) requires a single history with positive changes in both directions. Neither establishes how many units physically left the locker. A [pair of histories](../04-bench/automatic/headsets/README.md#when-can-the-desk-no-longer-recover-the-previous-number) in `evidence.balanceContrast` can show when a previous display disappears from all seven checked tables.

[Archived total and balance checks](bin/model/reply-certificate.mjs) bind the exact equations and source answers to the first line of the solver script. Regenerate older reports. Rereading an archive checks the digests and marker. Rerun Z3 separately to recheck the queries. A standalone JSON report cannot check the corresponding files.

Numbers on requests can have [bounds and divisibility checks](../04-bench/automatic/README.md#how-much-can-we-send) in `evidence.currentInduction.requestLimits`. They can depend on earlier inputs that the program no longer stores. The last handled reading wins. The short report can show the proved margin beside a pair of differing outcomes. A margin need not be tight. The checks apply to successful decisions from validated fresh starts. Inspect `request-history.smt2` and `request-limits.smt2` under `current` in the evidence directory.

[Comparing releases](../04-bench/automatic/README.md#did-we-lose-a-limit-in-the-edit) can ask about an earlier margin or multiple again, even when its literal disappeared. `evidence.recheckedRequestLimits` holds the new proofs. Losing a derivation alone cannot establish changed behavior.

[A worker audit](../04-bench/automatic/README.md#does-the-limit-still-match-after-a-restart) can compare those limits with committed decisions before and after a kill. `evidence.recoveryRequestLimits` lists observed comparisons and skipped facts. It currently covers a single machine without a local peer.

With `gamma review file.gamma --recover`, [recovery samples](../04-bench/automatic/README.md#does-the-request-survive-restart) also check operation-wide equations against actual queued data, adapter arguments and attributable simulated recipient rows. See `evidence.recoveryEquations` for counts, gaps and the first disagreement. A mismatch fails review. An equation that depends on one specific handler might have no counterpart in a later snapshot.

[Reply data](src/verify/forward/reply_data.rs) can also go unused. `requestSources.replyData.onlyCopies` lists a handled reply whose value reaches no condition, effect or declared view. The source check follows direct aliases and same-typed whole copies through states. An opaque use can suppress a finding. A reply tag, owner guard, stored value or migration can still matter, and the handler may never run. See [the printer examples](../04-bench/automatic/reply-data.test.mjs).

`requestSources.replyData.unusedFields` also lists [top-level fields](../04-bench/automatic/reply-fields.test.mjs) on partly read replies and fully unused inline records. It follows aliases through simple copies. A possible use of the entire value, including a helper call, suppresses a finding. Even a reference in an unreachable branch counts. The review names separate `enforce` rules on the same answer when available from the compiled execution. Read each rule to see which fields it actually checks.

A [reply and its result](../04-bench/automatic/README.md#what-does-a-refused-reply-return) can have an exact relationship. `evidence.currentExecutions.replyDecisions` checks the terminal state or returned constructor for each combination of modeled reply flags. Even when all the implications are proved, a separate owner rule decides which answer ought to follow a refusal.

[A later write](../04-bench/automatic/README.md#can-a-booking-follow-a-refusal) may follow a refusal if the program can start a new round. `afterInput.immediate` excludes a write only on the current decision. `earlierWrite` asks whether an older request survived.

[Exchange checks](../04-bench/automatic/README.md#what-does-one-answer-determine) ask which write fields must agree in two runs if both queue the write in response to a particular input or in a later decision. When a write is hard to reach, [a later receipt](../04-bench/automatic/README.md#can-a-later-reply-help-us-find-the-original-send) can suggest inputs for a new, independent exchange replay. An [earlier pending request](../04-bench/automatic/README.md#when-did-we-queue-that-order) can still reach the adapter first. Look for `earlierWrite` on each row. `excluded` covers only pending work on that route and instance. `observed` includes the pending rows and actual scripted calls. When the two handoffs start at different times, `example.timing` shows how a sibling can time out and queue a retry before the selected answer. An already dispatched request can still finish later. Exchange comparisons fix the handled caller payload or the earlier request body and its reply, in the same state. A [repeated caller input](../04-bench/automatic/README.md#which-approval-are-we-holding-fixed) carries an `anchor` pointing to the particular matching occurrence. Check whether the write was queued then or later. Look for `evidence.currentExchanges`. A [Writer example](../04-bench/automatic/README.md#what-can-a-writer-do-with-one-answer) uses one or two real callers. When it follows a second item, the sample verifier accepts an exact reply to a request carrying the first subject. Review the two caller histories before treating a difference as an error. A row with `scope: "same-decision"` applies only to new writes queued immediately. Its broader companion can include retries or later items. `determined` means a scalar implication with a confirmed example. `conditional` adds the same key or the same starting arguments. `varies` gives two real SQLite runs with hypothetical replies. `open` leaves the question unresolved. A disagreement between a claimed implication and an execution fails review. Different writes can be intentional. Run `z3 current/exchanges.smt2` in a review archive and compare the lines against `proof.expected`. Keeping a field fixed across runs does not show that the later value is the right one.

[Changing the start](../04-bench/automatic/README.md#does-the-answer-depend-on-the-starting-values) can vary a request field even when callers with the same start always agree. In `currentExchanges` a field can have both `status: "varies"` and `determinedBy: "sameStart"`. Read both columns.

[One count can precede different totals](../04-bench/automatic/README.md#can-the-same-count-precede-two-different-totals). An input can be handled again before the write. The report distinguishes identical prefixes from examples where only the selected exchange has to match. It can also prove that a value stays fixed through later sends.

Some equalities come from [following exact expressions](bin/model/exchange-terms.mjs) through the saved fields and every send. For these, `fields[].derivation` records the expression, source lines and, where applicable, the earlier request field or the reason this occurrence is unique. The Z3 file covers the separate scalar comparison, including [removing a shared prefix or suffix](../04-bench/automatic/README.md#what-follows-from-accepting-the-input). `startChecks` records the starting fields that must agree if both writes occur, before assuming that the runs have equal keys. A `sameStart` or `sameKey` entry includes a further assumption.

[Payout with an amount check](../04-bench/automatic/README.md#would-checking-the-amount-suffice) demonstrates the difference between comparing the same accepted input and trusting that input. The search can construct an example label from a string comparison in the program and try it through the ordinary runner. Changing a search hint cannot establish an equality.

When a write lacks a replay, [an inductive check](../04-bench/automatic/README.md#can-a-failed-check-still-lead-to-payment) may rule it out. For example, a failed budget check precludes any new bank payment in that fresh instance. The proof follows outstanding calls as well as state tags. See `currentExchanges.afterInput` and `after-input.smt2`. An inconclusive search leaves the row open.

For the values **within one run**, see [`recordChecks`](../04-bench/automatic/README.md#did-the-write-keep-the-same-order) in an exchange row. A unique declared record type on both requests suggests a comparison. Each listed field gets its own question. `equal` covers the selected request and every listed newly queued write on successful source paths. `differs` comes with a matching execution in `recordTraces`. `open` means neither was established. This check can expose a deterministic change. `otherRecordDifferences` can expose a sampled difference in an unprojected field, without proving anything about other runs. A new amount could also be intentional.

[Crossed fields](bin/model/crossed-fields.mjs) can appear within a single run. If a write uses a reply and both requests carry the same named record, the check looks for a field taken directly from a different slot of that record. It requires unambiguous input paths and different observed values. `operation ← payee` means the later operation field uses the earlier payee. A reversal can be intentional.

For a deadlock on the last file, [the replay](bin/model/deadlock-replay.mjs) searches for typed inputs, then runs the ordinary build with executable guards on a disposable SQLite database. For a deadlock, `FAILED` requires a confirmed unfinished instance with no live requests, timers, deferred inputs or usable callers. A full model queue can still admit inputs in SQLite. An unconfirmed path blocks a clean review (`UNVERIFIED` if there is no other finding). The original `verify --automatic` result stays in the evidence. This search cannot establish the exact data branch taken or whether a real service would issue the reply.

After a missed replay, [`deadlock.pathCheck`](../04-bench/automatic/README.md#can-the-instance-actually-get-stuck) can explain why the state is unreachable, why this event sequence cannot reach it, or why work would still remain. It can also suggest new inputs and later timer firings for a fresh run. Only a confirmed SQLite stop counts as a failure here. On a single program, [other checked histories](../04-bench/automatic/README.md#can-a-false-model-path-conceal-a-real-stop) can independently establish a stop. These appear in `evidence.eventStops`. The original `deadlock` record still reports the result for the model path.

[Outstanding requests](../04-bench/automatic/README.md#can-two-replies-leave-an-empty-queue) count separately even when their operations have the same name. A supplementary proof in `evidence.workExclusion` can rule out an empty queue after every successful decision while unfinished. If the result lists a caller instead, the handler can still refuse the input. Neither finding promises completion.

When [a service loop](../04-bench/automatic/README.md#which-loops-actually-repeated) survives the extra progress assumptions, `evidence.recurrence` tries two turns on SQLite. It shows the path to the first repeat, the replies supplied and three boundaries with advancing attempt IDs and equal live data. The clock stays fixed during the turns. Where [`iteration.status` is `proved`](../04-bench/automatic/README.md#can-it-repeat-again), the same decision cycle can repeat any number of times with fresh request IDs, changing clocks and the recorded replies. This relies on an independent check that these handlers cannot inspect the clock or a fresh ID. The real recipient can give a different answer. An open iteration leaves only the finite evidence. [Adjusted starts and periods](../04-bench/automatic/README.md#what-if-the-graph-suggests-the-wrong-period) must pass both checks before publication.

[The same receipt on two paths](../04-bench/automatic/README.md#can-a-recovered-receipt-change-the-answer) can lead to different published answers. In `evidence.receiptPaths` a matched read follows a timeout, and the two runs have the same recorded write. A lookup can use [two fields inside a larger command](../04-bench/auto-holdout/radio/README.md#same-station-after-a-timeout) when the source proves both copies and the concrete values match. When available, a control shows which answer changed with one field, including a field of a request nested inside the receipt. A difference is a question for the owner. A replay error leaves the check unverified.

If a caller leaves an idle state and a timer is the only work left, [what happens next?](../04-bench/automatic/README.md#if-i-leave-now-what-happens-next) Review checks uniform routes through successive timer handlers and replays on-time firing in SQLite. The conclusion assumes the named timers commit next. Wall-clock delay can change the actual completion time.

[Does the previous answer still count?](../04-bench/automatic/README.md#can-a-caller-discard-an-answer-that-arrived-on-time) In `evidence.currentExecutions.restartReads` an ordinary caller keeps or replaces live reads. Review checks the earlier replies in SQLite with time still left. A separate source check covers replacement on every successful route of that handler.

[Which quote determined the booking?](../04-bench/automatic/README.md#does-a-saved-reply-still-change-the-next-decision) In `evidence.readInfluence` four fresh SQLite runs vary one earlier and one new answer independently. The same requests must occur in each run. The short report can show an earlier answer changing a result. Equal examples leave other inputs open.

[Does a second write reach the adapter?](../04-bench/automatic/README.md#did-the-retry-reach-the-adapter) Single-file review can replay timeout and worker replacement even if the program never asks for a receipt. It records a second handoff separately from a request that expires in SQLite. See `evidence.retryHandoffs`.

After a lookup, can the caller [ask again](../04-bench/automatic/README.md#can-the-caller-still-check-again)? Review can show `Missing → Unconfirmed` followed by `CheckAgain → Album.find → Found → Ready (final)`. It checks real SQLite handoffs against simulated service replies. A later receipt is tried only for the same operation and arguments. See `evidence.afterRead` for histories and bounds.

A [recorded write](../04-bench/automatic/receipt-actions.test.mjs) can lead to a lookup on timeout and a terminal decision on restart, or vice versa. Both review formats can show the different actions even when a comparison of the two receipts is impossible. The two examples must agree through the write and its recording.

When that pair finishes, `receiptPaths.agreement` asks a stronger question. For any starting data in the named state, if those same routes both finish with the same receipt, do they store the same terminal tag and value? Clocks can differ. For a named alternative such as `Paid(details)` returned directly or selected by an `if` expression, [the comparison](../04-bench/automatic/receipt-variants.test.mjs) checks the selected tag and its entire payload, including fields absent from public views. `evidence.reopenedReceipts` tries that comparison again on a new SQLite owner after a claimed write, requiring an actual `UncertainCrash` and a separate proof. Terminal text built from the same pieces in the same order can agree even after recovery, including [regrouping and empty literals](../04-bench/automatic/receipt-study/README.md#how-do-we-test-the-display-proof). The query makes no assumption that two different inputs to concatenation produce different text. A proof concerns only those paths through the named lookup state. It does not establish when they finish, which receipt a service owes or whether effects agree. For an open comparison Gamma can ask the solver for a different receipt or delivery time and replay it in SQLite. See the [replayable queries](../04-bench/automatic/README.md#when-do-the-two-answers-always-agree).

A [cycle with a timer](../04-bench/automatic/README.md#what-if-each-answer-schedules-a-timer) can also repeat even when the service answers. `evidence.recurrence.timed` marks two observed turns. See `timedIteration` for the separate conditional proof. It covers decisions with one live alarm or request under immediate replies and punctual timers. This proof uses the generated decisions and sits outside the Lean replay.

[Full timeout retries](../04-bench/automatic/README.md#what-if-every-call-takes-the-full-timeout) are separate from ordinary answers. In `evidence.timeoutLoops` inspect the reachable request, elapsed times, attempt IDs and proof. If a timer pump may already have dispatched the first request, `sample.initialTimeoutSteps` counts the extra steps taken to reach a pending retry before both comparisons. A proved repeat means **if** each call times out and progress otherwise continues, a cycle of up to four requests restores the same work. A local Writer requires an actual assigned caller whose queued record stays fixed. This is compatible with termination under an assumption of eventual answers.

If a request or ending needs multiple handled submissions of one kind, [a SQLite sample](bin/model/repeated-caller.mjs) tries the same caller data with fresh event IDs. It repeats the original ID too. See `evidence.repeatedCallers` for the distinction between a second submission and a redelivery. A repeated submission can be intentional.

[Timer renewal](../04-bench/automatic/README.md#can-a-caller-keep-resetting-a-timer) checks whether callers can keep moving a timer while the state name stays the same. Look in `evidence.currentRenewals` for a latest date, a bound on resets or a repeatable caller schedule. For [intervening work](../04-bench/automatic/README.md#can-a-reply-or-intervening-step-rearm-a-timer), `evidence.currentTimerPaths` includes returns through other states, replies, deferred events and their effect on sibling requests. A [repeatable sequence of replies](../04-bench/automatic/README.md#can-replies-keep-postponing-an-alarm) in `timers[].repeat` can postpone the alarm even if the caller check found no reset. A scheduled timer still needs a worker.

If a write has a cutoff and carries several dates, [single-file review](../04-bench/automatic/README.md#which-date-stops-dispatch) can compare the cutoff to each date and to the earliest and latest. Look for `evidence.requestDates`. A simulated delay after the worker claims the write can expose a handoff both at a date on the request and strictly between that date and the cutoff. Each time needs a separate run.

[Choosing between two labels](../04-bench/automatic/README.md#what-decides-the-label-on-a-request) can depend on a flag and a size limit. Review can prove the rule for a request field on commit and show SQLite examples that change just one input at a time.

[Keeping the issued value on screen](../04-bench/automatic/README.md#does-the-screen-keep-the-queued-amount) relates one queued field to the pending and final public reads. `evidence.displayCarry` records literal exceptions, caller actions and the Z3 and SQLite checks.

[Optional public fields](../04-bench/automatic/README.md#can-a-saved-zero-disappear) report presence and the payload on successful reads. They cover literals, saved values, integer offsets and explicit comparisons with an integer literal. See `evidence.displayOptions`. A read can succeed with `Some(0)` even when the host prints nothing.

[Public fields after replies](../04-bench/automatic/README.md#which-value-did-the-ticket-screen-show) compare direct reads of terminal data with the reply, starting inputs and prior state. `evidence.displayFields` contains two SQLite examples and a check of every assignment for the reported transition.

[After completion](../04-bench/automatic/README.md#can-a-caller-recognize-the-last-answer), `evidence.finalReads` names the views that remain stable in this build under the managed store rules. Look for `visibility` to see if a caller can tell from a field that work has finished. A stable value can also appear while work is pending.

[Whole public reads](../04-bench/automatic/README.md#can-the-entire-public-response-be-read) check every arm of a view on fresh validated data, including argument, intermediate and result checks. `evidence.readSafety` records the proof or the missing step for each arm. [Conditional text](../04-bench/automatic/README.md#is-the-ticket-actually-displayed) can select a stored string or literal and use its equality to guard a calculation. [Value expressions](../04-bench/automatic/README.md#which-values-are-on-the-screen) show the entire result in each state and compare it with a fresh generated read. The probes can include unreachable data. A field equation alone can survive a broken calculation in a different field.

[All numeric inputs](../04-bench/automatic/README.md#which-numbers-can-a-caller-submit) are counted in `evidence.inputRanges` for supported wire schemas. An event field can have an exact range even if the event is ignored. A `#` path needs the named variant. Other fields must be valid. For a [refined record](../04-bench/automatic/README.md#can-one-field-vary-independently), the same intervals must work with every valid choice of siblings. The detailed review separates unsupported paths from solver results.

[Integer ranges at creation](../04-bench/automatic/README.md#which-integers-can-i-give-the-program) give exact admitted sets for selected required fields under `evidence.launchIntervals`. With `--out` rerun the `current/launch-intervals-*.smt2` files individually. A successful argument check can still lead to a failed start.

[Which identifiers have to match?](../04-bench/automatic/README.md#which-identifiers-have-to-match) The decision view separates the proved rule for queuing a write from the adapter calls observed in SQLite. In the bike example four scans distinguish checking both identifiers, either identifier or exactly one of them.

[Changing a single value](../04-bench/automatic/README.md#which-value-changes-the-call) can reveal that the same quantity reaches the adapter even after the maximum drops. Other examples compare changing two fields of one message, one at a time.

[Following an offer](../04-bench/automatic/README.md#does-the-worker-send-the-original-offer) uses `evidence.offeredRecords`. For a named record with a verified quantity, `review --decisions` can show which fields of the last offer survive every queue of that operation. If a write differs in an actual SQLite run, the brief can show the offered value and the adapter's value.

[Does the program choose the largest amount that fits?](../04-bench/automatic/README.md#does-it-offer-the-largest-quantity-that-fits) A review can now derive an exact offer rule on a read reply. It checks a larger alternative and a refusal as well as the offered amount. The rule applies before queued events run.

[An offer can be impossible](../04-bench/automatic/README.md#can-any-quantity-fit) even when the program accepted the order. For example, a range of one to five contains no multiple of six. See the saved-state proof and the example changing one endpoint in the full report.

[Starting arguments](../04-bench/automatic/README.md#which-starting-values-reach-the-service) shows where values from the caller appear in queued requests. `evidence.launchFields` connects the outgoing equality proofs to distinct launch values, committed SQLite rows and simulated adapter calls.

[Direct](../04-bench/automatic/README.md#what-is-visible-when-creation-commits) and [branching starts](../04-bench/automatic/README.md#can-the-recording-open) have a separate table at `evidence.startRules`. For each successful case it records the condition, state and requests in order, using all supplied arguments including any available only at creation. Each case requires a fresh SQLite example. For [a local Writer](../04-bench/automatic/README.md#who-supplied-the-second-item) the real caller supplies the work. Check one item and a pair in each order, then reopen the database. If the [Writer tries to finish too early](../04-bench/automatic/README.md#did-the-writer-answer-the-last-caller), the store can roll back the first caller's answer too. A confirmed mismatch fails a one-file review. For a direct start the review can also compute the initial view from the saved assignments. With `--out` the solver script is `current/start-rule.smt2`. A [short decision sequence](../04-bench/automatic/README.md#who-can-sign-or-withdraw) can put creation, caller permissions and the fields of a command together in `--brief`.

[Two caller submissions](../04-bench/automatic/README.md#what-if-two-people-submit-at-once) in `evidence.orderingContrast` keep their IDs and data while SQLite tries both orders at the same time. A different public ending or first write to a test adapter is an example. Whether arrival order should matter is a business rule.

In a single-file review [a settled write loss](../04-bench/automatic/README.md#can-a-later-refusal-erase-an-earlier-loss) can rule out a terminal answer across later decisions. In `evidence.lossAnswers.rows`, `excluded` applies to the named operation and listed loss replies. This includes a live claim settled by an ignored loss. A stale reply to a cancelled claim never settles it. A false value leaves that question open. The proof uses no owner annotations. It assumes fresh successful decisions on this build and does not establish recipient behavior or eventual completion.

[Conditional answers](../04-bench/automatic/README.md#can-the-action-and-its-explanation-disagree) in `evidence.lossAnswers.details.rows` relate two fields in the same public read. For a proved implication, `events` also lists which finishing inputs the solver could exclude. A remaining input still needs a replay before we know it can happen.

[Before and after a write](../04-bench/automatic/README.md#can-the-same-answer-mean-two-different-things), `evidence.stopContrast` tries the same caller at the same time in fresh SQLite stores. It shows when the answer is identical with no write, a handoff to a test adapter and either zero or one record at a simulated recipient. The owner decides which promise the answer makes.

[A retry with the same saved data](../04-bench/automatic/README.md#which-field-changes-on-retry) can use a different argument. `evidence.retryContrast` checks a second start where the calls agree and records any earlier request that also changed. Replies are simulated. A different fallback address can be intentional.

[At the alarm](../04-bench/automatic/README.md#what-happens-at-exactly-the-deadline), `evidence.clockContrast` compares the same input in fresh SQLite runs. The full and decision views distinguish a command queued at the deadline from a worker actually calling the adapter then. The brief can show two different outcomes at equality. When changing just one field of the same caller input produces another final result at that instant, the comparison includes both values and the result of firing the alarm first.

[Opening dates and inputs](../04-bench/automatic/README.md#when-does-the-wait-end) separate the saved clock from the alarm due date on a committed start without requests. For a [wait across restarts](../04-bench/automatic/README.md#does-a-stray-input-restart-the-clock), `evidence.fixedAlarm` distinguishes replacement of the original timer from a change to its saved cutoff. `evidence.eventOpening` gives exact integer validation sets for supported launch and event records. An integer in range can still cause an arithmetic failure in the program.

A [queued scan](../04-bench/exp12-transfer/README.md#why-does-the-same-scan-finish-differently) can be handled earlier than a live scan with the same body. The report records both decisions when they take different exits. See `movedFrom` in the replay examples under `evidence.eventRules`.

[Work carried into a caller decision](../04-bench/automatic/README.md#does-a-pickup-change-cancel-the-print-job) appears beside the branch in `--decisions`. A new entry retires the old requests even when its state name stays the same. The SQLite examples can try the same edit before and after dispatch, then supply a reply to the original attempt. A local cancellation leaves the remote effect open.

[Caller and alarm rules](../04-bench/automatic/README.md#what-exactly-triggers-the-camera), including [decisions without a branch](../04-bench/automatic/README.md#what-if-the-handler-makes-no-choice), explain the conditions, next state and individual command fields on a committed decision. Check [which handlers and fields remain open](../04-bench/automatic/README.md#did-every-handler-get-an-answer) in `evidence.eventCoverage`. An excluded exit has a separate solver query. For [fields drawn from repeated saved records](../04-bench/automatic/README.md#did-anyone-cast-that-vote), `evidence.recordMatches` can establish a common match or show the actual request that combines values. A mixture leads `--brief` as evidence for review. It carries no assumed business rule. For [an earlier vote](../04-bench/automatic/README.md#which-earlier-vote-did-the-request-use), check which input fields were saved and which badge was selected on filing. For a [queued alarm](../04-bench/automatic/README.md#when-did-the-queued-alarm-run), compare the original firing time, the replay clock and the steps inside the release transaction. With [several requests](../04-bench/automatic/README.md#which-cancellations-are-queued-together), check their order and which combinations can arise after launch. For [calculated scores](../04-bench/automatic/README.md#which-score-leaves-the-desk), inspect both the saved and the queued choice, including the alarm. A [release decision](../04-bench/automatic/README.md#which-code-releases-the-batch) can admit the wrong code even if both outcomes copy every field. The [precedence of cases](../04-bench/automatic/README.md#what-if-the-answer-depends-on-a-sum) matters when a score, price or capacity depends on a calculation. [Computed outputs](../04-bench/automatic/README.md#what-value-did-the-calculation-save) can include a formula for a field in storage or a queued command. For an [optional record](../04-bench/automatic/README.md#which-optional-fields-did-the-event-save), a claimed copy checks presence and every active field. See `evidence.eventRules` for the proof files, SQLite histories and open cases. On a [buffered input](../04-bench/automatic/README.md#what-if-the-next-decision-happens-before-commit), distinguish the next state at that decision from the state at the end of the transaction. For an [open branch](../04-bench/automatic/README.md#which-caller-did-the-guard-refuse), `row.refusal` can show the exact failed trial and guard. If `refusal.conflict` also shows no typed request from that exit can pass all the executable guards, one-file review stops with `REVIEW` (exit 1). The same check for a guarded caller with a single exit has its own `evidence.eventRules.singleExits` list. [Several requests](../04-bench/automatic/README.md#can-both-requests-pass-together) can each have valid arguments but never pass together on one decision. On [a fresh payout](../04-bench/automatic/README.md#will-every-active-cancellation-pass-its-guards), `evidence.eventMultiple.rows[].admission` checks the active payloads and guards on both cancellation paths. A [reproduced refusal](../04-bench/automatic/README.md#which-input-made-the-cancellation-roll-back) within an otherwise successful group yields `review` on a single file. The full report gives the failing step. Inspect `admission.refusals` for the exact inputs and attempted requests. If [argument construction fails](../04-bench/automatic/README.md#which-send-rejected-the-argument), check the source position `site`, rejected `field` and `allocated` IDs. The failure can precede construction of a command list. The optional `replay` records a second rollback during release of a buffered caller. Argument checks include remote operations without `enforce`. A [late timer](../04-bench/automatic/README.md#what-if-the-worker-wakes-late) keeps the original deadline in `event.payload.at` and records delivery separately in `atMs`. Release comparisons still use the guarded operations. If an alarm rolls back while checking an argument or an executable guard, [check the retry](../04-bench/automatic/README.md#will-waiting-longer-unblock-the-alarm) in `evidence.blockedAlarms`. A worker can report `RunnableNow` indefinitely at an unchanged checkpoint even while earlier requests wait. A [conditional conflict](../04-bench/automatic/README.md#which-cancellation-is-blocked) concerns the indicated requests. When [only some sends run](../04-bench/automatic/README.md#which-requests-actually-ran-together), `refusal.conflict.activation` also names the inactive sites. [Guards that append text](../04-bench/automatic/README.md#does-the-name-fit) can disagree on a name even when the lengths match. An alarm can run late. A queue does not guarantee delivery.

[Caller actions](../04-bench/automatic/README.md#can-the-organiser-still-cancel) list when a new input stops a fresh instance before any write, queues a read or write, or is ignored. The [next caller after a conditional request](../04-bench/automatic/README.md#what-happens-to-the-next-caller) can also arrive after an alarm or worker restart. A [discard during a read](../04-bench/automatic/README.md#can-we-discard-during-a-read) can differ from a discard before or after it. `evidence.callerActions` checks all exits, then tries each outcome on SQLite. For [direct reads](../04-bench/automatic/README.md#what-does-a-new-scan-actually-ask-for) compare the saved value, request and timeout under `claim.rows[].read`. A later cancellation cannot retract a previous handoff. The table assumes committed inputs, successful reads and honest read-only declarations.

[Direct caller inputs](../04-bench/automatic/README.md#what-happens-if-i-call-while-it-waits) distinguish deferring and ignoring a new call from handling it and staying in place. The decision view needs both the generated dispatch rule and a matching SQLite history.

[Early caller inputs](../04-bench/automatic/README.md#what-if-the-choice-arrives-too-soon) compare the same input just before and just after it becomes usable. `evidence.earlyInputs` records the committed histories, including the FIFO and the request created on replay.

[Initial wait and retry](../04-bench/automatic/README.md#what-can-happen-on-the-second-wait) compares the same input on both visits, even in a single state. `evidence.repeatEntry` includes SQLite histories before and after handoff.

[One answer per field](../04-bench/automatic/README.md#can-two-checks-answer-the-same-question) appears in `evidence.replyCoverage`. The full review groups missing fields by reply. [Ignored deliveries and states with no path from init](../04-bench/automatic/README.md#why-could-the-review-miss-a-reachable-reply) stay visible in the open count. It separates fields checked through a decision and SQLite example from literal answers established directly in source. A complete count does not mean the behavior is correct.

[The cursor at commit](../04-bench/automatic/README.md#which-frame-does-the-player-show) uses the final saved payload after buffered inputs. The decision view connects that calculation to the public answer. See `evidence.replyCoverage.folds` for the formula and matching histories.

[What the caller sees](../04-bench/automatic/README.md#what-does-a-caller-see-when-a-reply-commits) joins a complete reply decision to a checked public view. A caller waiting in the inbox can change the answer before commit. `evidence.replyCoverage.commits` requires the final payload, including the result of any such replay.

[Named results](../04-bench/automatic/README.md#did-the-photo-result-keep-the-whole-recipe) can include the exact selected constructor and the origin of every payload field. See `evidence.replyVariants`. A missing payload component keeps the entire answer open.

[Follow the actual value](../04-bench/automatic/README.md#what-number-did-the-reply-put-on-the-screen) from a remote reply through storage to the public view. `evidence.replyAssignments` contains checked conditions, copied fields, changed-input examples and proofs in `current/reply-assignment-*.smt2`. `input` is the incoming payload, `start` the original context, `saved` the prior state payload and `next` the payload after commit. A different value during replay fails the review.

[Count the declared answers](../04-bench/automatic/README.md#how-many-answers-did-we-forget-to-ask-about) before judging the coverage of a reply table. The inventory also counts fields for which no proof was proposed.

[Public answers by reply](../04-bench/automatic/README.md#what-does-the-screen-say-after-each-reply) links a service's cases to a visible field, including exact count boundaries and a reply String copied into a display such as `"saved " + reply`. [A returned value](../04-bench/automatic/README.md#same-final-state-different-text) can depend on a starting field or a choice between literals even when every path reaches the same final state. [Conditions](../04-bench/automatic/README.md#which-fields-decide-the-answer) compare `input` with `start` arguments, `saved` data or constants. `evidence.replyTables` keeps the decision proof and each SQLite replay. [Queued input](../04-bench/automatic/README.md#can-a-queued-input-change-the-answer-before-commit) can invalidate a direct answer if another handler may run before commit. On fresh runs a separate proof can still establish the public value when every possible replay agrees. [For a task waiting on a Writer](../04-bench/automatic/README.md#has-the-bank-posted-or-has-the-ledger-confirmed), the label `At caller commit` refers to the moment the remote answer commits, before delivery from the Writer. A [calculated result](../04-bench/automatic/README.md#what-did-the-helper-calculate) can come from a local helper or from joining several strings. [A task read](../04-bench/automatic/README.md#did-the-ledger-get-the-number-on-my-ticket) checks the selected result or saved receipt at that point and names shared request fields. [The Writer commit](../04-bench/automatic/README.md#does-complete-coverage-catch-a-wrong-ledger-entry) checks the returned constructor, its payload and the caller's public fields in one decision. A complete field count can still describe a wrong receipt. [The short report](../04-bench/automatic/README.md#would-a-different-entry-show-up) can show two fields reading the same value alongside a different stored result with identical views.

[Two waiting callers](../04-bench/automatic/README.md#can-the-right-caller-get-another-tickets-receipt) let a one-file review test a simulated read containing the other caller's record. Look in `evidence.replyLocalReads` or `--brief` for the caller that actually advanced. The experiment assumes the host accepts that evidence. A guard on the service reply or on the local result can stop the transaction.

[What went out and came back](../04-bench/automatic/README.md#what-if-the-receipt-names-a-different-file) can also appear next to the public result. In `evidence.displayFields` compare `samples[].call` with the reply on that attempt. Showing a launch argument can hide a different answer on a direct write or on a later lookup.

[Comparing the order saved and sent](../04-bench/automatic/README.md#did-we-send-the-order-we-just-saved) needs only one source. `evidence.recordAgreement` checks a shared named record on each supported exit. The short review shows differing fields from a real SQLite transaction. Equality covers the two immediate outputs of one decision. The application may have good reasons to send a different value.

[Receipt conditions](../04-bench/automatic/README.md#what-makes-a-receipt-count) summarize when a named reply leads to a specific terminal tag or constant. `review --decisions` can show direct and recovered replies together if the loss keeps the fields compared. The detailed rows in `evidence.remoteRules` still determine the other outputs.

[Receipt origins](../04-bench/automatic/README.md#which-request-does-an-accepted-receipt-match) compare a reply with the queued write across fresh runs. `evidence.receiptOrigins` records which handlers can enter the terminal result, whether each route needs an earlier write, whether it requires a unique write, and which fields agree with every earlier write. Data equality alone cannot identify the exact attempt. An example can show a receipt matching a corrupted saved copy. The program can still be requesting the wrong key.

[Replaying buffered inputs](../04-bench/automatic/README.md#can-the-clock-advance-while-the-inbox-drains) uses the last committed reply's clock and the latest saved values at each step. If a caller can update a field before the next caller, the report says so. In this case it checks branch selection on both the original and the updated payload. A stable choice can send a different value.

[Remote handler rules](../04-bench/automatic/README.md#what-exactly-happened-on-a-remote-reply) account for explicit replies, including those with no public result. In `evidence.remoteRules` look for `complete`, the checked fields and each replayed input. The ordinary report and `--decisions` include the resulting requests and timeouts. A new request gets its own timeout from dispatch. An open decision can still have a proved visible answer. For [paired programs](../04-bench/automatic/README.md#who-gets-the-receipt-when-another-caller-is-waiting) `reply to` names the local operation. Check `subject` for the original caller's item and `answer` for what the caller received. A group such as `Storage.write::{Submitted | TimedOut | UncertainCrash}` shares the listed decision. Timing and acceptance of the incoming replies can differ. A copy list covers only the named fields.

On fresh instances [a live reply](../04-bench/automatic/README.md#what-can-a-live-reply-tell-us-about-the-state) can constrain a saved flag. See `claim.fresh.pending` and its `single` flag for whether the proof also needs a unique outstanding attempt. A [deferred input during that reply](../04-bench/automatic/README.md#can-the-clock-advance-while-the-inbox-drains) uses the same clock. `fifoExclusions.clock` applies only during that scan.

For [earlier approvals](../04-bench/automatic/README.md#does-the-reply-state-survive-commit), `before caller replay` labels the proved reply decision. Follow `buffered` for examples in which two callers were already waiting. A request can be issued and cancelled within a single commit. An approval can also queue a bank request after the reply has entered a waiting state. When `commit.status` is `proved`, read the separate result for any finite queue of the indicated input kinds. It covers the final state name, surviving new requests, alarm ownership and [which queued positions remain](../04-bench/automatic/README.md#what-stays-in-a-mixed-inbox). For a [first qualifying caller](../04-bench/automatic/README.md#which-values-survive-a-long-queue), `commit.prefix` adds an equation for the surviving values and the new request. Without a value proof, treat payloads in individual histories as examples. For [repeated timed entries](../04-bench/automatic/README.md#which-edit-resets-the-alarm), `commit.fold` gives the calculation at each step, proved bounds and surviving timer. With [two buffered caller kinds](../04-bench/automatic/README.md#which-yard-gets-the-next-order), compare both mixed orders and both repeats. The same two inputs can send a crew to different yards. [Fresh replay exclusions](../04-bench/automatic/README.md#why-did-no-second-order-appear) identify destinations proved impossible during this reply on the current build. Every order of inputs still needs an example. [A restart trial](../04-bench/automatic/README.md#which-work-survived-a-restart) reports the transaction before the recovery worker claims its next request. When a pending request survives while a caller replaces a saved field, `commit.prefix.sent` gives the original request values and `commit.prefix.update` gives the new saved values.

[Reply decisions](../04-bench/automatic/README.md#which-lab-replies-can-lead-to-a-booking) describe which committed replies queue a request or end a workflow. `evidence.replyRegions` gives the full table and the solver check for gaps, overlaps and different outcomes.

[Whole spaces](../04-bench/automatic/README.md#how-many-whole-spaces-will-the-yard-reserve) shows how a queued field rounds a fraction of one input. `evidence.rounding` includes the formula, the handlers it covers and SQLite examples. [Two route choices](../04-bench/litter/README.md#how-many-teams) can give two different formulas. A fresh-run explanation of the saved input requires every path into that state to copy the same reply field. Check for input rejections separately.

[Scaling two numbers](../04-bench/automatic/README.md#how-much-does-each-number-shrink) checks field pairing, the size limit, rounding and the smallest result after scaling. `evidence.scaling` includes solver questions and the actual requests reaching a simulated adapter.

[Caller updates](../04-bench/automatic/README.md#can-the-caller-raise-the-budget) compare the prior number, the proposal and what survived the commit. `evidence.numericUpdates` also reports what happened to the current alarm and pending calls in the examples. Reentering a state can replace its alarm even when the number stays the same.

For [two computed quantities](../04-bench/automatic/README.md#when-do-two-calculations-disagree), look in `evidence.currentExchanges.requestComparisons` for the condition, the two actual values and a solver file covering all request sites. The first confirmed difference also appears in `--brief` when it fits.

[Different amounts](../04-bench/automatic/README.md#did-the-two-services-see-the-same-amount) can stand out inside one SQLite replay even without an owner rule. Look in `evidence.currentExchanges` for the two actual requests, `currentInduction.outgoing` for starting field equalities and `current.requestSources` for the literal.

[Who holds the item](../04-bench/automatic/README.md#who-is-holding-the-item-now) can change across states. `evidence.currentExecutions.stateInputs` groups a saved field by the starting values it provably equals on fresh runs and gives guarded SQLite examples with distinct inputs. Read the state names to tell where the switch occurs.

[Matching a saved record to a request](../04-bench/automatic/README.md#which-parts-of-the-saved-order-reach-the-booking) uses the existing induction and outgoing certificates. `evidence.requestRecords` groups direct equalities, including nested fields, and records differences seen in fresh SQLite runs. Each match is conditional on issuing the request from the named handler. Matching names only suggest comparisons.

[Choices between saved records](../04-bench/automatic/README.md#which-offer-gets-chosen) show which field wins a disagreement and how ties break. `evidence.choices` checks what the handler does when each record qualifies alone. `--decisions` includes the ranking and final tie next to the corresponding event. Other exits can remain incomplete. `evidence.emptySlots` can show why a fresh instance never gets both. A rule about a handler alone says nothing about how the records got there.

[Finding examples with several updates](../04-bench/automatic/README.md#what-if-it-takes-two-updates-to-reach-an-exit) follows the saved fields used by a missing exit. A search that runs out of examples cannot prove an exit unreachable.

When a stored instant agrees with an active alarm, [reply comparisons](../04-bench/automatic/README.md#which-reply-wins-at-the-alarm) can show whether an answer arriving exactly on time can still fill a slot. Single-file `review` checks the handler and demonstrates the live request on SQLite. See `evidence.replyWindows`.

With a timer or potentially simultaneous requests, [order samples](bin/model/order-samples.mjs) can show two different outcomes from the same starting history. The same answers go to the same attempts at the same simulated time. Two fresh SQLite instances swap delivery order. The report compares public results, outstanding commands and emissions just after both events. If those agree while stored data differs, it tries [one more shared input](../04-bench/automatic/order-followup.test.mjs). An unfinished view can still change. `evidence.orders` includes skipped cases and limits. An intended race also appears here.

[Matching examples](../04-bench/automatic/timing/README.md#two-questions-now-visible-in-ordinary-review) in `currentExecutions.matchingExamples` compare the complete payloads on two concurrently active lanes, or the complete public views from separate outcomes. A deliberate race or a grouped view can legitimately give the same answer. Each question includes replay evidence and has no effect on the exit code.

A review of one file can [explain both sides of a read](../04-bench/automatic/README.md#which-file-did-the-program-ask-for). The captions example sends `start.english` and needs `start.french` in the answer. See `evidence.requestEchoes` and `current/request-echoes.smt2` for the conditions at each exit, including the cases where two attempts of the same operation overlap. A constant choice of exit still allows the reply to change a future write.

[A different answer](../04-bench/automatic/README.md#can-i-see-the-two-print-orders) can change a later booking even if every screen looks the same. `evidence.replyInfluence` separates changes to whether a write happens, its arguments, timing and public views. The proof compares successful decisions with a shared schedule of later inputs. A concrete pair of handoffs uses the generated code with simulated services.

[Which reading survived a correction?](../04-bench/automatic/README.md#did-the-correction-reach-the-command) In one-file review, `evidence.callerAmounts` can prove that every queue takes the lesser or greater of two handled inputs, or agrees with both. It compares the first or previous matching submission with the one that issues the write. All write sites must use the same caller event. Look for `current/caller-amounts-0.smt2` under `--out`. The search needs a two-event example and tries up to four numeric request fields, eight scalar input fields and eight filters including the unfiltered stream. Only a single unambiguous rule gets a short explanation. A distinct identifier need not mean a different person.

[A number on the terminal display](../04-bench/automatic/README.md#what-if-both-routes-show-the-wrong-number) can agree on both routes while differing from the earlier command. For one-file review, `evidence.terminalAmounts` records selected numeric pairs, the two committed displays, proved bounds, candidate offsets and a Z3 file under `current/`. At most four combinations of operation and terminal state and 16 field pairs per comparison. The proof covers successful commits and reads of a fresh instance. A database at the recipient needs its own check.

For a [saved and sent quantity](../04-bench/automatic/README.md#can-the-press-increase-the-order), `evidence.requestDirections` shows the proved limits on the difference across successful queues in one handler. When a read supplies the quantity, the review can also hold the order fixed and vary just one reply field in fresh SQLite runs. Check `current/request-direction.smt2` and the reported calls. The review makes no choice about acceptable substitutions.

When [the same receipt leads to a different public answer after loss](../04-bench/automatic/night-plan/README.md#can-a-reviewer-see-the-exact-boundary), a one-file review can show why. `evidence.receiptAsymmetry` holds the write fixed and changes one reply field on both routes. The four histories must show a change on exactly one route, and the edit must violate a proved requirement there. [Three relevant reply flags](../04-bench/automatic/receipt-study/README.md#can-two-flags-at-a-time-explain-three) can require a joint condition. The report names both flags held fixed. Both services are simulated. The report cannot decide which route is right.

[One caller during a lookup](../04-bench/automatic/receipt-study/intervening/README.md#see-the-actual-change) can change a previously equal display. `evidence.receiptInterventions` compares the same saved data and receipt with one handled caller while the read is outstanding. The example runs with a live SQLite claim. The comparison gives the decision clocks independent values. Look for `current/receipt-intervention-0.smt2` when the first candidate is checked.

For the [public comparison](../04-bench/automatic/receipt-study/README.md#what-if-the-two-answers-never-agree), `evidence.receiptViews` can prove that the two displays agree, cannot agree or preserve a particular answer in one direction. Both paths must commit and return views from the same start and receipt. Decision clocks may differ. Run `z3 current/receipt-views-0.smt2` inside the report directory to repeat the first question. Up to eight questions, 16 fields and 32 shared values per question. A scalar or [an optional scalar](../04-bench/automatic/receipt-study/README.md#is-a-missing-count-the-same-as-zero) counts as one field. An open solver result leaves the examples to speak for themselves. Public expressions and state updates use [one numbering for strings](../04-bench/automatic/receipt-study/README.md#which-proof-used-this-string) and the same guard and assignment certificates. Display-only words and calculations are appended after all decisions. They cannot change the set of proposed caller inputs or an invariant certificate.

For a [request and its own reply](../04-bench/automatic/README.md#does-this-reply-match-its-own-request), `evidence.currentAnswers` asks which fields must agree for a specific transition. Gamma can also show a mismatch on a real SQLite attempt. Common field names guide which example to print. They impose no obligation. An unchanged verdict can accompany a surprising result. Add `--recover` to [check those fields after restart](../04-bench/automatic/README.md#which-fields-still-agree-on-a-cold-restart), including a Writer paired with its caller.

With two calls at launch, [the next command](../04-bench/automatic/README.md#do-both-orders-queue-the-same-work) can change even if the machine stays in the same state. See `evidence.orders.orderCheck.requests` for a comparison of both pending queues and two SQLite runs with the same reply values. When a command carries an integer, [its minimum and maximum](../04-bench/automatic/README.md#how-far-can-an-outgoing-value-move) each need both a proof and a replay.

For [ordered writes](../04-bench/parallel-replies/README.md#will-the-queue-finish), `verify --automatic` checks every queue position and cross-checks completion with a second TLC run. Read `automatic.orderedWrites.allFairRunsTerminate`. Even if the oldest attempt eventually gets a reply or is cancelled, the program may issue fresh writes forever. The model covers one operation with unit replies, a launch of two to four writes and straight-line handlers. Branches, other inputs, local effects, explicit receipt keys and declared checks can still leave overlap unverified (`E0804`).

With or without this model, `evidence.writeBatches` can show [which requests received an answer](../04-bench/automatic/README.md#which-requests-received-an-answer). For one example launch on one write route, `explored` covers every slot and unit reply in the generated decision graph. A pair of SQLite runs can reach the same ending after ordinary replies for different request bodies. Cancellation can hide a write that the recipient already accepted. [Queue order and size](../04-bench/parallel-replies/README.md#does-every-start-have-the-same-queue-rules) can also hold across all successful starts. See `evidence.writeBatches.control` and its [argument sources](../04-bench/parallel-replies/README.md#which-request-always-gets-a-reply-before-completion) in `origins`. See `handles` for [which original handle closed on each reply](../04-bench/parallel-replies/README.md#did-the-reply-close-the-handle-that-supplied-the-request), even if all the fields agree. [TLC can also check](../04-bench/parallel-replies/README.md#what-does-review-check-with-tlc) whether each pending attempt eventually settles or is cancelled, under an explicit assumption about service. See `evidence.writeBatches.attempts`. [An empty nonterminal queue](../04-bench/parallel-replies/README.md#can-the-queue-really-drain-before-completion) confirmed in SQLite fails review, even if the real reply order differs from the proposed one. See `attempts.execution.samePath`. A sample alone cannot lift `E0804`. A disagreement between the source inventory and the projected or executed decisions fails review.

[One-field reply changes](../04-bench/automatic/README.md#which-part-of-the-reply-changed-the-decision) distinguish two responses to the same request. A changed value can select the same branch yet change the data saved there. The decision view also shows a control that took a different branch.

For ordinary reply pairs, the [source comparison](../04-bench/automatic/README.md#do-simultaneous-events-give-different-answers) can suggest rare values for two more SQLite runs. For two requests at launch, it can prove equal terminal state and fields when both replies commit in either order at the same instant. The finding covers only those reply kinds, with no intervening inputs. It says nothing about timeouts, earlier views or which result is right.

For the first such proof with integer replies, [three comparisons](../04-bench/automatic/timing/README.md#what-does-the-comparison-choose) can explain the winning tag and value even when reversing the decision would still pass the order check. `evidence.orders.orderCheck.outcomes` carries case proofs, sample views and any replayed exceptions.

**Two files.** Supply complete, fixed trees with the previous implementation first. A CI job expecting an equivalent rewrite needs `PRESERVED` (exit 0). This requires compatible declarations, both inspections and a proof of equal fresh decisions, views and executable guards. When both declarations say v2, for example, v1 tickets may still need the migration. The gate compares the earlier schemas and incoming migration too. An adjacent upgrade also requires proof of saved payload preservation and a successful [sample of old SQLite histories](../04-bench/automatic/README.md#upgrading-a-saved-instance). Model or declaration warnings can still block the comparison. A proved equivalent calculation can settle a change of source expression. Other [differences](bin/model/regressions.mjs) remain visible. If the proof is inconclusive, a fresh comparison with `--enforced` may still reproduce a difference.

For [one changed reply](../04-bench/automatic/night-plan/README.md#what-if-both-routes-lose-the-same-check), `evidence.pairedAnswer` can explain a visible difference by holding both versions' calls fixed. A second receipt makes the complete terminal answers agree or exchanges them. The examples use simulated services and preserve runtime guards. A successful control identifies a concrete distinction. Even without a corresponding request field, [one flipped reply flag](../04-bench/automatic/receipt-study/README.md#when-does-one-flag-reverse-a-release) can give agreement or exchange the answers. It cannot choose which behavior to keep.

For an order [reconstructed on retry](../04-bench/automatic/README.md#can-a-retry-safely-rebuild-the-order), the comparison checks every way the fresh machine can write the record. This compares Gamma values. JavaScript reference identity and externally supplied checkpoints are outside that proof.

[One field can still be the original input](../04-bench/automatic/README.md#when-does-a-saved-field-still-mean-the-original-input) even when neighboring fields come from events. In `refine --json` the `launch-field` obligations list every writer checked on each side. These equalities apply only to fresh instances.

Two-file review [samples interruptions between replies](../04-bench/automatic/README.md#can-we-upgrade-between-two-replies) as well as complete rounds. In `evidence.upgrade.change.prefix` a `partial` step records the settled request, its answer and the outstanding request. Compare the public view, pending work and reply sequence after each copy reopens.

- `CHANGED` reports an observed difference. `REVIEW` can show changed evidence such as a missing prerequisite or lost equality. An intentional change can trigger either one. On one or two files, [`REVIEW` can also mean that every failing sample was refused](../04-bench/automatic/README.md#was-the-failing-input-accepted) with executable rules enabled. Both verdicts stop CI with exit 1.
- `INCOMPATIBLE`, `INVALID` and `FAILED` also stop the job with exit 1. A replayed failure with owner rules omitted can be unreachable under a stricter policy.
- `UNVERIFIED` (exit 2) means part of the check could not be established. Sample agreement alone never passes a two-file review.

The first lines of a changed review give the differing field and a replay where one exists. When SQLite crosses a previous request limit, `--brief` shows how many requests the candidate actually queued. It separates the last shared input from later candidate steps. Other changes to proved request limits are listed separately. A higher upper bound does not establish that a run reaches it. [Targeted replays](../04-bench/automatic/README.md#can-we-reach-the-sixth-payment) try to exceed the old request limit in SQLite. In `evidence.boundReplay.trials`, `exceeded` describes the candidate alone. `changed` requires an observable difference under common inputs. A replay beyond a bound on the same build fails the review. The “Within the candidate alone” counts come from varying inputs to one program. Inspect the last file by itself for those examples. Times in comparison traces are simulated, and replies are hypothetical. An immediate timeout can be supplied by the adapter. A sleep or alarm uses its own due time.

For [changes to a retry deadline](../04-bench/automatic/README.md#what-changes-if-a-retry-queues-exactly-at-expiry), `evidence.cutoffPair` separates conditional upper bounds from observed SQLite queues and adapter calls. The two fresh runs use the same pump schedule. The test adapter returns `TimedOut` immediately. Only the runner can deliver `Expired`.

When ordinary comparison sees no difference and the decision proof is inconclusive, [paired search](../04-bench/automatic/README.md#what-if-both-versions-succeed) can supply one common input sequence. See `evidence.sourceReplay.change`. A [delayed start](../04-bench/automatic/source-claims.test.mjs) appears as `claimAtMs` on the first reply in a group. The runner starts all eligible requests together then. Each replay uses a separate SQLite instance, the original program and its guards. Different private fields are only hints about what to test. A solver assignment alone never establishes a change. If a declared view is available, [a second search](../04-bench/automatic/source-views.test.mjs) targets its displayed values directly. When this still finds no change, [another pass](../04-bench/automatic/after-handoff.test.mjs) asks which preceding replies could change a timed decision. The last pass follows selected request examples from either build by one more input. A change to a visible answer can appear in `publicChange` even when completion also differed.

[Four caller runs](../04-bench/automatic/README.md#who-can-finish-after-a-change) can show that a different person can finish after a state change. [Two consecutive writes](../04-bench/automatic/README.md#which-handle-supplied-both-requests) can use the same handle for one argument while their replies close different handles. Read these as examples. The owner decides whether that behavior belongs in this program.

**One file with an outbound write.** [Compare two test recipients](../04-bench/automatic/README.md#can-a-caller-finish-while-a-write-is-unresolved). One keeps no record, the other keeps one. Under `evidence.writeOutcomes` look for a caller that can finish with the same answer either way. A distinct trial compares an ordinary reply with the loss of a reply to a recorded write. Real providers can impose further constraints.

[How many times can the adapter start?](../04-bench/automatic/handoff/README.md#can-a-restart-send-the-same-text-twice) An analysed one-file review can include `evidence.workerCalls`. See `writes` for limits by method across all lanes, `routes` for each write lane and `reads` for calls the worker can retry. [What happens on restart?](../04-bench/automatic/handoff/README.md#did-the-score-leave-the-worker) `restart.undated` lists routes without a dispatch cutoff and `restart.cutoff` lists those requiring `safe_until`. The managed client’s timeout starts at dispatch. A new boot treats an abandoned write claim as uncertain even if the adapter never ran. These limits require one fresh instance, the same generated program and an uninterrupted SQLite history across restarts. Restoring the store or copying the message in transit can produce additional deliveries.

[The first dispatch window](../04-bench/automatic/README.md#when-does-the-dispatch-window-start) can be inferred without supplying a duration. `evidence.currentCutoffs.windows` checks whether each later `safe_until` still equals the clock at the first queueing decision plus that duration, including across lanes.

To independently check an [elapsed-time queue limit](../04-bench/automatic/bounds/README.md#what-if-the-deadline-is-the-only-limit), use `node 04-bench/automatic/bounds/elapsed.mjs PROGRAM REVIEW_JSON NEW_DIR`. It recompiles the supplied file, asks Z3 about all issue dates and checks the retry bound with Lean on the resulting entry graph.

**One file with `safe_until`.** Check [the clock at each issue](../04-bench/automatic/README.md#is-the-request-already-expired) in `evidence.currentCutoffs`. A send can set its cutoff later than the stored deadline or queue at expiry. When two triggers share an operation, [compare their clock origins](../04-bench/automatic/README.md#which-event-starts-the-cutoff) under `currentCutoffs.origins`. These facts describe the program. They don't establish which date should govern a handoff.

When a missing write reply directly causes a read, [`lossLookups`](bin/model/lost-replies.mjs) compares the fields used to write and to look up the result. `arg.order` and `arg.person` show different sources. They could still have the same value. With `--recover`, a single outstanding write and the next read can supply an actual pair of values. Only the recipient can say which fields it uses to identify an order.

[`evidence.ticketLookups`](../04-bench/automatic/README.md#can-two-tickets-ask-the-same-question) compares different submissions in a shared SQLite store. Two writes can differ while their lookups agree. When the same reply can finish both tickets, the report shows the actual public answers. The intended sharing rule belongs to the service owner.

[`evidence.afterLoss`](../04-bench/automatic/README.md#what-survives-an-intervening-decision) follows one issued write through intervening work. If that attempt reports `TimedOut` or `UncertainCrash`, review compares scalar fields on a new write to the same route or a read on the same declared service. It includes requests queued by that handler and by later decisions, even after timers and loops. `fields[].equal` lists conditional equalities. Read `direct` with each row. [A later poll](../04-bench/automatic/receipt-key-groups.test.mjs) can ask for a different value from the initial lookup. `beforeReply` stops before the next decision issuing a local reply, which can advance to a new batch item. With `--recover`, `sample` points to the original interrupted claim and a new request from that restart. For overlapping work, `concurrentSample` points to the exact attempt and generation whose lost reply was handled. `samples.skippedConcurrent` lists cases excluded from the isolated count. `samples.concurrent` reports those cases separately, including cancellations without a reply. Matching values alone cannot prove an equality. Different values prompt review. A contradiction of a proved equality fails review.

Add `--recover` for [disposable recovery samples](#testing-process-failure) on the last file. For a local call, `--recover --peer writer.gamma` selects the partner for the last program. The pair comparison covers the two positional programs. A successful restart can faithfully repeat the same wrong answer. The short report separates a second write issued by the program from a duplicate delivered by the transport. This needs process interruption support. `--json` includes the individual reports and limits. `--out NEW_DIR` saves those reports, graphs and evidence for later inspection. These inputs and counterexamples may contain application data. Keep external specifications, policies, outcome checks and real recipient tests in their own CI jobs. A preserved refactor can preserve a bug.

## Comparing releases

```bash
npx gamma compat 04-bench/exp4-payments/payout.gamma 04-bench/exp4-payments/payout-v2.gamma
npx gamma compat 04-bench/exp4-payments/payout.gamma 04-bench/exp4-payments/payout-v2.gamma --json
```

Compare two complete source trees with each release's imports beside it. Using today's copy of a changed dependency for both releases hides the difference. Both inputs go through checking and decision lowering. Same-version edits and a single forward migration are supported. No running store or TLC installation is required.

| Finding | What changed |
|---|---|
| `E0410` | Machine, task key, input shape or version step |
| `E0411` | An actual saved frame differs from the declared prior schema or the destination changes terminal status |
| `E0412` | An operation disappears or changes arguments, readonly or local status, reply variants or the resource and key each reply closes |
| `E0413` | A caller event disappears or changes shape, or a previously deferred caller or timer loses its deferral |
| `E0414` | A saved timer name differs or the destination needs an active timer the old state can consume in place |
| `E0415` | A handler is lost, a previously ignored reply loses all explicit coverage or a local reply address moves |
| `E0416` | A previously published view disappears or changes type |
| `E0417` | A validator on retained data depends on changed helper code. Compatibility remains unverified |

A migration changes the saved state without triggering entry replay. If `Hold` defers `Approve`, the destination of `Hold` must still defer it. A direct `on Approve` would let a fresh approval overtake one already in the queue. The runtime checks actual queued rows. The comparison checks every declared deferral, even with an empty store.

A fresh state whose alarm handler always enters a state must have an active timer. A prior `stay` or `ignore` on that alarm could have retired it. `E0414` reports this even if one of the old branches is impossible for your data. The [upgrade test](../04-bench/deferred-timers.test.mjs) leaves the live deadline alone and rejects the already consumed case.

Two standalone v1 programs can express the [same integer interval](../04-bench/auto-holdout/pocket/README.md#which-pixel-counts-are-valid) with different inequalities. `compat` checks a direct `Nat` or `Int` alias at the same declaration position with the same name and primitive type. The predicate may conjoin strict or inclusive bounds against safe integer literals. Both sets must be nonempty and identical. This rule excludes imports and migration. Generated assertions, stored representations and production code are unchanged.

For `refine` the predicate spelling is observable on failure. With changed bounds the [additional check](bin/refine.mjs) must exclude failing evaluations of the candidate decisions and views over their validated domains. It declines unsupported checks, complex predicates and executable guards. A [refined timeout](../04-bench/automatic/refine-bounds.test.mjs) must pass both its declared rule and the transport limits. `equalBounds` lists the matched aliases on success. The view check can use the validation of a state before commit. It must still rule out errors introduced by calculating a result, including a narrower field type. Rejected inputs, direct validator calls and views on unvalidated states may still show different predicate text.

A type can keep its name and predicate text while changing which values it accepts. [Validator comparison](src/compat/validators.rs) follows calls, imported helper bodies and the validators on their arguments and results. For a changed dependency, `unverified` exits 2. Even an equivalent rewrite may need separate evidence. A structural incompatibility takes precedence.

When `E0417` is the only diagnostic, a two-file `review` also [compares scalar acceptance](../04-bench/automatic/README.md#which-values-would-the-next-version-reject). Look under `evidence.validators` for the affected interfaces, checked aliases and values accepted on both sides, lost or added. `equal` and `extended` concern accepted values only. A calculation that traps rejects its input. No check here establishes compatibility of complete states, migrations or earlier executions. A disagreement with a generated validator fails the review.

For lost inputs, [a targeted restart](../04-bench/automatic/README.md#could-the-old-program-really-store-that-value) can turn the alert into `CHANGED`. Look under `evidence.validatorHistories` for the old prefix, the stored context, queued caller or outstanding request, and what failed. For nested inputs `path` identifies the leaf and `payload` gives the full value. Lack of a replay cannot make the release compatible.

`gamma review old.gamma new.gamma --brief` can [recheck the earlier rules](../04-bench/automatic/upgrade-guards/README.md#would-todays-code-pass-yesterdays-checks) on the new code's requests. An edit to a shared fee helper can leave the candidate's checks green. `evidence.priorRequests` uses the old helper and checks fresh constructions including retries. For a Writer it checks the saved record against the caller that SQLite assigned, including after the first caller has resumed. Keep the earlier release as an independent statement of the intended behavior.

[Each prior reply check](../04-bench/automatic/upgrade-guards/README.md#would-the-older-release-accept-that-answer) gets its own result in `evidence.priorReplies`. A check can follow from the Writer's code and the original subject, depend on admission checks, fail on a committed answer or remain open. [For an echo](../04-bench/automatic/upgrade-guards/README.md#what-if-the-next-release-keeps-only-five-checks) Gamma can also prove which queued record supplied the request, including retries. An adapter can still return plausible evidence about an operation that never happened.

The [guard comparison](../04-bench/automatic/upgrade-guards/README.md) checks value-dependent admission of remote requests and replies separately from structural compatibility. It retains bindings, validators and eager intermediate failures. It can compare every field of a nested record against another record or the result of a supported helper. For a rejected old value, `review` tries to [reopen the original request](../04-bench/automatic/upgrade-guards/README.md#can-the-old-machine-really-send-that-value) before and after its first claim. For a Writer a `from` rule compares the request with the same proposed batch, head and optional tail across releases. For a task awaiting a remote reply the check can hold its previous Writer fixed and compare the newly queued calls. When the Writer itself changes, the search can run the original caller and compare its response to the same simulated receipt. See `evidence.guardHistories` for confirmed differences. [For requests the old code issued](../04-bench/automatic/upgrade-guards/README.md#what-was-the-old-code-capable-of-sending), `evidence.guardProvenance` can also establish continued admission under stricter rules. For an assigned Writer the proof can also check that each retry uses the original subject and each advance switches to the remaining one. It assumes an unchanged request and context after a fresh start.

The exit status is zero for a structurally `compatible` pair. `incompatible` and `invalid` block the check. The JSON output includes the source file, line and reason. Comparison is deliberately conservative. It checks declared channels even when unreachable and treats reordered fields and rewritten refinement expressions as changes. It can accept a different handler calculation, timer duration or view result that keeps the same declarations. Run [behavioral controls](../04-bench/exp4-payments/README.md#model-the-participants-together) and [real migrations](../04-bench/exp4-payments/README.md#a-real-schema-upgrade) too.

## Checking equivalent decisions

From the root with Node 24 and the compiled CLI, try two versions of the same task.

```sh
app=04-bench/exp4-payments
compiler/bin/gamma refine "$app/payout.gamma" "$app/payout-v2.gamma" --decisions-only
compiler/bin/gamma refine "$app/payout-v2.gamma" "$app/payout-v2.gamma" --out proof
compiler/bin/gamma refine "$app/payout.gamma" "$app/payout-v2.gamma" --decisions-only --require-migration
node --test scripts/refine.test.mjs scripts/refine-migration.test.mjs scripts/refine-normalization.test.mjs scripts/refine-reactions.test.mjs
```

The first command excludes runtime enforcement explicitly. The old release lacks five rules. Without that option Gamma refuses the comparison. The [controls](../scripts/refine.test.mjs) also reverse one guard with the same number of rules. Default mode includes executable `enforce` rules on both sides.

`PROVED` (exit 0) means equal decisions, views and included guards from fresh starts under the same valid inputs, safe integer clock readings and attempt IDs. This is an equality check despite the command name. It allows private saved task fields to be renamed. A [state parameter rename or extracted constructor](../04-bench/automatic/README.md#can-i-extract-the-order-constructor) can also preserve the full decision, including validation. Both sides may still fail identically. Use [compat](#comparing-releases) for saved schemas. The fresh proof excludes migrations, old snapshots, static claims, direct calls to helpers, external recipients and delivery.

`--require-migration` adds a [second check](src/refine/migration.rs). It requires one adjacent upgrade, the actual earlier schema, the same terminal flags and preservation of every saved field in every state. Direct typed copies need no solver. A private slot may be renamed. Forwarding a whole frame is insufficient if a name now refers to a different slot. Ambiguous incoming migrations and transitive type declarations are outside this check. The result appears under `migration` in the JSON report. Only the flag makes it a requirement for `PROVED`. Once the schemas agree, `migration.arms` lists the method for each state. A calculation or unsupported arm points to its entry in `migration.obligations`. An unsupported arm blocks the full proof while calculations on other states still run.

For explicit machines, [computed arms](src/refine/scalar/migration.rs) can use scalar expressions, nested records and updates, including records from a directly imported module. A sealed value may be read or copied where the language permits it. The [expression evaluator](src/refine/scalar/induction/expressions.rs) also handles ordinary decisions. Here the checker first enumerates all declared input and result fields. An incomplete layout stays open. The old context and the saved payload vary independently. A helper runs in its defining module, with checks on arguments and results even if the caller ignores them. For `Option` and `Result` the tag and every selected field must agree. A predicate on the value inside `Some` never restricts `None`. User-defined variants, linear fields and string concatenation remain outside this fragment. Each arm needs a nonempty old domain and a proof that every admitted snapshot and context passes both readers, the calculation succeeds, the destination accepts the result and each value agrees. Even discarded intermediate results must stay in range. This trusts the generated code, the scalar translation and Z3.

With `--out`, run `z3 migration-1.smt2` on a saved query. A proof requires `sat` followed by `unsat`. For a counterexample, look under `migration.obligations[].example` for validation and replay on a typed snapshot. Such a snapshot may be unreachable. A model leaves the migration unverified. In two-file `review`, [targeted histories](../04-bench/automatic/README.md#can-the-old-program-create-that-record) can still establish a concrete change by reopening real old checkpoints. They can [select an exact reply value](../04-bench/automatic/README.md#what-if-one-rare-reply-changes-the-upgrade) for the last decision before an upgrade with two pending calls. See `evidence.migrationHistory` for the old inputs, stored value and any distinguishing continuation. The [SQLite controls](../scripts/refine-migration.test.mjs) separately construct old histories and test the recovered result and rollback.

When two builds have the **same** version, `incomingMigration` reports whether the prior schemas and migration still match. This is separate from fresh equivalence. `review` needs `none` or `matched` as well as the fresh proof. [The comparison](src/refine/migration.rs) keeps the original stored field names and compares the checked code including the migration, helpers and validators, substituting a common set of fresh handlers. It can also accept two direct copies after comparing the declared schemas and every arm. An inconclusive result blocks `review`. Two matching programs can have the same incorrect idea of what an old ticket contains. Compare with the actual old release to check a new deployment.

The [compiler](src/refine.rs) normalizes private frame fields, [locations of generated match and borrow temporaries](src/refine/positions.rs), source annotations and release metadata, then checks that the generated executable code agrees. [A second pass](src/refine/normalize.rs) can split disjoint unbound cases, reverse an equality branch, recognize a local copy sent and saved in the same block, and match a record update against an explicit copy. It also handles scalar identity helpers and certain inert caller events. [Naming an input](../04-bench/litter/README.md#naming-the-route) can leave a helper call unchanged. A local copy of a validated field can be used as a direct argument, even in the next `let` initializer. The substitution stops at a binding. [A remaining read](src/refine/normalize/reads.rs) in a later expression or branch keeps the local definition. Gamma checks both rewritten programs again. [Predicate comparison](src/refine/normalize/predicates.rs) can expand a record equality into checks of every scalar field. It only reorders tests known to be safe in either order.

[Equivalent helper results](../04-bench/exp10-cue-meter/RESULTS.md#can-two-helpers-fail-in-the-same-way) can also be checked when a typed argument would fail at runtime. The structural comparison recognizes minimum and maximum selections of already evaluated integers and record literals initialized by scalar reads. It leaves eager evaluation and result validation in place. Gamma compares records by key. A host that depends on serialized key order needs a separate check.

[A local record alias](../04-bench/automatic/README.md#can-i-name-the-stock-record-before-sending-it) can be the base of a selected field. The comparison substitutes a direct, total path into an adjacent use. A new binding or checked declaration can stop it. Inside a helper a negated test can exchange its arms even when it returns a tagged record. The test runs once, with the same operands in the same order. A partial computation in the other arm stays unevaluated.

A decision can replace `start >= finish || room == ""` with `!open(slot)`, where `open` checks the room first and then `start < finish`. The [guard tests](../04-bench/automatic/refine-total-guards.test.mjs) cover all four ordered comparisons. Gamma can sort a conjunction or disjunction of up to 128 total comparisons after pushing negations into its leaves. Each operand must be a validated read or a supported literal. A signed input alone cannot justify a new `Nat` parameter check. An arithmetic expression or a remaining call can make short-circuit order matter. [A test with swapped branches](../04-bench/automatic/README.md#which-rewrites-preserve-a-decision) may still agree because both sides evaluate the same condition once. The comparison also follows validated Boolean locals and folds safe literal arithmetic inside record fields.

An [extracted match on an optional value](../04-bench/auto-holdout/pocket/README.md#the-same-decision-through-an-optional-value) can simplify when the caller constructs `Some` or `None` directly. All eager arguments must already be safe. The selected arm must return an ordinary unit variant or retain a checked call with the same enum result.

Gamma rechecks the rewritten copies and compares the complete programs, including executable guards in default mode. The original programs still run unchanged. `normalizations` lists the rewrites. Structural equality alone establishes neither a reachable path nor a nonempty input type. See the [SQLite tests](../scripts/refine-normalization.test.mjs) for counterexamples involving shadowing, early evaluation and timer eligibility.

For supported changed computations it replaces bodies only after generating [scalar obligations](src/refine/scalar.rs). These cover pure helpers, straight-line initial requests with a unit destination and no entry clock, and [selected caller and reply handlers](src/refine/scalar/reactions.rs). Supported values include safe integers with simple refinements, Booleans and equality of string atoms. [Z3](../scripts/README.md#tools) must find a nonempty input domain and rule out both differing results and evaluation failure. The [driver](bin/refine.mjs) trusts the compiler, this translation and Z3. No theorem about the generated code is checked in Lean.

A local pure helper can take an [ordinary record with scalar fields](src/refine/scalar/records.rs). Each field keeps its validator, even if the changed expression ignores it. Both versions must return the same valid scalar on every admitted input for this proof. Run `node --test 04-bench/automatic/refine-cases.test.mjs` for the invoice and empty-domain controls.

A [second check](src/refine/scalar/induction/expressions/replacement.rs) can compare pure helpers with nested ordinary records, [local record aliases](../04-bench/automatic/README.md#what-does-a-record-alias-change), `Option` and `Result` in the inputs or result. It compares the tag and every field present in the selected branch. Even an unused argument must validate. The input and result each have room for 64 scalar fields and tags, to depth six. Imports, linear or sealed records, concatenations, missing fields and unrepresented calculations prevent this proof. Run `node --test 04-bench/automatic/refine-structured.test.mjs`. The [controls](../04-bench/automatic/refine-structured.test.mjs) include a type where `None` is the only possible input and a calculation that fails before an unused argument can be discarded.

The [nested result experiment](../04-bench/automatic/refine-structured-matrix.mjs) exhausts 1,458 inputs for each of 44 edits and checks both proof directions against an independent decision. Run `node 04-bench/automatic/refine-structured-matrix.mjs`. It includes a return containing an optional success or error. On the absent branch the inner tag and payload are irrelevant.

For one caller event, earlier tests can justify a changed argument, payload or later test. For example, after refusing a disputed count, posting the first count is equivalent to posting the second. A changed guard must agree wherever it is evaluated. Both sides must define each changed expression there, even if a later operation could fail. An unchanged earlier exception keeps later code out of the obligation. The common program is checked again, including any remaining uses of a removed helper.

This [handler check](../scripts/refine-reactions.test.mjs) accepts scalars, flat records and scalar payloads selected by matching a validated `Option` or `Result`. It can check a changed eager `let`. Where an unchanged guard falls outside the solver, both arms must pass on the full incoming domain. This solver pass excludes tasks, imports, local ports and grouped cases. A branch reversal proved by this solver needs two direct payload-free destinations. The solver can consider saved values unreachable from a fresh start. For a model, `reference` identifies which version supplied the path. `bothDefined` covers the replaced expressions on that path. If the other program branches differently it may still fail before committing.

When a condition, local binding, queued request or commit changes inside a branching handler, the [whole decision check](src/refine/scalar/induction/expressions/replacement/commits.rs) can compare the two trees. Both must be total. On every common path they must choose the same destination, terminal flag, entry behavior, timer and full payload. For example, a redundant `stay` can preserve a pending read while a fresh entry with identical data cancels it. A [comparison on the tint bench](../04-bench/tint/reading.md#two-unchanged-results) even works when the first condition and number of preceding statements stay the same. Run `node --test 04-bench/automatic/refine-commits.test.mjs 04-bench/automatic/refine-nested.test.mjs`.

[Reversing the winner test](../04-bench/automatic/README.md#can-the-winner-and-total-be-calculated-another-way) can preserve an alarm decision. The comparison accepts the state's own alarm without a payload binding. A pure helper added or inlined entirely inside compared branches can also pass. Each original handler is checked with its actual helper calls and argument checks. An unmatched use outside those handlers still blocks this rule.

This last comparison covers up to eight changed handlers with one event each, local calculations, conditionals and direct commits. Each tree has at most eight leaves and five levels of branching. Each path can append up to eight remote requests without binding the attempt. [The request comparison](../04-bench/gallery/README.md#does-copying-the-other-clip-change-the-request) includes the ordered routes, read or write mode, payloads, timeouts and any cutoff. Eager checks must succeed. The common protocol can still reject identical commands. Records compare by field and lists by position. Host object identity and the byte ordering of JSON fields are outside this claim. Attempt bindings, cancellations, emitted events, linear obligations, grouped matches, imports, local calls and tasks are outside this rule. All unchanged code including enforcement still has to agree.

A [generated client](../04-bench/automatic/zero-values.test.mjs) sees the same integer `0` for `n` and `n + 0` even when JavaScript supplies `-0`. Earlier builds could distinguish these before a database read. Rebuild the bindings and update the [runtime](../runtime/README.md) together.

### Can naming a calculation change the result?

A comparison such as `cost(next, window) < cost(old, window)` evaluates the left call first. Writing `let incumbent = cost(old, window)` above it makes the right call run first. Two errors could now appear in the opposite order.

For [adjacent calls](src/refine/normalize/order.rs) in a caller handler, one pure helper known to succeed on every admitted input is enough. The checker requires exact validated argument types on each call it relies on. Both rewritten programs must still check and emit the same code. [The tests](../04-bench/automatic/refine-cases.test.mjs) cover rebinding, eager failure and short-circuit evaluation. No rewrite runs in the application.

If both calls can fail, will the caller still get the [same first error](src/refine/scalar/records/order.rs)? Consider `12 / count` and `15 / bound`. When both divisors are zero, either order reports division by zero. Gamma checks that all earlier operands succeed and the failing operators agree. It can also match the same `Int` or `Nat` refinement rejecting the same integer. A plain `Nat`, `Duration` or `AttemptId` result rejection identifies the helper. Here the result path, type and integer must all match.

The checker asks when execution reaches each possible error. In `count == 0 || checked(count) > 0`, the right side cannot reject zero. In `first(count, 12 / count)`, division runs before the first parameter check. Each earlier operand and binding must succeed, the selected branch must run, and all arguments must finish before validation starts.

Gamma tracks up to eight expression levels and sixteen possible causes per helper, including nested calls. It considers argument evaluation, parameter checks, the selected body path and the result check in execution order. Missing causes can leave the question open. A proof still covers every valid argument.

An `order` obligation [keeps repeated reads of one input together](../04-bench/automatic/README.md#can-those-two-errors-happen-together), even across a local copy or a field of a record. Other valid inputs vary independently. Z3 must find at least one input pair and rule out every pair with an unmatched failure. A model can be unreachable in the actual handler. The check covers the public error name, message and applicable operator, refinement name, predicate and rejected value. It excludes JavaScript stack traces. Even two calls that always fail can preserve the first error. Check [evaluation safety](../04-bench/automatic/README.md#can-this-expression-fail) separately.

Suppose `12 / count` can divide by zero and a second helper can reject a zero budget. Can the caller trigger both at once? [Replay](bin/model/order-replay.mjs) uses model values as suggestions. Both ordinary builds must accept the same start and validate the same caller event with their rules enabled. Gamma compares the initial acceptance, views, callbacks and every SQLite row. To report a changed error both dispatches must throw different public errors, finish their transactions and leave the rows and callbacks unchanged.

The search uses time zero, up to six starts, four public event kinds and six payloads per kind. It stops at the first caller event and skips keyed and local workflows. A miss leaves the model `unverified`. In `gamma refine --json`, `change.input` and `change.event` give the actual replay. The separate `obligations` entry keeps the helper model. A review can still say `failed` when a safety check reproduces an evaluation failure, even with `evidence.proof.status` set to `changed`.

### Why can a helper overflow while a refactor still passes?

The [subtitle service](../04-bench/auto-holdout/field/subtitle/app.gamma) accepts two cues when `shift >= -120 && shift <= 120`. Someone rewrites this as `shift * shift <= 14400`. Directly calling that helper with 100,000,000 fails because its square exceeds Gamma's safe integer range. Can this program ever do that?

Both cue positions lie between zero and 86,400,000. The program computes their signed difference in either arrival order. Even the largest possible magnitude squares to 7,464,960,000,000,000, below the limit of 9,007,199,254,740,991. Gamma checks both calculations and their answers at each call. Only the checked calls are redirected to a private helper in the proof copies. Any remaining reference to the old name blocks that argument, including a call from a view or an executable guard.

Run from the root after building the CLI, with Node 24 and Z3 available.

```sh
out="$(mktemp -d)"
node 04-bench/auto-holdout/field/subtitle/prepare.mjs "$out/cases"
compiler/bin/gamma refine "$out/cases/base.gamma" "$out/cases/s09.gamma" --out "$out/proof"
for file in "$out/proof"/obligation-*.smt2; do z3 "$file"; done
node --test 04-bench/automatic/refine-cases.test.mjs
```

Each lane gives `sat` then `unsat`. The first answer checks that inputs exist. The second rules out a different result or failed arithmetic. The [independent sensor controls](../04-bench/automatic/refine-cases.test.mjs) widen a bound and reproduce an overflow in the generated machine. They also try a second unbounded call and exclude the equality case at the threshold.

`CHANGED` (exit 1) requires two different results reproduced by running the generated programs. A model for an internal helper alone is insufficient. Other code changes, unsupported operations, missing tools, timeouts and inconclusive queries yield `UNVERIFIED` (exit 2). Use `--json` or `--out NEW_DIR` to inspect counts, assumptions, hashes and any SMT queries. For broader changes look for a [sampled difference](#finding-a-behavior-change).

For two explicit v1 machines, `gamma review` can sometimes [prove equal views](../04-bench/automatic/view-split/README.md#what-if-the-view-hides-a-terminal-note) after a state split, a change to a hidden terminal field or [reentry into an idle state](../04-bench/automatic/view-split/README.md#does-entering-the-same-state-change-the-answer). Look for `freshDisplayEquivalence` in `evidence.displayProof`. The proof covers fresh decisions, declared views, completion status, terminal tags, ordered outputs and executable guards. Both versions can fail. Acknowledgments, raw worker state and stored values can differ. This leaves the release verdict unchanged. The split example still fails `compat` and cannot resume a saved row.

Two-file review also tries [several independent submissions](../04-bench/automatic/README.md#what-if-three-submissions-have-to-agree) before a decision that reads them together. A difference needs a shared input sequence replayed on both builds.

## Finding a behavior change

```sh
app=04-bench/exp4-payments
compiler/bin/gamma compare "$app/payout.gamma" "$app/payout-v2.gamma" --require views,replies
compiler/bin/gamma compare "$app/payout-v2.gamma" "$app/payout-v2.gamma" --enforced --json
node --test scripts/compare.test.mjs 04-bench/automatic/enforced.test.mjs
```

The [comparison](bin/model/compare.mjs) explores two fresh starts in parallel using the same generated arguments, events, answers and clock. It compares API names, pending commands including their payloads, timers, emits, local transfers, caller deferral, public views and results. It keeps private state separate. It generates small examples from the declared types, tries timer boundaries, and uses failed scalar equalities to propose other inputs. A decision difference must reproduce on fresh builds without the equality probe.

- `CHANGED` (exit 1) means a public declaration changed or a decision differs on the printed inputs. The author judges whether the change was intended.
- `SAMPLED` (exit 0) means these samples did not differ. Inspect `uncovered` in `--json`. Both implementations retain type and refinement checks. **By default both sides omit owner enforcement**, so changing a runtime guard alone can be invisible. `ignoredEnforcements` counts those rules for each program.
- `UNVERIFIED` (exit 2) includes failed builds, exhausting the decision budget and missing required observations. Repeat `--require` for `init`, `events`, `replies`, `recovery`, `timers`, `defer`, `sends`, `emits`, `local`, `views` or `terminal`. Each named class must occur on both sides with its listed entries exercised. `--require all` requires all listed entries and rejects detected truncation by depth, time, queue, earlier input revisions or caller combinations. Visiting all handlers can still miss values and branches.

[Failed reads](../04-bench/automatic/README.md#did-a-failed-read-change-the-queued-work) keep the committed commands and timers visible. A differing view can have `{value}` on one side and `{failed, message}` on the other. An error before a decision can finish appears at `decision`. On matching failures, look for other differences or `UNVERIFIED`.

Use [`--enforced`](bin/model/compare-rules.mjs) to run both programs with their generated `enforce` rules. For example, change `key == operation` to `key != operation` in the [parcel starter](starter/main.gamma). The default comparison sees identical print requests from both builds. With the rules active, `Desk.check::Ready` leads to a queued print on one side and a refusal on the other. The report names the rejecting rule. Reproduction uses ordinary generated code.

Each remote answer is checked against its own pending request. A local caller's synthetic answer is checked against the value it handed off. Neither answer establishes what the recipient can actually return. Workers that depend on the local queue return `UNVERIFIED`. Use the [pair tests](../04-bench/automatic/enforced.test.mjs) for those.

In `--json`, `guardCoverage` counts accepted exchanges in completed decisions and the first rule that rejected each failed decision. A shared refusal ends that path and increments `explored.bothRejected`. The search continues with other inputs. It compares acceptance, ignoring differences between two refusal messages. Without a difference, a rule with zero accepted samples yields `UNVERIFIED`. Sampling a rule successfully still leaves untested values.

A later decision can test an earlier input. For example, add `&& parcel != "rare"` to the same print rule. When the printer becomes ready, Gamma observes the comparison and [revisits](bin/model/compare-revisit.mjs) the original submission with `parcel` set to `"rare"`. It tries one earlier argument, caller field or answer field at a time, using scalar values absent from the original inputs. Fresh runs must still enable each later delivery at the same time. A different timer, missing request or terminal result can invalidate the old schedule. An actual difference can also surface earlier than the comparison that suggested it.

For a failed equality, [the probe](bin/model/value-probe.mjs) can work backwards through up to 32 observed operations. If `amount * 7 + 2` should equal `86417`, try `12345` for the amount. It can also remove a matching string prefix or suffix. It holds one operand fixed and uses at most 64 backward steps per decision. Shared values can suggest unrelated substitutions. Only a successful fresh replay can demonstrate a change.

An enforced comparison can keep its first changed decision and show
[a second caller example](../04-bench/automatic/README.md#what-happened-to-the-second-notice)
in `--brief`. See `evidence.search.repeat` when reviewing two files.
This uses one available revisit after finding a difference. It can
separate two equal arrivals or try a repeated positive input after a
difference at zero. It has no effect on the verdict.

Both modes first run the ordinary search. `--revisits N` then allows up to 32 revised traces by default (0 disables, maximum 128). Each step counts against `--limit`. If suggestions overflow, the search tries distinct pairs of source and triggering input kinds before repeats. `explored.unavailable` counts schedules that no longer apply. On a difference, `change.revisit` gives the original trace positions of the edit and the comparison, starting at zero. Each revised run stops by the time it reaches that comparison. It can miss arithmetic conditions, combinations of edits and later branches.

A second [caller search](bin/model/caller-values.mjs) combines string identities, Booleans and numbers near literal comparisons from both programs. It starts when a caller has a flat record with two to four fields of type `Int`, `Nat`, `Bool` or `String`, including simple refinements. It samples one starting point at time zero and up to three successive caller events, stopping at a pending request, deferred input or local wait. Each event uses up to 16 choices per field and 192 combinations. It takes at most 6,000 decisions out of the remaining overall budget. `explored.combinations` shows attempts and limits. A successful comparison still provides samples only.

Defaults are `--depth 6` inputs after creation, `--limit 100000` paired decisions, `--elapsed-ms 2592000000` and `--replay 2` queued caller events. A search starts at time zero. Per side it considers up to twelve starting values, four payload samples per shape and at most two extra equality probes per seed. `--out NEW_DIR` saves `report.json`. Comparisons exercise generated decisions under hypothetical replies. They omit real workers, deliveries and saved-version migrations. Run [compat](#comparing-releases) as well.

## Running a service

Use the workspace CLI with Node 24 or newer. `gamma run --help` includes the exact JSON messages to send from the parcel starter, including how to submit, step, read a view and request cancellation. [The payment example](../04-bench/exp4-payments/README.md#run-gamma-as-the-main-program) is a complete local invocation. `gamma run` compiles the specified sources afresh, imports a trusted JavaScript or TypeScript adapter module and opens a single recovery owner. The module must export `createAdapters({ db })` returning `{ externals, verify?, onError?, onTrace?, pollMs?, close? }`. Match `externals` to the generated interfaces. A local Writer requires `verify(subject, evidence)`. Missing adapter functions fail startup. Run a TypeScript check of the adapters in CI. The Node runner strips types at execution.

The first output is `{"ready":true,"views":[...]}`. Send one JSON object per line. Commands return either `{"ok":true,"value":...}` or `{"ok":false,"error":"...","message":"..."}`. Commands are processed in order. Send adapter logs to stderr.

| Command | Fields besides `op` | Result |
|---|---|---|
| `submit` | `scope`, `id`, `args` | Ticket ID after durable admission |
| `status` | `scope`, `id`, `view` | Reopen that ticket and read the requested public version |
| `cancel` | `scope`, `id` | Whether cancellation won |
| `step` | None | Manual only. Number of runnable instances driven in one sweep |
| `flush` | None | Manual only. Whether a local batch was started |

Use a trusted local caller that has already authenticated each scope. This channel grants administrative access to every supplied scope. Keep it private. The worker drives recovery automatically unless `--manual` is present. End of input, SIGINT and SIGTERM close the service and the adapter. Accepted work remains on disk. Programs and adapters execute with the permissions of the process. Use only trusted source.

## Testing process failure

Use Node 24 with SQLite and a system supporting `SIGKILL`. Build the compiler first. Use the repository root.

For an initial read with deferred callers, the sampler tries up to 512 schedules from one start, three payloads per caller and twelve per answer tag. It prefers orders where reversing identical inputs changes the result. Up to four spare interruptions replay under a new owner, with a second answer where available. This is finite execution evidence. The [FIFO test](../04-bench/automatic/recovery-fifo.test.mjs) also swaps two saved events and deletes a retired alarm to check the observer.

```sh
compiler/bin/gamma recover 04-bench/exp2-payout/intro/payout.gamma
compiler/bin/gamma recover 04-bench/exp6-first-use/files/main.gamma --out restart-samples
compiler/bin/gamma recover 04-bench/exp4-payments/writer.gamma --peer 04-bench/exp4-payments/payout.gamma
node --test 04-bench/automatic/recovery.test.mjs 04-bench/automatic/delayed-write.test.mjs
```

[Discovery](bin/model/recovery-search.mjs) generates inputs from the wire types, runs the SQLite interpreter and samples caller, timer and reply sequences. Failed scalar equalities can suggest other input values. The selected [child processes](bin/model/recover-worker.mjs) compile again without that probe and run in disposable directories. They stop inside an input transaction or at a selected point before or after a commit. Reopening the files checks the saved rows, then drives the normal recovery pump and tries stale or duplicate deliveries. Generated enforcement stays active. No application adapter runs.

When a read or write is missing, [confirmed reply examples](bin/model/reply-crashes.mjs) can supply more inputs within the same limit of 20 kills. This optional pass needs Z3. It replays short paths on an independent worker with one outstanding request at each pump. Another [schedule](bin/model/recovery-timers.mjs) replays immediate read replies in the recorded order, including [successive reads](../04-bench/automatic/README.md#can-one-read-start-the-next-before-the-timer). A final read batch can keep other reads open until one timer leads to an isolated write. This can test a different reply field or a caller arriving after the recipient commit. See `discovery.replyPaths.timed`. For [several dated writes from one alarm](../04-bench/automatic/README.md#did-the-carrier-take-the-shipment), `discovery.replyPaths.timedBatches` lists interruptions before and after each simulated recipient in dispatch order. Local cancellation can follow an accepted write. `discovery.replyPaths` records the starts, missing operations and extra cases. See [the scan experiment](../04-bench/automatic/README.md#can-the-worker-reach-the-write).

Within its crash budget the sampler also stops at later writes on the same route. A local cancellation can hide a write the recipient already accepted. See `retiredWrites` in recovery JSON for an interrupted attempt, its generation, the continuation that cancelled it without recording a reply and, when available, a crash with the same worker rows and one fewer recipient record. [The camera experiment](../04-bench/automatic/README.md#when-cancellation-arrives-too-late) checks this with two databases. A sample can run even when the control model declines to represent concurrent writes (`E0804`).

[Command settings](bin/model/recovery-dispatch.mjs) are captured from each generated decision before persistence. In `--json` see `dispatchMetadata` for the observed routes and `issued` on the decision that created each attempt. The probe checks route, read mode, timeout and absolute cutoff in SQLite and at the simulated adapter. A retry can compute new settings. A reclaimed read must keep its original ones. Adapter calls at or after cutoff and premature expiries fail the check. This does not measure network latency or enforce a production database policy. See [restart controls](../04-bench/automatic/README.md#which-deadline-survived-the-crash).

[Whole requests](../04-bench/automatic/README.md#did-the-whole-request-survive) are compared to their generated JSON values at the outbox, local queue, adapter and simulated recipients. The `bodies` section gives counts and the first disagreement. A mismatch fails both `recover` and `review --recover`. An inferred equation checked separately in `review --recover` can also connect a field back to a starting argument.

If an interrupted write leads directly to a same-service lookup, spare trials can [copy a record into a hypothetical receipt](../04-bench/automatic/README.md#can-the-worker-accept-a-matching-receipt-after-a-crash) and vary one field per restart. Read `cases[].recovery.outcomes[].receipt` alongside the original recipient log. The log records writes and supplies no reply.

`SAMPLED` means those restarts completed. `programRepeats` points to repeated **operation and payload** pairs on one instance. The [recipient experiment](bin/model/recovery.mjs) keeps two counts in a separate SQLite file. One table accepts each write and the other remembers exact requests. A forced extra transport delivery is separate from a repeat requested by the program. The generated reply is independent of those records. Neither count establishes what a real bank or object store would do.

In [a separate schedule](bin/model/delayed-write.mjs), the interrupted request stays in transit. A later read of the same service occurs with an empty recipient log. After a payload-free answer and completion, or a second write followed by a wait, the original arrives once. `cases[].recovery.outcomes[].delayedOriginal` holds the log at read time and after arrival. The service accepts late arrivals without a deadline. A reply tag alone cannot establish what a provider promised. The [demo control](../04-bench/automatic/delayed-write.test.mjs) also tests an actual SQL lookup.

For a local port the [peer selector](bin/model/recover-local.mjs) looks at up to 16 adjacent regular `.gamma` files, matching both the operation and the full interface. Use `--peer` to select a particular counterpart. For several releases of the same peer the latest version is selected and the others appear in `gaps`. Ambiguous programs or tied versions need an explicit choice. Use trusted source directories. A machine with no local port needs no sibling scan.

`gamma recover` checks queue assignment, Writer interruption and caller resumption with **one caller per batch**. The synthetic verifier only accepts an unmodified generated answer to a single request containing the queued subject. A different receipt protocol can be unsupported. This checks the handoff. A real recipient can have different rules about what its answer means. Use `compose` to check two callers, a shared worker and declared external assumptions.

[Two callers waiting on one read](../04-bench/automatic/README.md#can-two-waiting-callers-survive-a-crash) can now be replayed after killing the worker. Try `gamma review 04-bench/exp12-transfer/original.gamma --recover`. A retry can get a different answer. Each cold copy is compared with its own uninterrupted run through that commit.

`gamma review 04-bench/exp4-payments/writer.gamma --recover` additionally tries [two callers in one batch](../04-bench/automatic/README.md#which-caller-got-the-second-answer). In `evidence.batchRecovery` look for the read that resumed each caller and the earlier writes carrying that caller's record. `writeGap` means only one of two records appeared in those writes. A simulated receipt alone cannot establish a real write. This sample requires two distinct waits at the same depth, commands carrying whole records and a direct read answer per ticket. A mismatch with the uninterrupted run fails the check. A search or attribution gap leaves this check unverified.

Use `--json` for individual histories, bounds and `gaps`. Ordinary discovery uses up to three starts and 96 prefixes of at most eight steps. [Additional caller inputs](../04-bench/automatic/README.md#what-if-the-worker-needs-two-people-to-agree) have a separate limit of 24 paths and 12 solver assignments. All searches share 20 crash points. Spare pairs of slots can interrupt the last caller before and after queuing the request, then compare redelivery with the exact original commit. Each point allows up to 96 ordinary recovery prefixes of at most eight steps. Ordinary exploration merges similar frames and varies one sibling at a time. Extra trials after a recipient commit preserve the ordinary results and the eight-step bound. In a waiting standalone program, up to 16 more prefixes try one fresh caller. Another 16 can try a scalar from a nested read argument as a hypothetical reply when the read issued the interrupted write route again. Those trials stop at the new write or an earlier search limit. Separately, up to eight prefixes try one more pump after a repeated write leaves pending work. The original stop stays in the report. See `followedRepeat` in `outcomes`. A failed check, invalid program or unsupported local transfer exits nonzero. The [study](../04-bench/automatic/README.md#restarting-the-program) reports both observations and gaps.

## Checking a task and a worker together

Run `npm ci`, `npm run build:compiler` and install [TLC](#checking-a-contract). From the root, use a new output directory.

```sh
mkdir -p gamma-reports
compiler/bin/gamma compose 04-bench/exp4-payments/payout-v2.gamma \
  --writer 04-bench/exp4-payments/writer.gamma \
  --model 04-bench/exp4-payments/pair.json --require PaidHasEntry --out gamma-reports/payments-pair
compiler/bin/gamma compose 04-bench/exp5-publish/publish.gamma \
  --writer 04-bench/exp5-publish/indexer.gamma \
  --model 04-bench/exp5-publish/pair.json --require OneWinner --require SecondWins
compiler/bin/gamma compose 04-bench/exp5-publish/publish.gamma \
  --writer 04-bench/exp5-publish/indexer.gamma \
  --model 04-bench/exp5-publish/pair.json --independent --require StaleProposal
```

Create the parent directory first if using `--out`. Omit the flag for temporary output. `--json` prints the same verdict as `report.json`. `--require` accepts a named invariant, `Completes` or a reachability witness. A missing requirement fails.

The default is one store, one queue, one active worker and two clients. `--independent` gives each client its own database, queue and instance of the same worker. Both still use the same recipient. The sampled transitions, policies and recipient file stay unchanged. Compare [the two deployment experiments](../journal/2026-12-14-deployment-checks.md).

**Placement is an assumption.** Both modes require two distinct (scope, request ID) pairs. The `placement` field in `report.json` lists one fixed store per client. The `Ownership` invariant checks queued work *after* placement. [Submitting the same ticket to different stores or restoring stale copies](../journal/2026-12-14-one-owner.md) is outside this model.

### What the input means

The [publisher model](../04-bench/exp5-publish/pair.json) links its [public promise](../04-bench/exp5-publish/promises.json) to worker examples, a [recipient](../04-bench/exp5-publish/recipient.tla.in) and [owner requirements](../04-bench/exp5-publish/public.tla.in). These are trusted review inputs. The TLA+ files provide operator definitions inside the generated module. Review them like code.

- `commands` uses the same request and answer examples as [the public observer](#checking-the-public-promise). `$subject`, `$tail` and `$batch` are the current head, optional second request and actual batch key. Named request alternatives let the recipient distinguish complete argument tuples.
- `InitialWorld` defines the external facts before the first submission. `Receive(w,i,ids,batch,request,event)` returns a set of possible next worlds. The empty set disables that answer. `i` is client 1 or 2. `ids` lists assigned clients in order. `batch` is the sequence number from the current local worker key or zero for a direct caller. It can repeat across stores. A command is delivered at the modeled answer step. The receipt may survive a lost acknowledgment.
- `progress` groups answers that must eventually occur if enabled infinitely often in a given store. The scheduler uses weak fairness. The [shared model](bin/model/Pair.tla.in) makes local delivery depend on the worker's actual answer. It does not inherit `fair` from the caller in isolation. Each scheduled step flips a bit so that receiving yet another identical timeout counts as running the worker. [The progress controls](../04-bench/pair-controls.mjs) remove each group in turn and require a replayable failure of `Completes`.
- `invariants` name predicates over public `View(i)`, `Due(i)`, `Done(i)` and recipient facts in `world`. `witnesses` name situations the model must be able to reach. Private checkpoint names need never appear in these files. With one owner, both batch orders and two separate flushes are required. Two owners require overlapping work and the optional `independentWitnesses`, for example a stale proposal after a peer has published.

### What the result covers

The [sampler](bin/model/worker.mjs) runs both compiled participants, including their generated validators. It checks every combination of the supplied reply examples for each reachable participant frame, even before applying recipient restrictions. An unsupported combination can therefore fail the sample check even if the recipient excludes it. Each task may issue one local call. The worker may answer its current caller and start the next command together. It holds at most two calls. A worker with more than 256 frames or a task with more than 128 stops extraction.

[The generator](bin/model/render.mjs) writes a single TLA+ product. TLC explores schedules, queue ownership, enabled work, public invariants and conditional completion. Separate runs negate each requested witness. Only an actual violation with a trace establishes reachability. [Replay](bin/model/replay.mjs) follows those prefixes through the real SQLite store with the example replies. It checks stored requests, caller views, cancellation, unresolved local calls, transfers and worker completion after each step.

`bounded` requires the main TLC pass and every replay. `sample-mismatch` means a compiled decision disagreed with a supplied example or enforcement rule. `counterexample` is a TLC violation. The report records how many steps of its finite prefix SQLite reproduced or why it diverged. Replaying a prefix cannot reproduce an infinite wait. `invalid` and `unverified` give no assurance. The evidence directory includes `Pair.tla`, `Pair.cfg`, transition tables, raw logs and concrete trace indices. A witness proves a reachable finite prefix. No claim covers arbitrary values, time, two owners of the same database, more than two stores or arbitrary adapter code. The older [payment model](../04-bench/exp4-payments/README.md#model-the-participants-together) separately checks upgrades and additional malformed receipts.

## Checking a business outcome

Run from the checkout root with Node 24.3+, npm, Rust with Cargo and Java 21.

```sh
npm ci
npm run build:compiler
npm run tools:tlc
app=04-bench/exp2-payout/intro
mkdir -p gamma-reports
compiler/bin/gamma verify "$app/payout.gamma" --policy "$app/payout.policy" \
  --require Inv_no_blind_retry --require Reach_recovered --require Outcome_Payment --out gamma-reports/payment
compiler/bin/gamma audit "$app/payout.outcomes.json" gamma-reports/payment/outcomes/example-1-recovery.json
```

Use a fresh output path. The [payment rule](../04-bench/exp2-payout/intro/payout.outcomes.json) gives the caller's authorized request, the recipient's behavior and the results a caller may see. `verify` loads `<stem>.outcomes.json` beside the program when present. Pass `--outcomes owner.json` to use a specific copy. Pin `--require Outcome_Payment` so removing the file fails CI. Review the contents separately. A name alone cannot prevent weakening a rule.

* `examples` supply machine arguments, a nonempty string receipt and optional independent `values`. In a template, `"$args.id"` and `"$values.approved"` stand for whole values. `"$receipt"` is available to a successful reply and the confirmed result. Use `"$$"` for a literal dollar sign.
* `before` can drive a fixed setup path through request/reply pairs, events and timers. [Pi](../04-bench/exp7-pi/proposal.outcomes.json) supplies a review, approves it and advances the clock to a durable timer. This path must reach the declared write. Neither checked operation may be hidden in setup.
* A setup step like `{ "timer": "Elapsed", "afterMs": 30 }` requires every declaration of `Elapsed` to schedule exactly 30 ms after entry. The [sampler](bin/model/outcome-client.mjs) also measures the stored deadline. A discrepancy in a concrete run produces `TimerDelay`. A mismatch confined to another declaration produces `unverified`. A timer may be processed late. Without `afterMs`, the setup uses the generated deadline. History audits and adapter checks have no access to the scheduler clock.
* `write` and `lookup` give full request bodies and successful replies. Include `missing` when the lookup supports it. The sampler adds timeout and uncertain-write replies and requires complete tag coverage. `recipient: "append"` counts every delivery. `"idempotent"` assumes atomic deduplication by the independently assigned operation. A unique key in the recipient must justify that assumption.
* `confirmed` and `unresolved` describe allowed results. Set `view` to compare a published view instead of a raw state. A confirmed terminal result requires exactly one matching commit. A waiting state without a command must project to an unresolved result. An unresolved result is safe in the model and inconclusive in an audit.

For a top-level body field such as `"id": "$args.id"` the [compiler](src/verify/forward.rs) checks every send of that operation in the program. It follows copies through local bindings, state fields, and task checkpoints, keeping a saved origin only if all incoming paths agree. It revisits loops until these facts stabilize. This applies to fresh instances. It follows simple local pure helpers, including bindings and copies. A computed or imported helper can be correct and still yield `unverified`. Nested references, fixed values, setup steps and `$values` normally remain sampled. The following optional rule covers a particular kind of computed value. A rule for the lookup body places no obligation to call the lookup.

`outcomes/origins.json` records the original expression at each send after substituting known values. The [extractor](src/verify/forward/origin.rs) keeps the tree of `+` operations, literal strings and paths from arguments or event payloads. For example `["input","Tools.review::Checked","first"]` names a particular field of the review reply. At a join, every incoming route has to agree. An unknown or overly large expression becomes `null`. A repeated event name alone cannot identify one occurrence.

**Check a computed message.** [Pi's owner](../04-bench/exp7-pi/proposal.outcomes.json) requires a specific string in both `Tools.finish.text` and `Tools.receipt.text`. The two examples give independent `values.approved` strings. The rule adds one relation.

```json
{ "concat": { "approved": ["after:", "$values.review.first", ",", "$values.review.second"] } }
```

The write and lookup requests refer to `"$values.approved"`. Each part is literal text, a field of `$args` or a field of an input supplied whole by one setup event or reply. Escape a leading dollar as `$$`. Inputs must be strings. A computed value cannot use another computed value. The [guard and audit](../runtime/README.md#guarding-both-routes-to-success) check that the independently supplied approval follows this rule.

For each such top-level request field the [verifier](bin/model/outcome-concat.mjs) substitutes origins at **every syntactic send**, including branches absent from all examples. The program and owner must have the same sequence of literal characters and input references after dropping empty text and regrouping concatenations. This gives equality for arbitrary string contents on those paths, conditional on the extracted expressions and the declared inputs. A helper that branches on the data can yield `unverified` even when correct. The same applies when the control graph allows a second occurrence of the source input. Approval order, reachability, successful evaluation, actual authorization and uniqueness of a message are separate claims. In particular a lookup rule with no lookup sites checks zero calls. Require a recovery witness too.

If an equation cannot be established, Gamma [tries synthetic orders](bin/model/outcome-probe.mjs) based on the first example. It copies a string from another field or tries the empty string, a comma and a Unicode letter, up to 12 times. A mismatch in an isolated frame is insufficient. TLC must reach the wrong request and the second checker must replay the path. The original result remains `unverified`. With `--out DIR`, repeat the same command with `--outcomes DIR/outcomes/probe/owner.json` and a fresh output path to see the hypothetical counterexample on its own. A search that finds nothing cannot discharge the equation.

**Require a Lean proof.** Add `--require LeanConcat_approved` for the `approved` rule. Replace the suffix with your own name. This requires at least one send site for the named rule. Set `LEAN` to Lean 4.22.0 or use `npm run tools:lean`. Without this flag the ordinary comparison runs without Lean. A missing named rule, unavailable tool, incomplete proof or unexpected axiom report blocks the required check.

With `--out`, read `outcomes/Concat.lean` and `Concat.log` beside `report.json`. The [proof](bin/model/Concat.lean.in) treats literal UTF-16 code units as numbers and every distinct input path as a variable ranging over arbitrary sequences. The report maps each index and theorem to its input or source line. Each statement compares the original grouping with the owner's expression. Lean checks that flattening preserves evaluation and that the flattened words agree. The compiler, extraction of origins, input matching and runtime behavior remain outside this theorem. [CI for Pi](../scripts/verify-concat.mjs) independently checks the exact statements against the archived origins and a separately written right-hand side.

For an append-only recipient the [write bound](bin/model/outcome-static.mjs) must also exclude a second send of the named write on every control path from initialization. It follows the branches used to generate TLA+, including retries. It ignores data guards and allows all declared triggers. An infeasible path can therefore produce `unverified`. A repeated send to an idempotent recipient is reported as a dependency on deduplication. This check counts client requests. The recipient model below counts committed rows.

The [sampler](bin/model/outcome-client.mjs) executes each decision prefix on the compiled client and SQLite. [TLC](bin/model/Outcome.tla.in) explores possible deliveries, losses, late arrivals, lookups and acknowledgments. The checker also requires the compiled program to confirm the order directly and after a committed write loses its reply. In the second execution it closes the store with a live claim and reopens it under a new boot ID. A program that always requests manual review fails this check.

The [recheck example](../04-bench/exp2-payout/intro/README.md#recheck-after-a-negative-lookup) waits with no command after a negative lookup. The sampler follows every handled, payload-free input from a waiting state. TLC may deliver an old write on either side of such an input. A loop can return to the same waiting state. No operator action is assumed. The report lists `waitingInputs` for each example. Removing the handler and making the unresolved result terminal can still satisfy the same safety rule.

Use `--require Resume_Recheck` when the operator must be able to ask again. Replace `Recheck` with the actual event name. This selects one recovery input per verification. [The check](bin/model/outcome-client.mjs) covers **every sampled client frame**, including branches a particular recipient might make unreachable.

* A successful write must confirm. A crash or write timeout must start the authorized lookup.
* A positive lookup must confirm. A negative lookup or a read timeout must wait for input.
* Every waiting state must accept the selected event and start the authorized lookup again. Every terminal result must confirm.

The [additional execution](bin/model/outcome-witness.mjs) closes SQLite with a dispatched write still in transit. A replacement worker gets a negative lookup, handles the event and gets another negative lookup. The original request reaches the recipient while the worker is offline. A fresh worker must handle the event and recover the receipt with a third lookup. Inspect `example-1-resume/` for both databases at dispatch, after the second negative lookup and after recovery. This checks what the client can do **if** the operator acts and the recipient answers. It gives no deadline for either.

On a successful outcome search an [independent calculation](bin/model/outcome-graph.mjs) compares the initial states and **every reachable transition** in `Outcome.dot` with the expected moves from the sampled client and recipient. It rechecks the six safety conditions against the original order data. For a counterexample it checks each reported step and the failing condition. Disagreement produces `unverified`. This validation shares the sampled decisions and assumptions about the recipient. It covers the outcome model only.

The JSON report separates `controlStatus` and `outcomes.status`. Both must pass. Under `outcomes/` inspect the rule, compiled client, argument origins, control routes, sampled frames and value dictionary, generated model and configuration, TLC log and the required histories for each example. `E0816` identifies an outcome failure. A counterexample has a failing value or a trace. An unsupported exploration or missing witness cannot pass.

For each `afterMs` step, the verifier arms the timer at a nonzero clock and closes the store. Three copies reopen at the deadline minus one millisecond, the deadline, and the deadline plus one. A zero delay skips the early run. The [probe](bin/model/outcome-clock.mjs) checks the wake hint, committed decision time, refusal of an early or repeated delivery and the very next command, if any. It stops at the transport boundary. For Pi, `outcomes/example-1-timer-4/` contains all four databases. These finite checks leave other delivery times and competing inputs open.

For example, `outcomes/example-1-recovery/` contains the worker and recipient SQLite files before and after reopening. Compare `worker-at-restart.sqlite` (write dispatched) with `worker.sqlite` (write settled and recovery issued under a new boot ID). `recipient-at-restart.sqlite` and `recipient.sqlite` record the request and receipt on each side of the interruption. The matching `example-1-recovery.json` is the portable input to `audit`. Reports include source and input data. Use synthetic examples in public CI.

**Scope.** One machine or task, one authorization per example, at most 32 examples and 64 distinct decision frames each. After setup the model allows one pending request, one delayed delivery and a fixed clock. Local transfers, payload-bearing inputs after setup, inputs racing a pending command, deferred inputs, cutoffs, extra commands and active timers require a different model. Only the supplied setup and payloads are sampled. Recipient behavior is assumed. The independent [history check](#checking-an-archived-history) and [adapter guard](../runtime/README.md#guarding-both-routes-to-success) apply to actual operations. No proof of eventual delivery follows from the six safety invariants.

## Checking an archived history

Run the check on an [independent payment instruction](../04-bench/exp2-payout/intro/history.json) with the [payment rule](../04-bench/exp2-payout/intro/payout.outcomes.json).

```sh
app=04-bench/exp2-payout/intro
compiler/bin/gamma audit "$app/payout.outcomes.json" "$app/history.json" --require Outcome_Payment --json
```

The inputs are JSON data. An order binds an independent operation reference to the instance arguments. A statement lists actual committed bodies and receipts for that scope. A result pairs the same operation with the terminal value shown to the caller. Supply plain JSON, safe integer numbers and nonempty string receipts. Each operation must have one authorization. Records under an unknown operation or two records for one operation are violations. A row without an operation link uses `null` and cannot establish a match.

| Result | Exit | Meaning |
|---|---:|---|
| `matched` | 0 | Complete, attributed evidence with one correct commit and a matching result per order |
| `violated` | 1 | A visible contradiction, including a wrong ID, duplicate effect or false success |
| `inconclusive` | 2 | Incomplete statement, missing caller result, unresolved operation or missing attribution |
| `invalid` | 3 | Malformed input, missing required rule or unreadable file |

An incomplete history still fails on a visible contradiction. Two distinct confirmations for the same order, an impossible public answer or one receipt claimed by different orders are violations even without a complete statement. A receipt from an unattributed row can contradict an order but cannot establish a match. A complete statement describes one observation time. Obtain it from the recipient independently of the client. [The runtime wrapper](../runtime/README.md#guarding-both-routes-to-success) can use the same rule while the application is running.

## Checking the public promise

Run these commands at the repository root after `npm ci` and `npm run build:compiler`.

```sh
compiler/bin/gamma observe 04-bench/exp4-payments/payout-v2.gamma --contract 04-bench/exp4-payments/promises.json
compiler/bin/gamma observe 04-bench/exp5-publish/publish.gamma --contract 04-bench/exp5-publish/promises.json
node --test 04-bench/observations.test.mjs
```

The [public contract](../04-bench/exp5-publish/promises.json) is a reviewable table keyed by incoming events. Each pair names the complete public observation and the next operation, or `Done`. All published view versions must match. `cancelWhile` lists the operations during which cancellation must be accepted. The [examples](../04-bench/exp5-publish/examples.json) supply independent inputs, expected arguments, local subjects and returned values. A slash distinguishes two payloads of one reply. A whole value like `"$args.channel"` refers to earlier data. Use `"$$"` for a literal dollar. `$operation` is the scoped request key. `$none` is an absent optional value.

The command walks the actual compiled task breadth first, comparing snapshots and the pending request to detect repeats. It checks every declared reply variant and supplied payload example for each reachable command, refusing incomplete event tables, ambiguous labels and examples exceeding 128 frames per caller. It exercises the generated type and exchange checks too. A disagreement reports a shortest public path for the affected client and a source location. `--json` prints the verdict. `--out NEW_DIR` keeps the report and successful transition tables.

`sampled` applies only to the examples. The clock stays at zero, allocation returns one, and durations are outside the promise. There is one pending request at a time. Local answers are inputs here. The [controls](../04-bench/observations.test.mjs) include a fee error these examples miss. Review the independent contract and its examples separately from the program. Changing all three together can hide a regression.

## Which job finished?

```gamma
linear type Job { job_id: String }

external Jobs {
  send readonly check(subject: String, timeout: Duration)
    -> Drained closes Job(job_id: subject) | TimedOut
}
```

Save the job and send `Jobs.check(job.job_id, timeout: 5s)`. In `on Jobs.check::Drained`, `close s.job` now requires the same ID. Use `closes Job(job_id)` if both names agree. One field of a linear record and one request argument must have the same underlying scalar type. Timeouts and dispatch cutoffs are metadata. A plain `closes Job` checks type and count alone.

[The compiler](src/verify/forward/identity.rs) follows the ID back from each close through aliases, matched variants, every issuing path into the state and intervening `stay` decisions. `enter` cancels older requests. The analysis treats data branches as possible, even when guards would exclude one. It can refuse correct code (`E0211`) if proving equality requires arithmetic reasoning, tracking which other attempts were cancelled or more than 512 different saved expressions per close.

Without a declared key, `gamma verify file.gamma --automatic` tries direct scalar pairs and reports any provable matches at `requestSources.releases`. A `guarded` link also has the delivery check. The search considers up to 256 pairs per reply. Each reported pair must agree at **every** close using that reply.

[For either initial reply](../04-bench/automatic/README.md#does-choosing-the-other-reply-change-which-loan-closes), `evidence.ownership.initialPairs` can prove the field source, first close and carried handle for a pair of writes with consecutive successful replies. A timeout before the first reply is outside that claim.

[Can a second answer close the first loan?](../04-bench/automatic/README.md#what-if-both-loans-look-identical) `evidence.ownership.fieldSource.dispatch` can track two initial writes, cancellation, a repeated request and both closes in one SQLite run. The argument values can be identical. Read the named state slots and attempt IDs. This evidence can appear alongside `E0804`.

A replacement with the same key can still be a different handle. [Following the saved handle](../04-bench/automatic/README.md#did-we-hold-this-handle-when-we-sent-the-request) tracks which slot held it when the call was queued, across moves and `stay` transitions. Look for `sites[].continuity` in the release facts. `gamma review` also reopens SQLite to check specific attempts under `evidence.ownership`. For two handles held at issue, [the same reply can close different originals](../04-bench/automatic/README.md#which-of-two-original-handles-did-the-answer-close). Look for the two confirmed histories at `evidence.ownership.choice`. Even if there is only one possible close, [which handle supplied the field](../04-bench/automatic/README.md#which-handle-supplied-this-field) can differ. See `evidence.ownership.fieldSource` for a replay, or `sites[].continuity.fromHandle` for fields proved to come from the closed handle when a close occurs. The searches are bounded.

A job may carry a [derived string](src/verify/forward/identity/affix.rs). For example, in [payout](../04-bench/exp2-payout/payout.gamma), `BudgetCheckHandle.check_id = request.req + ":budget"`. The `derived` rows record a fixed prefix or suffix on either side. The same equation must hold at every send that could be answered, including retries. To compare a saved field with an argument, the compiler [works backwards](src/verify/forward/identity/earlier.rs) through up to 512 additional predecessor edges per check. A fresh arrival cannot stand for an earlier one. Missing facts can reflect a different value, an unsupported expression or a search limit. `gamma review OLD NEW` reports a changed or lost equation. No inferred equation chooses the intended business key or adds a runtime guard.

If an undeclared pair has distinct, precise sources, the verifier may list it under `risks`. [Selection](src/verify/forward/identity/risk.rs) uses an unambiguous candidate, a shared name or agreement on a different send path. Computed subjects require stronger evidence. These are suggestions. `gamma review` then [tries generated inputs](bin/model/release-witness.mjs) on a fresh build with executable guards. Each reported example checks a real SQLite claim against the value at an executed `close`. A private build records that value. A second, ordinary build must commit the same steps and stored work in a separate SQLite database. A release inside an untaken branch supplies no evidence. Look for `evidence.releaseWitnesses` even if the control model could not run. A replay establishes a difference between those values. A rule saying they must match still needs a declaration.

The search tries at most 1,024 steps across paths of up to eight input events after creation. It attempts up to 16 paired SQLite replays. An observed `L42#2` identifies the second `close` on source line 42. Both the source comparison and the observed build use this location, the state and the reply. Ambiguous field pairs, unsampled paths and peer calls can remain uncovered. A skipped or inconclusive search does not count as a match. The review status remains separate from this evidence.

For inferred links the analysis can use a caller or reply value tested equal to a stored field. This applies only in the branch establishing equality, up to a new binding. [Release comparisons](../04-bench/automatic/release-guards.test.mjs) also work without a field name. Where the checker has no link or suggested comparison, look under `evidence.releaseWitnesses.observations` for the whole request and job. A `contrast` records a second accepted history at the same close with only one of those two values fixed. Other inputs may change. An isolated example cannot establish a rule.

The [runtime](../runtime/README.md#checking-a-request-and-its-answer) reads the matching outbox row again in the delivery transaction. A mismatch rolls back the entire reaction. The source check covers fresh decisions. The runtime comparison also applies after upgrade. It cannot authenticate two consistently altered records, establish global uniqueness of a key, prevent a corrupt stored command reaching the service or verify that service's answer. Use `gamma compat` before changing the mapping.

## Enforcing an exchange

A [named predicate](../QUICKSTART.md#enforcing-an-exchange) observes a send, emit, local call or declared reply. A reply predicate receives the original request arguments and then the answer payload if any. The compiler shares argument selection between type checking and code generation. `E0705` flags a missing operation, wrong binding count, shadowed parameter or non-Boolean result. A failed predicate throws `ContractError` in the [SQLite runner](../runtime/README.md#checking-a-request-and-its-answer).

The optional `from Port.call(first, second)` on a worker send binds the current queued item and optionally the remaining item as an `Option`. The compiler checks the local interface and selector types. The runtime looks up the batch in the same transaction. Direct transition tests that exercise such predicates supply a fourth argument to `protocol.decision`, the remaining queued prefix (`operation`, `head`, `tail`).

A [negative control](../04-bench/verify-cli.test.mjs) changes a destination, passes TLC and fails execution before the first cancellation is queued. `gamma verify --json` separates [`runtimeChecks`](#checking-each-construction) from `claims`. Requiring an invariant with the same name still fails if the invariant is absent. Direct calls to a pure transition require the caller to run `protocol.decision(version, step, context)` separately.

## Inspecting an implementation

Build the compiler and install TLC as in [checking a contract](#checking-a-contract). Run from the root.

```sh
compiler/bin/gamma verify 04-bench/exp2-payout/payout.gamma --automatic
compiler/bin/gamma verify 04-bench/exp5-publish/publish.gamma --automatic --json --out inspection
node --test 04-bench/automatic/progress.test.mjs
```

`ANALYZED` (exit zero) means the inspection completed. It can report a loop or a lost event. A counterexample from TLC, a type error or incomplete exploration still fails. This mode omits the entire inline contract including runtime rules and fairness annotations. It ignores outcome companions. Use the regular command separately to check the owner's claims. Mixing the modes is an error.

`requestSources` follows each request field across assignments, saved frames, pure helpers and branches. It includes syntactic sites outside the reachable model. `stable` means every construction has the same expression over constants and immutable arguments within one fresh instance, conditional on successful evaluation. `equal` groups fields with identical expressions. `copyFrom` lists the possible origins of direct copies. Two occurrences of the same kind of input can carry different values. An empty list alone says nothing about equality. Nested expansion stops at 12 levels or 2,048 fields and sets `truncated`. These [source facts](src/verify/forward/lineage.rs) can still be present if model checking returns `unverified`.

For a field copied from a reply, [`replyOrigins`](src/verify/forward/answers.rs) can distinguish repeated answers. `receivedIn` is the state that handled the answer. `later` counts subsequent handled answers of the same kind up to the send in question. Zero means the latest such answer. Eight with `saturated` means eight or more. Multiple possible origins are a disjunction. `replyRequests` compares every syntactic site that can issue into that state. An entering decision cancels previous attempts. A staying decision can keep them. A common expression can tie the selected answer to the subject of the corresponding request, even if other checks used different subjects. No fact here proves what a remote service did with that subject. See the [two-permit example](../04-bench/automatic/README.md#which-approval-was-used).

The [analysis](src/verify/coverage/automatic.rs) runs on the validated, labelled control graph. `report.automatic` distinguishes a caller wait from active work and a route to a terminal from reaching it on every fair run. It considers whether an attempt can be replaced, ignored or pending forever. It tracks timers rearmed, consumed or cancelled before firing (including fresh timers superseded by an old replay), ignored replays and queued events left at a terminal. A path illustrates one reachable occurrence. `cycleStart` indexes the snapshot after which the remaining actions can repeat. `Stutter` means the environment never acts again. The tags in a finding cover at least one such snapshot per listed tag.

[`automatic.conditionalProgress`](../04-bench/automatic/README.md#do-answers-end-the-loop) repeats the active-loop search under two optional assumptions. For each selected remote route, infinitely many timeouts or uncertain writes require infinitely many ordinary adapter answers on that route. Expiry, replacement and cancellation count as neither. A negative answer counts. A selected local call gets weak fairness at each waiting checkpoint. These are hypotheses about delivery. The unmodified results still use the default assumptions.

`activeLoopWithBoth` gives a remaining cycle when one exists. `oneMinimalSetToEndActiveWork` lists one sufficient set, with no redundant member, only after checking that every reachable snapshot still has a fair continuation. Other sufficient sets may exist. A route can serve different jobs and an ignored answer can leave the machine waiting for a caller.

[Saved Booleans](src/codegen_tla/booleans.rs) follow fields used by guards back through earlier decisions. A stored flag can be true, false or unknown. Constants, copies, negation, equality, conjunction, disjunction and Boolean `if` expressions can preserve information. An opaque read can force an unknown, as can a term larger than 32 nodes. Unknowns keep every possible branch open. Comparing a binding or direct field read with itself can also settle a guard. The [tests](../04-bench/automatic/booleans.test.mjs) exercise all 54 cells of six two-input tables, known decisions and changed saved flags. The graph audit checks the stored values on each edge. `projection.savedBooleans` maps the selected slots to their active states. In a trace `savedBooleans` gives the observed values with `null` for unknowns.

[Input selection](src/codegen_tla/reply_inputs.rs) follows up to four direct Boolean fields from one reply. Fields saved for a later decision take priority. An immediate decision or a public answer can use another field. Every combination must occur in the model, even when two yield the same destination. [Independent controls](../04-bench/automatic/README.md#what-if-several-flags-come-from-one-answer) compare the assignments against SQLite. A [local Boolean helper](src/codegen_tla/helpers.rs) receives just the values passed as arguments. Nested calls, local bindings and field updates can preserve the same choice as an inline expression. A fifth field, an imported or recursive call, or an opaque expression can leave a choice open. Expansion stops at depth 32 or after 256 expression visits per outer call.

In JSON, `projection.replyInputs[event]` is a field name for one input or an ordered array of names for several. A trace step carries `replyFlag` for one, `replyInputs` for several, each entry with `field` and `value`. For `Ready(Bool)` the marker `<payload>` represents the entire reply value. It is report metadata only. A record with a field named `value` has the separate field label `value`. `projection.replyFlags` lists only the observations a contract requests over the full history.

`automatic.history` reports the handlers common to every path to a queued request or terminal (`alwaysHandled`) and operations queued in earlier decisions (`alwaysQueuedEarlier`). `minimumHandled` gives the minimum count of each required event over every path to that point. The shortest path for one event need not minimize the others. `triggeredBy` lists the possible final handlers or initialization. Ignoring an event or buffering it does not count as handling it. Commands committed together do not count as earlier than each other. Only reachable destinations appear. These are requirements of paths through this model. An earlier success can belong to a different round.

`automatic.obligations` lists states with at least one linear obligation. `noRouteToEmpty` means there is no path to a snapshot without obligations. `neverEmpty` shows a possible fair execution where some obligation stays live. The specific obligation can change along that execution.

[`automatic.timing`](src/verify/coverage/automatic/timing.rs) follows `safe_until` per operation. A `fixed` first offset also passes the fixed-window check. A `reused` value can be copied from an immutable argument or a prior decision without a known duration. `once` means no repeated issue was seen. `unverified` gives a gap and `unreached` has no issuing path. A repeated issue could be for a new job. No provider retention period is assumed.

The same section compares direct saved-field clock tests to the state's entry timer. Offsets are `equal` or `different` only when all source entries agree and every `stay` preserves the value. The guard operator matters at a tie. Helper calls and compound tests can be absent. `timerRetirements` lists direct timer entries that retire pending attempts. No physical delivery order follows from comparing two delays.

`automatic.requests` gives a maximum for each operation in the model, including initialization. If `maxSends` is a number, `witness` reaches it and `remaining` bounds the suffix from each snapshot, ordered by signed TLC fingerprint. A null maximum means a reachable repeatable loop issues another request. `issueActions` lists the reached actions that issue requests. `issueCounts` records how many each issues. `maxPending` in `automatic.operations` reports the greatest simultaneous occupancy. For writes, `reissueAfterLoss` shows a path with another request for that operation after a timeout or `UncertainCrash`. Requests can be for different jobs. A single send can still lead to multiple physical deliveries.

To check the per-operation request maxima independently, pass the archive to the [Lean proof generator](../04-bench/automatic/bounds/README.md). It takes the model and graph as input. No per-application theorem or expected number is required.

`automatic.recipientWrites` combines the graph with complete request expressions for one fresh instance. For example, [payout](../04-bench/exp2-payout/payout.gamma) permits five bank requests but only one distinct bank payload. This holds even after many rejected approvals. Only one approval can supply saved or sent data. `inputs` lists the counted actions, including replay. `methods` groups remote writes by host method. It excludes timeout, deadline, lane and attempt metadata. The sum of lane maxima can be loose.

`maxDistinctPayloads` uses the smallest available limit from queued requests, finite types and [complete expressions at the send sites](src/verify/forward/payloads.rs). The three `maxCommits` entries each require a different assumption. `oncePerRequest` allows at most one commit per queued request. `fullPayloadDedup` allows arbitrary redelivery with atomic, lasting deduplication by method and entire structural payload. `arbitraryRedelivery` assumes no deduplication. A null entry means no finite limit was established. These are [conditional calculations](../04-bench/automatic/README.md#how-many-different-requests-can-reach-one-recipient) in the bounded model. They assume valid, unchanged payloads. They cannot establish a provider's actual behavior, the intended business key or uniqueness across instances. The Lean request proofs cover the graph counts alone.

The [assumptions and bounds](#assumptions-and-bounds) apply throughout. A local writer is allowed to stop answering. A remote timeout is an answer. A caller who repeatedly resets a timer can prevent it firing. Any open guard can admit an abstract path that a real input would never take. See the [22-program experiment](../04-bench/automatic/README.md) for examples.

## Can the decision commit?

Suppose the only way to finish is `enter Done(42 / n)`. The control graph can show a path to `Done`. A reading of zero still prevents that transaction from committing.

With [TLC, Node 24 and Z3](../scripts/README.md#tools), try these commands after building the compiler. Use a fresh output directory.

```sh
compiler/bin/gamma verify 04-bench/exp4-payments/writer.gamma --require Live_find_receipt --require Evaluations --out writer-report
node --test 04-bench/automatic/verify-evaluations.test.mjs
```

A bounded `verify` with a liveness property now also checks [decision calculations](bin/model/verify-evaluations.mjs), whether the property comes from the program or a separate policy. A failure reproduced with guards in the generated program and a fresh SQLite store stops CI with `E0830`. The JSON retains `controlStatus: "bounded"` and the individual TLC results. `evaluations.failure.trace` shows the executed inputs, including durable timer identifiers. For [competing work](../04-bench/automatic/forced-timer.test.mjs) check `schedule` and `calls` under `failure`. In the late wakeup case the worker can encounter the fault before it dispatches any request. The overall job is `unverified`. A finite failure on one input does not refute every way to finish. When the calculation analysis itself is unavailable, including a missing solver, `E0831` blocks the job.

A different result, `E0832`, means a [reached state has no successful exit](../04-bench/automatic/README.md#can-any-decision-leave-the-first-state) and a declared liveness property requires one. For instance `always (in Holding ~> in Closed)` requires leaving `Holding`. A property about messages or changing data can remain undecided from a state name alone. The bounded model result stays visible. Use `--out` for `evaluations/opening-exits.smt2` and the real launch and hypothetical steps in `evaluations/checks.json`. `evaluations.blockedExit` names the state and proof digest.

For a [later state or one of several launch choices](../04-bench/automatic/verify-reached-exits.test.mjs), look for `evaluations/reached-exits.smt2` and `reached.prefix.trace` in `evaluations/checks.json`. This trace ends at the state in question. See `evaluations.blockedExit.states` for its sequence of tags. The compiler checks whether each progress requirement arose and has remained unmet since then. The proof covers every way out. A failure reproduced in the actual trace takes priority as `E0830`. The search for a later state is limited to four candidate states with unresolved calculations. Textual assumptions, executable rules, local calls and keyed machines currently limit this additional check.

**Stricter CI.** Pass `--require Evaluations`, even on a machine with no contract. It requires a nonempty inventory with no unsupported, conditional or open rows, and complete checks on projected guards and assignments. A row can be proved safe, unreachable, safe after admission or beyond the fresh store's attempt capacity. Those last two results depend on the executable checks or the store limit. Other outcomes stop the job with `E0831`. Ordinary liveness checks display unresolved counts and can still pass in the bounded model.

With executable rules present, `evaluations.rules` also checks [the calculations inside those rules](../04-bench/automatic/README.md#can-evaluating-a-rule-itself-fail). That includes the request and response of a task's local call (`local: true` in each corresponding row). A generated local example checks the predicate directly. Confirming a failure with a real partner requires a separate execution. `120 / cases > 0` needs protection against zero. Put `cases > 0 &&` first to avoid the division at zero. If the interface allows zero, Gamma also tries to prove safety across the requests this machine can issue. For a stored quantity this may reuse the proof covering initialization and every update. The row then records its digest under `atSource.induction`. Check `rules.rows[].protocol` for a generated exchange, `rules.proof` for the solver input and `atSource` on that row for the issuing paths and second proof. A rule can reject a request normally and still be safe to evaluate. A [replay](bin/model/guard-calculation-replay.mjs) has to reproduce a computation error with the actual request and a live reply before this search can report `E0830`. Inspect `evaluations.failure.trace` for the inputs. A reply is simulated.

With `--out` inspect `evaluations/checks.json` for the rows, assumptions, certificates and any replay. In the example, rerun `z3 writer-report/evaluations/induction.smt2` and expect `sat` then `unsat`. Run `z3 writer-report/evaluations/evaluations.smt2` and expect `unsat`. The checks cover the listed decision expressions in fresh instances, with validated inputs. Helper bodies, views, migrations, unlisted calculations, storage failures, deliveries and business correctness need separate evidence.

## Local loop proofs

```sh
compiler/bin/gamma verify 04-bench/exp18-prototype/search.gamma --core
node 04-bench/exp18-prototype/search.mjs
```

Use the same prerequisites as [the core](#the-verification-core). [The syntax](../QUICKSTART.md#a-local-loop) currently covers one structured loop per function in a standalone module. Provide the preconditions, invariants, decreasing integer and postconditions. The compiler supplies arithmetic, subscript, argument and result obligations. All functions and all generated checks are required, even without `--require`. Use `--out NEW_DIR` or `--recheck DIR` to save or reproduce the program and solver queries.

The [loop translation](bin/core/loops.mjs) starts from typed inputs, with a separate proof of each executable precondition's safety before assuming it. It establishes the loop invariant at initialization. Fresh locals satisfying the invariant stand for **any** later visit. The body updates them in statement order. A return to the loop head must preserve the invariant and strictly lower a rank that was nonnegative when the iteration started. At exit the result must satisfy its type and every postcondition. The gate also requires satisfiable entry, body and exit premises. A satisfiable symbolic premise alone does not show which iterations execute.

Integers in executable calculations must fit the host safe integer range. Logical calculations use mathematical integers. Division truncates toward zero and needs a nonzero denominator. Range predicates owe valid reads at every selected index. The proof assumes the value snapshot, integer operations, subscript helper and adjacent sortedness test work as specified. It models lists as immutable arrays with host lengths. Resource exhaustion is outside the claim. A solver limit leaves a question open.

## Commit checks

A [`checks` block](../QUICKSTART.md#a-promise-about-each-commit) is part of the program and has no runtime effect. `gamma check` checks names and types. `gamma verify FILE --core` requires every named claim, source correspondence, a concrete start and all listed calculations. In CI add `--require check/NAME` for each expected claim so deleting it also fails. A solver model alone leaves a claim unresolved. The [booking controls](../04-bench/automatic/core-checks.test.mjs) include a failed movement and an incorrect initial state.

- `invariant NAME in STATE: EXPR` is a candidate for induction and a separate obligation on every successful arrival, including creation and stays. It can refer to `saved` and `start`.
- `on EVENT in STATE { ... }` covers every successful exit of that caller handler. The target defaults to the same state. An explicit `to TARGET` requires that destination on every exit. `on init to STATE` covers creation. Local `let` definitions precede one or more `ensures NAME: EXPR` clauses. `input` denotes the delivered payload or initializer arguments. `before` is unavailable at creation.
- Conditions use mathematical integers, scalar fields, comparisons, Boolean expressions, `+`, `-`, `*`, and `if`. Compare record fields explicitly. A missing scalar projection, unsupported operator or multiple target states prevents verification. Executable arithmetic still has to fit. The current scope is fresh decisions. This does not prove imported snapshots, later delivery, a view transformation or a recipient's answer.
- Plain bounded verification rejects programs with commit checks and directs the user to `--core`. `--automatic` explicitly studies the underlying decisions without owner claims. `gamma review` runs the current commit checks separately and compares their declarations across versions.

## The verification core

Review, [ordinary verification](#checking-a-contract) and the explicit `--core` profile share the [decision graph](bin/core/graph.mjs), [invariant search](bin/model/relations.mjs) and [final induction rule](bin/core/preservation.mjs). The [source projection](bin/core/source.mjs) admits extra deliveries, so it can establish bounds without relying on the scheduler. The runtime product tracks live work and checks the conditions for committing a decision. A weaker assumption can leave a question open. The [checker](bin/core/proof.mjs) tests each entry and each step against the entire surviving conjunction. Both profiles ask the [same questions](bin/core/questions.mjs) about failing expressions. Ordinary review also [archives the retained goals together](bin/model/evaluation-certificate.mjs) for independent replay.

The following CI options are experimental. See [what the prototype keeps, replaces and retires](../03-designs/verification-core/adoption.md#prototype-decision-20-december-2026). Requires a built compiler, Node 24 and `z3` on PATH. The following commands run from the repository root.

```sh
app=04-bench/exp2-payout
compiler/bin/gamma verify "$app/payout.gamma" --core \
  --policy "$app/payout.policy" --fixed-window Bank.bank_payout=6d \
  --require Inv_payment_limit --require Reach_fifth_payment_request \
  --out payout-core

app=04-bench/exp4-payments
compiler/bin/gamma verify "$app/writer.gamma" --core \
  --peer "$app/payout-v2.gamma" --require batch/subject --require batch/cursor \
  --require caller/Ledger.record/own_receipt --require batch/reply \
  --require copy/Ledger.record/reply --require peer/copy/Ledger.record/return \
  --require ticket/Storage.watch/repeat --require ticket/Storage.watch/sent.item.posting
```

**What would break if I changed this line?** In [Payout](../04-bench/exp2-payout/payout.gamma), change `p.attempts + 1` to `1`. The independent command count can now reach six. The fifth remains reachable. Remove the retry instead and the ceiling still holds, but the fifth request disappears. The [regression tests](../04-bench/automatic/core-payout.test.mjs) check both edits in SQLite.

In [Writer](../04-bench/exp4-payments/writer.gamma), omit the comparison of the posting in `matches`. The answer can name the correct queue head yet fail the waiting caller's rule. Change just the ledger entry and the caller rule can still succeed. Forwarding a complete receipt, satisfying a particular caller predicate and obtaining true evidence are separate claims. The [recipient tests](../04-bench/automatic/core-transactions.test.mjs) use independent storage for the last one.

### Reading a core result

The [inventory](bin/core/analysis.mjs) starts with all listed scalar evaluation sites, successful decisions and the contract. A temporal response records the trigger and the goal separately in the JSON term. An induction result alone leaves the response open. A [second induction pass](bin/core/proof.mjs) checks the candidate facts against every entrance and transition. A calculation is checked where it is attempted, even if it can never commit. [Input conditions](src/refine/scalar/induction/validators.rs) include the supported refinements at launch and on validated caller and reply payloads. [Reply admission](bin/core/delivery.mjs) also rechecks supported exchange predicates. For a [local wait](../04-bench/automatic/core-callers.test.mjs) or a remote reply, admission can use the original request. When several requests share an operation, the [same choice](../04-bench/automatic/core-delivery.test.mjs) supplies every checked field and identifies the row to retire. A timeout also retires a row. Comparing the request to another saved value requires a separate proof. The verifier retains a prefix of up to four live requests per operation. The count can grow beyond that prefix. A later row can still answer. If retirement itself is uncertain, the verifier leaves the subject unconstrained.

If the request population has no inferred bound, the verifier also [tracks facts common to all issues](../journal/2026-12-19-twenty-five-requests-four-slots.md). Each new send must preserve a fact before it can be used for a hidden reply. There are up to 32 candidates per operation involving a single request, its fields and immutable context. `delivery[].universalCandidates` lists guesses. Look for their `@all/` names in the checked `facts` for each reachable state. This can prove a calculation safe through an unbounded number of arrivals. The finite schedule still needs a checked bound.

An inbound rule can remain open as a claim about the service even when it restricts what reaches the handler. See `delivery` in the JSON. Unknown conditions admit more values. Saved fields and timer events get no fresh validation assumption. A send or transfer is checked as a proposal before a later rule can veto publication. The runtime may reject a proposed path. Inspect the stage before drawing any conclusion about a committed instruction.

- `--core` alone is an inspection. `ANALYZED` means it ran. A confirmed calculation failure, violated invariant, contradictory evidence, impossible initial commit or tool failure also fails inspection.
- `--require` selects a core question. `MET` covers the requested questions only, requires checked source correspondence and at least one real initial commit for each participating program. `UNVERIFIED` exits nonzero. An inferred pattern can be useful without being a business rule. Require it explicitly if it matters.
- Use `Inv_NAME` for an invariant and `Reach_NAME` for an executable witness. `Live_NAME` stays open here. Use the TLC profile for temporal claims. `--fixed-window` requires the requested offset on the first issue, reuse of that cutoff, and issuance strictly before it.
- `--require calculations` covers this profile's listed decision sites. An excluded site cannot be reached under the checked assumptions. Asking for an individual site requires a possible trigger. Conditional clock or text margins fail an unconditional requirement. Keep the existing `--require Evaluations` profile for its distinct validator and guard coverage.
- `--json` gives all question IDs. Prefix an ID with `peer/` for the other program. The worker's `caller/` questions use the linked caller's predicates on the original subject. A worker launched by a direct test has no authority to invent a queue. Supply `--peer` to demonstrate a real assignment.

For a [failed calculation](../04-bench/automatic/core-failures.test.mjs) in a standalone replay, start with `traces[].failure`. The [diagnostic](bin/core/failure.mjs) uses the actual decision arguments. A single forced check with all other candidates excluded identifies `site`. A site can include a whole expression or a validator. Several possible checks produce `relatedFailures` on the candidate rows. Every confirmed failure blocks the run, including a fault outside the projected checks. The saved `failure-N.smt2` contains the input and both queries per candidate. Search can spend one extra query trying to keep sibling checks safe. The diagnostic and proof never assume that succeeded.

Reopened model replays contribute evidence to the same owner rules and issue comparisons. A `model/cycle-N` or `joint/cycle-N` trace names the replay of a finite prefix. A `model/group-N` run delivers inputs early. Its `/reference` run uses their ordinary arrival times. A later refinement round inserts its directory after `model/`. The stage `decision inside commit` means the decision succeeded inside a transaction and another queued input ran before publication. An aborted transaction supplies no such observation.

A paired run reads [both sides](../04-bench/automatic/core-callers.test.mjs) at their own decision boundaries. The verifier also tries up to six open worker calculation targets marked `possible` in a two-ticket batch. A [failed worker decision or nested resumption](../04-bench/automatic/core-pair-failures.test.mjs) keeps its original claim and ticket. Look in `pairedFailures` on the participant that ran the calculation. The worker holds the enclosing trace. A rejected external payload before either decision is a separate input failure. These samples use the actual queue values supplied by the caller search. A fault requiring other launch arguments can remain open. Each caller has its own command totals. A refusal preserves earlier witnesses and cannot supply evidence for the rejected reply. In `executions` the run is filed under the worker. `caller` selects an individual task in that run. Inferred `issue/` field stability compares uses across **one instance**. A worker can have two different requests in one batch. The report shows the remaining ticket counts where that comparison changes. Changing fields across two requests can be intentional.

`--require issue/OP/repeat` needs two distinct outbox entries from one execution. For example, try `--require issue/Bank.bank_payout/repeat --require issue/Bank.bank_payout/sent.key` on Payout. The first question records both attempt IDs. The second checks the key on every proposal, including a rejected one. In JSON, `boundary` distinguishes `outbox` from `attempt`. Two commands committed together count twice. Neither implies a handoff or an external effect.

For a local worker, `ticket/OP/repeat` asks for two issues while the same ticket is first in the assigned queue. `ticket/OP/sent.FIELD` asks whether a projected scalar field stays equal to its first value throughout that interval. Require both to check the equality and see an actual repetition. If a reply advances the queue and issues a command in one decision, the command belongs to the new interval. The [proof](bin/core/batch.mjs) follows the queue independently of saved state. The [replay](bin/core/pair-search.mjs) groups issued commands by the first remaining SQLite ticket. Commands outside an assignment have no ticket comparison. This says nothing about which remote record was updated.

| Result | Reading |
| --- | --- |
| `proved` | Induction and implication succeeded over the recorded scalar projection |
| `excluded` | The trigger or requested outcome is impossible in that projection |
| `conditional` | A sufficient clock or text bound remains an environmental condition |
| `possible` | The projection admits a candidate. An executable demonstration is still missing |
| `reached` or `refuted` | A generated execution and reopened store supply evidence at the stated boundary |
| `open` | Unsupported observation, missing tool or inconclusive query |
| `conflict` | Executable evidence disagrees with the proof. Investigate before relying on either |

For unresolved universal questions, the [Horn search](bin/core/horn.mjs) asks Z3 for relationships across arbitrary numbers of steps. Here `sat` supplies candidate predicates. The [decoder](bin/core/predicates.mjs) restricts them to the declared fields and typed expressions. The [second check](bin/core/strengthen.mjs) reconstructs the original graph and asks for counterexamples to entry and preservation. Every answer must be `unsat`. The same questions then run against the stronger invariant. Failed search, decoding, timeout or failed induction leaves the original answers available. Both passes use Z3 and the same source translation.

In `--out`, `search-N.smt2` records speculative work. Run it with `z3 -model`. Discovery has a budget of four calls, each with a 1,500 ms solver timeout. The `stronger-` queries certify the result. In JSON, `discovery.attempts` includes proposed expressions and `discovery.changes` lists the changed questions. The [tests](../04-bench/automatic/core-horn.test.mjs) include false predicates at launch and after a transfer.

[Replay](bin/core/replay.mjs) uses a bounded search. The [paired search](bin/core/pair-search.mjs) asks SQLite to start a worker from real callers and reuses the exact stored values. A missing path never establishes safety.

The main run accepts synthetic replies. For each published ticket in a fresh paired replay, [publication controls](bin/core/publication.mjs) start from the database after claim, before returning that same reply. Approval must reproduce the whole commit. A duplicate must resume nobody. Refusing evidence must stop before calling the task. Aborting just after writing the resumed task must undo the entire change. Each branch closes and reopens its store. No branch sends another command to the adapter. See `subjects[].publications` on the worker for the run, zero-based queue cut and digests. A failed control blocks the review. Zero publications means no such exercise. Keep independent checks for whether a service really issued a receipt.

For a replayed invariant or witness, look at `executions[].decision`. The [history reader](bin/core/history.mjs) checks each committed checkpoint in order, including automatic follow-up commits in one pump. Each result identifies the first matching decision in that run, beginning at one for launch. The search can stop at the first complete pump with a candidate observation. It checks the finding again after reopening. The selected run need not be the shortest possible history. A failed proposal can explain an exchange veto. It cannot advance a committed command count.

Use `--out NEW_DIR` to keep `report.json`, the portable `program.ts`, the SMT queries with expected replies and the generated replay inputs. The report identifies the entry module, each transitive import in parse order, owner policy, emitted program, runtime modules and chosen schedule. Gamma checks the input identities again before applying requirements. `completed` says the review reached its gate, even when that gate failed. The directory must be new. For example, `z3 payout-core/induction.smt2` should return one `unsat` per transition. Check the query digest and all replies against the report. The [archive test](../04-bench/automatic/core-gate.test.mjs) does this mechanically. Archives can include program literals and synthetic payloads. Review before sharing.

Two occurrences of the same text construction denote the same result when their inputs agree. A [saved join](../04-bench/automatic/core-text.test.mjs) can establish an exchange rule on a later retry. The proof still reports a separate size condition at the first construction. Reordering or regrouping pieces can leave equality open.

### Checking an earlier release

Which pending requests would the new code refuse? Give `--upgrade-from` the source that produced them. Only the first endpoint changes. Supply a fixed `--peer` for a local protocol.

```sh
app=04-bench/exp4-payments
compiler/bin/gamma verify "$app/payout-v2.gamma" --core \
  --peer "$app/writer.gamma" --upgrade-from "$app/payout.gamma" \
  --require upgrade/schema --require upgrade/frames \
  --require upgrade/decisions --require upgrade/acceptance \
  --require upgrade/continuation --require upgrade/partial
```

| Question | What success establishes |
| --- | --- |
| `upgrade/schema` | `gamma compat` accepts the two declarations. The remaining checks need this first. |
| `upgrade/frames` | The migration preserves the old tags, terminal status and typed payloads under the field correspondence checked by `gamma refine`. |
| `upgrade/commits` | The migration preserves those values on successful decisions of the earlier program starting fresh. Excludes imported or previously migrated state. |
| `upgrade/decisions` | The two programs starting fresh make equal decisions and expose equal views under the assumptions of `refine --decisions-only`. This excludes enforcement. |
| `upgrade/acceptance` | On retained routes with candidate guards, the new rules accept earlier work under the reported premises. The checker can use earlier proposals and the supplied worker's answers. |
| `upgrade/wire` | The same inclusion follows from the typed guard implications alone, without a proof about the programs producing those values. |
| `upgrade/continuation` | On a linked pair, every sampled restart matched for both one and two callers, with at least one real assignment for each size. On a standalone machine, every sampled restart without a dispatched command matched, including at least one with inputs left to replay. |
| `upgrade/recovery` | On a standalone machine, all sampled fresh worker starts matched. There must be pending work, a dispatched request or a live timer in at least one sample. |
| `upgrade/deferred` | With `--temporal --fifo N` on a standalone machine, every sampled restart with a nonempty inbox matched, and at least one continuation handled an input saved before the restart. |
| `upgrade/partial` | At least one restart took place after only the first of two callers received an answer. Every such sample matched. |

A [Payout control](../04-bench/automatic/core-upgrade-standalone.test.mjs) changes the retry counter only when it is five in `RetryWait`. This is a valid record. `upgrade/frames` fails. But both entries to that state require fewer than five attempts. `upgrade/commits` succeeds. The [checker](bin/core/frames.mjs) takes each computed migration that changed a typed record and asks whether the same condition can hold on *any* incoming step under the earlier program's certified invariant. It relates the values actually saved to the immutable launch arguments. Missing projected fields are unconstrained. Unsatisfiability excludes a change. A possible change still needs an execution. A copied or universally proved arm needs no further proof.

Here `upgrade/wire` stays open. Another posting can fit the receipt type. The [acceptance proof](bin/core/acceptance.mjs) first checks the earlier sender against the new request rules. Only then can it rely on the linked Writer's answer for that original ticket. Both acceptance checks need a nonempty inventory of guarded retained routes. The report lists missing guard names separately. A looser rule can preserve acceptance while losing a protection.

With a keyed task and a worker, the [restart comparison](bin/core/upgrade-live.mjs) takes SQLite backups after each action on the earlier program. It opens two copies through the generated service. The earlier build must reproduce the remaining execution, including the commands it actually claimed. The candidate receives that same sequence. Each step compares pending and retired work, old client views, contexts, terminal results, queue order and answers. Both services must open again at the end. A `REFUTED` frame has an example accepted by both old-schema readers and run through the generated migration. The example alone says nothing about reachability. A `REFUTED` result for `upgrade/commits` identifies an actual earlier SQLite record. Gamma reruns the generated migration on that input, then checks the new stored value if startup succeeded. The JSON evidence links to the old and new observations in `upgrade/restarts.json`. A `CHANGED` restart separately shows how the programs diverged in public behavior or refusal.

In this example 16 restarts match across the two runs. Only one has the first receipt published and the second ticket still assigned. The [Writer test](../04-bench/automatic/core-upgrade-live.test.mjs) drops the optional second entry during migration. Both services agree at that restart. One action earlier the second entry still matters, and the assignment check fails when the new Writer tries to finish. These results say `MATCHED` for synthetic replies and an accepting evidence callback. Other inputs, crashes inside a transaction and the truth of a receipt remain outside those samples.

With a [standalone machine](bin/core/restart-standalone.mjs), the old build chooses the examples. The checker saves a copy after each input in the earlier committed search runs and inside adapters after a claim. When no command is already dispatched it can feed the remaining script to both builds. With a dispatched command the old reply might no longer be legal. The recovery check lets the real worker discover the next action without supplying an answer. It also tries leaving the worker asleep until the next recorded timer or pending command cutoff.

For example, migrating a [Payout](../04-bench/automatic/core-upgrade-standalone.test.mjs) in `Paying` must preserve the lookup key after an uncertain write. An interrupted lookup can be claimed again. Its attempt ID stays fixed while its generation advances. In `RetryWait` a changed cutoff can first become visible when the timer fires. Both sides must agree on SQLite obligations, earlier views, the wake decision, events and adapter calls. These are sampled executions with synthetic adapters. They cover neither arbitrary schedules nor a bank's actual ledger.

For a possible change on a standalone machine, a [targeted search](bin/core/frame-search.mjs) looks for a violating snapshot from launch. It keeps every ordinary replay and its queue coverage. For up to eight arms it first tries a [paired search](bin/core/frame-product.mjs). Start on the earlier program. At the selected decision, carry both the earlier value and the result of the successful migration. Supply the same clock and input to both releases until their routes, commands, timing or terminal payloads can differ. The default bound is 24 decisions including the prefix. If needed a second search asks only for the private change. Both are proposals. The old runner has to commit the inputs. Its backup supplies both sides of the restart. Only a reproduced discrepancy can refute a claim. The searches can miss differences in views, errors and external outcomes.

Add `--temporal` to a standalone upgrade to run the schedule search on **both versions**. The old program supplies additional scripts from the search for command and worker counts. With `--fifo N` it also supplies the successfully replayed queues of its final model. Restarts happen only between transactions. The checker distinguishes messages already in the inbox from later arrivals, counting only releases that require earlier work. The extra runs cost time. The report distinguishes earlier searches from the candidate's own proofs and policy.

If the programs disagree on the next wake and the candidate has no outstanding adapter, the checker tries one more real worker round on that copy without giving it a reply. Inspect `followUp` on the changed row for new commands and the corresponding observation. This diagnostic stays outside the matching samples. In the [counter reset experiment](../journal/2026-12-19-sixth-command-after-migration.md) it shows exactly how a fresh five-command proof can coexist with a sixth call on an upgraded instance. The [paired search](../journal/2026-12-19-from-a-saved-change-to-a-sixth-command.md) now reaches that example without a schedule model.

Use `--out NEW_DIR` to save the previous build, proof inputs and, when available, `restarts.json` under `upgrade/`. Standalone search artifacts live in `upgrade/previous/`. Recheck with the same options and `--recheck DIR`. Both source trees, including imported helpers, matter.

### Transaction laws

The [Lean model](bin/core/Protocol.lean) treats a commit as a sequence of decisions and a rollback as an unchanged observation. The flattening theorem transfers a step invariant across any finite history of such groups. A separate queue invariant states that admitted tickets equal the published prefix followed by the still waiting suffix. Active tickets must be a bounded prefix of that suffix. Published answers retain the original route and value and pass a parameterized acceptance rule. The theorem covers arbitrarily many groups even when two subjects have identical values. It assumes durable route freshness and atomic updates. It establishes no deadline for an answer and cannot establish whether the acceptance rule is trustworthy.

The [queue recorder](bin/core/queue.mjs) compares each sampled ticket list from a separate SQLite connection with the worker's proposal, the callback inputs and the resumed event. The identity of the resumed caller comes from the changed caller version and its previously open ticket. The projection retains equality of whole routes, subjects and receipts. The [independent reader](bin/core/tickets.mjs) also checks sequence numbers, assignment, ownership and state tags outside that projection.

With `--peer --lean`, the checker needs a reopened run with at least one published answer. It checks every reopened paired search history, including vetoes. With `--temporal` it also checks the queue histories from worker loop replays. With `--joint` this includes shared loop replays. See `kernel.queues` for the names and theorem references. A sampled timeout loop can pass conservation while a ticket remains unanswered. Search gaps appear in the report. The output directory includes `Review.lean` and `Review.log`. A [second application](../04-bench/automatic/core-callers.test.mjs) exercises rollback followed by a successful search.

```sh
app=04-bench/exp4-payments
compiler/bin/gamma verify "$app/writer.gamma" --core --peer "$app/payout-v2.gamma" \
  --lean --require batch/cursor --out writer-core
```

When a delivery rule uses a stored request, `--lean` also includes the [request laws](bin/core/Requests.lean). For a live list of any length and any prefix width, each real selection has a symbolic representative. Removing that position shifts the later rows. A new issue appends at the current length. `kernel.requests` identifies the affected reply tags, retained widths and theorem names. Lean checks the abstract representation. The [array comparison](../04-bench/automatic/core-delivery.test.mjs) separately checks the emitted solver formulas on small lists.

Run `node --test 04-bench/automatic/core-protocol.test.mjs 04-bench/automatic/core-transactions.test.mjs` with [Lean 4.22.0](../scripts/README.md#tools) installed. The [audit](bin/core/kernel.mjs) checks the named theorems with warnings treated as errors. The accepted dependencies are `propext` and `Quot.sound`. The store and TypeScript implementation still need separate correspondence evidence.

### Counting commands on a decision table

Run the following without the companion policy. `--temporal` discovers counts automatically. `--lean` also checks all the finite upper bounds in the final tables with [Lean 4.22.0](../scripts/README.md#tools). `--require peak/Interface.operation/N` pins an exact maximum for CI. It needs a table ceiling of N and an execution with N recorded commands. Omit `--require` to inspect what the program does.

```sh
compiler/bin/gamma verify 04-bench/exp2-payout/payout.gamma --core \
  --temporal --monotone-time --lean --require peak/Bank.bank_payout/5
```

On Payout the [test without even the contract](../04-bench/automatic/core-programs.test.mjs) discovers five. Resetting the counter leaves a charged loop and the test records more than five requests in one instance. On Writer use `peak/Storage.write/1` for one batch and `peer/peak/Ledger.record/1` for one caller. A bounded count belongs to the current implementation. The choice of a release requirement belongs to the owner. Requests, local tickets, transport attempts and recipient effects are distinct.

[Command bounds](bin/core/counts.mjs) charge each issued command or local post once, including the initial transition. Two sites on one decision can cost two. The [component algorithm](bin/core/digraph.mjs) finds regions in which every cell can get back to every other. One charged edge in a reachable region gives a loop on that projection. Without such a loop, commands are charged only between regions. The largest cost up to each region is the proposed upper bound there. The checker tests every edge independently and gives one path of that cost. Such a path can combine observations that no execution can combine.

Inspect `subjects[i].temporal.bounds`. A bounded row has a `limit`, a `rank` for every cell (null can denote an unreachable cell) and an abstract `path`. A charged cycle has a `prefix` and a `loop`. Row numbers start at one. `observed` records the largest count in one reopened execution, including worker and joint loops. A caller count always concerns one task. Standalone programs can try an additional guided path and, if it fails, search for the total through another path. `trials` records the attempts. A loop can arise from lost information. It does not establish unbounded execution.

[Lean](bin/core/Protocol.lean) checks the initial cell and every edge and applies an induction theorem to finite paths of any length, including atomic groups and rollbacks. It assumes the supplied table and charges. Table coverage, correspondence to source, and attainment in SQLite need independent checks. [Tests](../04-bench/automatic/core-counts.test.mjs) include deliberately changed edges and bounds.

### How far does a command count travel?

With `--temporal --lean`, inspect `kernel.workers`. The [worker theorem](bin/core/Claims.lean) and the table theorem use the **same number of committed requests** for a single operation of a single instance. One `settlement` means retiring a dispatched request with a reply. A timeout, expiry or uncertain crash can count. Writes also have a ceiling on calls to the runner's `execSend`. Losing a claimed write before handoff can leave zero calls and one settlement.

| Route | Committed commands | Settlements | Adapter calls |
| --- | --- | --- | --- |
| Payout `Bank.bank_payout` | ≤ 5 | ≤ 5 | ≤ 5 |
| Payout `Bank.bank_lookup` | ≤ 5 | ≤ 5 | Open. A read can be reclaimed. |
| Writer `Storage.write` | ≤ 1 per batch | ≤ 1 | ≤ 1 |

Use `calls/OP/N` and `settlements/OP/N` with `--temporal --lean` to pin exact maxima at those two boundaries. Like `peak/OP/N`, they require a checked ceiling of N and at least one reopened execution that reached N. For a positive call or settlement maximum, that execution must contribute N distinct [audited request histories](#checking-each-request) on the same instance and operation. Each must contain the requested observation exactly once. A write with a proven command maximum can still expire before handoff. A read with one observed call can be reclaimed after a crash. Either situation can prevent the requested call maximum from being established.

```sh
app=04-bench/exp2-payout
compiler/bin/gamma verify "$app/payout.gamma" --core --policy "$app/payout.policy" \
  --temporal --monotone-time --lean --require calls/Bank.bank_payout/5 \
  --require settlements/Bank.bank_payout/5 --require settlements/Bank.bank_lookup/5
```

For a standalone program the search also targets later replies, even if no one requested a particular count. It tries explicit worker maxima first, then up to eight further targets. On a program with deadlines it first tries to issue while the cutoff is still ahead, tries [expiry](../journal/2026-12-19-two-ways-to-finish-a-write.md) as a possible final settlement, then retries without those preferences if needed. These choices guide execution only. The proof still has to cover expiry. The [independent reader](bin/core/transport.mjs) checks each actual claim, call and reply against the original commands, [ordered SQL changes](bin/core/outbox.mjs) and final statuses. In a fresh replay, `transport.changes` records each outbox insert and update that survived rollback, with `Invoked` at adapter entry. `transport.work` also keeps the [observed group](bin/model/measured-store.mjs) returned to a pump, adapter entries, read resets and restarts in order at their saved revisions. Temporary triggers exist only on the verification connection. This checks intermediate writes inside a committed transaction even if an outside observer only sees its final value. For a linked program the same checks use the paired runs already collected. Use `peer/` to ask about the other endpoint.

For a [reopened execution](bin/core/transport.mjs), compare `worker.claims`, `worker.calls` and `worker.settlements` on each remote row of `subjects[i].temporal.bounds`. A claim reserves work in SQLite. A call enters the adapter. A settlement retires the request with an answer. These are independent maxima. Follow each `trace` to find the actual history. A failed transaction can leave the earlier handoff visible. If a reply aborts while a sibling call is still running, [replay observes the failed dispatch](../journal/2026-12-19-an-error-before-the-round-ends.md) before the pump finishes and checks the claim and payload against the proposed input.

The proof assumes the recorded decision table and the worker's transitions on a continuous SQLite history. The [checker](bin/core/kernel.mjs) compares the read or write mode on the executable layout, source plan and table. Named lanes count separately. The bound stops at the adapter entrance. One call can still make several transport requests or produce no effect. A local ticket uses the [queue law](#transaction-laws) instead.

### Checking each request

A ceiling of one settlement leaves a question open. Which reply won? On a read that was claimed twice, only the replacement can settle it. With `--lean`, the [generation proof](bin/core/Outbox.lean) covers any number of read resets and rollbacks. The same proof relates each allowed history to the [worker counts](bin/core/Claims.lean).

For the concrete side use `--out DIR` with the command above. In `report.json` find `subjects[i].outbox`, the inventory of fresh histories used for worker counts. Each entry gives its trace, number of requests, number of observations and digest. `kernel.outbox.histories` links each request to the two audited theorems in `Review.lean`. A history with zero requests can appear alongside others. If there are no observed requests there is no per-request proof section.

- `AttemptN.observed` checks the ordered steps from a fresh pending request to its reopened row. When an answer settled the row the statement keeps its generation separately from the one in SQLite.
- `AttemptN.counted` maps those same steps to worker accounting using the independently recorded number of adapter entries. A cancellation can occur before or after handoff.

[Identical projections](bin/core/generations.mjs) reuse the same proofs. Binding a request to its instance, immutable arguments and operation is a separate executable check. The log covers the fresh runs reported for these counts. It leaves other schedules, upgrades, lease eligibility and recipient behavior outside that claim.

### When should the host ask again?

The [scheduler check](bin/core/eligibility.mjs) runs on the fresh SQLite histories used for worker counts, including linked callers. It reads the outbox and timers directly. The driver records the exact calls its adapter is holding. The comparison uses a fixed clock and a stable snapshot. A launch refused before its first commit retains the refusal evidence and contributes no scheduler observation. It checks the full lists of abandoned claims and due timers as well as the answer to `wake()`.

- Recoverable claims come first, then due timers, then pending commands.
- A call held by the current adapter is exempt from recovery even when its lease expires. A changed boot loses that exemption.
- With nothing ready, report the earliest eligible timer or lease. A timer names a tie. Otherwise report `Blocked`. A new caller input can still change a blocked instance.

See `subjects[i].wakes` for counts per history. In a saved replay, `wakes` records the inputs and observed answers. The same row can be eligible at several cuts. These counts measure observations. An external input can still win a race against a due alarm. No check here requires the host to run on time.

With `--lean`, the [fixed snapshot theorem](bin/core/Wake.lean) asks when **any** work can run with the same rows, boot and reservations. For an arbitrary list of work and signed integer times, `ready` needs an eligible row now. A later deadline must enable some row then and none earlier. A blocked snapshot stays blocked however far the clock alone advances. Changing any reservation, row or boot requires a new observation.

[Generated proofs](bin/core/wake-law.mjs) use the observed time and answer. `kernel.wakes.histories` lists the checked theorem for each cut in order. Reasons and tie breaking stay in the executable comparison. A [timer without any remote commands](../04-bench/automatic/core-cli.test.mjs) can exercise this law under `--temporal --lean` even with no finite command counts. A linked check still requires an actual publication. The theorem relies on Lean's propositional extensionality through its signed integer order lemmas.

### Rechecking saved evidence

Repeat the command with `--recheck DIR` in place of `--out DIR`. Use the original arguments, including the same program, policy, peer, required checks in order, window and schedule. This example rechecks the Payout archive created [above](#the-verification-core).

```sh
app=04-bench/exp2-payout
compiler/bin/gamma verify "$app/payout.gamma" --core \
  --policy "$app/payout.policy" --fixed-window Bank.bank_payout=6d \
  --require Inv_payment_limit --require Reach_fifth_payment_request \
  --recheck payout-core
```

The [checker](bin/core/archive.mjs) rebuilds in a temporary directory using the current checkout and tools. It reads the saved folder as data. It compares the file inventory, emitted code, solver inputs, proof results, recorded decisions, policy, model and report. Both sides of a local call and earlier refinement passes are included. With `--temporal` it reruns TLC and independently reads each original log against the reconstructed graph. Timestamps and process IDs can differ between runs. The saved log still has to match its recorded digest.

- `reproduced` means the evidence check succeeded. An original failed requirement still exits nonzero.
- `mismatch` fails the check. Look at the file or report field it names. A different tool version, search result or valid counterexample can require a fresh archive.
- `incomplete` means the fresh run failed before the gate. A saved success cannot replace a missing solver. The [shared solver runner](bin/core/solver.mjs) requires a clean exit even if all expected answers appeared before an interruption.

This is strict reproducibility under the recorded profile. It trusts the checker, projection and tools. The report digest identifies the supplied record. Reproduction alone cannot authenticate its publisher, prove that a particular binary was deployed or establish that the recipient performed an effect.

### Temporal checks in the core

With [TLC installed](../scripts/README.md#tools), try one additional question. Can a worker reach its receipt-watching state and still wait forever?

```sh
app=04-bench/exp4-payments
compiler/bin/gamma verify "$app/writer.gamma" --core --peer "$app/payout-v2.gamma" \
  --temporal --require model/Live_find_receipt --out writer-core
```

The finite model satisfies `Writing ~> Watching`. It also contains a fair cycle in `Watching` that times out forever. Require `model/termination` to fail CI on that second result. The [linked tests](../04-bench/automatic/core-transactions.test.mjs) independently exercise a write lost before handoff. One successful two-ticket execution does not rule out this cycle.

```sh
app=04-bench/exp2-payout
compiler/bin/gamma verify "$app/payout.gamma" --core --policy "$app/payout.policy" \
  --require Inv_payment_limit --require Reach_fifth_payment_request \
  --temporal --monotone-time --require model/Live_settling_eventually_finishes
```

To check [both ends of a local wait](../04-bench/automatic/core-callers.test.mjs), use the payment task and its Writer.

```sh
app=04-bench/exp4-payments
compiler/bin/gamma verify "$app/payout-v2.gamma" --core --peer "$app/writer.gamma" \
  --temporal --require model/Live_resolve_post --require peer/model/Live_find_receipt
```

Both responses hold in their models. Add `--require peer/model/drain` to make the command fail on an unanswered batch. On the caller `model/drain` means that a wait eventually clears. On the worker it means that all assigned tickets eventually leave the batch. The caller can always keep waiting in the ordinary profile. Its local call has no transport timer, claim or automatic answer. When the source explicitly declares `fair` for that call, `model/fair/` adds a separate check assuming a continuously enabled local answer eventually occurs. For example, in [Publish](../04-bench/exp5-publish/publish.gamma) with [Indexer](../04-bench/exp5-publish/indexer.gamma), `model/fair/Live_finish_commit` holds, `model/Live_finish_commit` fails and `peer/model/drain` fails. The worker has supplied no general guarantee of that assumption.

For the preceding PayoutFlow command, try removing `--monotone-time`. With regressing time the model can keep moving back across a timer deadline. With nondecreasing samples, weak fairness for clock advance and worker actions and an eventually stable host, the modeled settlement response holds. The earlier cancellation phase can still receive unsuccessful answers forever. Monotone time is an explicit environmental assumption for all samples.

`model/fair/Live_draining_eventually_finishes` also uses the two declared `fair` replies. For each state handling such a reply, either eligibility lapses infinitely often at committed cuts or a matching published step recurs infinitely often. Eligibility means the same state has live work for this operation and a possible non-refused row for this answer. It spans claim, handoff and retries. The premise concerns an operation in a state, with no per-request delivery promise for concurrent siblings. This is a condition on model behaviors, never evidence that a real provider will cooperate. Removing either commitment restores a timeout cycle. `gamma ci` requires the conditional result when fairness is declared and prints the ordinary result as well. Pin `--require model/Live_NAME` to demand progress without that assistance.

- `--temporal` checks one endpoint, or both with `--peer`. Each has its own finite schedule and history checks. For a local caller supply its worker. In a pair use `peer/model/` for the other schedule. To check their interactions add [`--joint`](#one-queue-for-a-task-and-its-worker). Try [Payout without a policy file](../journal/2026-12-19-payout-without-the-extra-policy.md) for an example of automatic refinement. `model/Live_NAME` requires an activated response that holds on the finite graph. A plain `Live_NAME` remains open in this core. `model/termination` concerns all modeled starts. Unrequested model counterexamples remain visible.
- The [projection](bin/core/finite.mjs) preserves joint combinations of facts on each decision. It checks each row and proves coverage back against the original obligations. It needs exact pending work and a checked capacity of up to four live requests per operation. [Request counts](bin/core/population.mjs) are tracked jointly so mutually exclusive operations can be recognized. Each active sibling retains its position through a stay. Fairness is per position, and reply replay must match the original issue. Relationships between the values of several pending requests can still be lost. The state predicates for policy counts saturate above their highest tracked threshold, capped at eight plus an overflow class. [Path costs](#counting-commands-on-a-decision-table) count every occurrence separately. A budget failure or missing tool leaves the check unverified.
- Inspect `temporal/Core.tla`, `table.json`, `projection.smt2`, `Graph.dot` and the configuration and log for each property under `--out`. The [second scheduler](bin/core/schedule.mjs) checks all states, initial states and labelled transitions. A [graph algorithm](bin/core/fair.mjs) checks fair continuations, verdicts and counterexample loops. The [controls](../04-bench/automatic/core-temporal.test.mjs) mutate both an action and a fairness clause.
- [Predicate refinement](bin/core/separate.mjs) can eliminate an impossible cycle. Try up to eight distinct decision sequences per pass, including cycles from the command count analysis. Give questions that have had fewer successful refinements priority. Ask a Horn solver for separating facts along up to 24 decisions. Independently check every implication, then observe both truth values in the model. Require original coverage, recover the old rows by forgetting the extra facts, exclude the impossible sequence, rerun TLC and check the new graph. Stop after at most three refinements. Look in `subjects[0].temporal.prior` for earlier answers. File names are relative to `temporal/` and the pass's `directory`, initially `.`. A timeout in the optional search adds no facts.
- [Loop replay](bin/core/cycles.mjs) tries three turns of the decisions in each distinct reported cycle. Check `temporal/cycle-*.json` for the synthetic inputs and observed checkpoints. It compares states, trigger and response values, timers, outstanding operations, issue counts and local tickets. It makes no claim about infinite repetition, adapter truth or every intervening host action. If the loop simply stutters, the standalone probe tries the prefix, checks for outstanding work and reads `wake()` again after reopen. A blocked nonterminal can still accept outside input. Missing peers, regression or a budget can leave a cycle untested.
- [History matching](bin/core/history.mjs) asks the reverse question. Is each recorded execution compatible with a single path through the checked schedule? Inspect `subjects[0].temporal.histories` for the decision `rows` and the `work` observed after each revision. `cycles[].correspondence` covers loop experiments. Each reported claim reserves the whole observed group. The path must follow handoffs, resets and restarts in order, including outstanding work after the last decision. Between these actions the checker can insert clock movements permitted by the selected profile. A mismatch or budget failure fails the profile. The first divergence from a particular loop can also be reported when the observed history matches a different path. The original temporal result stands.
- For a standalone executable [competing orders](bin/core/races.mjs) try up to twelve caller entries at the due time or one millisecond later. A [paired sample](../journal/2026-12-19-the-clock-and-the-pump.md) must reproduce the durable prefix, cancel the timer in one run, fire it in the other and survive reopen. Inspect `temporal/race-*.json` and `subjects[0].temporal.races`. `callerPath` and `alarmPath` check the observed histories against the model separately. Both orders supply evidence for owner rules. A caller that arrives after termination may produce no decision. An ignored caller may increase the durable version with all projected data unchanged. Neither satisfies `seen`. Each result concerns sampled states and commands. Skipped or unresolved orders give no assurance. No policy about which side should win is assumed.
- With deferred caller events, add `--fifo 2` to model a queue of at most two inputs. Bounds 1 through 4 are available on standalone programs. The model preserves multiplicity, ordering, restart and the transaction boundary. It chooses payloads when handling the events. `model/Live_NAME` sees intermediate decisions of successful transactions. `model/committed/Live_NAME` checks the trigger and goal at completed boundaries. Both claims apply only within the selected bound. This option supplies no evidence that the real queue fits that bound.
- Replay uses the clock of the releasing decision. The [separator](bin/core/separate.mjs) can learn a predicate relating saved data to the last sample. In the schedule, a row needs an unsatisfiability check under clock equality to be excluded from replay. It stays available to callers. Inspect `same-sample.smt2`, `temporal.replay` and the refinement passes. This projection can still forget which of several data values made a row possible.
- The [transaction probe](bin/core/groups.mjs) tries up to 24 groups. It takes a concrete sequence, delivers caller inputs early, checks the durable queue and compares the resulting revisions. Another connection reads during each handler. A second run throws before the last replay publishes. Both stores must agree with the respective expectations after reopening. An observed mismatch fails the profile. See `temporal/group-*.json` for inputs and evidence. [Payout and other examples](../04-bench/automatic/core-defer.test.mjs) include two early approvals, repeated releases in one run, a skipped message consumed after a later arrival and a terminal with an unused input. The evidence gives each release its own `groups[]` entry. The runner checks arrival and handler order separately.
- Without `--fifo` the model allows host inputs between decisions and abstracts deferred replay order. Both modes keep separate timer bands. It can forget correlations between the clock, data and dispatch cutoffs. It covers successful publications and permits stuttering. A cycle is evidence about this model. A real incident needs an executable prefix and a separate argument for indefinite repetition.

The scope starts at fresh launch. Run the ordinary verifier separately for its existing TLC, outcomes and Lean requirements. Keep migration checks, host contracts, recipient audits and recovery tests. See [the design and its controls](../03-designs/verification-core/README.md).

### One queue for a task and its worker

Add `--joint` to `--peer --temporal` to check one shared local store as well as each endpoint. Either file can go first.

```sh
app=04-bench/exp4-payments
compiler/bin/gamma verify "$app/payout-v2.gamma" --core \
  --peer "$app/writer.gamma" --temporal --joint \
  --require joint/flush --require joint/Live_resolve_post
```

The two requested checks pass. Try adding `--require joint/drain`. A caller can remain queued while Writer times out reading storage. The result changes to `UNVERIFIED`.

| Request | Question in the joint model |
| --- | --- |
| `joint/flush` | If an unassigned head is ready, does a batch start or answer it? |
| `joint/drain` | Does each posted ticket eventually receive an answer? |
| `joint/Live_NAME` | Does the caller's named response hold for each of the two caller addresses? |
| `joint/service/drain` or `joint/service/Live_NAME` | What if repeated opportunities to publish an answer in this model imply repeated publication? |

The [shared store](bin/core/linked.mjs) starts empty. Either caller can start, stop or post. Only a worker step that answers the oldest assigned ticket can resume its caller. A new post during that return goes at the back. A later caller cannot enlarge an active batch. Rejection leaves the published state unchanged. Crashes affect every live participant together. An assignment holds at most two tickets. There is one active worker at a time and one unanswered request per caller. Caller starts are optional.

[TLC](bin/core/Linked.tla.in) and a separate graph search construct the product from the final endpoint schedules. They check the same labelled transitions, ownership, outstanding counts and responses. Distinct decisions can lead to the same labelled edge when a worker retires or a callback refuses a proposal. The checker compares how often each edge occurs. When these counts differ, `graph.edges` counts distinct transitions and `graph.derivations` counts their occurrences. The checks assume an eventually stable host, weak fairness for eligible flushes and the same clock and scheduler fairness as the endpoint models. They exclude any `fair` declaration for the local answer. See `joint/Core.tla`, `joint/Graph.dot` and `report.json` under `--out`. Only `joint/service/` adds strong fairness of publication.

The [shared history check](bin/core/joint-history.mjs) looks for one path through this graph for each reopened paired run. It checks the actual assigned head and optional next subject, order, receipt, resumed caller, proposed value and caller's recorded input. A reply and resume must match the same edge. A rollback can leave the published data unchanged. The standard paired scenarios cover sequential admissions, one assignment and a reopen. For each claim and adapter entry it records the order and sees which revision of **every** participant is already committed. A claim for one caller cannot move ahead of another caller's publication. The scheduler can fill in intervening clock movements. Inspect `joint.histories[].work` alongside `commits`. Actor zero is the worker. Actors one and two are the callers. A mismatched history fails the review even without a named requirement. Inspect `joint.histories`.

For a counterexample the [joint replay](bin/core/joint-cycles.mjs) expands up to three turns and tries the proposed interleaving with the real SQLite pump. Read `joint.cycles` and `joint/cycle-*.json`. It compares each caller, the worker, which one committed, the pending order, active prefix size and who received an answer. A late second post stays outside the existing assignment. A history compatible with a different path can still diverge from the requested cycle. The run covers one batch. It can skip a crash, expiry, timer, extra assignment, refusal or an unsupported path. Repeating a decision sequence finitely gives no guarantee it can repeat forever.

The [payments example](../03-designs/verification-core/writer.md#implemented-progress-checks) passes `joint/service/drain`. A projected opportunity can exist even when storage never received a write. That assumption requires evidence outside this model. The [indexer](../04-bench/exp5-publish/indexer.gamma) can time out reading a revision forever before it has a reply to publish, so even the additional assumption leaves a counterexample there. The joint check abstracts payload values and timer correlations. Use the scalar and [queue checks](#transaction-laws) for subjects, receipt comparisons and real routes.

## Checking a contract

For liveness, also install Node 24 and Z3 as described [above](#can-the-decision-commit).

CI [builds a pinned revision](../scripts/README.md#tools) with Ant and JDK 21. For a local binary, install a JDK and run `npm run tools:tlc` from the checkout with curl for [TLA+ tools v1.8.0](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0). For offline installation, supply `TLC_ARCHIVE` pointing at the same release. To use another jar, set `TLC_JAR` to its absolute path. Run the following after building the compiler at the root.

```bash
npx gamma verify 04-bench/exp2-payout/payout.gamma --require Inv_paid_requires_approval
npx gamma verify 04-bench/exp2-payout/tests/fixtures/drain.gamma --json --out drain-report
node --test 04-bench/verify-cli.test.mjs
```

`linear_live` describes the presence of an obligation at a commit. [The model](src/codegen_tla/resources.rs) derives required handles from the state schema, including records and aliases. It tracks direct optional handles separately. A new handle can arrive after initialization and a close can coincide with acquiring its replacement. A conditional handle hidden inside another value can block export (`E0820`). The [transfer controls](../04-bench/automatic/handle-movement.test.mjs) move a matched job through a local alias, another slot and a required state. A matched handle can have its own variants, even ones called `None` or `Some`. Those tests can admit both branches independently of slot occupancy. An unresolved transfer can stop export before TLC runs. [The lease controls](../04-bench/resources.test.mjs) cover a restart between acquisition and release. One bit cannot identify the lease, prove a count or establish that the provider completed its work.

Inside a contract, `holds(State.field)` reads the live bit for a direct `Option<LinearType>` field in that state. `pending(External.op)` reads the modeled outbox for a remote send declared by an external in `uses`. A dispatched request still counts until settlement or cancellation. An emission or local call has no such request. `E0704` rejects an unsupported selector. Both predicates are available in invariants and liveness formulas. Their scope is operation presence and field liveness, without attempt IDs or payload comparison.

`sent(Bank.post) <= 5` compares the number of issued requests with a literal. For example, `witness retry: sent(Bank.post) == 2` needs a path that issues a second request. [The observer](src/codegen_tla/counts.rs) starts at creation, including initialization. Each new issue increments it even on a `stay` replacing an identical operation. Completion and cancellation preserve it. The graph check recomputes this from the send sites. The largest threshold for each operation plus one represents every larger value. Use small thresholds because additional counts multiply the graph. Neither delivery attempts by the host nor commits by the recipient are counted. Unmodeled data guards can produce impossible retry paths.

In `--json`, [`projection`](src/verify/projection.rs) gives the saturation points of `sent` and `savedNumbers`, the selected cutoff field and states, and timer declarations in milliseconds. These are model inputs. A listed delay alone says nothing about when a timer ran. On each trace or witness step, an integer is exact, `{"atLeast":6}` denotes six or more and `null` means unknown or absent in this state. The CLI shows `attempts=1, sent(Bank.bank_payout)>=6` on a reset bug.

[Saved counters](src/codegen_tla/numbers.rs) are separate. In a handler, comparing a saved field such as `p.attempts >= 5` against a nonnegative literal through 64 selects a finite set of values. The greatest tested literal plus one stands for that value and everything larger. Literal assignments, copies of the same field, local aliases and adding a nonnegative literal preserve this information. Other assignments yield an explicit unknown. Both branches stay possible for an unknown or an unsupported guard. The model follows successful decisions and abstracts arithmetic failure and rollback. The [Payout controls](../04-bench/counts.test.mjs) check both the ability to reach five requests and the absence of a sixth using an observer independent of `attempts`.

`seen(External.op::Reply)` records that the machine has handled that exact reply tag on this run. It observes neither the payload nor which attempt supplied it. Model generation records only the reply tags requested by a property.

A [filtered reply](#checking-the-answer) also remembers a selected Boolean field.

`seen(Elapsed)` observes a handled state timer. [Pi's policy](../04-bench/exp7-pi/proposal.policy) requires both approval and a firing since the last approval before writing. Arming a timer, ignoring it or reaching the instant at which it can fire does not count. This observation leaves the timer off the public input channel. It does not measure time.

`seen_since(A, B)` means a handler has run for A and no handler for B has run since that A. It starts false. B need never have happened. If the reset itself is required, also require `seen(B)`. The generated [history variable](src/codegen_tla/history.rs) remembers one bit per distinct pair. An enqueued event counts only when handled during replay. Ignoring it has no effect. No additional fairness is assumed. This is a past observation for TLC, with no runtime storage.

For `witness can_pay: pending(Bank.post)`, `gamma verify` first checks the main model. It then tries to disprove that a pending post is impossible. A named violation with a trace, including a single initial state, is required. `report.json` keeps these positive paths under `witnesses`, separate from errors. This establishes existence in the abstraction, which can allow paths absent from the implementation. `gamma tla` also writes one `<module>.Reach_<name>.cfg` per witness. Running the main configuration alone omits those searches.

With Node 24 and Z3, a [source check](src/verify/witness_source.rs) can also rule out a model witness. For example, two timers may allow a [tie](../04-bench/automatic/timing/README.md) in the model even when one branch wins on equality. Gamma checks every state and named terminal result that could satisfy the witness, including alternatives sharing a public answer. All fields in the same view have to agree on one result. If induction excludes all of them on fresh executions, `verify` exits with `E0827`. The witness has `status: "refuted"` and retains `modelStatus: "reached"` and its TLC trace. A [review](../04-bench/automatic/witness-source.test.mjs) fails for such a candidate even if the executable decisions are unchanged.

A [reply predicate](../04-bench/automatic/README.md#can-this-terminal-actually-give-that-answer) can exclude a route that needs an inadmissible value. The console labels runtime rules assumed by source induction. `sourceCheck.assumedRules` lists them for the whole induction. See `admissions.sites` in `witness-states.json` for the handler, enforced rules, linked fields and possible send sites. See [edits while waiting](../04-bench/automatic/witness-replay/README.md#what-can-change-while-waiting-for-a-reply) for a proof that accounts for each issuing route and a change to stored data before the answer. A rule can occur in the proof without being essential to a particular exclusion. `runtimeChecks[].sendCheck` concerns a separate `Send_` check. This assumes the fresh runner enforces each rule before the decision. Other replies and unguarded ways in still count. If each initial branch issues a single request and saves fields together on the only way into a state, `admissions.sites[].initial` can tie them to that same branch. A later update, a competing send or an incomplete assignment check prevents this step. See the [door experiment](../04-bench/automatic/witness-replay/README.md). If the check cannot link a request it leaves that value unconstrained. An invariant failure in the control model still blocks verification even if induction rules out all matching source states.

For [guards that build a string](src/refine/scalar/induction/words.rs), source induction can check whether the pieces could spell a literal. In `x + "@" + x == "x@y"` the same input has to supply both halves. Each use within the guard contributes the same UTF-16 units. Separate decisions can choose independently. Up to 32 equations per plan, each with up to 32 expanded pieces and 128 fixed units including the target, can constrain a result. Variable inputs have no such length bound. An unmapped piece, a skipped equation or a solver timeout supplies no exclusion. The ordinary TLC graph is unchanged.

A witness with `sourceCheck.status` of `not-excluded` means the state check left at least one possibility open. `candidateResults` and `excludedResults` distinguish an impossible `Done.Reject` from an impossible `Done`. `traceExclusions` names states or results excluded along the displayed path, which can be only one of several possible paths. `unavailable` means the proof did not complete or a tool was unavailable. Both leave the bounded result in place. Neither establishes that an execution can produce the answer. Use `--out` to retain `witness-states.json` and replay the certificate with `z3 witness-states.smt2`. Expect `sat` followed by `unsat`. Programs without a model witness start no additional solver.

On a failed state invariant Gamma [tries the violation in SQLite](../04-bench/automatic/README.md#can-the-running-program-violate-the-invariant). In `claims[].execution` distinguish `replayed` from `other-execution`. Both have a committed counterexample. Only the first follows the projected model path. With Z3, `claims[].sourceCheck` distinguishes an impossible step, an impossible final result and a proof excluding every possible violating result from a fresh start. A contradictory execution or a mismatched proof build adds `E0829`. Neither a missing example nor a missing runner clears `E0807`. Finite replay does not decide liveness.

Gamma also tries to [reproduce each positive witness in SQLite](../04-bench/automatic/witness-replay/README.md). Look at `witnesses[].execution`. A `replayed` example matched the model's event order, action kinds, state labels and projected answers. An `other-execution` example satisfied the whole requirement on a different path. `unreplayed` means the bounded search found no example. `unsupported` and `unavailable` give no execution evidence. These examples use simulated time and hypothetical external replies. Review the inputs and the committed observations in `--json`. Models with no reached witness skip this work.

The [input search](../04-bench/automatic/witness-replay/README.md#one-input-used-more-than-once) can propose a value that occurs more than once in a computed string. It can also [solve for several fields](../04-bench/automatic/witness-replay/README.md#two-fields-in-one-label) when their assembled text is compared with a literal. It rechecks the whole program on those inputs.

When earlier searches miss a permitted remote reply, [joint input search](../04-bench/automatic/witness-replay/README.md#finding-a-permitted-reply) can solve for initial arguments and a reply together. The store still requires the matching live claim. See `execution.admission` for the extra search budget and assignments. With the remaining budget, `other` looks for a different sequence leading to that guarded reply. For one repeated caller update before that answer, `repeated` varies the number of steps up to the existing 32-step replay bound. If the final answer fails a rule, `issued` tries a reply bound to the sends along that path. See the [warehouse example](../04-bench/automatic/witness-replay/scan-claims.test.mjs). A committed example must still satisfy the full witness. No solver assignment alone earns a witness.

To require an actual example in CI, use `--require Example_retry_after_crash` for the `retry_after_crash` witness. One execution must satisfy the full formula. A different path to the same required answer qualifies. A missing example blocks with `E0828` even when the bounded model reached it. `E0829` means the observed execution and a source exclusion disagree. An absent named witness still blocks with `E0806`. The [controls](../04-bench/automatic/witness-replay/required.test.mjs) distinguish these cases.

All stated properties run. Repeat `--require` to fail if an expected property disappears or changes kind. Prefix each name with `Inv_`, `Live_`, `Reach_`, `Example_`, [`Outcome_` or `Resume_`](#checking-a-business-outcome). This pins presence, so review changes to the formula too. `--out` needs a new directory. It retains `report.json`, the generated model and configuration, and the TLC log when available. TLC runs in its own temporary directory with one worker, a fixed seed and a three-minute limit per invocation. On an unnamed progress failure the verifier tries individual properties to recover a name and trace.

| Result | Meaning |
| --- | --- |
| `bounded` | The finite model passed TLC with at least one declared property. Both [`verify`](src/verify/tlc.rs) and [`compose`](tlc.mjs) require a clean exit and a final state count with an empty queue after the completion message. This is the only successful exit. |
| `counterexample` | A safety, progress or deadlock check failed. Follow the trace and rerun the command printed in the report. Other claims remain unverified. |
| `invalid` | Source loading or static checking failed. |
| `unverified` | A required claim, reachable witness, model feature or tool was missing, or checking did not complete. |

### Keeping a public policy outside the implementation

`gamma verify task.gamma --policy caller.policy --require Inv_authorized --require Reach_can_post` applies a second file containing just a contract. For a program that declares the corresponding operations the file can read as follows.

```gamma
contract {
  invariant authorized: always (pending(Bank.post) ==> seen(Approvals.check::Granted))
  witness can_post: pending(Bank.post)
}
```

[The policy reader](src/verify/policy.rs) adds the properties to the program's own checks. It accepts invariants, liveness and witnesses. It can observe selected public view values, handled events, timer firings and replies, issued and pending remote sends and termination. Private state and resource fields, assumptions and executable predicates are excluded. Duplicate obligations of the same kind are rejected. A policy error points into the policy, while the associated trace points into the program. `--out` saves the reviewed bytes as `owner.policy`. Pin this file in CI. A name alone cannot prevent changing the rule.

Before a `--policy` run can pass, Gamma runs one more TLC search on the source as it stood before adding the policy. The original contract stays in place. If the policy is the only source of claims, the ordinary search still explores the control graph. `--out` saves this second model, configuration, log and graph under `ordinary/`. It does not repeat the witness searches.

[The comparison](src/verify/coverage/preservation.rs) starts at the two initial states. Each observed history has to offer every choice of its ordinary state, with the same projected destination. A single ordinary reply can split into several actions. Gamma tracks the branch taken in the source even when recording a Boolean reply changes their order. Every alternative must stay in the same weak fairness group. A fair step that leaves ordinary state unchanged must also leave observed state unchanged.

Gamma projects histories to the events and ordered pairs requested by the original program, caps counters at their original thresholds and removes extra terminal results. It keeps the queue, live timers, pending operations and other ordinary data. The JSON field `policyPreservation` records both graph sizes, the number of split actions and the number of weak fairness groups checked.

A failed comparison gives `unverified` and `E0826`. Suppose the ordinary model uses four fields and a policy observes a fifth. Losing a previously selected field fails preservation, even if both choices led to the same state. An observation can also remove a branch left open by a large expression. The [controls](../04-bench/policy-preservation.test.mjs) compare the source choices in both models, including replies where the policy adds a field and all ordinary alternatives survive. A shared translation mistake can still pass.

This is an explicit verification input. `gamma check`, `gamma build`, ordinary `gamma tla` and `gamma verify` without `--policy` do not read it. It does not alter execution. Payloads, attempt identity and the generated client still need separate execution and observation checks.

A nonterminal state can also hold [one enum as its entire payload](../04-bench/automatic/README.md#does-a-saved-enum-stop-a-retry). If its constructors have no data, a later branch can distinguish known constructors including copies through other states. Unsupported assignments keep the possible branches open. The model omits this column when no branch uses it.

A `match` or `if let` can use an [inline enum slot](src/codegen_tla/values.rs) only when the scrutinee comes from that saved field. Local aliases preserve this fact. Event and pattern bindings hide an earlier binding with the same name. An event payload, a nested record or a field on a different state cannot select a branch from a coincidentally matching slot name. Unmodeled choices can take either path.

### Checking the answer

The [publisher](../04-bench/exp5-publish/publish.gamma) gets one decision. Tie the result to the value of that input and check that both decisions remain possible.

```gamma
contract {
  invariant win: always (seen(Catalog.publish::Decided where accepted == true) ==> view(v1.status) == "Published")
  invariant loss: always (seen(Catalog.publish::Decided where accepted == false) ==> view(v1.status) == "Conflict")
  witness won: seen(Catalog.publish::Decided where accepted == true)
  witness lost: seen(Catalog.publish::Decided where accepted == false)
}
```

One direct Bool field per reply tag can be selected with `== true` or `== false`. A missing or mistyped field, caller event or timer is invalid (`E0711`). Two distinct fields on one tag are unverified (`E0824`). Use this in an inline contract or a separate policy. A handled input adds a fact that persists for the life of the instance. Repeated decisions can make **both** facts true. An ignored reply adds neither. The generated application stores nothing extra.

The [model](src/codegen_tla/replies.rs) considers both values of the selected history field on every handled reply, even when the handler ignores the payload. It follows direct reads, local aliases and Boolean operations on known values within that reaction. [Saved flags](src/codegen_tla/booleans.rs) can carry those values into later decisions. An unknown condition can leave both branches open. See `inputCoverage.openGuards`. Fair delivery of a reply never promises a particular value of its field.

The [tests](../04-bench/reply-flags.test.mjs) compare the public answer with a running SQLite application. In `report.json`, `projection.replyFlags` names the history selections, `replyFlag` or `replyInputs` identifies this step's input and `seenFlags` gives accumulated history.

### Recognizing a finished ticket

[Automatic review](../04-bench/automatic/README.md#can-the-reader-tell-when-it-is-finished) compares the answers each view version gives while a task is unfinished with its terminal answers. The report can identify a single field or a combination. The check covers successful reads and includes every declared state. For payment `v2.status`, `"Posted"` still means unfinished. If a view returns stored text or a Boolean, a [second check](../04-bench/automatic/README.md#can-the-program-actually-store-that-answer) can separate answers for fresh jobs using all assignments to that value. [One SQLite history](../04-bench/automatic/README.md#can-the-same-answer-mean-still-waiting-and-finished) can also show the same answer before and after completion. [Another comparison](../04-bench/automatic/README.md#can-two-completed-jobs-look-the-same-after-different-work) can show identical final answers with and without a write. Both questions appear in `--brief`. [A conditional result](../04-bench/automatic/README.md#can-a-reply-rule-exclude-the-overlap) explicitly names its reliance on the program's executable reply rules.

### Checking public results

An [appointment](../04-bench/exp6-first-use/appointments/main.gamma) can finish when a visitor checks in or when a timer expires. A policy can ask what a client sees without knowing either internal state name.

```gamma
contract {
  invariant honest_arrival: always (view(v1.status) == "checked-in" ==> seen(CheckIn))
  invariant done: always (is_terminal ==> view(v1.finished) == true)
  witness positive: view(v1.status) == "checked-in"
  witness absent: view(v1.status) == "no-show"
}
```

Use `view(v1)` for a scalar result. The selected version and field must exist and have the exact String or Bool type of the literal (`E0710`). Use `==` or `!=`. A renamed value can make an implication vacuous, so require a witness. The [tests](../04-bench/public-views.test.mjs) rename the private state and then change only a published status. The first edit passes. The second reports a visitor who never arrived.

The [exporter](src/codegen_tla/views.rs) determines the selected field for each state. A direct literal works even if another field, such as the appointment deadline, depends on data. An unsupported calculation in the selected field returns `unverified` (`E0823`). The TLA+ formula tests membership in a set of state tags. The source evaluator checks the original view arm independently. `report.json` lists the selected values under `projection.views` and the corresponding `views` on witness and failure steps.

A terminal state such as `Returned(result)` can also match its enum payload directly. Each case must supply a literal for the selected result or field. Each incoming path must supply an explicit constructor. A conditional choosing between constructors can preserve both possibilities. A [local enum helper](src/codegen_tla/views/returns.rs) can choose them too. A local `let` can name the result or copy a previous name. The proof uses the values at the original call, even if a later line reuses the name of an argument. Nested calls take just their arguments. The exporter follows up to 24 calls and 256 helper terms and local bindings per result. A dynamic enum parameter or an imported result helper can leave the result unknown. One opaque path prevents an automatic claim about the terminal's constructor. Open data choices are listed in `inputCoverage.openGuards`. The model stores one extra enum tag when required. The view table shows a map for that state, keyed by variant. The trace names the `viewVariant`. Compare [two versions of the payment view](../04-bench/exp4-payments/payout.policy) with [the generated clients](../04-bench/observations.test.mjs).

This covers the definition on modeled states. The view must execute successfully. Other fields can still fail or carry a wrong value, a generated client can change the result, and a host may publish something else. Use [observations](#checking-the-public-promise) and runtime tests to compare what callers receive.

### Keeping the original payment deadline

A worker may retry on day five after losing a response. Another six days from then would allow delivery on day ten. To require one six-day window from the first payment request, run this from the repository root.

```sh
app=04-bench/exp2-payout
compiler/bin/gamma verify "$app/payout.gamma" --policy "$app/payout.policy" \
  --fixed-window Bank.bank_payout=6d --require Reach_fifth_payment_request
```

The first issue must have `safe_until` equal to its decision time plus exactly six days. The next issue must carry that same absolute time. A fresh shorter window also fails this particular equality rule. Operations that may start distinct orders in one instance need a different rule. Repeat the flag for different operations. Supply a positive duration in `ms`, `s`, `m`, `h` or `d`.

The [observer](src/verify/coverage/windows.rs) starts at initialization and follows every labelled edge of the checked graph. At each state it keeps two histories separate. One has never sent the request. In the other, only fields that carry the original date on every incoming path count as copies. A loop that loses a copy requires another visit. Field renaming, aliases and record updates are supported. No extra action, variable or fairness assumption is added to the TLA+ model.

`report.json` lists the operation, duration in milliseconds, status and observed source lines under `requestWindows`. A missing issue, an unrecognized expression or a fresh date on a retry returns `unverified` with `E0822`. The [restart tests](../04-bench/windows.test.mjs) include a real execution for each of five payout edits. An open data branch in another program could make such a refusal infeasible at runtime.

This checks source decisions in the bounded model from fresh initialization. It trusts expression and branch extraction, including the single time supplied to one reaction. It makes no claim about old database rows, an adapter delaying delivery past the date, the recipient's clock or how long the recipient remembers a request. [A separate Lean proof](../04-bench/counter-proofs/README.md#how-long-can-a-copy-be-delayed) uses this window to derive the delivery bound required by one explicit recipient model.

### Validating event labels

The [exporter](src/codegen_tla/relation.rs) records each action once for `Next`, event replay and diagnostics. Two names that would produce the same TLA+ label stop export (`E0818`). `StepForEvent` rejects unknown tags. A declared caller input ignored in this state can match an unchanged snapshot outside replay. Ignored remote replies, armed timers and queued inputs still require a matching transition. The exporter omits the clock variable, its action and its fairness assumption when no saved cutoff is tracked. An independent queued expiry can still occur. With a tracked field the environment step for crossing the cutoff is `@clock_past_safe`, outside Gamma's event names. Regenerate any trace wrappers using the previous `__clock_past_safe` spelling.

A successful `gamma verify` additionally checks [every reachable state](src/verify/coverage.rs) against the parsed input declarations and the actual labelled successors in TLC's `Control.dot`. Caller inputs, reply variants, armed timers, bounded deferral and the first eligible replay need a matching edge. Clock and terminal steps are counted separately from inputs. Ignored caller events that only stutter stay outside this count. An incomplete graph, a missing input, a wrong queue update or an unexpected label blocks the result (`E0819`). See `inputCoverage` in `report.json`.

The [branch check](src/verify/coverage/effects.rs) compares every alternative enabled by a [decision path](src/codegen_tla/paths.rs) with a specific labelled edge. It checks the destination, pending requests, timer and retry generations, enum assignments, resource presence and selected counters. An unresolved data test admits all its alternatives. `inputCoverage.openGuards` lists source lines where a reachable path left that decision open. A witness may need concrete inputs that no execution can supply. [One export mutation](src/verify/coverage/tests.rs) removed an outcome without reducing the number of eligible inputs or reachable states. The check still trusts branch extraction, lexical bindings and the selected finite domains. A counterexample can stop exploration before this check.

[A second evaluator](src/verify/coverage/claims.rs) reads the parsed source and owner policy directly. It checks every state invariant in every reachable state, reconstructs `seen` and `seen_since` on every edge and follows each separate TLC witness through the same graph. The final snapshot must satisfy the Gamma formula. For an unreachable witness, no state may satisfy it. This catches a changed TLA+ comparison even when the generated model passes TLC. Disagreement gives `E0819`. `inputCoverage.invariantChecks` counts state and invariant pairs, and `inputCoverage.witnessSteps` counts matched snapshots including initialization. This calculation shares the parser and the finite projection. The [progress check](src/verify/coverage/progress.rs) separately evaluates temporal formulas on this graph.

For a successful run, `inputCoverage.progressChecks` counts the source progress rules checked again. Gamma reconstructs which groups of deliveries have weak fairness from declarations, timer generations and the pending replay. It includes implicit stuttering. The [cycle search](src/verify/coverage/progress/cycles.rs) rules out a fair infinite continuation violating a claim, including a permanently postponed reply. It uses the actual TLC graph, including actions that leave a candidate cycle. A pass still depends on which transitions are present and the environment keeping its promises. [The study](../02-studies/verification-coverage.md#infinite-paths-in-a-finite-graph) gives the temporal definitions. This second search runs after a complete TLC pass. It does not confirm a failing trace against SQLite.

Nested progress conditions can be expensive. Top-level conjunctions are checked separately. For each remaining clause this audit uses four combinations per `~>`, with a limit of 65,536 combinations, eight million edge and combination pairs, and 32 million successor checks across changes of combination. Exceeding the budget leaves the check unverified. Split independent rules to avoid the product.

### The saved cutoff and the queued cutoff

The runner snapshots `safe_until` on each request. Updating a saved
deadline with `stay` can leave the earlier request alive with its original
cutoff. The [model](src/codegen_tla/clock.rs) tracks a single saved field
used as a cutoff, including copies through a named record. `now + 10s`
starts a fresh window. `now` makes it due immediately. Preserving the field
keeps the old comparison. Unknown replacements or multiple independent
fields leave time comparisons open. A deadline supplied at initialization
can be crossed before the first input.

In `--json` the `projection.expiry.linked` operations share the saved
cutoff on every modeled route. `independent` means expiry is possible on
either side of the saved cutoff. Those paths can be conservative. Explicit
fairness for such an expiry would assume too much and blocks export
(`E0821`). `renewable` indicates that a new window can replace another
without leaving the tracked states. A generation bit then interrupts weak
fairness of clock advance across renewals. `pastCutoff` in a trace describes
the resulting snapshot, where the cutoff is tracked.

[Seven checks](../04-bench/deadlines.test.mjs) cover new and preserved
deadlines, independent delivery, repeated renewal, opaque bindings and
the runner interface. The model assumes a nondecreasing clock and stable
time through a transaction. No elapsed duration is proved.

### Assumptions and bounds

The outer `always` in a liveness rule applies at every position. In `always (in Busy ==> (in Done ~> in Idle))`, becoming busy at any time imposes the inner condition from then on. A top-level `A ~> B` already includes this repetition. [Eight comparisons](../04-bench/progress.test.mjs) include an initially true state condition that becomes false on the first event.

A grammar-level `fair Store.save` adds weak fairness for the local reply at each waiting checkpoint. The exporter groups the whole handler, including all its branches. The local call must actually be awaited in this task. Prose `assumes` clauses never add actions. The [CLI test](../04-bench/verify-cli.test.mjs) keeps the same liveness claim with and without the explicit delivery assumption. Only the conditional model passes. A separate composition check has to justify that assumption.

In a state without a timer, an ordinary remote operation that can time out is assumed to receive **some** answer when continuously enabled. A fast response can always beat the deadline. [The retry test](../04-bench/rounds.test.mjs) shows why forcing a particular timeout hides an infinite loop. A same-state reissue can leave the abstract state and outbox unchanged. The generated model toggles a bit for each such operation to distinguish delivery from stuttering. This bit does not identify an attempt. The default treats closing and expiry replies like other outcomes.

The [attempt check](src/codegen_tla/attempts.rs) distinguishes an
uninterrupted request from a succession of cancelled requests. A same-state
`enter` can cancel a pending request and reissue its operation. The two
generations then have separate default delivery conditions. A sibling’s
answer can interrupt this request by reentering. A sibling retry on `stay`
leaves the other request alone. [SQLite comparisons](../04-bench/attempts.test.mjs)
include 100 successes arriving after their requests were cancelled.
The [progress audit](src/verify/coverage/progress.rs) derives retirement
from actual trigger and commit data, independently of the generation bits.
[Lean checks](../04-bench/counter-proofs/README.md#when-one-bit-is-enough)
when these interpretations agree. An explicit `fair API.fetch::Ok` still applies to the continuously enabled
handler across replacements and needs its own environmental justification.

A valid remote reply settles its own request even when ignored. The state, timers, other requests and `seen` / `seen_since` facts survive unchanged. A machine that ignores a timeout can run out of ways to finish. The [ignored reply control](../04-bench/verify-cli.test.mjs) checks a single request and a pair of concurrent requests.

`fair Checks.cancel_budget::Drained` adds weak fairness for this particular remote reply at each state handling it. This is a separate environmental commitment. A service can keep replying with timeouts even though `Drained` is the only reply that permits closing the job. [Two controls](../04-bench/rounds.test.mjs) remove one promised reply at a time and drive a hundred inconclusive answers. Use the unqualified operation form only for local calls. Each declaration must name a handled reply or awaited local call, and may appear once. A separate policy cannot add fairness.

The JSON report includes separate lists of declared assumptions and encoded weak fairness conditions. It covers one instance. The FIFO holds up to two caller inputs and, for programs that defer timers, two fired timers. Payload identity, absolute time intervals and general arithmetic need additional evidence. Unresolved enum assignments stop export.

A branch in `init` gives TLC a choice among committed snapshots. `Init` is the disjunction of their predicates. Each contributes its own state, requests, timers and saved facts. No extra startup step occurs. See [the two-start tests](../04-bench/automatic/initial.test.mjs). When there are several alternatives, `inputCoverage.initialPaths` counts projected startup decisions and `initialStates` counts the distinct snapshots. Even if they merge, a retry window must agree on every contributing path. The exported model can admit a choice that a real input cannot make. Inspect `openGuards` and check a concrete execution before treating a model witness as a possible input.

[Timers](src/codegen_tla/timers.rs) fire at most once per entry. The progress assumption is delivery of a continuously enabled firing. A reset that reenters the same state can postpone expiry forever. When the tag alone cannot tell whether a timer is still armed, the model uses `timerTurn`. Zero means disarmed. Reentry alternates 1 and 2 so weak fairness for the previous timer cannot force the replacement to fire. An ordinary `stay` keeps the outstanding timer. A firing followed by `stay` or `ignore` consumes it. Changing state cancels it. The [controls](../04-bench/timers.test.mjs) use a clock that advances by 29 ms under a 30 ms timer. The control model abstracts elapsed duration.

A deferred timer retires once and joins the same FIFO as caller inputs. Replay on entry takes the first eligible item, skipping inputs still deferred there. A replayed firing cannot retire a newer timer of the same name. The handler may consume it, ignore it or defer it again. As in the generated code, an unmentioned timer from another state is ignored. Only a handled input sets `seen`. Terminal entry stops replay.

A third simultaneously queued caller input is outside the bounded search. A timer can fire without a caller, so skipping a third queued firing could change the progress result. `DeferredTimerCapacity` checks for an armed timer facing a full timer budget. This stops verification as unverified (`E0817`) and records the prefix. The [timer replay controls](../04-bench/deferred-timers.test.mjs) compare SQLite traces, timer lifetimes and queue contents with the checked graph. For `review`, the [independent reader](../04-bench/automatic/deferred-review.test.mjs) checks that the configuration, declared timers, generated capacity formula and queues agree. The separate delivery audit omits deferral decisions and does not cover this case.

[Outbox coverage](src/codegen_tla/outbox.rs) checks for potentially concurrent requests on the same route (`E0804`). Automatic review has a separate [ordered write model](../04-bench/parallel-replies/README.md#will-the-queue-finish) for one bounded queue. [Named lanes](../04-bench/automatic/lanes/README.md) give a remote operation a fixed set of routes with independent reply handlers. One adapter serves all lanes of a method. Each lane has its own bound. Changing the set of lanes changes the persisted interface (`E0412`). A batch of interchangeable reads can use the same route. The model counts copies when every send on that route commits on entry and the remote read declares neither `closes` nor `safe_until`. The largest batch across initialization and [every later handler](../04-bench/automatic/later-batches.test.mjs) sets the number of slots, even if only a deferred event queues those reads. The base name records at least one pending read. Extra tokens `#2` through `#k` record the number still waiting. A staying or ignored reply removes one token. A new entry replaces the entire set. The tokens cannot tell which argument produced a reply. [Three reads followed by two](../04-bench/automatic/bounds/bounds.test.mjs) have peak occupancy three and a total of five. The independent graph checks and the Lean proof count each occurrence.

For other routes the verifier follows pairs of names across replies that send replacements on `stay`. A retry replacing its own settled attempt is fine. Two concurrent writes on the same route still prevent export. The analysis ignores data guards and conservatively treats an ordinary input that sends on `stay` as repeatable. Explicit cancellation by ID on a `stay` path also prevents export (`E0813`). On `enter` all previous requests are already cancelled. These limits affect verification. Programs can still run. See the [regressions](../04-bench/verify-cli.test.mjs).
