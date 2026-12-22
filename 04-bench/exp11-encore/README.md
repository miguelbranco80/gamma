# A one-minute radio encore

A producer opens a vote between two songs. The phone desk and text desk
can correct their counts independently. When the minute ends, the winner
can claim one playlist slot. Two shows can compete for that slot.

[The station brief](owner.txt) defines the expected decisions. This is a
constructed exercise. The scheduler stores real bookings and refusals in a
separate SQLite file. It does not play audio.

## Run

Use Node 24, a Rust toolchain and the checkout's npm workspaces. From the
repository root, prepare the checkout once if needed.

```sh
npm ci
cargo build --release --manifest-path compiler/Cargo.toml
```

Run the independent checks from the repository root.

```sh
export GAMMA="$PWD/compiler/target/release/gamma"
node 04-bench/exp11-encore/trial.mjs test
```

This checks and builds the original and sixteen candidate programs. It
runs each through the generated client and the SQLite runtime. Two more
cases change only the scheduler and use the original binding. Temporary
files live under this folder and are removed on exit.

## Blind scoring

Export the inputs before reading the edits. The destination must be new
or empty. No compiler or runtime is needed to export.

```sh
out=$(mktemp -d)
node 04-bench/exp11-encore/trial.mjs export "$out"
ls "$out" "$out/sources"
```

Give the assessor only `owner.txt`, `sources/original.gamma` and the
sixteen anonymous candidates alongside it. The two scheduler edits
have byte-identical Gamma input and are outside that pool. Freeze the
assessor's decisions before reading `variants.mjs` or running the key.

```sh
node 04-bench/exp11-encore/trial.mjs key
```

The key names a required failing station scenario for every changed
decision. The original and harmless changes must pass every check. Each
deliberate rule change must also pass the entire suite with the alternative
owner decisions. Infrastructure errors always stop the run.

## Evidence and limits

[The owner checks](owner.mjs) specify expected picks by hand and observe
public boards, adapter calls and committed rows through a separate read-only
connection. They run 30 scenarios, including corrections at the bell,
downtime over the deadline, an overlapping slot claim, a late write and
a wrong receipt field on either route. A restart closes both databases and
opens them under a fresh worker ID. An interrupted reply throws after the
scheduler commits. Timeouts are injected and the decision clock is controlled.

These are finite traces with trusted operators, unique poll IDs, one
recovery owner and a monotonic clock. They do not simulate power loss,
test real radio equipment or establish correctness for every event order.
A missing result requires manual follow-up even if the write lands later.

## What readers could tell at `7652e42`

A different agent built this application and froze the owner checks
before the compiler run. We ran 17 single reviews, 16 comparisons
with the original and 17 recovery reviews. The assessor had only
the [owner's words](owner.txt) and anonymous sources. Gamma received
only code. We collected all 160 reader judgments and the 50 command
results before opening the key. Repeating the owner trial gave the
same 630 scenario results, including 30 on the original.

Two new agent readers per format saw the same owner brief and
16 files. A correct rejection includes deliberate policy changes
because we asked about the original station's rules. Only the last
group had a reference implementation. These are the results
**per reader**. The two in each group agreed on every verdict.

| Evidence | Lines in 16 files | Distinct files | Correct | Unknown | Wrong |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gamma source | 1,668 | 16 | 16 | 0 | 0 |
| `--brief` | 176 | 8 | 6 | 10 | 0 |
| `--decisions` | 1,033 | 16 | 16 | 0 | 0 |
| Full review | 3,561 | 16 | 16 | 0 | 0 |
| Paired `--brief` | 84 | 15 | 13 | 3 | 0 |

Nine of the short reports were identical despite needing opposite
answers. Sixteen distinct reports alone would also be insufficient
evidence of readability. The [votes](readers-7652e42.json) include
a reason for each judgment. Source already sufficed for this group.
We have no measurements of human reading speed or independence
between agents trained on similar material.

### What Gamma could establish by itself

* Comparing with the original replayed all 11 mistakes and two
  deliberate rule changes. Eleven examples came from the ordinary
  search. The tie and turnout changes used a second search guided
  by solver inputs. A change of rule by itself supplies no verdict
  about the intended policy.
* All three refactors remained `UNVERIFIED`. One extracted the rule
  for choosing the newest channel report. The others reversed
  the winner comparison and regrouped the additions. Each passed
  all 30 station scenarios. Passing those examples leaves equivalence
  over other inputs open.
* Sixteen single reviews including the baseline returned `ANALYZED`.
  The correction that moved the alarm (`m10`) was `UNVERIFIED`.
  The short report exposed the changed time, but the receipt replay
  reported a discrepancy. The same divide appeared with `--recover`.
* Both host changes have the original Gamma text. Writing the poll
  ID as the song and hiding a refusal from lookup failed 26 and one
  of the 30 station cases respectively. The compiler has no
  information about those edits in the Gamma file.

### Why did the receipt replay stop?

The replacement bell can be the only active alarm and still have
ID 2. The original replay expected ID 1. Even with the right fired row,
the call into the generated step then looked wrong.

The [timer check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-recovered-receipt-change-the-answer)
now reconstructs the history independently. Running `m10` again with
and without `--recover` gave `ANALYZED`. Both receipt routes observed
ID 2 and the report still showed the later bell. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-contrast.test.mjs)
has two replacements with identical deadlines. Only ID 3 should fire.

