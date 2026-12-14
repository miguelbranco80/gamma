# Appointment check-in

Each visit has a three-second check-in window so you can try the whole lifecycle from a shell. The first `open` starts the window. Reusing an ID returns the same visit, including its original deadline.

From the Gamma repository root with Node 24, npm and Rust, run the demo and tests.

```sh
npm run build:compiler
export PATH="$PWD/compiler/bin:$PATH"
cd 04-bench/exp6-first-use/appointments
npm run demo
npm test
```

These commands build the binding and use disposable SQLite databases. The demo starts a new Node process for every command and lets every appointment process exit before waiting past the deadline. It shows an on-time visit, a no-show on reopening, a late arrival and the original checked-in result.

## Run it manually

```sh
npm run build
node cli.mjs open A && node cli.mjs check-in A
node cli.mjs open B
node cli.mjs open C
sleep 4
node cli.mjs status B
node cli.mjs check-in C
node cli.mjs status A
node cli.mjs open D && node cli.mjs watch D
```

Commands use `appointments.sqlite` in the current directory. Set `VISIT_DB` to choose another path and use fresh IDs for another run. This example assumes one caller at a time.

Each successful invocation prints a JSON object with `id`, `status`, `deadline` in Unix milliseconds and `finished`. Read `status` for the outcome. A late attempt returns `no-show` and exits successfully because the command completed. Unknown visits exit with code 1. Invalid usage exits with code 2.

| Command | What happens |
| --- | --- |
| `open ID` | Create a waiting visit or return the existing visit. |
| `check-in ID` | Send a check-in and print the resulting visit. |
| `status ID` | Process due work for this visit and report its status. |
| `watch ID` | Run the background timer driver until this visit finishes, then print its status. |

## How the deadline works

[main.gamma](main.gamma) stores an absolute deadline and arms an `Expired` timer. Entering the terminal `Present` state cancels that timer. A check-in at or after the deadline leads to `NoShow`, even if the timer has yet to run. The two `3s` literals must agree. The boundary test compares the saved deadline with the scheduled wake and tests arrival one millisecond before expiry and exactly at expiry.

With no worker running, the timer stays in SQLite until a process drives it. [cli.mjs](cli.mjs) runs one sweep before each request so a status read after downtime sees the expiration. The Gamma guard also covers time passing between the sweep and delivery of a check-in. The watch command calls `client.start()` and polls only for completion.

[main.policy](main.policy) contains optional reachability checks for finishing with and without a check-in event. A check-in can lead to a no-show. The machine also requires paths to `Present` and `NoShow`. Run `npm run verify` with Java and TLC installed. These checks say nothing about exact time. The tests exercise the deadline and resulting statuses.
