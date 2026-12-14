# Room reservations

A local booking desk for `cedar`, `elm` and `maple`. Each slot lasts one hour, starting on the hour in UTC. Use Node 24, npm and the Gamma CLI on your PATH. No package install is needed. Run from this directory and rebuild after moving it or the Gamma checkout.

```sh
npm run build
npm test
node cli.mjs --help
```

## Book and retry

These examples assume the slots are free. Each command starts a separate process.

```sh
node cli.mjs book r1 cedar 2030-05-02T09:00Z "Ada Lovelace"
node cli.mjs book r2 cedar 2030-05-02T09:00Z Lin || test "$?" = 2
node cli.mjs book r1 cedar 2030-05-02T09:00Z "Ada Lovelace"
node cli.mjs status r2
node cli.mjs list
```

Expect `Booked`, `Conflict`, then the original `Booked` answer. Only Ada appears in the calendar. Reusing an ID with changed details gives a request conflict. Use a new ID for a different booking.

## Lose a reply and recover

```sh
node cli.mjs book r3 elm 2030-05-02T09:00Z Lee --lose-reply || test "$?" = 3
node cli.mjs status r3
node cli.mjs list
node cli.mjs resume r3
```

The SQLite insert commits before the simulated timeout. Status shows `Recovering` while the calendar already lists Lee. Resume looks up the owner and returns `Booked`. If a crash left no row, recovery ends as `Unconfirmed`. Submit a new ID to try again.

Exit codes are 0 for success or a successful read, 1 for an input or system error, 2 for a rejected or unconfirmed booking, and 3 for a pending ticket. Booking or resuming can advance other pending tickets.

## Storage and checks

Keep all `tickets.sqlite*` files together in the same private working directory. This is a trusted local CLI with one office and no authentication. Each invocation waits briefly if another process owns recovery. SQLite enforces one row per room and slot. [Gamma](main.gamma) checks the room, compares the stored owner with the ticket key and handles uncertain writes.

With Java and TLC available, `npm run verify` checks [the policy](main.policy) for one ticket. A claim requires a known room and an uncertain claim cannot be reissued. The [outcome file](main.outcomes.json) checks that the room, customer, slot and operation reach the calendar, both lookups preserve the slot and room, and the caller sees the authorized booking. It assumes an initially free slot and one request. Each example uses a scoped ticket key as its receipt. The append model requires the client to issue at most one claim even though this database also enforces uniqueness.

From this directory, after installing TLC in the Gamma checkout, use a new directory for the evidence.

```sh
npm run verify -- --out evidence
gamma audit main.outcomes.json evidence/outcomes/example-2-recovery.json
```

The [tests](rooms.test.mjs) separately check real process races, conflicts, SQLite writes and abrupt exits on either side of the commit. One test books a third room, reopens the public ticket and audits the real calendar. Changing only the stored customer or replacing the operation makes that audit fail while the ticket still reports `Booked`.
