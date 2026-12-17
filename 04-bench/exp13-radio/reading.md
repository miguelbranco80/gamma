# What could a reader tell about the mix?

Both readers of the [source](original.gamma) correctly classified all
sixteen edits. The short reports were identical across all sixteen.
So were the decision tables. The latter listed four incomplete rules.

The [first reading](../../journal/2026-12-17-before-the-next-calculation.md)
used `cc3fc0df`. An independent agent wrote the program, rules, edits and
tests. We verified the locked hashes of the submission and the neutral
packet. The author independently picked radio, a domain that has
[appeared here before](../exp11-encore/README.md). The revision history
and timing calculation were new.

Two fresh agent readers per format saw the [producer's brief](owner.txt)
and sixteen candidates. Only the last group had a trusted earlier
version. The full set of 160 votes and reasons was collected before
inspecting the application, labels or judgments. A reviewer unable to
start supplied no answers and was replaced before scoring. This study
measures the information those agents used. It cannot tell us how
long a human would need.

| Material per reader | Total lines | Distinct texts | Correct per reader | Unknown per reader | Wrong per reader |
| --- | ---: | ---: | ---: | ---: | ---: |
| Source | 1,415 | 16 | 16, 16 | 0, 0 | 0, 0 |
| Brief | 96 | 1 | 0, 0 | 16, 16 | 0, 0 |
| Decisions | 272 | 1 | 0, 0 | 16, 16 | 0, 0 |
| Full review | 1,824 | 7 | 1, 1 | 15, 15 | 0, 0 |
| Comparison | 73 | 9 | 8, 8 | 8, 8 | 0, 0 |

There are eight mistakes, four deliberate changes to the rules and
four equivalent rewrites. The first two groups violate the original
brief. The last group meets it. Two readers seeing the same question
do not create two independent program samples. Their totals happened
to agree in each condition. [Read their reasons](readers-cc3fc0df.json).

## Which evidence mattered?

The full report identified the stale feature revision in `m09`. The
comparison flagged a lost equality there. It did not supply a fresh
execution. Neither comparison reader made a decision on `m09`.

| Comparison | Cases |
| --- | --- |
| Replayed a difference | `m01 m02 m03 m08 m16` |
| Proved preservation | `m10 m13 m15` |
| Review needed | `m09` |
| Unverified | `m04 m05 m06 m07 m11 m12 m14` |

All seventeen programs including the original were analyzed individually.
All seventeen recovery runs produced samples. Those outcomes coexist
with the incomplete rules. The [independent trials](README.md#run-the-experiment)
find a distinct public change in every departure. Among other things,
a successful publication can subtract the first fade twice. A review
of the accepted inputs and the stability of the published result misses
this error.

## Repeating the known questions at `afc257f3`

We used the same program, edits, instructions and locked inputs after
working on the [decision summary](../../journal/2026-12-18-the-missing-sheet-starts-at-zero.md). Ten new
agent readers had no access to the labels or original answers. The
compiler authors already knew the exercise. Here are the [new
judgments](readers-afc257f3.json). Each pair agreed on all sixteen.

| Material per reader | Total lines | Distinct texts | Correct per reader | Unknown | Wrong |
| --- | ---: | ---: | ---: | ---: | ---: |
| Source | 1,415 | 16 | 16 | 0 | 0 |
| Brief | 211 | 13 | 16 | 0 | 0 |
| Decisions | 789 | 15 | 16 | 0 | 0 |
| Full review | 1,909 | 16 | 16 | 0 | 0 |
| Comparison | 81 | 11 | 16 | 0 | 0 |

The short report for `m01` gives a concrete discrepancy. With a target
of 11 seconds and fades of 10 and 0, the remaining drift should be 1.
The program returned −9. For `m09` the report says which revision can
be stale. The comparison now replays a publication that previously left
the desk open. It replayed differences for all twelve departures and
proved preservation for the four rewrites. All seventeen individual
runs were analyzed, and all seventeen recovery runs supplied samples.

A longer brief proved worth reading here. On the separately sealed
[choir counter](../exp15-counter/reading.md), both readers of the same
compiler's brief could judge only four edits. In both trials each
comparison reader got all sixteen right with an earlier version they
had been told to trust.

## Repeat the measurement

From the repository root use Node 24 and the [review dependencies](../../scripts/README.md#tools).
The version under test must supply both the compiler and its text
renderers. The trial script and answer archive stay in this checkout.

```sh
d=04-bench/exp13-radio
node "$d/reading.mjs" score "$d/readers-cc3fc0df.json"
tmp=$(mktemp -d)
mkdir "$tmp/version"
git archive cc3fc0df | tar -x -C "$tmp/version"
(cd "$tmp/version" && npm ci && npm run build:compiler)
export GAMMA_ROOT="$tmp/version"
node "$d/reading.mjs" collect "$tmp/run"
node "$d/reading.mjs" prepare "$tmp/run"
node "$d/reading.mjs" compare "$tmp/run" "$d/readers-cc3fc0df.json"
```

For the second reading substitute `afc257f3` for `cc3fc0df` throughout
and start in a fresh temporary directory.

The [driver](reading.mjs) reconstructs the author's manifest. The
eight original files including the application README are part of
that manifest. The [scorer](../automatic/reader-trial.mjs) checks
the packet texts, compiler results and replayed differences. To collect
new answers copy one `reader-<format>` directory per reader. Record
`votes1.json` and `votes2.json` keyed by edit ID with `vote` and `reason`.
Use `node "$d/reading.mjs" freeze "$tmp/run" cc3fc0df "$tmp/new.json"`
for another independent set at that revision. Later changes using the
known questions belong to a separate measurement.
