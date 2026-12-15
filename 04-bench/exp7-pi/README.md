# What happens if the worker dies inside a Pi tool?

I repeated the [scripted approval workflow](https://notes.spacebase.org/posts/can-llm-authored-durable-code-compete-with-workflow-engines/) and the [scheduler study](https://notes.spacebase.org/posts/verification-oriented-systems-engineering-with-coding-agents/) locally on 14 December 2026. The [Gamma parent](proposal.gamma) calls a real Pi reviewer when configured. A separate [Gamma function](wake.gamma) decides whether to resume four cold Pi hosts.

[Who wakes the worker?](driver/README.md) repeats the scheduling question with a live Gamma worker, a lost reply and a write that outlives its lease.

## Verify the final record

From the checkout root with Node 24.3+, npm, Cargo and Java 21, run

```sh
npm ci
npm run build:compiler
npm run tools:tlc
compiler/bin/gamma verify 04-bench/exp7-pi/proposal.gamma --policy 04-bench/exp7-pi/proposal.policy \
  --require Outcome_ApprovedRecord --require Inv_approved --require Inv_delay_fired --require Live_settles
```

[The rule](proposal.outcomes.json) supplies two reviewer answers, approval and the timer. [Gamma](../../compiler/README.md#checking-a-business-outcome) then checks the final record under an append-only recipient. Replacing the receipt query with another write and returning to `Recording` produces two commits. Switching to a recipient that deduplicates each operation protects the row, but the program still fails `Live_settles` because retries can loop. No Pi installation is needed for this check.

### When equal items disappear

If both reviewed items are `"yes"`, the message must be `"after:yes,yes"`. An implementation that shortens it to `"after:yes"` can pass both original examples. The [owner's `concat` rule](proposal.outcomes.json) names the two input fields, in order. Gamma follows those fields through the approval, delay and recovery states. A branch with a different message prevents verification, including one that affects only the lookup.

When the formatter drops a repeated item, the two original examples still pass. Gamma reports the disputed expression. It can also synthesize `TWO,TWO` and replay the failure in the recipient model. A second [test](../outcomes.test.mjs) changes only the lookup. Its synthetic order produces `AuthorizedLookup` through the ordinary CLI, with the same path as the diagnostic.

To demand [Lean evidence](../../compiler/README.md#checking-a-business-outcome) for the equations at both send sites, use a fresh directory.

```sh
npm run tools:lean
mkdir -p gamma-reports
compiler/bin/gamma verify 04-bench/exp7-pi/proposal.gamma --policy 04-bench/exp7-pi/proposal.policy \
  --require LeanConcat_approved --require Reach_recovered --require Inv_delay_fired \
  --out gamma-reports/pi-proof
cat gamma-reports/pi-proof/outcomes/Concat.log
```

Each printed goal must have no axioms. The proof covers the string equations extracted by the compiler. The control search and SQLite checks cover different obligations.

The final string can contain commas in the inputs. Retain the independent review and operation ID. [Different pairs](../../02-studies/word-equations/README.md) can yield identical text.

### Stop a second tool call on restart

After building the compiler, exercise the [guarded worker](guarded.mjs) with Node and SQLite from the checkout root on macOS or Linux.

```sh
node --test --test-name-pattern="guarded Pi tool" 04-bench/outcomes.test.mjs
```

The [test](../outcomes.test.mjs) supplies a new approval independently of the tool request. It kills the worker inside `finish`, then checks both the saved rows and the calls that reached the tool across processes. A kill before saving ends in `NeedsReview`. A kill after saving permits `Done` through a receipt lookup. The [adapter guard](../../runtime/README.md#guarding-both-routes-to-success) blocks a blind retry before a second invocation. It also blocks unapproved text before the first invocation. Duplicating a stored row makes the guard reject even a genuine `Found` reply. A blocked job needs recovery.

This uses a scripted reviewer and a local recipient with a complete statement per approval. Separate writers or a delayed first request still require atomic deduplication at the recipient.

## The same effect, two recovery policies

The original workflow records `before`, computes `ONE,TWO`, runs a child conversation, waits for approval, sleeps 30 ms and records `after:ONE,TWO`. The original QuickJS and djs tests both passed. Each killed the worker while parked, delivered approval after reopening and recorded a single child and a single call for each record. Both use Pi journal replay across process death.

I added another `SIGKILL` inside the final tool in [a temporary copy](baseline.mjs). Each cell below counts **final tool calls / final records**. The two Pi engines agreed in every run.

| Policy and recipient | Kill just before saving | Kill just after saving, before returning |
|---|---|---|
| Pi, original task-ID check | 2 / 1 | 2 / 1 |
| Pi, remove the task-ID check | Not run | 2 / 2, original assertion fails |
| Gamma, look up the receipt | 1 / 0, `NeedsReview` | 1 / 1, `Done` |
| Gamma, replay with a unique key | 2 / 1 | 2 / 1 |
| Gamma, replay without a key | 2 / 1 | 2 / 2, `Done` |

Pi repeated the same tool task ID. Its demo checks a local file before appending. The keyed Gamma recipient uses a SQLite uniqueness constraint for one final record per case. Both experiments have a single recovery owner. A file scan followed by append would need additional coordination with concurrent writers.

The Gamma handler makes the recovery decision visible.

```gamma
on Tools.finish::{TimedOut | UncertainCrash} => {
  send Tools.receipt(id, message(items), timeout: 5s)
  enter Looking(items)
}
```

Looking up the original case and text prevents a second invocation. A missing receipt can also mean a late write. This program stops for human review. The retrying edit restores automatic completion in the tested before-write case and makes the recipient's duplicate handling critical. An operation key must survive for as long as an old request can return.

### What ran in Gamma

- The [worker](worker.mjs) stores the parent and effects in separate SQLite files. The host pumps only when Gamma advertises runnable work. It also dies after arming the timer and, for the after-write run, inside the first receipt read. Restart repeats the read. Interrupting the initial record or child reply ends in `NeedsReview`.
- The [Pi reviewer](pi-review.mjs) opens a separate SQLite-backed Pi conversation using a local faux provider. Gamma owns the workflow. Pi owns that conversation as the root of a separate session. This does not reproduce Pi's parent-child cancellation or lifetime rules. The adapter computes two uppercase strings. Gamma persists a fixed pair supplied in the review reply. There is no replay of arbitrary JavaScript or saved VM stack.
- The [trial driver](run.mjs) reads the recipient log independently. An adapter that saves the wrong text and replies `Saved` still gets the parent to `Done`. A host that drives only pending sends leaves `Recording` stranded even though Gamma reports an abandoned write. Restoring the host on the same database finishes the job.

### What TLC caught

The [owner policy](proposal.policy) and program contracts passed in a 26-state model. TLC reached normal completion and recovery after a crash, and checked progress from the delay under the generated fairness assumptions. Skipping approval and blindly repeating the final send both compiled. TLC rejected each change. The no-replay rule is deliberately stronger than one visible effect. It also rejects a retry against the keyed recipient.

Shortening 30 ms to 1 ms passed the same 26-state check. The original did nothing at +29 ms and wrote at +30 ms. The edit wrote at +1 ms. Early approval was ignored and a duplicate approval left the deadline unchanged. The policy now checks `seen_since(Elapsed, Approve)` separately from approval. An edit that writes directly on approval fails `Inv_delay_fired`. Observing `seen(Elapsed)` succeeds without changing the fairness assumptions. An unknown timer still fails with `E0607`. This control pass measures event order only.

The [outcome rule](proposal.outcomes.json) separately pins `Elapsed` to 30 ms. The [CLI tests](../outcomes.test.mjs) change the delay to 1, 29 and 31 ms. Each change still passes the control policy and fails `TimerDelay`. A different delay in a second state that neither example enters prevents a verified result too. After a restart, a pump at +29 ms leaves the timer active. Independent pumps at +30 and +31 each claim the exact approved request once. See the [saved databases](../../compiler/README.md#checking-a-business-outcome).

## Pi scheduler on cold open

[This driver](scheduler.mjs) first runs the pinned SQLite reproduction unchanged. In a disposable second run it inserts the compiled [startup plan](wake.gamma) at the four unconditional `resume()` sites, retaining Pi's original assertions. It reads actual task records and inspection results. The [host](cold-open.mjs) keeps Pi’s own wake and alarm time and adds a pass if any Gamma plan requests one.

| Saved situation | Pi wake before resume | Gamma decision | Result of Pi resume |
|---|---|---|---|
| Abandon a sleeper on restart | inactive | Abandon | Aborted for restart |
| Missing parent definition, registered sleeping child | inactive | Abandon parent, park child | Pi cascaded the abort to the child |
| Missing definition, restart limit reached | inactive | Fault | Faulted at restart limit |
| Missing migration | active | Report | One report, then inactive |

The last row preserves a report on cold open. It is a policy choice. An unconditional startup pass also worked for these four cases. Pi still reconciles ownership, chooses actual outcomes, runs abort handlers and publishes wake notifications.

### The first Gamma rule also missed a wake

I tried eight more SQLite cases. A task scheduled for 2,000 ms still had a saved status of `sleeping` at 2,000. Gamma's `plan` returned `Park` at both 1,999 and 2,000. Pi correctly distinguished the cases. Replacing native wake with that plan would strand the timer.

The revised `active` function combines the decisions. Keep the native alarm time. Wake when Pi requests work **or** the extra startup pass finds a reason. To check this, the test forces a pass on every database, including the ones where both signals say to park.

| Additional case | Pi active | Gamma plan | Combined active | Result after forced pass |
|---|---|---|---|---|
| Timer one millisecond early | No, alarm at 2,000 | Park | No, alarm retained | Sleeping |
| Timer due now | Yes | Park | Yes | Completed |
| Ordinary signal wait | No | Park | No | Sleeping |
| Missing task after one restart, limit two | No | Park | No | Pending |
| Same task, limit one | No | Fault | Yes | Faulted |
| Ready with a definition | Yes | Run | Yes | Sleeping at next checkpoint |
| Ready without a definition | No | Park | No | Pending |
| Abandoned sleeper | No | Abandon | Yes | Aborted |

I would use this comparison to test a scheduler. The separate planner takes a snapshot that can age before the host acts. The run covers ordinary tasks at cold open. It leaves concurrent registry changes, waiting trees, special task kinds, read-only sessions and ongoing notifications to Pi.

## Run locally

From the Gamma root on macOS or Linux with Rust, npm and Node 24.22.1, run the independent tests. Without external checkouts the reviewer is a local stub and the scheduler runs six pure cases. The worker subprocesses deliberately terminate themselves. No inference, purchases or messages are involved.

```sh
npm run build:compiler
node 04-bench/exp7-pi/scheduler.mjs
node 04-bench/exp7-pi/run.mjs
```

For the model checks, use [Java and TLC](../../scripts/README.md#tools). The test expects two counterexamples, a bounded short-timer edit and an invalid timer predicate.

```sh
node 04-bench/exp7-pi/run.mjs --verify
```

For the full comparison, set the following variables to absolute checkout paths.

| Variable | Version used |
|---|---|
| `PI_DEMO` | [durable-workflow-demo at 00c8a40](https://github.com/miguelbranco80/durable-workflow-demo/tree/00c8a40d1b4186902ec53baf5fb38b8eb4970f83) with its prepared Pi `eaa719f`, djs `0e58f62` and dependencies. Use the demo's `npm ci` and `npm run setup` in a fresh checkout. |
| `PI_ROOT` | [Pi at 64dec65](https://github.com/earendil-works/pi/tree/64dec65b9a2d38208a614a448ea8adebb03e4ca9) for the December scheduler |
| `PI_STUDY` | [sloppy-pi-proofs at 68a654d](https://github.com/miguelbranco80/sloppy-pi-proofs/tree/68a654d516c698560ddc7a8707bfcc9e3d059876) including its scheduler loader |

```sh
: "${PI_DEMO:?set PI_DEMO}" "${PI_ROOT:?set PI_ROOT}" "${PI_STUDY:?set PI_STUDY}"
export PI_DEMO PI_ROOT PI_STUDY
node 04-bench/exp7-pi/baseline.mjs
node 04-bench/exp7-pi/scheduler.mjs
node 04-bench/exp7-pi/run.mjs --verify
```

These are local experiments. The default Gamma verification job does not require the three external repositories.
