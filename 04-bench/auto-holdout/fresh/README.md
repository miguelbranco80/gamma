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

### Second reading at `620c6b0`

All 25 single-file assessments still say `ANALYZED` and sampled recovery. On two versions, the [second assessment](second.json) proved the seven controls preserved, including all five actual rewrites. It showed a difference on both intentional changes and all sixteen faulty edits. None needed a policy. We had already seen these cases. These numbers measure improvements on familiar examples.

For the [second-reading edit](warehouse/variants.mjs), the post copies the new count instead of the saved count. The proof uses a preceding test that diverts unequal quantities. In [another edit](conference/variants.mjs) a rejected score changes the stored value. Scores of 1, 7 and 3 gave `Declined` in the original and `Oral` in the edited program. The intermediate public answers still agreed.

The [CI test](regressions.test.mjs) checks the proofs both ways and the execution comparison from old to new. The [conference replays](../../automatic/caller-values.test.mjs) reopen the SQLite store between events. The full `review` commands below also run the finite models and the checks on compatibility and model coverage.

## What did we actually interrupt?

The warehouse has four possible answers to a stock posting. Three are ordinary. A worker death after dispatch supplies `UncertainCrash`. The [counter](recovery.mjs) looks for each event in the recorded histories for each version. It counts an interruption only when the worker died on **both** sides of the simulated recipient commit.

| Search on the same 13 files | Process kills | Versions with an interrupted post | Missing version and reply combinations out of 52 | Program repeated a write |
| --- | ---: | ---: | ---: | --- |
| `832867c` | 133 | 1 | 48 | None observed |
| [Target the send](../../../journal/2026-12-17-a-real-second-counter.md) at `4f313c7` | 157 | 13 | 33 | `resend` |
| [Also interrupt the count](../../../journal/2026-12-17-before-the-second-count-commits.md) | 181 | 13 | 0 | `resend` |

The last pass still misses the `recount` notification in `page-lead`. It is a best-effort emit outside durable delivery. Seeing every answer at least once leaves other arguments, arrival orders and multiple failures open. The [independent oracle](warehouse/oracle.mjs) still supplies the business expectations.

## Reproduce

Use Node 24, Rust, npm, Java, TLC and Z3 as in the [tool guide](../../../scripts/README.md#tools). Run from the repository root. The benchmark executable can also be selected through `GAMMA`. It must include its own JS files and runtime. The independent tests import the runtime in this checkout. The initial exercise used the runtime at `c476f67`.

```sh
npm ci
npm run build:compiler
work=$(mktemp -d)
bench=04-bench/auto-holdout/fresh
export TLC_JAR="${TLC_JAR:-$PWD/tools/tla2tools.jar}"
node "$bench/run.mjs" check
node --test "$bench/regressions.test.mjs"
node "$bench/run.mjs" single "$work"
node "$bench/recovery.mjs" "$work"
node "$bench/run.mjs" pair "$work"
node "$bench/run.mjs" score "$work" > "$work/results.json"
echo "$work"
```

[The runner](run.mjs) checks the two submitted case hashes and both oracle files against the manifest. `check` also replays every schedule and checks the observation digest. `freeze` prints that manifest. `single` and `pair` write isolated evaluations and anonymous `read.txt` files. `score` joins them with the labels. All outputs belong in a new scratch directory.

To reproduce the original compiler results, insert the following commands after setting up `work` and before running the harness. Omit `regressions.test.mjs`, which checks the current build. For the second reading use `620c6b0` and [second.json](second.json). Compare `"$work/results.json"` with [first.json](first.json).

```sh
mkdir "$work/old"
git archive c476f67 | tar -x -C "$work/old"
(cd "$work/old" && npm ci && npm run build:compiler)
export GAMMA="$work/old/compiler/bin/gamma"
```
