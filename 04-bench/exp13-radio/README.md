# Community radio mix desk

Plan two crossfades for a fixed broadcast slot. The desk accepts revised cue
sheets in any order and records the producer's final timing decision in SQLite.
It has no audio or network output. Read the [producer's rules](owner.txt) first.

## Try a correction

Use Node 24 and a built Gamma compiler. From the repository root, run
`npm run build:compiler` if needed. The following commands put the generated
client and local database in a fresh directory.

```sh
cd 04-bench/exp13-radio
work=$(mktemp -d)
cp desk.mjs "$work/"
../../compiler/bin/gamma build original.gamma "$work/generated.ts" --local
(
  cd "$work"
  node desk.mjs radio.sqlite morning new 91
  node desk.mjs radio.sqlite morning feature 6 42 1 1
  node desk.mjs radio.sqlite morning closer 4 30 5 4
  node desk.mjs radio.sqlite morning opener 3 30 1 7
  node desk.mjs radio.sqlite morning feature 7 40 6 8
  node desk.mjs radio.sqlite morning publish 3 6 4
  node desk.mjs radio.sqlite morning publish 3 7 4
  node desk.mjs radio.sqlite morning show
)
```

Each sheet supplies its revision, duration, intro limit and outro limit.
Publication names the opener, feature and closer revisions in that order.
The first request names the superseded feature and leaves the desk open.
The second locks a 91-second mix. The cuts total 100 seconds, so the two
fades must save nine seconds. The longer half goes to the first join.

```json
{"status":"Ready","opener":3,"feature":7,"closer":4,"first":5,"second":4,"drift":0}
```

Use a new ID for the next slot. A positive drift means the mix runs long.
All CLI numbers must be JavaScript safe integers.

## Run the experiment

From this directory, run `node --test radio.test.mjs`. The test builds its own
temporary clients. [edits.mjs](edits.mjs) exports `programs(source)` and derives
each variant directly from [original.gamma](original.gamma). Keep the labels
and tests separate from any blind evaluation.

- [oracle.mjs](oracle.mjs) searches the submitted history for the first valid
  publication. It sorts each position's sheets by revision and ranks every
  feasible pair of fades. The Gamma program computes the answer with bounds.
- [cases.mjs](cases.mjs) supplies 18 hand-calculated outcomes, 96 reorderings
  involving publication or correction, and 975 timing cases. Each program
  runs through all 1,089 histories in SQLite. One includes four file reopens.
  The CLI also replays that history in separate processes. A misrouted input
  in a temporary host copy must break the replay.
- The original and four equivalent rewrites must agree with all 5,722 public
  observations per program. Each of the eight mistakes and four alternative
  policies must produce a specific different answer and affect a distinct
  set of observations.
- The original and both timing rewrites also run directly on 111,573 inputs.
  Either sheet can set a join's tighter limit. The cases cover effective limits
  from 0 to 10, feature lengths from 12 to 22, and required savings from −1 to
  21 seconds.

These finite tests cover selected histories. They do not establish correctness
for every possible stream of revisions.
