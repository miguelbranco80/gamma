# Can a dispatcher tell what the yard will do?

> To reproduce the commands including `rounding.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/grain/README.md) at `374f09b4`. The rebuild retired those review scripts.

[North Yard](owner.md) stores grain by lot. A lab result determines whether
the lot needs drying. The booking desk needs a bin and enough whole spaces.
The driver sees a status and a ticket.

At `6edf182` a single-file review of the [intake program](main.gamma) can
prove that the space count is at most the weight in kilograms. That allows
one space for a 44,000 kg load. The owner needs the weight divided by 100,
rounded up. The short report shows one mismatched lot going to Hold.
That can still be true when the program accepts the wrong lot for all
ordinary grain.

## First reading

One agent wrote the brief, program, [16 edits](edits.py), [SQL expectations](cases.sql)
and [SQLite test](oracle.mjs). It [froze the inputs and results](freeze.json)
before collecting any reviews. The [archived reports and judgments](6edf182.json)
are for the 16 candidates. The reference stayed out of the packet.

Two other agents independently saw only the owner brief and shuffled
`gamma review main.gamma --brief` outputs. For each version they could
report a definite violation, evidence supporting compliance or insufficient
evidence. The readers had no code, key, comparison version or owner tests.
A deliberate policy change counts as a departure from this season's brief.

| Group | Edits | Flagged by each reader | Left open by each reader |
| --- | ---: | ---: | ---: |
| Fault | 7 | 4 | 3 |
| Policy change | 3 | 1 | 2 |
| Rewrite matching all examples | 6 | 0 | 6 |

Both readers found the wrong lot on retry, a repeated reservation request,
a wrong bin, Hold on a full bin and a computed zero that fails validation.
The repeated request does not tell us how many reservations persisted.

| Missed | Difference from the brief | Differing scenarios out of 98 |
| --- | --- | ---: |
| R01 | Reject seed at exactly 120 | 10 |
| R03 | Retry when the sample is missing | 2 |
| R04 | Refuse withdrawal during the second test | 2 |
| R10 | Require matching lots only for seed | 4 |
| R12 | Display the lot ID as the yard ticket | 54 |

**Seven short reports have identical bytes.** These include four rewrites,
R01, R10 and R12. Disregarding only `(line N)`, all six rewrites and all
five misses share one report. No reader can recover those differences
from that text. These are agent readings. They do not measure human
review time or the prevalence of faults in real services.

## Second reading at `0aa5f9a`

We used the same frozen inputs, command and owner brief. Two new agents
saw only the brief and anonymous short reports. They had no code, oracle,
history or earlier results. Both gave the same decisions. Compare the
[archived reports and votes](0aa5f9a.json) with [the original packet](6edf182.json).

| Per reader | First reading | After the new checks |
|---|---:|---:|
| Departures flagged out of 10 | 5 | 10 |
| Matching versions flagged out of 6 | 0 | 0 |
| Matching versions judged inconclusive | 6 | 6 |
| Distinct reports ignoring `(line N)` | 6 | 11 |
| Departures sharing such a report with a match | 5 | 0 |

The [lab rules](#lab-results) exposed R01 and R10. [Different visits](#two-lab-requests)
exposed R03 and R04. [The displayed ticket](#booking-tickets) exposed R12.
All six matching rewrites now share one report apart from source lines.
Only R15 made the command fail.

Both readers struggled with the slash separating first and second visits.
Both counted the second adapter call in R07 as a repeated request. It does
not establish a second booking at the yard. They also wanted the remaining
booking outcomes, withdrawal after booking starts and display behavior
outside Ready before accepting a program as conforming.

These are new readers on a known exercise. We developed the checks after
seeing the misses. Run `python3 -B score.py 0aa5f9a.json` and `python3 -B score.py`
in this directory to compare the saved votes and text groups.

## Reproduce

Use Node 24, npm, Cargo, Python 3, Java 21, Z3 and the
[verification tools](../../scripts/README.md#tools). Set `TLC_JAR` if the
jar is elsewhere. From the repository root, run

```sh
npm ci
npm run tools:tlc
npm run build:compiler
cd 04-bench/grain
python3 -B score.py
python3 -B freeze.py fresh
cmp freeze.json fresh/freeze.json
python3 -B collect.py fresh fresh-readers 9340cfd1991d91a1685be1f79deb3d2bc434a73da4c6133892610113b40fa500
python3 -B analyze.py fresh fresh-readers
```

Choose unused names for both output directories. [Scoring](score.py)
checks the archived report bytes and counts the original reader choices.
[Freeze](freeze.py) builds all 17 programs, checks each against 98 scenarios
and records hashes, including expected traces and scenario differences.
The original compiler revision in that manifest identifies the baseline.
The unedited source agreed with every scenario. Altering the bin in the
adapter and substituting a different ticket each broke the expected traces.

[Collection](collect.py) checks the hashes, runs the installed compiler
against each candidate in isolation and saves a separate reader packet.
[Analysis](analyze.py) checks the packet and groups reports by content.
Use the compiler from `6edf182` and this directory to repeat the original
collection. Later versions can give different reports. Keep the reader
packet separate from the answer key.

SQLite saw 248 differences in 1,568 candidate scenarios. The oracle
supplies reply tags through generated clients. A timeout or uncertain
crash here is a scripted input. No worker restart or recipient ledger
is tested. Agreement on all examples does not prove equivalence.

## Whole spaces

Once you have generated the `fresh` directory above, run

```sh
node rounding.mjs fresh
```

[This pass](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/grain/rounding.mjs) checks the source hashes and calls the generated
machine for every allowed weight with seed grain and one matching lab
result at 100 tenths. The original and R05 both reserved the expected
number of spaces for all 44,000 weights. R15 refused 1 through 99 kg
and reserved too few spaces for 43,461 of the remaining 43,901 weights.
Only the 440 exact multiples were correct.

The [automatic check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-many-whole-spaces-will-the-yard-reserve)
received none of these expectations. It inferred ceiling on the original
and floor on R15. The failed refinement and the successful undercount
are separate observations.

## Lab results

Run `node measurements.mjs fresh` after generating the cases.
[The sweep](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/grain/measurements.mjs) tries all 1,001 readings for each combination
of seed or ordinary grain and a matching or different lot. It also replays
the 88 applicable frozen lab scenarios. Each case compares the inferred
table with the actual SQLite decision, then checks it against an independent
SQL rule. The two comparisons answer different questions.

| Version | Disagreed with the inferred table in 4,092 runs | Changed frozen decisions out of 88 | Changed decisions out of 4,004 readings |
|---|---:|---:|---:|
| Original, R06, R08 and R14, each | 0 | 0 | 0 |
| R01 | 0 | 10 | 1 |
| R10 | 0 | 4 | 1,001 |

R01 changes only seed at exactly 120 with a matching lot. R10 accepts
a different lot's result for ordinary grain at every reading. Some readings
lead to drying, others to booking. The [source check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-lab-replies-can-lead-to-a-booking)
receives no SQL expectations.

## Two lab requests

The [initial wait and retry check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-can-happen-on-the-second-wait)
finds two departures in the sixteen edits. R03 also retries a missing
result. R04 accepts withdrawal during the second test and keeps the request
outstanding. On actual SQLite runs its status stayed Pending before handoff
and Dispatched after handoff. The reference cancels it either way.

The original and the Boolean rewrite R16 agree. To repeat the comparison,
run `node --test 04-bench/automatic/repeat-entry.test.mjs` from the root.
The [owner scenarios](cases.sql) differ on 79 and 85 for R03 and on 93
and 97 for R04.

## Saved attempts

After generating `fresh`, run `node saved-attempts.mjs fresh models` to build
all 17 TLC graphs and [compare them with generated decisions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/grain/saved-attempts.mjs).
The enum and Boolean versions give the same 22 labelled control transitions
after mapping First to false and Last to true. The comparison keeps the
source and destination tags, event and sends. It does not compare request data.

| Across the original and 16 edits | Before tracking the enum | After |
|---|---:|---:|
| States | 160 | 158 |
| Labelled edges | 437 | 390 |
| Unresolved guard lines | 51 | 34 |
| Programs with a finite bound for lab requests | 1 | 17 |
| Programs with an active loop under the model's fairness assumptions | 16 | 1 |

All 17 models now bound the lab at two requests. R07 still permits a
reservation loop after an uncertain result. Across 12,468 sampled decisions
we checked 424 saved constructors. R15 still has 12 failed samples from
its rounding change. [Tracking the enum](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-a-saved-enum-stop-a-retry)
neither masks that failure nor proves that every run completes.

## Booking tickets

Read [the two versions](edits.py) of the assignment to Ready. Both screens
copy the saved code. The [public field check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-value-did-the-ticket-screen-show)
also checks every assignment reaching Ready through the booking reply.
With R12, changing only the yard's reply left the screen showing the lot
number. The original showed each new ticket. A reply that happens to equal
the lot number makes the two agree on that run.

The [CLI and independent SQLite test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/display-fields.test.mjs)
supplies two distinct bookings, an equal ticket and lot, and an empty
ticket. The business requirement comes from the dispatcher.
