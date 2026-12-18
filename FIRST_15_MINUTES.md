# Your first 15 minutes with Gamma

The [payout demo](04-bench/exp2-payout/intro/README.md) shows a state machine with explicit handlers. Here you’ll write a `task` that waits for replies. Both use the same compiler and runtime.

Build a parcel service, lose a reply, and make a change that compiles but breaks a promise. You need **Node 24 with npm**, **Rust with Cargo** and a macOS or Linux shell. Start at the root of a fresh Gamma checkout. Already have `gamma` on your PATH? Start with `gamma new my-desk`, `cd my-desk`, then `npm start`.

The program and tests work without proof tools. To try the optional model check later, use Java 21 and run `npm run tools:tlc` once **in the Gamma checkout** before changing directories. It uses curl to fetch a checksummed jar. If the release has changed, follow the [pinned source instructions](scripts/README.md#tools) used in CI. If you already have a jar, set `TLC_JAR` to its absolute path instead.

## Minutes 0–3 · Run one order

```sh
npm run hello -- ../my-desk
export PATH="$PWD/compiler/bin:$PATH"
cd ../my-desk
```

The destination must be new. Try another name if it exists. No npm install, Java or Lean is needed. Some Node versions print an experimental SQLite warning.

```text
1  Submitted        Checking parcel
2  Desk approved    Printing label
3  Reply lost       Looking up label
   Closed both databases. Reopening the same ticket.
4  Recovered        Label P42
5  Same request     Label P42
```

The desk really saved the label in a separate SQLite file. It pretended to lose the reply. Gamma reopened the outstanding request, asked for the result and returned it without another print command. `npm start` repeats the exercise with fresh temporary files.

## Minutes 3–6 · Find the decision

Open [main.gamma](compiler/starter/main.gamma) in your project. Look at the second `await`.

```gamma
let label: String = await Desk.issue(operation, item, timeout: 5s) as Printing {
  ignore Cancel
  Printed(code) => resume code
  TimedOut | UncertainCrash => await Desk.lookup(operation, timeout: 5s) as Recovering {
    ignore Cancel
    Found(code) => resume code
    TimedOut => retry
  }
}
```

- `Printing` and `Recovering` name saved checkpoints. Run `gamma explain main.gamma Printing` to inspect the generated state machine.
- `resume` supplies a value and continues. `return` finishes. `retry` repeats the current read. A timed-out write might already have happened, so this task only repeats the lookup.
- When the original write never arrives, this example can wait indefinitely. A timeout alone does not tell the caller whether the write failed.

Run `npm test`. Check that three tests ran. The first counts commands across a restart. The second requires cancellation and an unknown parcel to leave no label. The third compares two public tickets with the desk’s own label records using `gamma audit`.

## Minutes 6–10 · Make a mistake

Keep a copy of the working program for comparison.

```sh
cp main.gamma before.gamma
```

In `main.gamma` change `Missing => return "Unknown parcel"` to `Missing => resume parcel`. Keep the tests unchanged.

```sh
gamma check main.gamma
npm test
```

The static check passes. The task has an answer for every reply, and the types still fit. The second test fails because an unknown parcel can now reach the printer. With Java, TLC and Z3 on hand, [compare the two programs](compiler/README.md#reviewing-a-program) while the mistake is still present.

```sh
gamma review before.gamma main.gamma --brief
```

Expect `CHANGED` and a nonzero exit. The report gives you the input and the two visible answers.

```text
v1 changed from "Unknown parcel" to "Printing label".
Replay · start {"operation":"[\"scope\",\"request-1\"]","parcel":"parcel-1"} → Desk.check::Missing #1 at 0ms
Before the reply · both had Desk.check #1 pending with {"parcel":"parcel-1"}.
Only the new version had Desk.issue #2 pending with {"key":"[\"scope\",\"request-1\"]","parcel":"parcel-1"}.
```

Both versions checked the same parcel. Only the edited one queued a label when the check returned Missing. The generated operation ID is the same one the new label uses. The comparison uses just the two programs. The shop decides which answer it wants. Run `npm run verify` to check that choice with Java and TLC. [The policy](compiler/starter/main.policy) requires a successful check before a print command and at least one way to reach printing. The counterexample goes from initialization through `Desk.check::Missing` to `Printing`.

**Restore the original line**, then run `npm test` again. The optional model check should now say `BOUNDED` and show `Reach_can_print (reached)`. The policy checks event order. [The outcome file](compiler/starter/main.outcomes.json) checks the request, commit and label through recovery. For another failing edit, try `Desk.lookup("other", timeout: 5s)` in place of the lookup. Expect `AuthorizedLookup`. Restore the original lookup before continuing. The `enforce` rule in the program separately checks the actual parcel and key when it runs.

If verification says `UNVERIFIED`, read `gamma verify --help` and retry with `npm run verify -- --out evidence`. Use a **new** output directory each time. Read `evidence/tlc.log` if TLC started. Some restricted environments block Java's RMI listener. Run the same check where local sockets are permitted, such as the CI runner. A tool error leaves the claim unchecked.

## Minutes 10–13 · Be the caller

Start a service with persistent local files. You can also find a complete sequence of messages in `gamma run --help`.

```sh
gamma run main.gamma --db jobs.sqlite --adapters adapters.mjs --manual
```

After `ready`, paste one JSON object per line.

```jsonl
{"op":"submit","scope":"shop","id":"11","args":{"parcel":"P42"}}
{"op":"step"}
{"op":"step"}
{"op":"status","scope":"shop","id":"11","view":"v1"}
```

Expect `Looking up label`. Press Ctrl-D. Run the same shell command again and send these two lines.

```jsonl
{"op":"step"}
{"op":"status","scope":"shop","id":"11","view":"v1"}
```

Expect `Label P42`. Exit with Ctrl-D. Use a fresh ID for another run. The service forms the `operation` key from the trusted scope and ID. Leave it out of `args`. The same body reopens the ticket. A different body under the same key is a conflict. This local channel trusts its caller. Keep it private.

## Minutes 13–15 · Start your own program

Choose by looking at the next input. If it is usually a reply to a request you made, start with a task. If callers can send several kinds of events, or a lookup can send you back to an earlier write, start with an explicit machine. Both compile to the same execution model and work with `gamma verify`.

For a task, continue with the parcel desk or start fresh.

```sh
cd ..
gamma new my-project
cd my-project
npm test
```

| Edit | Responsibility |
|---|---|
| `main.gamma` | Declare the external operations, the task and a public view. Keep business decisions here. |
| `adapters.mjs` | Implement the real I/O. `async check({ parcel })` receives the named fields and returns `{ tag: "Ready" }`. A payload uses `{ tag: "Printed", value: "L1" }`. Gamma handles `timeout`. |
| `demo.mjs` | Open the generated service, submit a request and read the result. Renaming `task Dispatch` changes the binding to `open` followed by your task name. |
| `desk.test.mjs` | Write your own expectations about replies and real effects. |
| `main.outcomes.json` | Match the authorized order to the write, lookup, recipient record and public result. [See the verification limits](compiler/README.md#checking-a-business-outcome). |
| `main.policy` and `package.json` | Keep the owner's public guarantees separate. Update the required names in the verification command as you change them. |

`npm run build` regenerates `generated.ts` from your task. Use its exported types to check the names expected by your host. The `--local` flag links the binding back to the runtime in the checkout. Rebuild after moving either folder. To run in a new terminal, add the checkout's `compiler/bin` back to your PATH.

For a machine, try the [pickup counter](compiler/starter/machine/README.md) instead. Start from inside the parcel desk.

```sh
cd ..
gamma new --machine pickup
cd pickup
npm start
npm test
```

[The caller](compiler/starter/machine/demo.mjs) sends `client.arrive(id, { shelf: "B12" })`. [The handler](compiler/starter/machine/main.gamma) binds that object with `on Arrive(e)` and saves `e.shelf`. An early `Collect` is accepted and ignored. Look at the view to see whether collection happened. [Using a generated client](runtime/README.md#using-a-generated-client) covers reopening, snapshots and driving external requests.

See how others adapted the starters. [A booking desk](04-bench/exp6-first-use/rooms/README.md) compares the caller with the actual slot owner. [An archive](04-bench/exp6-first-use/files/README.md) retries only with a create-only destination. [A library](04-bench/exp6-first-use/library/main.gamma) gives a reason for rejecting an action. [An appointment](04-bench/exp6-first-use/appointments/main.gamma) handles arrivals at the exact deadline.

Use the [syntax reference](QUICKSTART.md) for tasks, explicit machines and contracts. [Service commands](compiler/README.md#running-a-service) describe the JSON interface. [Ticket services](runtime/README.md#ticket-services) covers background execution and recovery. For the optional tools see the [verification setup](scripts/README.md#tools).
