# `γ` Language Quickstart (Concepts & Syntax in Isolation)

Start with [your first 15 minutes](FIRST_15_MINUTES.md) and the [runnable parcel desk](compiler/starter/README.md) from `npm run hello -- ../my-desk` at the repository root. Use this page as a syntax reference while editing the task.

Inspect a machine with `compiler/bin/gamma explain 04-bench/exp2-payout/payout.gamma Checking` from the repository root after building the compiler. The command shows the branches, operations and destinations in one state. Omit `Checking` to include initialization and all handlers. An enum field such as `target=ToRejected` can come from a pure helper. `target=old.target` means the decision carries a saved field. If the model cannot determine a tag, `gamma tla` reports `E0802`. Put the choice in separate handler branches to expose both outcomes.

> **Scope:** Only features **actually implemented** in `compiler/` (`gamma check | explain | build | tla | verify`) right now. Kept short and concept-by-concept — no big end-to-end example mixed in.

**One-sentence mental model:** Nothing runs continuously inside a `γ` state machine. It is passive data paused in a database that wakes up when an event or external reply arrives, computes the next state + outbound requests, commits them atomically, and goes back to sleep.

---

## Layer 1 — Plain data & pure logic
*(Normal typed code; no state machine yet.)*

### 1. Module & imports
```gamma
module Billing
version 1
use "./auth.gamma"
```
Names the file, its durable schema version, and imports types and `fn` helpers from another `.gamma` file. A file can define a `task`, an explicit `machine` or a pure library.

A helper inside a library calls siblings in that library. Use the module name for calls across files, as in `Approval.verify(...)`. Direct imports that provide functions need distinct exported names. A helper must also leave generated exports such as `createParcel` free. `E0111` rejects a helper exported as `then` because loading the module would invoke it. Type names share a generated registry across imports. Two paths to one file reuse its types. Conflicting declarations from different files give `E0111`.

### A required specification file

Add `spec "billing.spec.gamma"` to the `Billing` module. That relative path is resolved beside the program. The companion names the **module** and may contain `checks` blocks and one `contract`.

```gamma
spec Billing {
  checks {
    on init to Open { ensures empty: after.used == 0 }
  }
  contract {
    witness can_start: in Open
  }
}
```

These blocks are checked together with inline declarations. The example expects an `Open` state with a `used` field. An included file must exist. An unrelated file sitting next to the program does nothing. An `enforce` rule affects execution even when written here. Keep proof-only requirements in `checks`, invariants and witnesses.

### A test runs particular inputs

In `level.test.gamma`, use the program relative to the test. Write records using the generated wire names (`safeUntil` for `safe_until`). Values are strings, safe integers, booleans, arrays and records. Write an option as `{tag:"Some", value:1}` or `{tag:"None"}`.

```gamma
use "./level.gamma"
test low_water {
  start {}
  send Sample {percent:15}
  restart
  expect view v1 == true
}
```

Run `gamma test level.test.gamma` with Node 24. Each test needs an expectation. `expect state Open` checks the saved tag. `expect view v1 == ...` compares the whole result. A test demonstrates one history or a finite set of orders. A check in a specification asks whether a rule holds for all inputs in its stated scope.

- `reply Bank.pay::Posted("r")` answers one actual request through the adapter. `reply Bank.pay::TimedOut` needs a declared timeout answer. `pump` starts ready work and suspends handoffs. `restart` drops held replies, reopens SQLite under a new owner and pumps the selected instance.
- `advance 5s` advances a shared clock from zero and pumps the selected instance once. `any_order { send Cancel reply Bank.pay::TimedOut }` runs every permutation on a fresh database. Use two to five sends, replies or advances per block, up to 120 orders per test.
- `expect pending Bank.pay {key:"K"}` matches part of a pending or dispatched payload. `expect count Bank.pay == 2` counts all issued requests including settled and cancelled rows. `expect no_pending` checks the outbox only.
- A second `use` names the local Writer. Use `start a {...}`, `start b {...}` and `select a` for callers. `flush batch` starts and selects a queued batch. `allow {...} with {...}` declares one exact subject and evidence pair for the mock verifier. See the [two-caller test](04-bench/exp19-rebuild/writer.test.gamma).

### Require both in CI

