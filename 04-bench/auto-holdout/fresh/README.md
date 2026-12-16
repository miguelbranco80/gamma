# Can a reviewer see the second report?

Two authors independently built a [warehouse stocktake](warehouse/README.md) and [conference selection](conference/README.md) using the public docs and the `check` and `build` commands at `5a59ac6`. The [assessment protocol](../README.md#next-independent-evaluation) froze the verifier at `c476f67` before inspecting either implementation. The authors chose the behavior, edits, inputs and independent checks. No assertions, examples or reference tables went into Gamma.

## First reading at `c476f67`

There are 25 distinct sources. All pass ordinary checking. Replaying [18 warehouse schedules](warehouse/oracle.mjs) per variant and [107 conference schedules](conference/oracle.mjs) per variant gave the same [1,518 observations](freeze.json) with the baseline compiler and the frozen build. Every fault has a failing execution. Each good edit passed every schedule. The warehouse uses another SQLite file to count committed inventory entries. The conference uses a separately supplied decision table for 100 pairs of scores and expertise, plus seven other schedules.

| Input to `review` | 7 controls | 2 intentional changes | 8 warehouse faults | 8 conference faults |
| --- | --- | --- | --- | --- |
| One file with `--recover` | 7 analyzed | 2 analyzed | 8 analyzed | 8 analyzed |
| Both versions | 2 preserved, 1 review, 4 unverified | 1 changed, 1 unverified | 8 changed | 2 changed, 6 unverified |

[All machine results](first.json) include the proof status. All one-file runs sampled recovery. The comparison stopped every faulty pair, yet gave no example of a difference on six of them. It passed only the two unchanged controls. Two [independent readers](readers.json) saw the text of each mode in a shuffled order, without keys or requirements. The one-file reader diagnosed two warehouse faults, the paired reader seven warehouse faults and one conference fault. Neither called any of the nine accepted programs a likely defect. These are agent judgments. No human times were recorded.

The warehouse comparison even showed the two different badges and quantities used to post a disputed count. The conference search reached `OneReport`, then failed to reach any of the three decision outcomes on several variants. It sampled one field at a time. A useful second review needs a different person, a valid score and sometimes expertise, all at once. The [edited source](conference/variants.mjs) that accepts a score of six illustrates another gap. The helper comparison found an assignment, but the executable starts with the author alone. A score arrives in a later event.

## Rerunning the comparisons

After the first reading, the [caller search](../../../compiler/bin/model/caller-values.mjs) started trying coordinated values on one through three inputs. For all 25 programs, `compare --enforced` observed a difference on all 16 faults and both deliberate changes. All seven controls had equal samples. See the [SQLite tests](../../automatic/caller-values.test.mjs). This rerun uses known examples. A comparison cannot approve an edit solely because those samples matched.

## Reproduce

Use Node 24, Rust, npm, Java, TLC and Z3 as in the [tool guide](../../../scripts/README.md#tools). Run from the repository root. The benchmark executable can also be selected through `GAMMA`. It must include its own JS files and runtime. The independent tests import the runtime in this checkout. The initial exercise used the runtime at `c476f67`.

```sh
npm ci
npm run build:compiler
work=$(mktemp -d)
bench=04-bench/auto-holdout/fresh
export TLC_JAR="${TLC_JAR:-$PWD/tools/tla2tools.jar}"
node "$bench/run.mjs" check
node "$bench/run.mjs" single "$work"
node "$bench/run.mjs" pair "$work"
node "$bench/run.mjs" score "$work" > "$work/results.json"
echo "$work"
```

[The runner](run.mjs) checks the two submitted case hashes and both oracle files against the manifest. `check` also replays every schedule and checks the observation digest. `freeze` prints that manifest. `single` and `pair` write isolated evaluations and anonymous `read.txt` files. `score` joins them with the labels. All outputs belong in a new scratch directory.

To reproduce the original compiler results, insert the following commands after setting up `work` and before running the harness. Compare `"$work/results.json"` with [first.json](first.json).

```sh
mkdir "$work/old"
git archive c476f67 | tar -x -C "$work/old"
(cd "$work/old" && npm ci && npm run build:compiler)
export GAMMA="$work/old/compiler/bin/gamma"
```
