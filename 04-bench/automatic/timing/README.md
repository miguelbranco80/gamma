# Which lane finished first?

[Finish](safe.gamma) asks for two elapsed times. Each answer can arrive first. Read the [expected behavior](EXPECTATIONS.md) before running the experiment. No examples, contracts or host code are inputs to the first review.

Use Node 24, Java with `TLC_JAR` set, Rust and Z3. From the Gamma checkout, run

```sh
npm ci
npm run build:compiler
bench=04-bench/automatic/timing
work=$(mktemp -d)
run="$work/results"
node "$bench/cases.mjs" "$run"
node "$bench/play.mjs" "$run"
node "$bench/follow.mjs" "$run"
node "$bench/play.mjs" "$run"
node "$bench/summary.mjs" "$run"
```

The directory holds all generated variants, logs and machine-readable reports. Use a new directory per run. The follow-up adds a [public policy](board.policy) and two harder races. [Playback](play.mjs) uses the generated clients with in-memory SQLite and an independent expected result. It controls the order in which two synthetic adapter calls settle, with no wall-clock race. A timed-out answer is simulated too.

## What a reviewer saw

In the first trial all eleven versions typechecked. The original and an equivalent comparison rewrite passed all 18 playback schedules each. Each of nine intentionally wrong edits failed at least one. Two-file review rejected all nine and proved the equivalent edit preserved. That comparison takes the original as the reference. It cannot decide the rules of the sport.

| Edit | Single review, without contracts |
|---|---|
| Enter instead of stay after one answer | Reproduced a deadlock in SQLite |
| Convert milliseconds through a much larger unit | Reproduced integer overflow |
| Give the wrong winner in one arrival order | Showed both results, asked for review |
| Reverse both comparisons | Proved winning margins were negative |
| Count equality as a win | Proved Tie was unreachable |
| Publish a winner on timeout | The list of outcomes needing both replies stopped including Second |
| Lose exactly 60,000 ms of margin | Lower bound fell from 1 to 0 |
| Send two requests for lane 1 | Ordinary text matched the original, apart from filenames |
| Print Lane 2 for both winners | Ordinary text matched the original, apart from filenames |

Only the first two failed the single-review command. The other findings varied in how much knowledge of the intended behavior a human reader needed.

## Two questions now visible in ordinary review

Run `node --test 04-bench/automatic/matching-examples.test.mjs` from the Gamma checkout. Two edits that previously produced identical review text now give [concrete examples](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/matching-examples.mjs). Both still pass the command.

* **Should both lanes send the same input?** In one SQLite run both TimerDesk reads were in flight with `{"heat":"heat-1","lane":1}`. Both simulated replies reached handlers. A conventional first-success-wins race stays quiet. The check needs distinct named lanes issued together with a nonempty body. A sample with differing bodies on that pair suppresses the question.
* **Should callers distinguish First and Second?** Keeping the order and swapping the two readings, 100 and 1, gave different saved results with identical cards. Both showed Lane 2 by 99 ms. The same handler also produced a Tie card. This question requires a different literal text on a third outcome, equal complete answers across all public views on the first two, and separately authored arms. Grouping states as `A | B => ...` already expresses an intentional shared answer.

Look under `evidence.currentExecutions.matchingExamples` in `review --json`. These are bounded examples from generated inputs, fresh SQLite and executable guards. The first sample of each kind is printed. Neither question determines intent. Seeing neither is inconclusive.

## Two follow-ups

A 60,000 ms error on just one arrival order went unnoticed in 32 sampled order comparisons. Requiring a particular sum of both readings hid a second instance. Two-file review found both. Playback reproduced each with 100 ms and 60,100 ms. These examples show a limit of sample selection.

[Source-guided comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/order-replies.test.mjs) now finds both races in single-file review, in addition to the original 32 samples. For the sum constraint, the two SQLite runs keep lane 1 at 100 and lane 2 at 60,100. One order gives margin 60,000 and the other zero. Changing the sum by two moves the counterexample to 101 and 60,101.

For the original and equivalent rewrite the same two `Clocked` replies lead to identical terminal state and fields in either order. This [proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#do-simultaneous-events-give-different-answers) assumes both replies commit at the same instant after launch with no intervening input. A consistently reversed winner also satisfies it. The re-entry and overflow edits leave the proof open. See `orderCheck` in the summary for this separate question.

The public policy requires both replies before naming either winner and witnesses for both winners and a tie. It catches the premature winner and missing public label. It deliberately says nothing about arithmetic or which lane wins. Initially TLC reported a tie for `a <= b` because both directions of a data test were left open. Source induction already excluded the Tie state. [These tests](../witness-source.test.mjs) exercise the check that reconciles those two results, including cases where a different state can satisfy the same requirement. On the repeat run `verify --policy board.policy --require Reach_can_tie` rejected the tie edit with `E0827`, and the inline witness failed review too. Both traces remain in the report.

## What does the comparison choose?

Run `compiler/bin/gamma review 04-bench/automatic/timing/safe.gamma` with the prerequisites above. A is the reply for lane 1, B for lane 2. The rows below are [derived](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-outcomes.mjs) from the code. The check holds under the same conditions as the order proof above. The paired public scorecards in the review are examples.

| Replies | Original | Reversed comparison | Equality wins |
|---|---|---|---|
| A < B | First(B − A) | Second(A − B) | First(B − A) |
| A = B | Tie | Tie | First(0) |
| A > B | Second(A − B) | First(B − A) | Second(A − B) |

The comparison remains useful when the answer looks right. The `rare` edit gets all three tags right. For 1 and 2 the margin is 1. Yet both orders return zero when the readings differ by exactly 60,000. Gamma reports a replayed exception to each subtraction and withholds the field proof. [Tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-outcomes.test.mjs) narrow the exception to one pair, sum two stock counts, and change a stored claim after the parent proof ran. A consistent winner still needs a human to say whether the faster runner wins.
