# Bike workshop

Use Node 24 with npm and a local Gamma CLI on your PATH. Run these commands in this folder. No npm install is needed.

```sh
npm run build
node cli.mjs open R41 "Ana Müller" "Blue commuter" "Rear wheel rubs"
node cli.mjs estimate R41 3950
node cli.mjs status R41
node cli.mjs approve R41
node cli.mjs active
node cli.mjs finish R41 "Trued wheel and adjusted brake"
node cli.mjs status R41

node cli.mjs open R42 "Bo" "Cargo bike" "Chain slips"
node cli.mjs estimate R42 8200
node cli.mjs decline R42
node cli.mjs status R42
```

Each command reopens `./repairs.sqlite`. Set `REPAIRS_DB` to choose a dedicated database. Use fresh IDs for new orders. Each order gets a single estimate in positive whole cents. The workshop records the customer's decision. Finished and declined orders remain readable by ID.

A successful command prints the order as JSON with UTC timestamps and the next action. `active` prints all open, quoted and approved orders sorted by ID. A rejected action exits nonzero and preserves the saved order. For example, `node cli.mjs finish R42 "Changed chain"` fails after the decline above.

```sh
npm test
npm run verify
```

The tests use temporary databases and fresh Node processes. Verification also needs Java and TLC available to Gamma. It checks the machine's invariants and the separate event order policy, including reachable finish and decline paths. It abstracts payloads and checks one order. This local CLI trusts its operator.

Run `npm start` for help. Rebuild after moving this folder or the Gamma checkout because `--local` binds the generated client to that runtime.
