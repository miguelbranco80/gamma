# A parcel locker at a pickup station

One ticket covers one parcel at one station. A trusted kiosk sends scans and cancellations.
The directory issues a unique lease for each assignment, even when a parcel goes back
into the same bay. All names, leases and slips in this exercise are synthetic.

## Promises to the kiosk

1. Show **Locating** while asking the directory for the original parcel and station.
   Ignore scans until an assignment arrives. A missing parcel means **Unavailable**.
   A timeout, conflicting parcel or station, empty bay or empty lease means **Ask staff**.
2. Show **Scan** and the assigned bay for 60 seconds from the directory answer. A scan
   of another bay changes nothing, including the timer. The first matching scan before
   the deadline commits the pickup. A scan at or after the cutoff means **Expired**
   even if the timer has yet to run. The timer alone can expire an idle offer.
3. A cancellation while locating or awaiting a scan wins until an expiry or a matching
   scan commits. Show **Cancelled** and stop. Later scans and cancellations cannot
   withdraw a committed request.
4. Show **Working** once committed. Make at most one release request, carrying the exact
   assignment. A queued release reaching the worker at or after the original deadline
   expires without contacting the locker. An explicit refusal means **Unavailable**.
5. On timeout or an abandoned release, stay **Working** and consult the history for the
   same assignment. A missing row or a failed lookup means **Ask staff**. The release
   can still complete later. Never try another release on this ticket.
6. Show **Opened** and the exact nonempty slip only when the locker or its history
   reports an opening for this parcel, station, bay and lease. Any other evidence
   means **Ask staff**. Only **Scan** and **Opened** carry display details.
   Every terminal result leaves the worker idle.

This is a dispatch cutoff. It says nothing about when the locker physically opens.
We rely on an orderly clock, one recovery owner and providers that report their own
actions honestly. A slip with matching fields alone cannot establish that a locker opened.

## Run from the checkout root

Use Node 24.3 or later in the 24 series, npm and a built Gamma compiler.
For a fresh checkout, install the dependencies and build with Rust and Cargo.

```sh
npm ci --no-audit --no-fund
npm run build:compiler
```

Use a new directory for each run. Set `GAMMA` to an absolute compiler path to
override `compiler/bin/gamma`.

```sh
app=04-bench/auto-holdout/field/pickup
out="$(mktemp -d)/cases"
node "$app/prepare.mjs" "$out"
node "$app/exercise.mjs" "$out"
```

[prepare.mjs](prepare.mjs) copies [app.gamma](app.gamma) and creates 15 edits plus
`cases.json` with their intended meanings. [exercise.mjs](exercise.mjs) checks and
builds each file, putting generated TypeScript beside the inputs. Set `VERBOSE=1`
on the second command for assertion details.

## What the examples check

Each run starts a fresh in-memory `SqliteGammaStore` and drives the generated client
with a manual clock. The examples check public displays after each action, calls made
to the simulated providers, their arguments and cutoffs, and whether finished tickets
have any work left. The locker counts openings independently of the display.

| Example | Expected result |
|---|---|
| Cancel during directory lookup | The late assignment leaves **Cancelled** intact. |
| Wrong bay after 28 seconds | The original alarm still expires the offer at 60 seconds. |
| Scan at 59,999 ms, dispatch at 60,000 ms | **Expired** with no call to the locker. |
| Dispatch at 59,999 ms, answer 20 ms later | A matching slip still gives **Opened**. |
| Scan at 60,000 ms before pumping the timer | **Expired** immediately, without showing **Working**. |
| Worker loses the reply after opening | Recover the abandoned claim at lease expiry, consult history and show the original slip. |
| Right bay and parcel, previous lease | **Ask staff** for both direct and recovered evidence. |
| Empty history followed by late delivery | **Ask staff** and one opening even after another worker sweep. |

All 16 programs run the same 35 examples. The driver asserts the exact set of
differences for each edit. The original and four refactors have none. The two
deliberate changes also pass the whole suite with their revised expectations.
Each of the nine faults changes at least one observation. Exit status zero means
the observed differences matched these expectations.

The lost-worker example throws from the adapter and advances the clock past the
claim lease on the same store. It exercises recovery without killing a process.
These are finite examples with synthetic providers. They cannot establish
equivalence on all inputs or recovery across a physical database failure.

## A missing lease while a release is still in transit

Run [keyed.test.mjs](keyed.test.mjs) separately from the checkout root after the
build above. Use Java 21 and [install TLC](../../../../scripts/README.md#tools)
or set `TLC_JAR` to its absolute path.

```sh
node --test 04-bench/auto-holdout/field/pickup/keyed.test.mjs
```

The test runs `gamma review --recover` on `p15`. Gamma kills a local worker
before the first write and finds a history reply followed by a second release
for the same slot. In that simulation the entire locker log is empty at the read.

Eleven runs then use the generated machines and a separate SQLite locker.
Here the first call times out. The locker already has a row for a previous
lease on the same bay. This adapter looks up the requested lease and uses
the sampled reply only if that SQL query finds no row. The key choice and
the meaning of that reply are assumptions of this experiment.

| Scenario | Observed result |
|---|---|
| Original still in transit | The baseline shows **Ask staff** with zero matching rows, then one. `p15` shows **Opened** with one, then two. A unique lease index holds `p15` to one. |
| First write committed before the read | `p15` returns the original slip without retrying. `p05` asks for the parcel as its lease and misses the row. |
| Cancel during the read | `p15` still retries. `p10` shows **Cancelled** before the late opening. |
| Scan at 100 ms | `p15` dispatches the retry at 8,099 ms. At 8,100 ms the worker expires it. |
| Scan near the original cutoff | A scan at 59,999 ms lets `p15` send again at 63,999 ms. A scan at 60,000 ms never sends. |

Each run checks attempt IDs, handoff times, cutoffs, stored slips and the kiosk
display after a final sweep. As an adapter mutation, changing the SQL argument
from `payload.slot.lease` to `payload.slot.parcel` fails the early-commit control.