`gamma ci level.gamma` checks the declared properties and runs `level.test.gamma`. Use `--test other.test.gamma` to select the examples and `--require check/refill` to keep a specific obligation mandatory even if someone removes its declaration. A missing or open requirement fails the command. Declared `fair` assumptions qualify progress results. CI also shows what happens without them. See the [CI guide](compiler/README.md#running-ci).

### 2. Types
- **Built-ins:** `Int`, `Nat` (≥ 0), `Bool`, `String`, `Duration` (`5s`, `24h`, `6d`), `Instant` (`now` in safe integer milliseconds), `Option<T>` (`Some(x)` or `None` — there is no `null`), `Result<T, E>` (`Ok(x)` or `Err(e)`).
- Built-in type names are reserved (`E0111`). Write `type CustomerId = String`. A library cannot redefine `String` or a container such as `Option`.
- **Strings** preserve Unicode code points. Use `\"`, `\\`, `\n`, `\r` and `\t` for quotes, backslashes, line feeds, carriage returns and tabs. Unknown escapes are errors. Identifiers use ASCII letters, digits and underscores. Local names keep their exact spelling. In `state Ready(saved_id)`, `saved_id` and a machine parameter `savedId` refer to different values. Public fields use camel case in TypeScript. Putting `saved_id` and `savedId` on the same record would merge them. `E0111` rejects this and equivalent clashes between exported methods. `now` is reserved for the decision clock (`E0112`). A field such as `report.now` is fine.
- **Record (AND type):**
  ```gamma
  type Payment { key: String, attempts: Nat }
  ```
  Construct with `Payment { key: "a", attempts: 1 }`. Copy and update a record with `p with { attempts: 2 }`. Use fields of the record being copied, including the exact Gamma spelling. For an event declaring `fee_bps`, write `input with { fee_bps: 3 }`. Using `feeBps` or applying `with` to a number gives `E0106`.
  `a == b` compares plain records by their fields, even after a round trip through storage. `!=` is its negation. Wire sequences compare in order. Compare individual plain fields of a linear resource. In a handler, `if receipt == expected { enter Recorded } else { enter Investigate }` lets `gamma review` follow agreement on all projected scalar fields of plain records. This also works in a helper such as `fn same(a: Payment, b: Payment) -> Bool { a == b }`.
- **Enum (OR type):**
  ```gamma
  type Outcome = Paid | Failed(String)
  ```
- **Alias & narrow type (`where`):**
  ```gamma
  type Amount = Int where self > 0
  ```
  Bad constants (`0`, `-5`) are rejected at compile time (`E0109`), and generated code checks refined arguments at initialization and before a `send` or `emit` commits. A failing check raises `RefinementError` and rolls back the transaction. Refined `Int` and `Nat` inputs must fit a JavaScript safe integer. An exported `assertAmount` checks every underlying type and each `where` clause. [`gamma review`](04-bench/automatic/README.md#can-this-expression-fail) also checks whether a value stored inside a record or active option can fail its destination rule. For [multiple sends](04-bench/automatic/README.md#which-send-rejected-the-argument) it can identify the failing argument even without an `enforce` rule.
- **`sealed type` (module firewall):**
  ```gamma
  sealed type ApprovalToken { who: String }
  ```
  Only functions inside *this defining file* can construct or modify an `ApprovalToken` (`E0503`). Other files can hold and pass it, never forge it.

### 3. Pure functions (`fn`)
```gamma
fn double(x: Int) -> Int { x * 2 }
```
Pure computation only (`+`, `-`, `*`, `/`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, `!`, `if`/`else`, `match`, `let`). Every numeric literal and duration in milliseconds must fit the safe integer range from −9,007,199,254,740,991 to 9,007,199,254,740,991. Generated arithmetic checks operands and intermediate results. Integer division truncates toward zero. Gamma has one zero. Passing JavaScript `-0` gives `0`, including on an immediate reply. Overflow or division by zero raises `ArithmeticError` and rolls back the current decision. `send` is a statement. Embedding it in an expression fails with `E0101`. Pure functions cannot do I/O, read the wall clock, or touch randomness.

If you write `gross - fee`, the TypeScript build [checks the emitted operation and operands](04-bench/automatic/README.md#what-if-the-compiler-prints-a-plus) before writing the file. It also checks the argument names, which handler and branch contains each action, and the queues and timers handed to the runner. Choosing the right fee is a separate requirement.

Generated functions validate parameters and results, including nested records and refined values, even when called directly from JavaScript. A pure function does not require a running service.

For a small straight-line subset, [`gamma lean`](compiler/README.md#exporting-a-pure-function) emits the function and separate conditions for safe arithmetic. A proof must establish both the conditions and a requirement for the result. [`--argument Bank.post.order`](compiler/README.md#checking-an-outgoing-argument) checks which values a task supplies to that calculation.

### A local loop

```gamma
fn count(n: Nat) -> Nat
  ensures result == n
{
  var i = 0
  while i < n
    invariant 0 <= i && i <= n
    decreases n - i
  {
    i = i + 1
  }
  return i
}
```

A `var` changes only inside its loop. A `let` stays fixed. A [binary search](04-bench/exp18-prototype/search.gamma) uses `xs.length` and `xs[i]` on a `List<Nat>`. `requires sorted(xs)` validates nondecreasing order at the public entry. `forall i in 0 ..< k => ...` ranges over integers from zero up to, but excluding, `k`.

Loop functions currently live in their own pure module. Their inputs are `Int`, `Nat` or lists of those types. Their results and mutable locals are integers. `gamma check` checks scope and types. `gamma build` emits a synchronous loop, including input and subscript checks. The proof clauses do not run.

`gamma verify FILE --core` checks the invariant before the first iteration and after an arbitrary iteration. It also checks that `decreases` starts each iteration nonnegative and gets smaller, and that `ensures` holds on exit. An unsafe calculation or subscript leaves the gate closed. [Try it on binary search](compiler/README.md#local-loop-proofs).

---

## Layer 2 — Wall to the outside world
*(A `γ` machine cannot call `fetch`, `Date.now()`, or `console.log`. Every input and output crosses an explicit declaration.)*

### 4. `event` (inputs coming IN)
```gamma
event {
  Approve { who: String }
  Cancel
}
```
Messages callers can dispatch into the machine. A handler binds the whole payload. Read the fields by name.

```gamma
on Approve(e) => { enter Approved(e.who) }
```

For an `Approved(String)` state, this saves the approver's name. The generated client uses `client.approve(id, { who: "Ana" })`. A unit event needs just the ID, as in `client.cancel(id)`. Try the [runnable event example](compiler/starter/machine/README.md) with `gamma new --machine pickup`.

### 5. `external` (calls going OUT)
```gamma
external Bank {
  emit log(msg: String)
  send charge(key: String, timeout: Duration) -> Paid | Failed | TimedOut | UncertainCrash
  send readonly lookup(key: String, timeout: Duration) -> Found | NotFound | TimedOut
}
```
- Named arguments follow their labels. `send Bank.charge(timeout: 1s, key: "order-7")` sends `"order-7"` as the key. The compiler [checks those bindings again](compiler/README.md#checking-the-translation) before generating code or proofs.
- **`emit`** is an optional one-way notification. It has no reply and can be lost on a crash.
- A transition issuing a `send` must finish in a nonterminal state that accounts for the answer (`E0609`). For example, queue a write and enter `Saving`, then enter `Done` when the answer arrives.
- **`send`** queues a request. Supply an explicit `timeout:` in milliseconds (`E0311`). A constant must be in `1..2147483647` (`E0321`). The runtime checks computed values too.
- Every remote operation declares `TimedOut`. Writes also declare `UncertainCrash`. With `safe_until: Instant` add `Expired` for a send skipped at or after the cutoff. These automatic replies take no application payload (`E0320`). Compiled protocols require a cutoff on each command of an operation that declares `Expired`. A timer event with the same name is a separate input.
- **`send readonly`** — same as `send`, and tells the runtime it is safe to retry automatically after a crash.

Compiled clients check external arguments and replies at runtime, including nested records and refinements. For example, `Granted(String)` rejects a numeric permit even from JavaScript. After an invalid reply the original recovery rules still apply. A well-formed string alone cannot establish which payment was approved.

---

In `let attempt = send Api.read(id, timeout: 1s)`, the arguments use the bindings already in scope. The new `attempt` is the ID of the queued request. Use distinct names for business IDs and attempt IDs. The same evaluation order applies to ordinary `let` bindings.

### Two requests to the same method

```gamma
external Api {
  send readonly read(key: String, timeout: Duration) -> Ready | TimedOut lanes(left, right)
}
```

Use `send Api.read.left("first", timeout: 10s)` and `send Api.read.right("second", timeout: 10s)` together. Write `on Api.read.left::Ready => enter Left` for a reply to the first request. Give the second request its own handler. Account for both timeouts too.

The [complete example](04-bench/automatic/lanes/race.gamma) uses one adapter method, `Api.read`. Gamma saves the lane with each request. Use the full name in `pending`, `sent` and `enforce`. Simultaneous attempts on one lane still share a handler.

If it does not matter which read answers first, you can omit the lanes and issue the same `readonly` operation more than once before `enter`. The model counts outstanding reads even if the first batch starts in a later handler or during deferred replay. A reply followed by `stay` leaves its siblings pending. An `enter` cancels them. This requires a remote read without `closes` or `safe_until` and no sends on that route during `stay`.

### Calling a local Writer

```gamma
external Ledger {
  call record(item: Entry) -> Recorded(Evidence)
}
```

Put this declaration and its types in a shared module. Import it with `use` in a task and a machine. Both list `Ledger` in `uses`. A task waits with `await Ledger.record(item) as Recording { Recorded(r) => resume r }`. The machine answers with `reply Ledger.record(original, evidence)`. The argument and reply must match the declared types (`E0110`). A local interface has a single operation with one input and one valued reply (`E0319`).

The [runtime](runtime/README.md#one-local-writer) stores this call and checks the head of a batch before resuming its caller. There is no transport timeout for a local call. A remote `send` inside Writer still needs one. The local runner starts the worker with a machine parameter `batch: String` and `init(head: T, tail: Option<T>)`, where `T` is the request type. These field names are part of the runner's input record. You choose the worker, interface and operation names.

---

## Layer 3 — The state machine

### 6. `states` (everything persisted in the database)
```gamma
states v1 {
  Idle
  Paying(Payment)
  Waiting { note: Option<String> }
  terminal Paid
  terminal Cancelled
}
```
Every place the machine can sit paused at rest. Variants can be unit (`Idle`), single-payload (`Paying(Payment)`), or inline struct (`Waiting { ... }`). Once the machine enters a **`terminal`** state, it is finished forever.

### 7. `migrate` (live schema upgrades)
```gamma
migrate v1 -> v2 {
  Idle => Idle
  ...
}
```
When you bump `version 1` → `version 2`, you map every `v1` state to a `v2` state. Missing the previous schema or a state (`E0401`) or silently forwarding a changed state shape (`E0402`) is a compile error. Each schema, state and migration must be unique. Migration arms can name only real previous states, once each (`E0403`).

For standalone v1 programs, `type Pixels = Nat where self >= 1 && self <= 100000` and `type Pixels = Nat where self > 0 && self < 100001` admit the same integers. [Comparing these declarations](04-bench/auto-holdout/pocket/README.md#which-pixel-counts-are-valid) keeps their name and primitive type. Rejected inputs can display different test text. On a fresh run, [result checks](04-bench/automatic/refine-bounds.test.mjs) must also establish that an admitted state cannot expose this difference.

Use `gamma compat previous.gamma candidate.gamma` to check the declared history against a real prior release. This additionally compares public shapes, deferred events, timers, outstanding operations and explicit handlers at each destination (`E0410`–`E0416`). If a helper behind a retained `where` check changes, `E0417` reports `unverified`. With Z3, a two-file `gamma review` can also show a [specific input](04-bench/automatic/README.md#which-values-would-the-next-version-reject) the new check rejects. It also tries that value in a saved job. Each previously handled reply must still have a handler. An explicitly ignored reply may keep its `ignore` or gain a handler. Supply each release with its own imports. The command accepts the same version or a single upgrade. Migration does not trigger replay, so a state with `defer Approve` must map to a state that still defers `Approve`. If the old state can consume its alarm without rearming it, the new state cannot depend on that clock always being active. Check the [limits](compiler/README.md#comparing-releases) before relying on it.

A two-file review can try an [upgrade between two replies](04-bench/automatic/README.md#can-we-upgrade-between-two-replies). If the first check rejected an order and a second check is still pending, the migration must preserve what the first one decided. Review can also [try a value that matters to the migration](04-bench/automatic/README.md#what-if-one-rare-reply-changes-the-upgrade) on the old program.

[`gamma refine previous.gamma candidate.gamma`](compiler/README.md#checking-equivalent-decisions) checks fresh decisions including runtime enforcement. [Naming a saved record](04-bench/automatic/README.md#can-i-name-the-stock-record-before-sending-it) before selecting its fields can leave the same decision. Gamma can also prove a private task binding rename, an equivalent fee rewrite, [checking each scalar field of a record](compiler/README.md#checking-equivalent-decisions) and [splitting disjoint cases](04-bench/automatic/refine-cases.test.mjs) without changing their decisions. For example, a [helper returning an optional quote](04-bench/automatic/refine-structured.test.mjs) can compare two print runs as whole records or compare artwork and quantity separately. Gamma can check both the choice and every field of the selected quote. In a nested `Option<Result<Parcel, Bool>>`, only `Some` carries a result to compare. In a pure conditional handler it can also check a [redundant branch](04-bench/automatic/refine-commits.test.mjs). The [whole handler check](04-bench/automatic/README.md#can-the-winner-and-total-be-calculated-another-way) also accepts an unbound alarm on its own state and can check an extracted pure helper within a changed branch. Reentering a state in place of `stay` can reset its timer and cancel pending work. A calculation can be safe [at every call from the machine](compiler/README.md#why-can-a-helper-overflow-while-a-refactor-still-passes) even if other inputs would fail in a direct helper call. `--decisions-only` explicitly excludes enforcement. For an adjacent release, add `--require-migration` to check that each saved field keeps its value. Besides direct copies, Gamma can check selected calculations inside nested records, context reads and pure helper calls with Z3. The old context and the saved state can vary independently. For `Option` and `Result`, Gamma checks the tag and the payload of the selected branch. Every intermediate must be defined on all valid old inputs. If a migration arm is unsupported, the other arms can still report changes. All arms must pass for the proof. Pending work and recovery have separate checks.

Use [`gamma compare previous.gamma candidate.gamma`](compiler/README.md#finding-a-behavior-change) to look for changed commands or public results on fresh runs. Add `--enforced` to include each side’s runtime rules and catch a new refusal. The default comparison leaves those rules out. Both modes use later comparisons to try new values in up to 32 earlier traces. `SAMPLED` covers only the generated inputs.

### 8. `machine` (the transition rules)
```gamma
machine Billing(id: String) uses Bank {
  init() => { enter Idle }

  state Waiting(w) after 24h => Expired {
    defer Approve
    ignore Cancel
    on Expired => { enter Cancelled }
  }
}
```
- **Immutable config:** parameters on `machine Name(id: String)` are saved once and readable in every handler.
- **`init() => { ... }`** runs once on creation and enters the starting state.
- **`state Name(binding)`** handles events while paused in `Name`; optional `after <duration> => <TimerEvent>` arms a durable timer. The duration is a literal such as `3s`.
- A timer cannot share its name with a public event. Each state has one block and at most one rule per input, including `ignore` and `defer`. Event, operation and reply names must be distinct within their own declarations (`E0608`).
- **Total event coverage:** inside every non-terminal `state`, every global event, state timer, and in-flight `send` reply must be accounted for (`E0602`) using one of three keywords:
  - **`on Event => ...`** — handle it now (replies match as `Bank.charge::Paid` or grouped `Bank.charge::{TimedOut | UncertainCrash}`).
  - **`defer Event`** — queue it durably and replay it automatically when the machine `enter`s a state.
  - **`ignore Event`** drops it in this state. Ignoring a remote reply still retires the attempt. `pending` becomes false for that request and `seen` stays unchanged.
- **Transitions:** every `on` handler runs statements (`let`, `emit`, `send`, `cancel`, `if let`, `close`) and must end with:
  - **`enter State(...)`** — switch state: cancels old timers and marks previous outbox attempts cancelled locally (an external effect may still finish), arms the new state's timer, and replays `defer`red events.
  - **`stay State(...)`** keeps any still-active timer and pending `send`s. It skips deferred replay. A timer that just fired has already been consumed. Repeatedly using `enter` on a retry can [keep postponing the alarm](04-bench/automatic/README.md#can-replies-keep-postponing-an-alarm).
  - `enter` on the same state starts a fresh timer. Repeated entry can postpone expiry forever. The [model](compiler/README.md#assumptions-and-bounds) distinguishes these cases. `defer Alarm` queues a firing after consuming its timer. Replaying that event on entry leaves a newly armed `Alarm` intact when its handler uses `stay`.
- **Branching (`if`, `match`, `if let`):**
  - **`if cond { ... } else { ... }`** — boolean branch (`E0110` enforces `Bool`).
  - **`match` vs. `if let`:**
    ```gamma
    // match: exhaustive (E0606) — handle EVERY case and finish the transition
    match note {
      Some(text) => { emit Host.log(text) enter Done }
      None       => { enter Done }
    }

    // if let: peek at ONE case ("if note is Some(text), run { ... }"), then keep going
    if let Some(text) = note {
      emit Host.log(text)
    }
    enter Done
    ```
    Three rules for `if let`:
    1. `=` is pattern matching, not assignment ("does `note` match `Some(text)`?").
    2. Works on any tagged variant (`Some(x)`, `Ok(x)`, `Err(e)`, enum variants), with an optional `else { ... }`.
    3. Cannot `enter`/`stay` inside `if let`, and any `linear` value inside is read-only (`E0209`) — you can read plain fields (`h.job_id`), but use `match` to `close` or move it.

---

### A timer and a deadline

A timer lets a machine act even when nobody sends an event. It becomes eligible at its due time. A caller event can still arrive before the timer runs. If that event has a deadline, check the clock in its handler too.

```gamma
init() => { enter Waiting(now + 3s) }

state Waiting(deadline) after 3s => Expired {
  on Expired => { enter NoShow(deadline) }
  on CheckIn => {
    if now >= deadline { enter NoShow(deadline) }
    else { enter Present(deadline) }
  }
}
```

The [appointment](04-bench/exp6-first-use/appointments/README.md) accepts the last millisecond **before** the deadline. Its tests verify that the two durations agree and exercise equality explicitly.

### Sequential work with `task` and `await`

A task fits a sequence of requests and answers. Use a [machine](compiler/starter/machine/main.gamma) for multiple incoming event types, several requests at once, or a loop that returns to an earlier write. A second write is safe only under an appropriate recipient guarantee, such as an atomic create-if-absent operation. A missing lookup result can race a late write.

```gamma
task Find(id: String) -> String uses Bank {
  let receipt: String = await Bank.lookup(id, timeout: 2s) as Looking {
    Found(r) => resume r
    TimedOut => retry
  }
  return receipt
}
```

Here `Bank.lookup` is a declared `send readonly` with replies `Found(String) | TimedOut`. `Looking` names a durable state. `resume` supplies the typed result of that wait and moves to the next line. `return` enters the terminal state `Returned`. A task defines its own current schema. Each later wait saves earlier results in its frame. The compiler [checks the generated states](04-bench/automatic/README.md#what-does-a-task-comparison-start-from) against the waits you wrote. For `Found(r) => resume r` it checks that `r` supplies the result of this wait. Whether the bank returned the right receipt is a separate question.

Handle every reply. `retry` repeats a readonly operation. After an uncertain write, a nested readonly `await` can look up the original operation and resume the same task. A timeout, expiry or uncertain crash cannot supply a successful result. Caller events can interrupt the first readonly wait with `on Cancel => return Cancelled`. Later waits can `ignore Cancel`. [See the complete example](04-bench/exp2-payout/tests/fixtures/transfer.gamma).

### Public views

```gamma
view v1 -> String {
  Authorizing | Posting | Looking | Recording => "Pending"
  Returned(result) => match result {
    Cancelled => "Cancelled"
    Declined => "Declined"
    Paid(r) => r.posting
  }
}
```

A `view` reads the current state and returns a value. Give it a unique version name starting with `v` and a positive number, such as `v1` or `v2`. Put names like `finished` on fields of a returned record. Each version must cover every state exactly once (`E0702`). It can read a non-linear payload. The view has no commands or clock. It checks the complete return value. For instance, a negative `Int` read as a `Nat` fails even inside a returned record. A read failure leaves the committed state unchanged. [Payout](04-bench/exp4-payments/payout.gamma) defines two views of the same stored ticket. The generated `payoutViews.v1(state)` and `payoutViews.v2(state)` are pure functions. The view number is independent of the stored schema version.

In a contract or a separate policy, `view(v1) == "Ready"` compares the published result. For a record use `view(v1.status) != "Pending"` or `view(v1.finished) == true`. Choose a String or Bool and a literal of its type (`E0710`). Each arm must give that field directly as a literal or match a terminal enum and give one literal per case for verification (`E0823`). Each terminal result must have an explicit constructor on every return path. You can put that choice in a local helper returning the enum, as in `enter Done(decide(x))`. Naming the answer first with `let result = decide(x)` and returning `enter Done(result)` also works. Other fields can vary. Pair a rule with a `witness` to check that the model can reach the intended label. See [checking public results](compiler/README.md#checking-public-results).

[`gamma review`](compiler/README.md#recognizing-a-finished-ticket) can tell you which fields distinguish an unfinished task from every completed result. It checks each view version separately. If the same answer occurs before and after completion in a [replayed example](04-bench/automatic/README.md#can-the-same-answer-mean-still-waiting-and-finished), it shows you both steps. The report says when a distinction [depends on reply rules](04-bench/automatic/README.md#can-a-reply-rule-exclude-the-overlap).

Use [`gamma observe`](compiler/README.md#checking-the-public-promise) on a keyed task to compare all its published views, next operations and cancellation windows with an independent table of examples. The table needs no private checkpoint names.

### Keyed tickets

```gamma
task Find(id: String) -> String key id uses Bank {
  let value: String = await Bank.lookup(id, timeout: 2s) as Looking {
    Found(answer) => resume answer
    TimedOut => retry
  }
  return value
}

view v1 -> String {
  Looking => "Pending"
  Returned(value) => value
}
```

`key id` reserves `id` for the service. The generated `openFind` binding constructs it from a trusted customer scope and a request ID. `service.for(customer).submit(requestId, {})` returns a ticket. `ticket.status("v1")` reads the declared answer. `resume(requestId)` reopens an existing ticket in that scope. Identical submissions are safe to repeat. Changing the body is a conflict.

The key must be a `String` parameter. Other parameters can be `String`, `Bool`, `Int`, `Nat` or aliases of those. Declare at least one view. A payload-free `Cancel` is the only optional caller event (`E0703`). `ticket.cancel()` succeeds only at a wait with an explicit `on Cancel` arm. [Payout](04-bench/exp4-payments/README.md#call-from-typescript) shows the host code.

## Layer 4 — Safety & verification

`gamma review` and `gamma verify --core` read the same handler branches, input conditions and reply expressions. A check on a calculation applies when execution reaches it. A check on the saved state applies after the whole decision succeeds.

With [TLC installed](scripts/README.md#tools), run [`gamma review file.gamma`](compiler/README.md#reviewing-a-program) on a program without writing any contracts. `ANALYZED` means you can inspect the findings. With Z3 installed, the same review [proves selected facts](04-bench/automatic/README.md#what-stays-true-across-any-number-of-steps) about saved values, request counts and conditions for reaching a particular decision. The analysis follows fields through local record constructors, updates and simple helpers. For example, it can prove [fee plus net equals the original gross](04-bench/automatic/README.md#what-did-we-actually-send) wherever the program issues an order. It also checks [selected calculations](04-bench/automatic/README.md#can-this-expression-fail). Putting `n != 0` first in `n != 0 && 12 / n > 2` protects the division. When safety stays open, review can [find inputs and replay the decision](04-bench/automatic/README.md#can-the-solver-find-a-failing-input) with the actual SQLite runner. An [executable rule](04-bench/automatic/upgrade-guards/README.md#can-the-application-pass-its-own-rules) that rules out every possible start can fail review even for two identical programs. For a refactor, `gamma review previous.gamma candidate.gamma` requires proved fresh equivalence including runtime guards. It checks release compatibility and samples execution as well. Add `--recover` to interrupt and restart disposable workers. For a local call, `--recover --peer writer.gamma` selects the last program’s recovery partner. Any invariants, liveness properties and witnesses in the last file get a [separate model check](04-bench/automatic/README.md#what-if-the-code-stays-the-same-and-the-contract-changes) in the same review. Verify companion files and external policies separately.

An event handler can update two balances and still [leave a customer stuck](04-bench/automatic/README.md#what-if-the-amounts-keep-moving). Review can find an idle order with `cash + credit < due` and prove that no sequence of calls can leave that state, queue work or set a timer. A repair can also [move between two states forever](04-bench/automatic/README.md#can-several-waits-form-a-trap) if approval needs one person to be both the customer and the employee who opened the job.

A view can promise [a condition on a whole record](04-bench/automatic/README.md#does-the-whole-record-meet-the-promise). For `type Ordered = Range where self.low <= self.high`, returning a pair of perfectly valid integers in reverse order can fail. Review checks the condition after any field updates.

A view checks the type it promises, including [inherited limits](04-bench/automatic/README.md#what-did-the-store-check-before-commit). A saved `Option<Cents>` may be `None`. For `Some` the store already checked the amount. Review distinguishes a read after a fresh commit from a read of an arbitrary snapshot.

When several outcomes end in one state, check [what the caller sees](04-bench/automatic/README.md#what-will-the-caller-actually-see). In the Git publisher both `Published` and `Conflict` finish in `Returned`. Review compares supported fields on one matching model path for each committed result. Fields missing from the projection remain open.

### 9. `linear type` + `closes` / `close` ("cannot forget open work")
```gamma
linear type JobHandle { job_id: String }
```
- Bind linear payloads in every consuming `match` arm. For example, `Some(h)` must move or close `h`. Omitting the binding or leaving it unused is an error (`E0204`). Use fresh names for linear bindings.
- A plain record can group several handles. Moving one consumes just that part. You can still move a sibling, but reusing the whole group would duplicate the first handle (`E0205`). A record or enum declared `linear` is itself the handle. Move it whole. For inspection use plain fields or read-only `if let`. Aliases inherit ownership from the base type. Put `linear` and `sealed` on the underlying declaration.
- Bind linear state, event and migration payloads too. Compare plain fields such as `a.job_id == b.job_id`. Bind a temporary handle before reading its fields. A record update cannot silently overwrite a linear field.
- Keep the handle in a live state until a reply authorizes closing it. Pass a plain field such as `h.job_id` to `send` or `emit`. Those commands can be cancelled or lost and cannot take the handle itself. A deferred caller event must also carry only plain data. Replay can stop at a terminal.
- A new reply, event or attempt name cannot replace an existing linear binding. Grouped handler alternatives that bind data need the same binding name and payload type (`E0606`).
- In an `if` or `match` **expression**, all paths must agree on which outer handles they move (`E0205`). A transition can do something different on each path because each path ends independently in `enter` or `stay`.
- In a contract, `linear_live` means at least one obligation remains in a committed state. The model follows required handles and direct `Option<LinearType>` fields. Some nested optional or collection values need more information. Model export reports `E0820` in that case.
- **`terminal` states cannot hold linear values** (`E0206`). This check tracks local handles. It cannot establish which external job actually finished.
- You can **only** `close` a handle inside an `external` reply that authorizes it (`E0207`):
  ```gamma
  send run_job(id: String, timeout: Duration) -> Done closes JobHandle | TimedOut | UncertainCrash
  ```
- A runner can report `TimedOut`, `Expired` or a write's `UncertainCrash` without receiving an answer. These replies cannot authorize `close` (`E0207`). Save the handle while asking the service for the outcome.
- Each such reply authorizes **at most one** `close` on the executed path (`E0210`). Two alternatives may each use it once. Keep the second job in durable state until its own answer arrives. A matching type alone cannot identify the job. `gamma verify file.gamma --automatic` can show which fields match even on a type-only close. It can use an equality established inside a branch or a fixed prefix or suffix, for example `job_id = id + ":budget"`. This describes fresh executions. Only a declared match checks the stored values again on delivery.
- For a particular job, name the fields that must match. `Done closes JobHandle(job_id: id)` means the job being closed must have the `id` sent in this call. If the argument is also called `job_id`, write `Done closes JobHandle(job_id)`. [Gamma checks each path](compiler/README.md#which-job-finished) before building (`E0211`) and compares the saved request again on delivery.
- A newly built `JobHandle` can have the same ID. [`gamma review`](04-bench/automatic/README.md#did-we-hold-this-handle-when-we-sent-the-request) also checks whether the handle closed by the reply was already held when the request was queued. If two handles have equal IDs, the [request field](04-bench/automatic/README.md#which-handle-supplied-this-field) can still come from one while the reply closes the other. Replacing a handle can be intentional.
- Inside **`if let`**, linear values are **borrowed read-only** from a variable or field (`E0209`) — you can read plain fields (`h.job_id`), but you cannot `close` or move them.

### Enforcing an exchange

For a task with an immutable `file_id: String` and a local `Store.save(id: String) -> Stored(String)`, check the actual arguments and answer.

```gamma
contract {
  enforce destination on Store.save(sent) => sent == file_id
  enforce receipt on Store.save::Stored(sent, got) => got == sent
}
```

Bind the request arguments in order, omitting send timeouts and cutoffs. A reply with data adds its payload last. Predicates return `Bool` and can use pure functions and machine parameters. Private states, local variables and the clock are out of scope. `gamma check` checks types and bindings. The SQLite runner checks the values, rolling back a failing transaction. These rules do not require a call to occur. `gamma verify` lists them under `runtimeChecks`. The `sendCheck` field shows whether the source comparison below was requested and established.

`gamma verify file.gamma --require Send_destination` also checks that **every** construction of `Store.save` supplies the original `file_id`. Use an equality between a request field and an expression of the machine arguments, or a conjunction of them. Missing rules give `E0806`. Missing sends, unsupported rules and unestablished equalities give `E0825`. See [checking the construction](compiler/README.md#checking-each-construction).

Inside a worker, `from` binds the original queued request and optionally the next one as an `Option`. For example, this checks that a write includes both pending entries in order.

```gamma
contract {
  enforce ordered on Storage.write(id, sent, later) from Ledger.record(first, second) =>
    id == batch && sent == first && later == second
}
```

If the same step replies to the first caller and sends another request, `from` describes the remaining queue after that reply. Only a worker's remote sends can use it.

`gamma lean file.gamma --enforce Store.save` exports the supported request predicates on `Store.save` as one Lean proposition. [Scope and limits](compiler/README.md#checking-request-rules).

A reply rule runs before the handler. For example, `n > 0` can protect a later `42 / n` in the handler. If `rate != requested` protects `42 / (units - rate)`, Gamma can check how `requested` relates to `units` at each possible send. When a handler saves the difference, the checks can also protect a later [read of the saved value](04-bench/automatic/README.md#can-an-accepted-reply-leave-an-unreadable-result). A send rule runs after computing its own arguments. A helper that fails inside the rule can prevent a commit. The same failure in an earlier `let` belongs to the handler. [Automatic review](04-bench/automatic/README.md#which-earlier-guards-protect-this-calculation) can distinguish these cases. Review can also flag [a request that cannot accept any ordinary reply](04-bench/automatic/upgrade-guards/README.md#can-any-ordinary-reply-pass-for-this-request). If every failing sample is refused with rules enabled, you may see [`REVIEW`](04-bench/automatic/README.md#was-the-failing-input-accepted). This still stops CI.

### A promise about each commit

An invariant says what must be true whenever the machine saves a state. An `ensures` clause says what one request must change, including a refusal that leaves everything as it was. A booking system needs both.

```gamma
checks {
  invariant capacity in Open: saved.used + saved.free == start.capacity
  on init to Open { ensures empty: after.used == 0 }
  on Take in Open {
    let granted = if input > before.free { 0 } else { input }
    ensures booked: after.used == before.used + granted
  }
}
```

Here `Take(Nat)` carries the requested count. `start` holds immutable machine arguments. `before` and `after` are saved payloads. `on Take in Open` requires every exit to save `Open`. Add `to Other` if every exit enters `Other`.

Run `gamma verify seats.gamma --core --require check/booked`. The verifier checks all declared promises and the listed calculations. Pinning a name also catches deletion. The assertions add no branch to the program. [Scope and limits](compiler/README.md#commit-checks).

### 10. `contract` (checking a model with TLC)
```gamma
contract {
  invariant safe: always (is_terminal ==> !linear_live)
  witness can_finish: in Paid
  liveness finishes: always (in Waiting ~> (in Paid || in Cancelled))
  assumes timer_works: "Host timers eventually fire."
}
```
- **`invariant`** must hold in every reachable state. After a model failure, [check the evidence](04-bench/automatic/README.md#can-the-running-program-violate-the-invariant) for an actual violation in SQLite or a proof that fresh runs cannot reach the reported result. The model failure stays visible.
- **`witness`** asks for a reachable state. `gamma verify` must find a finite trace to that state. A missing trace blocks verification (`E0814` for an unreachable goal). The model may permit data choices that code rules out. With Node and Z3, `E0827` rejects a model witness when the source rules out every matching state or named terminal result. For instance, reaching `Done(Accept)` alone cannot establish that `Done(Reject)` is possible. It can also see that no string `x` satisfies `x + x == "ab"`. An `enforce` rule requiring a matching reply can exclude a branch that needs a different value. The check can follow [edits before the answer](04-bench/automatic/witness-replay/README.md#what-can-change-while-waiting-for-a-reply). A model path on its own gives no example of real inputs. [Execution evidence](04-bench/automatic/witness-replay/README.md) shows when Gamma could reproduce a witness with actual stored values. Use `--require Reach_can_finish` to require the witness in the model. Use `--require Example_can_finish` to require a committed example too (`E0828` if unconfirmed). Witnesses accept state predicates, including `seen` and `pending`. Repeating a property name of the same kind is an error (`E0707`).
- **`liveness` (`A ~> B`)** — whenever the machine reaches `A`, `B` must hold then or later. The outer `always` applies to the whole formula, including conditions outside `~>`. Use `invariant` for an ordinary state rule.
- **`assumes`** documents an expectation in prose. It adds no constraint to TLC.
- **`fair Store.save`** explicitly assumes weak fairness of the answer to an awaited local call. A continuously enabled reply must eventually occur. This changes the single-task model only. It gives no guarantee that a worker will produce an answer. A remote request needs a qualified reply, for example `fair Checks.cancel_budget::Drained`. This explicitly assumes a continuously enabled handler for that answer eventually runs. `closes` permits a release when the answer arrives. It adds no progress guarantee. `E0706` rejects unknown, unhandled, repeated or incorrectly qualified declarations.
- `always (holds(Checking.budget) ==> pending(Checks.run_budget))` requires an outstanding request while that optional linear handle is live in `Checking`. `holds` is false in every other state. `pending` observes the operation by name until settlement or cancellation. It cannot identify a particular attempt. Both selectors are model predicates. Invalid fields, emissions and local ports produce `E0704`.
- `sent(Bank.post) <= 5` counts remote requests issued by this instance since creation. Initialization and reissue on `stay` count. A reply or cancellation does not reduce the total. Compare with a nonnegative integer literal using `==`, `!=`, `<`, `<=`, `>` or `>=`. The maximum literal is 2147483646 (`E0709`). Use small bounds. A separate check is needed for recipient commits. In a trace, `sent(Bank.post)>=6` means that larger values are grouped with six.
- `seen(Approve)` records a handled input. `seen(Checks.run_budget::Pass)` records a handled reply on that operation. For example, `always (pending(Bank.post) ==> seen(Checks.run_budget::Pass))` asks TLC to check that a budget success preceded or accompanied the bank request. These facts last for the instance. They do not count attempts, identify payloads or reset on retry. An unknown event or answer gives `E0607`.
- `seen(Catalog.publish::Decided where accepted == true)` records a handled reply with that value. Use one direct Bool field per reply and `== true` or `== false`. A wrong field or event gives `E0711`. A second field in `seen` on the same reply makes verification stop with `E0824`. Both values can have been seen after retries. See [checking the answer](compiler/README.md#checking-the-answer).
- `seen(Elapsed)` records a handled timer firing. `seen_since(Elapsed, Approve)` requires a firing more recent than any handled approval. Require `seen(Approve)` as well if approval is mandatory. Ignoring the timer does not count. This checks order only.
- `seen_since(Repository.current::Head, Repository.apply::Moved)` starts false. Handling a head sets it to true. Handling `Moved` clears it until the next head. A first head suffices before any move. Unrelated events leave it unchanged. The two tags must be known and different (`E0607`). This checks event order in TLC, without comparing payloads.
- For `match` and `if let` the verifier can read a saved inline enum field, including through local aliases. A same-named field on the input carries independent data. Both outcomes may be explored. Separately, `gamma review` can show which [saved alternative](04-bench/automatic/README.md#which-destination-did-we-save) a successful transition requires, including through selected helpers.
- The model follows saved `Bool` values used in decisions, including direct record fields. For example `enter Checking(false)` followed by `stay Checking(true)` distinguishes the first answer from the second. An opaque value leaves either branch possible. See [the checklist](04-bench/auto-holdout/checklist.gamma).
- For `if p.attempts >= 5` the model tracks the saved counter through five, then groups larger values together. Comparisons with nonnegative literals through 64, same-field copies and increments by nonnegative literals are supported. Other assignments can leave both branches possible. Use `sent` to check how many requests the code actually issues.
- The clock model recognizes one persisted field passed as `safe_until:`. It distinguishes `now >= p.safe_until` from `now < p.safe_until`, including local aliases. Replacing the field with `now + 10s` starts a new window. For unknown replacements both comparisons stay possible. Expiry can be separate from the saved field. Explicit fairness of such a reply is unverified (`E0821`). In a state without a timer, an uninterrupted remote attempt assumes eventual delivery of some answer, including timeout. Replacing a request can postpone delivery forever even when the operation name stays the same. [Details](compiler/README.md#assumptions-and-bounds).
- The model tracks up to two caller inputs and two timer firings in one FIFO. Repeated names keep their positions. A possible third queued timer stops verification (`E0817`). SQLite has no such bound. Payload validation still requires separate tests.
- For direct `Option<linear>` state fields, the model tracks a live bit per field. A `close` of the matched handle clears its bit. Match `Some(job)` and put `Some(job)` in another field to move the obligation. If `job` has its own variant called `None`, the outer slot is still occupied. The model can leave that inner test open. An unknown tag or a direct copy of an unresolved option (`E0812`) and a helper concealing a move (`E0820`) can stop model export. Individual job identities remain outside the model.
- [`gamma recover file.gamma`](compiler/README.md#testing-process-failure) tries process crashes and stale deliveries with generated inputs in temporary SQLite files. It keeps runtime rules active and can [combine several caller inputs](04-bench/automatic/README.md#what-if-the-worker-needs-two-people-to-agree) to reach a missing operation. A local task and Writer can be tested together with `--peer peer.gamma`. `SAMPLED` covers the reported schedules.
- `gamma verify file.gamma --automatic` [shows paths](compiler/README.md#inspecting-an-implementation) through waits, retries, cancellations, timers and deferred events. It lists handlers that always precede each request and traces values back to instance arguments or incoming replies across each send site. It derives the maximum number of requests per operation in the finite model or shows a loop that exceeds any limit. For each remote write it also bounds distinct payloads when possible and shows how many recipient commits different delivery guarantees would allow. It omits the contract and companions. `ANALYZED` means inspection completed, even when work can stall.
- `gamma verify file.gamma --require Inv_paid_requires_approval` checks the compiled model and requires that particular invariant. Use `Live_` for a liveness rule. A missing claim blocks the check. `--json` reports the source, trace, assumptions and limits. Each `init` alternative contributes a possible initial snapshot. An open data condition can admit extra alternatives. Overlapping sends other than [counted reads](#two-requests-to-the-same-method) (`E0804`) and cancelling an attempt by ID on a `stay` path (`E0813`) block model export. The overlap check ignores data guards. Without a contract, `verify --automatic` can also check [two to four overlapping writes](04-bench/parallel-replies/README.md#will-the-queue-finish) on one route with unit replies and straight-line handlers. See [checking a contract](compiler/README.md#checking-a-contract).
- A liveness check also looks for [decisions that fail before commit](compiler/README.md#can-the-decision-commit), including a timer that fires while callers stay silent. `E0832` means a real execution reaches a state that the property requires leaving, and no successful decision can leave it. With Node 24 and Z3, `gamma verify file.gamma --require Evaluations` requires a proof covering each listed calculation or validation, including arithmetic in `enforce` rules on remote operations and local task calls. A safe refusal is allowed. Gamma can use the values at every `send` and facts proved about saved fields to exclude a bad request, or replay a failure with the matching reply. You can use it without a contract. An empty list, a missing solver or an unresolved condition fails this stricter check.
- When work can loop after callers stop, [the conditional search](04-bench/automatic/README.md#do-answers-end-the-loop) checks whether recurring replies would suffice. It treats `NotFound` as an answer. These assumptions leave the ordinary verification result unchanged.
- With Z3, `gamma review` can [follow the payload](04-bench/automatic/README.md#which-arm-supplied-the-value) in `match` and `if let`, including [selected helper calls](04-bench/automatic/README.md#what-if-the-match-is-inside-a-calculation). A report of `Stock.available is Some` says this handler needs a known stock count to reach that outcome. A zero count is still a value.
- When an earlier request and a later write each carry one argument of the same record type, `gamma review` can compare [corresponding fields](04-bench/automatic/README.md#did-the-write-keep-the-same-order) in that run. It can follow a plain alias of a record.
- After a missing write reply, `gamma review` can [follow the original fields](04-bench/automatic/README.md#what-survives-an-intervening-decision) through other calls, timers and retries. Add `--recover` to see examples across an actual process restart. The recipient defines which fields identify an operation.
- A [direct reply and a lookup](04-bench/automatic/README.md#when-do-the-two-answers-always-agree) can return the same `Paid(details)` result. For the same job and receipt, `gamma review` can check the tag and all stored fields whenever both paths finish successfully. It follows both branches in a result such as `if ok { Paid(details) } else { Cancelled }` and can compare text built with `room + " " + slot` on both routes.
- A handler can read a reservation ID and ignore the reserved quantity. `gamma review` lists [unused reply fields](04-bench/automatic/README.md#does-the-reply-data-reach-any-decision-or-output) and names separate reply rules when available.
- [Two approvals](04-bench/automatic/permits.gamma) can arrive on the same operation. `gamma review` can show which reply supplied a later command and whether the two requests share a subject. Repetition through one handler may leave several possible sources.
- `gamma verify file.gamma --automatic` also shows [deadline reuse](04-bench/automatic/README.md#which-clock-is-running), comparisons to an entry timer and timers that can retire pending work. A discovered six-day deadline describes the code.
- `gamma review file.gamma` [compares each dispatch cutoff](04-bench/automatic/README.md#is-the-request-already-expired) with the decision's `now` and saved dates. A request queued before `safe_until` can still expire before handoff.
- Saving `let ok = answer.may_open` in a state and branching on that Boolean later can make the model [follow the answer automatically](04-bench/automatic/README.md#does-the-saved-answer-still-control-a-later-decision). It can follow `Ready(Bool)` or [up to four direct flags together](04-bench/automatic/README.md#what-if-several-flags-come-from-one-answer), as in `if answer.may_open && answer.has_key { enter Ready } else { enter Declined }`. You can also name that check in a local helper returning `Bool` and write `if can_open(answer)`. This describes one reply. `seen` records history across replies.
- When both files have the same version, `gamma review before.gamma after.gamma` also checks for edits to the [incoming migration and earlier schema](04-bench/automatic/README.md#upgrading-a-saved-instance). A v2 program can still encounter a v1 ticket.
- `gamma verify file.gamma --fixed-window Bank.pay=6d` checks that the first `Bank.pay` uses `safe_until: now + 6d` and every retry reuses that absolute deadline in the same instance. It requires a reachable first issue. A missing or uncertain copy blocks this [optional check](compiler/README.md#keeping-the-original-payment-deadline) (`E0822`).
- `gamma verify file.gamma --policy caller.policy` adds an independent `contract { ... }`. It can require invariants, liveness and witnesses over public `view` comparisons, `pending`, `sent`, `seen`, `seen_since` and `is_terminal`. It cannot refer to private state, add scheduling assumptions or change execution rules (`E0708`). Before reporting success Gamma [compares both control graphs](compiler/README.md#keeping-a-public-policy-outside-the-implementation). A change to an available choice or fairness obligation blocks the result (`E0826`).
- With an [outcome rule](compiler/README.md#checking-a-business-outcome), `gamma verify` checks direct request fields such as `"id": "$args.id"` at every send of the write and lookup operations. `let original = id` and a local helper `fn copy(x: String) -> String { x }` both preserve the argument. A literal matching one example cannot establish preservation (`E0816`). For an append-only recipient the verifier must also exclude a second send of the named write, even on an untested branch.
- A [`concat` rule](04-bench/exp7-pi/proposal.outcomes.json) checks a string assembled with `+` at each send, including calls through local helpers. Inputs can come from arguments or a unique setup event or reply. The verifier refuses a disputed origin. `--require LeanConcat_approved` also requires Lean to prove the extracted string equations for the `approved` rule.
- Specify `{ "timer": "Elapsed", "afterMs": 30 }` in the owner's `before` steps to check the programmed delay at every declaration of `Elapsed` and the stored deadline in each example. Omitting `afterMs` checks only the setup step. The host can wake up late.
- Add `--require Resume_Recheck` to an outcome check to require a fresh lookup when the operator sends `Recheck` after a negative result. [Payout](04-bench/exp2-payout/intro/README.md#recheck-after-a-negative-lookup) demonstrates two such attempts across a restart. The obligation is conditional on the input.
- `gamma tla` exports a TLA+ abstraction. Two source handlers that would generate one TLA+ action name block export (`E0818`). Unknown event labels cannot advance [a replay](compiler/README.md#validating-event-labels). Before passing, `gamma verify` checks each eligible input and its enabled branches against the actual TLC graph (`E0819`). Lines under `inputCoverage.openGuards` leave the data choice open. It also checks the destination, timers and pending requests against the extracted decisions. It evaluates the original state invariants across the graph and checks that witness paths end where the source conditions hold. Multiple data branches can share an input. TLC checks progress under the encoded fairness assumptions. A [second check](compiler/README.md#validating-event-labels) evaluates progress rules on the completed graph using the source declarations. The benchmark separately replays selected SQLite traces. See [known differences](ISSUES.md#verification--backends) before interpreting a pass.

### Checking a safety rule and reaching an example

For an invariant called `limit` and a witness called `last_try` in an existing contract, the [experimental core](compiler/README.md#the-verification-core) can require both an inductive proof and a concrete execution.

```sh
gamma verify file.gamma --core --require Inv_limit --require Reach_last_try
```

A stored key built with `"item/" + id` can prove the same comparison on a later send. The first construction still needs enough room for that prefix.

Use `--core --json` to see the individual checks. For a failed calculation, `traces[].failure` lists the [possible sites](04-bench/automatic/core-failures.test.mjs). With a local peer, check `pairedFailures` on the [participant that failed](04-bench/automatic/core-pair-failures.test.mjs). On sampled histories Gamma [checks the scheduler](compiler/README.md#when-should-the-host-ask-again) against the stored timers and outstanding work. With `--temporal --lean` it also checks the earliest eligible time while that work stays fixed. Save a run with `--out NEW_DIR`. Replace that option with [`--recheck DIR`](compiler/README.md#rechecking-saved-evidence) to rerun and compare its evidence. `--core --require calculations` requires unconditional coverage of the listed calculation sites. For a local worker add `--peer caller.gamma`. When a sampled reply reaches a caller, Gamma also tries refusing it and interrupting the caller update. Both must leave the stored work unchanged. For a write, `--require issue/Bank.bank_payout/repeat` needs two committed commands. To check retries while the same ticket is first, require both `ticket/Storage.watch/repeat` and `ticket/Storage.watch/sent.item.posting` in the [Writer example](compiler/README.md#the-verification-core). Add [`--lean`](compiler/README.md#transaction-laws) to check the observed queue histories, including who resumed and which value they received.

A handler can rely on supported refinements checked when an event or reply arrives. Supported `enforce` rules on incoming replies constrain the handler. The verifier tracks which operations can still be pending together. The finite schedule can represent up to four concurrent requests to one operation when it can prove the bound. Reply checks retain the submitted arguments of a local wait and up to four simultaneous calls to the same operation. Any call can answer first. For larger groups the verifier can also retain facts common to every request, such as a nonzero divisor. Timer firings have a separate history. For unresolved checks the verifier can infer relationships between saved values and recheck them at every state change.

With TLC, [`--core --temporal`](compiler/README.md#temporal-checks-in-the-core) can require `model/Live_NAME` or `model/termination` for a machine or task. This profile also derives [command counts](compiler/README.md#counting-commands-on-a-decision-table) automatically. For example, `--require peak/Bank.bank_payout/5` requires a ceiling of five and a run that reaches it. Add `--lean` to recheck the bounds. Lean checks the [recorded request histories](compiler/README.md#checking-each-request) too. After a read is reclaimed, only an answer for its new generation can settle it. [The same proof run](compiler/README.md#how-far-does-a-command-count-travel) also bounds adapter calls for writes and accepted reply retirements for reads and writes. With `--temporal --lean`, `calls/Bank.bank_payout/5` requires both a ceiling of five and one execution with five calls on distinct, audited requests. `settlements/Bank.bank_lookup/5` counts retired lookup requests, including timeouts. With `--peer` you can check both endpoints separately. `model/drain` asks if a local wait clears or an assigned batch empties. Add `peer/` to check the other endpoint. Only `model/fair/` uses an explicit `fair` declaration for a local reply.

Use [`--upgrade-from previous.gamma`](compiler/README.md#checking-an-earlier-release) with `--core` to compare one endpoint against its previous source. Use `--require upgrade/frames` for every valid saved value. Use `--require upgrade/commits` for values the previous code can save starting fresh. This narrower guarantee excludes earlier imports and migrations. Requiring `upgrade/acceptance` checks whether new guards could refuse earlier work. Use `upgrade/continuation` to compare sampled restarts. An earlier private value can change even when those public observations match. Gamma can search for a launch and later events that turn a changed field into a different command on a standalone machine. For a keyed task with a worker, `upgrade/partial` needs an actual restart between two answers. For a standalone machine, `upgrade/recovery` compares what the worker does after a fresh boot, including a wake at the next deadline. Add `--temporal --fifo 2 --require upgrade/deferred` to require a matching restart that handles an earlier queued input.

With `--peer --temporal`, add [`--joint`](compiler/README.md#one-queue-for-a-task-and-its-worker) for two callers sharing a worker and a queue. `joint/flush` checks pickup. `joint/drain` checks whether every queued ticket gets an answer. `joint/service/drain` adds the assumption that recurring opportunities to publish in this model lead to recurring publication.

These claims cover one finite schedule. Gamma also checks that this schedule can account for the recorded SQLite decisions in order. For a standalone program with deferred caller messages, `--fifo 2` keeps two queue positions. `model/committed/Live_NAME` then checks only completed transactions. The ordinary model response sees the intermediate decisions too. Replays share the clock sample of the decision that released them. Add `--monotone-time` only if the clock never regresses. If the model forgets a distinction needed for progress, Gamma can prove a proposed path impossible, split those states and run TLC again. The report tries a few turns of a remaining model loop in SQLite and, for standalone machines, both orders when a caller and timer compete. Keep the ordinary `gamma verify` gates.

---

## Next steps

- **Small single-job example:** [04-bench/exp1-scheduler/scheduler.gamma](04-bench/exp1-scheduler/scheduler.gamma)
- **Multi-module + parallel-checks example:** [04-bench/exp2-payout/approval.gamma](04-bench/exp2-payout/approval.gamma) and [04-bench/exp2-payout/payout.gamma](04-bench/exp2-payout/payout.gamma)
- **Full design guide & rationale:** [03-designs/gamma-guide-bet1-statechart.md](03-designs/gamma-guide-bet1-statechart.md)
