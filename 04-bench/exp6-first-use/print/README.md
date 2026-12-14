# Print shop

Each order becomes a UTF-8 JSON file in a private local spool. A queued order means a matching file was observed or successfully published. This demo ends at the spool and does not control a physical printer.

Use Node 24, npm and Rust. From the Gamma repository root run

```sh
npm run build:compiler
export PATH="$PWD/compiler/bin:$PATH"
cd 04-bench/exp6-first-use/print
npm test
npm start -- 'order-100' 'Print this text'
cat orders.sqlite.spool/*.job
```

The demo uses scope `shop` and the order ID from the first argument. Supply both arguments or omit both for a sample. Repeat an order with identical text to reopen it. A different body under the same order ID raises `RequestConflictError`. Empty documents fail the Gamma refinement. The demo drives at most three sweeps per invocation, and another invocation resumes outstanding work.

## Recover an order in another process

Use a fresh order ID. Close the first process after losing the acknowledgment.

```sh
GAMMA_DROP_REPLY=1 gamma run main.gamma --db recovery.sqlite --adapters adapters.mjs --manual <<'EOF1'
{"op":"submit","scope":"shop","id":"order-101","args":{"content":"A two-sided menu"}}
{"op":"step"}
{"op":"step"}
{"op":"status","scope":"shop","id":"order-101","view":"v1"}
EOF1
```

Expect `Checking receipt`. Inspect `recovery.sqlite.spool/` to see the job. Restart with the same database and read the existing order.

```sh
gamma run main.gamma --db recovery.sqlite --adapters adapters.mjs --manual <<'EOF2'
{"op":"step"}
{"op":"status","scope":"shop","id":"order-101","view":"v1"}
EOF2
```

Expect `Queued`. This assumes an otherwise idle spool. Each step drives one sweep across outstanding work.

## Boundaries

[PrintJob](main.gamma) decides when to write, cancel, compare records or retry a read. A conflict means the saved order differs or its file was unreadable. Cancellation is available only during the initial lookup. After an uncertain write, an indefinitely missing record leaves the ticket waiting for evidence. Check storage before intervening.

[The adapter](adapters.mjs) treats the scoped key as opaque and hashes it for the filename. It writes a private temporary file and publishes a complete record using a hard link, which fails if the destination already exists. This requires a local filesystem supporting hard links. Only `.job` files are jobs. An abrupt process exit can leave a hidden temporary file. The trusted spool must retain published records. Keep the SQLite database, owner file and spool together. There is no guarantee against disk loss or manual deletion.

[The tests](desk.test.mjs) use isolated files, count writes and verify CLI recovery in two processes. [The optional policy](main.policy) expresses a preflight requirement and a witness for reaching the write. Run `npm run verify` with Java and TLC installed.