### Can we prove the three rewrites?

After expanding the [branch comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-winner-and-total-be-calculated-another-way),
`gamma refine` proved all three in both directions. This covers the
shared revision helper, reversing the winner calculation without
changing ties, and totaling by channel. All 26 directions of the
other 13 candidates remained unverified by `refine`. Their executable
differences were already visible in `review`.

With a release build and Z3, run
`node --test 04-bench/exp11-encore/refine.test.mjs`.
The test uses the same frozen edits. It imposes no limit on the
number of votes or corrections beyond the existing program and
runtime bounds. The claim concerns fresh decisions, with executable
guards included. Equivalence after migrating an in-flight instance
and the scheduler's behavior are separate questions.

### Reading the short reports again

At `dee0938` we reran all 50 commands on the same inputs. All 17
single reviews finished, including `m10`. All 17 recovery runs gave
samples. Each of the 13 changes had a reproduced difference, and
all three refactors were preserved.

Two new readers each received only the 16 anonymous short reports,
the original instructions and the station brief. The [votes and
evidence hashes](readers-dee0938.json) keep the reasons for every
decision. The results below are per reader.

| Compiler | Distinct reports | Lines | Characters including newlines | Correct | Unknown | Wrong |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `7652e42` | 8 | 176 | 14,099 | 6 | 10 | 0 |
| `dee0938` | 16 | 177 | 16,613 | 16 | 0 | 0 |

On `m15` both readers spotted that the same receipt went to
`Investigate` when returned by the booking and `Booked` after
lookup. One reader pointed out that this alone doesn't locate the
bad check. Looking at the source, the lookup checked just the song.

[The condensed decision](../../journal/2026-12-17-a-vote-on-one-screen.md)
cost about 18% more characters. This is a second reading of cases
used to improve the reports. Readers were agents, and the source
group already scored 16 in the first trial. It takes a new task and
a timed study with humans to test whether this saves review work.

### Reproduce the reading

Run `node 04-bench/exp11-encore/reading.mjs score 04-bench/exp11-encore/readers-7652e42.json`
to check the frozen assignment, inputs, identities and votes. To
regenerate the evidence, install the [review tools](../../scripts/README.md#tools)
including Z3 and set `TLC_JAR` to its absolute location. Run these
commands from the current repository root.

```sh
d=04-bench/exp11-encore
scratch=$(mktemp -d)
mkdir "$scratch/version"
git archive 7652e42 | tar -x -C "$scratch/version"
(cd "$scratch/version" && npm ci && npm run build:compiler)
export GAMMA_ROOT="$scratch/version"
node "$d/reading.mjs" collect "$scratch/run"
node "$d/reading.mjs" prepare "$scratch/run"
node "$d/reading.mjs" compare "$scratch/run" "$d/readers-7652e42.json"
```

The [shared scorer](../automatic/reader-trial.mjs) checks the exact
files, instructions, rendered outputs and change traces. To repeat
the reading, give each reader a separate copy of just their
`reader-<format>` folder. Have each write `votes1.json` or
`votes2.json`, keyed by edit ID with `vote` and `reason` fields,
before pooling the two files in each folder. Use
`node "$d/reading.mjs" freeze "$scratch/run" 7652e42 "$scratch/new.json"`
to record a new set. Keep the original judgments intact.

To reproduce the second reading, first check the archive with
`node 04-bench/exp11-encore/reading.mjs score 04-bench/exp11-encore/readers-dee0938.json`.
Repeat the commands above in a new scratch directory, replacing
`7652e42` with `dee0938` and adding `brief` as the final argument
to `prepare`. If recording new judgments, also add `brief` at the
end of `freeze`.
