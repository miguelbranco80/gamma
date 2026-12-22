# Whose count goes in the register?

> To reproduce the command for `labels.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/depot/README.md) at `374f09b4`. The rebuild retired that script.

The depot has 40 parts on the books. X counts 19, Y counts 38 and Z counts 38. The clerk should file a shortage of two with Y and Z as the witnesses. One edit names X instead. The total, the handheld message and the issued ticket can all look right.

Read the [brief](packet/BRIEF.md) and [implementation](packet/baseline.gamma). Try the counting decision before reading the [edits](recipe.mjs).

```gamma
match vote(d, next) {
  Repeat => { stay Recount(d) }
  Split => { stay Recount(d with { second: Some(next) }) }
  NoMajority => { enter Manual }
  Agrees(previous) => {
    if next.units == d.stock.expected { enter Balanced }
    else {
      if large(next.units, d.stock.expected) { enter Manual }
      else {
        send Register.file(bin, d.stock.revision, d.stock.expected, next.units,
                           previous.badge, next.badge, timeout: 5s)
        enter Filing
      }
    }
  }
}
```

The executable version first handles an exact match and differences over three. A new revision clears the votes, even if the book quantity stays the same.

## Replay the 414 observations

```sh
npm run build:compiler
compiler/bin/gamma review 04-bench/depot/packet/baseline.gamma
node 04-bench/depot/replay.mjs --details
```

An independent agent wrote this app from the documentation. It sealed the brief, sources, [histories](histories.mjs), [runner](run.mjs) and expected changes before reviewing the compiler's reports. The [author's notes](AUTHOR.md) describe the original working directory. Use [replay](replay.mjs) in this checkout. It reconstructs the twenty edits in a temporary directory, checks [each hash](SHA256SUMS) and adds a log line to collect every differing history. The runner's assertions are unchanged.

Each of 23 configurations runs 18 histories across five database opens. The [record](observations.json) contains the names of histories that first differed on an observed input, request, register row or display. The baseline and six rewrites agreed throughout. Fourteen source edits produced differences on 24 histories. That is evidence about these inputs. It cannot establish equivalence on other histories.

Two further changes leave the Gamma file untouched. One register inserts twice on one request. Another returns `VR-999` after saving `VR-S101`. The interruption case throws after insertion and reopens the worker and recipient in the same process. It tests a particular interruption point and a simulated recipient.

## Which vote did four readers miss?

Four new AI readers got the [brief](packet/BRIEF.md) and anonymous reports from `7fc4793`. Two got 9–11 lines, two got 175–186. They could label a program as violating a requirement, meeting all of them or unknown. They had no implementation, edit key, history results or feedback. The two groups worked independently. Votes were recorded before scoring. These are model judgments on this one exercise. They give no human accuracy or reading time estimate.

| What was available | Programs where a known departure was identified | Six matching rewrites |
| --- | --- | --- |
| Short report, either reader | 2 of 14 | 6 unknown |
| Full report, either reader | 13 of 14 | 6 unknown |
| Earlier implementation as well, automatic comparison | 14 of 14 changed | 4 preserved, 2 unverified |

Each short reader caught a stale answer being shown as “Trace report” and a request using the opening revision. One byte-identical report covered eight departures and all six matching rewrites. Adding recovery still grouped eight departures with six rewrites. A report saying `analyzed` was compatible with every fault in the exercise.

The full report still gave exactly the same bytes for four matching rewrites and the wrong witness, `c185598fd797`. It identified `Counted.badge` but left both the saved second vote and the choice of witness unresolved. Neither reader could tell which earlier badge was sent. Improving the wording alone cannot distinguish those programs.

The automatic comparison has a different job. It can flag a changed filing request without knowing which badge is correct. It left a local name for the same stock record and an inverted test with exchanged arms unverified. Only the supplied requirements or another independent observation says which behavior to prefer.

### Recheck the results

```sh
python3 -B 04-bench/depot/review.py
python3 -B 04-bench/depot/review.py full
```

The [scorer](review.py) reconstructs every source. It checks hashes for the [short, paired and recovery reports](7fc4793.json) and the [long reports](full-7fc4793.json), including each group's recorded votes. To collect a new packet, pass `brief`, `full`, `pair` or `recover` and a new output directory. Only show a new reader the generated `packet/` directory. Reusing reader judgments for changed text would invalidate the comparison.

## Where did the wrong name come from?

The [new equations](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-earlier-vote-did-the-request-use) distinguish the two versions the first readers could not separate. In the original, the witness is the first badge when the confirming quantity matches the first count. Otherwise it is the saved second badge. In `c185598fd797`, filing always credits the first badge.

The second quantity and badge now have checked assignments. Trying equally short histories that fill a missing field first gave SQLite examples for all eight original cases of `Recount + Counted`, including both witness choices. The changed helper has seven cases. The audit of all twenty edits found 81 explicit handlers, 281 exits and 300 examples. The application has no new annotation. These results describe behavior. They do not establish that a person can understand it from the summary.

## Read the third-count rule in order

Two early tests reject the wrong revision and a repeated badge. In the remaining rows the [printer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-printed-condition-change-the-decision) can say `else if saved.second is absent and input.units ≠ saved.first.units`. The old text repeated the revision check and nested two `false if` expressions.

Across 21 versions, the 147 printed guards shrank from 39,490 to 9,822 characters. That count concerns the seven conditions on `Recount + Counted` in each version. Run `node 04-bench/depot/labels.mjs --edits` to check the current printed cases. The check reads the resulting text and confirms each decision in Z3. Five deliberately altered labels must disagree. This checks meaning, leaving readability to a separate trial.

## What changed against the previous implementation?

All six matching edits now prove equivalent in both directions for fresh decisions. Two had been open on `7fc4793`. One uses `let stock = d.stock` and then selects two fields. The other tests inequality and exchanges the arms inside a helper that can return a tally. The [proof and controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-i-name-the-stock-record-before-sending-it) distinguish introducing a name from changing a field, moving a failing calculation or shadowing a name.

The public paired review reported all fourteen departures as `changed` in the forward direction. Going backwards, it found thirteen `changed` and one `incompatible`. Undoing `175b372a830b` replaces a handler for `Moved` with an ignore during filing. The old checker already rejected that upgrade with `E0415`. Keeping the observed change in the pending request is still useful.

A proof of the two fresh decisions says nothing about the truth of an external ticket. An unverified comparison by itself also supplies no evidence of a difference. The paired review can discover one through execution.

## Did these values travel together?

Run the [whole-record check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-anyone-cast-that-vote) on the baseline. Whenever that filing decision commits, one saved tally has both the witness and the quantity. The checker also reaches a real filing for each of the two possible sources. Nineteen edits keep this property, including thirteen that break a different part of the brief.

In `c185598fd797` the saved votes in one replay are `("input-2", 0)` and `("input-0", 2)`. The pending request carries `("input-2", 2)`. This is enough to ask about the witness without a prior version, field mapping or handwritten rule. Only the brief tells us why that combination is wrong. A separate test still needs to inspect what the register wrote.

## Could two new readers identify the witness?

```sh
python3 -B 04-bench/depot/review.py full 7fc4793
python3 -B 04-bench/depot/review.py full e6131ec
npm run build:compiler
node 04-bench/depot/compare.mjs
node 04-bench/depot/compare.mjs --review
```

Two new AI readers received the same brief and the [twenty anonymous long reports](full-e6131ec.json) from `e6131ec`. They had no sources, example outcomes or answer key. They voted independently before scoring. Both gave concrete counterexamples for all fourteen departures and judged the six matching edits to meet the brief at the declared interfaces. Both explained the wrong pair in `c185598fd797` with three distinct badges. Neither saw the later whole-record comparison. This improved result precedes it.

There were 17 distinct reports. No identical text spanned the two groups this time. The twenty reports still take 3,436 lines in total, down from 3,615. Both readers had to piece together handler rules near the end with earlier displays and reply tables. This trial measures two model judgments on a familiar benchmark. It supplies no estimate of human accuracy, human reading time or what a register actually did.

The [comparison runner](compare.mjs) now checks all twenty changes in both directions. The quick CI run checks the proofs. With `--review` it also demands replay evidence for every departure, including the incompatible reverse comparison. In 24 directions the ordinary search found an example. Four more took a targeted replay, changing the decision at a surplus of exactly three or sending a superseded revision.
