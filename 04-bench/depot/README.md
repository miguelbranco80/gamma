# Whose count goes in the register?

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
