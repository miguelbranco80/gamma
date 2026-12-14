# First use from public documentation

Can a programmer take a blank directory from an example to a different working program? These trials used independent coding agents. Times include reading, authoring and executing on one development machine. They tell us where the agents got stuck. They cannot predict how long a human will take.

## Try a project

From the repository root on macOS or Linux with Node 24.3 or later in the 24 series, npm and Rust, run

```sh
npm run build:compiler
export PATH="$PWD/compiler/bin:$PATH"
cd 04-bench/exp6-first-use/rooms
npm test
node cli.mjs book r1 cedar 2030-05-02T09:00Z Ana
node cli.mjs status r1
```

Each project has its own README, local bindings and tests. No registry installation is needed. Use fresh IDs in a private directory. A repeated command can see an earlier run. The projects assume trusted local users and storage. They have no hosted service or production deployment.

## First group

The agents got the Markdown guides at `7991248`, an already built CLI, Java, TLC, Node and npm. Each could inspect its own scaffold, generated public declarations and command output. A declaration search also displayed two generated helper bodies in the workshop trial. Nobody opened the compiler or runtime implementation or another app. The agents got domain briefs and no fixes during their runs. Start time was receipt of the assignment. First custom run means the first successful multi-process scenario, before completing the tests.

| Project and source | Starter | Custom run | Application tests | TLC states | What the host must do |
|---|---:|---:|---:|---:|---|
| [Bike workshop](repairs/README.md) · [machine](repairs/main.gamma) | 9 s | 2m04s | 4 | 10 | Turn an ignored action into a rejected command and preserve the old snapshot. |
| [Room reservations](rooms/README.md) · [task](rooms/main.gamma) | 15 s | 2m33s | 7 | 22 | Give a room and slot one owner and keep that owner available for lookup. |
| [File archive](files/README.md) · [machine](files/main.gamma) | 13 s | 3m00s | 14 | 174 | Preserve the original bytes. Publish atomically only if the destination is free. |

A single model represents one instance. The tests supply the competing process, the filesystem and the abrupt exit. The workshop enumerates 16 rejected action and phase combinations. The room and archive tests exit on either side of a real write. The room app returns an unconfirmed result for an absent booking. The archive can try again because the final link cannot replace a competitor's file.

### Where work stopped

| Observation | What helped |
|---|---|
| All three saw a generic Java failure. A help request itself failed as a missing source file. | Retaining `tlc.log` exposed the local socket restriction. The same checks ran with sockets permitted. [CLI help](../../compiler/README.md) now works per command and names that cause when present. |
| The workshop had to guess `on Estimate(e)`. The archive had to guess the client constructor. | [The second starter](../../compiler/starter/machine/README.md) demonstrates named fields, event methods and snapshots. |
| The archive passed no ID to `pump` as suggested by the overview. SQLite reported a parameter binding error. | [The runtime guide](../../runtime/README.md#using-a-generated-client) and both pump methods now name the ID. |
| `view finished` failed. | [Views](../../QUICKSTART.md#public-views) use versions like `v1`. Put `finished` inside a returned record. |
| Simultaneous room commands sometimes saw a busy database before reaching Gamma. | [The CLI](rooms/cli.mjs) briefly retries opening the service. That loop never repeats a booking command. |

### Repeat the checks

From the root after building the compiler, with Java 21 and curl, run

```sh
npm run tools:tlc
node 04-bench/exp6-first-use/verify.mjs
```

An optional argument names a new directory for the reports. The [runner](verify.mjs) copies only project inputs to a temporary directory. It checks the test counts and policy results, changes one decision in each program, then checks the original compiled program against a changed adapter or CLI. An arbitrary failure is insufficient.

| Project | Compiles, then fails TLC | Fails an independent assertion |
|---|---|---|
| Rooms | Allow an unknown room to be booked. | Save the wrong customer. |
| Files | Republish after a timeout before checking the destination. | Omit the first byte. |
| Repairs | Finish before the customer approves. | Add one cent to the quote in the host. |

The [journal](../../journal/2026-12-14-first-use-trials.md) records what this changes about the product.
