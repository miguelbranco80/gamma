# Your parcel desk

Use Node 24, npm and the Gamma CLI on your PATH. If you opened another terminal, run `export PATH="$PWD/compiler/bin:$PATH"` from the Gamma checkout first. This project uses the runtime from that checkout. No package installation is needed.

```sh
npm start
npm test
gamma explain main.gamma Printing
```

[The task](main.gamma) checks parcel `P42`, issues its label and looks it up after a lost reply. [The desk](adapters.mjs) writes the label to its own SQLite file before returning `TimedOut`. [The demo](demo.mjs) closes both databases and resumes the same ticket. Each run uses a fresh temporary directory. [The tests](desk.test.mjs) check the actual number of commands and stored labels.

Try `gamma review main.gamma --brief`. A desk that can return **any** string can give a label named `"Cancelled"`. This example's adapter prefixes its labels with `"Label "`. If callers need to tell these cases apart regardless of the adapter, return a distinct case for a printed label and keep the text in its own field.

Try changing `Missing => return "Unknown parcel"` to `Missing => resume parcel`. Run `gamma check main.gamma` and then `npm test`. The change is well typed. The test shows an unknown parcel reaching the printer. Restore the original line before continuing.

For optional verification, use Java 21 and run `npm run tools:tlc` at the Gamma checkout root. Inside your project, `npm run verify` checks [a separate policy](main.policy) against a finite model. Try the same change and follow the events in the failing trace. The policy checks event order. [The outcome rule](main.outcomes.json) also compares the parcel and order key at the printer, the key at lookup and the final label shown in `v1`. The `enforce` check on the actual parcel runs during execution. The demo assumes the desk can eventually find its own label. A permanently missing label can leave a real ticket waiting.

Try changing `Desk.lookup(operation,` to `Desk.lookup("other",`. The program still type-checks. `npm run verify` reports `AuthorizedLookup`. Restore the line and keep the evidence with these commands. Choose a new directory for each run.

```sh
npm run verify -- --out evidence
gamma audit main.outcomes.json evidence/outcomes/example-1-recovery.json
```

The verifier checks a model of the desk for each order. The last test in `npm test` separately checks both real SQLite rows and the public tickets using the same rule, even without Java. The examples assume the parcels are known and the label text identifies each receipt in the statement.

If several caller events drive the workflow, try `gamma new --machine pickup` in a fresh directory. This starts with named states and a JavaScript caller for the generated event methods.

## Keep your own tickets

```sh
gamma run main.gamma --db jobs.sqlite --adapters adapters.mjs --manual
```

Send each line separately, then press Ctrl-D.

```jsonl
{"op":"submit","scope":"shop","id":"11","args":{"parcel":"P42"}}
{"op":"step"}
{"op":"step"}
{"op":"status","scope":"shop","id":"11","view":"v1"}
```

Run the same command again. Send `{"op":"step"}` followed by the status line. Expect `Label P42`. Use a new ID to try another parcel. Keep these local databases together. The demo uses trusted local input and simulated printing.

To adapt the example, change the declarations and task in `main.gamma`, implement the matching methods in `adapters.mjs` and update the public expectations in your tests, policy and outcome file. The generated `openDispatch` function is named for the task. Rebuild with `npm run build`. Never edit `generated.ts` by hand.
