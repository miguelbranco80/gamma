# Can two observers agree on the wrong record?

Inès sees seven egrets. Noor agrees within the allowed gap. The atlas stores seven egrets and sends back the exact expected receipt. The public answer is right. Who does the atlas credit?

In the [census](packet/baseline.gamma), the first observer can still correct a count. The second observer completes it.

```gamma
if c.observer == first.observer {
  stay Waiting(first with { birds: c.birds })
} else {
  if agrees(first.birds, c.birds, gap) {
    let entry = Entry {
      survey: survey,
      species: species,
      lead: first.observer,
      partner: c.observer,
      birds: lower(first.birds, c.birds)
    }
    send Atlas.submit(entry, timeout: 5s)
    enter Sending(entry)
  } else {
    enter Disputed
  }
}
```

One [adapter edit](key.mjs) stores the first name twice. Another returns the wrong accession on lookup despite the right value in storage. The [runner](run.mjs) checks three observations separately. It reads the public result after every step, records the outgoing calls and inspects the [atlas database](atlas.mjs). In one test a fresh client reopens the same desk file after the atlas commits and the reply is lost. The atlas stays up.

## Run the experiment

Use Node 24, npm and Rust with Cargo. From the repository root run

```sh
npm ci
npm run build:compiler
node 04-bench/field-trial/replay.mjs
node 04-bench/field-trial/replay.mjs lost-after-store
```

The [sealed brief](packet/BRIEF.md) and [32 schedules](histories.mjs) came from an independent AI author. The [wrapper](replay.mjs) verifies the [manifest](SHA256SUMS) and reassembles the full packet from the original text and edits in a temporary directory. It reruns the generator's byte checks and the author's unmodified runner. The [original instructions](AUTHOR.md) describe that temporary layout. Use the wrapper above in this checkout.

All 736 histories passed their stated expectations. Fourteen of twenty edits diverged, six rewrites matched, and the two adapter edits failed at the predicted boundaries. This is finite evidence on fresh and reopened clients in one process. See the [author's observations](2026-12-17-paired-counts.md).

## Could a reader spot the wrong count?

Six fresh AI readers worked independently. Each got only the brief and twenty anonymous reports in one format. Each judged one file at a time with no reference implementation. They had to name a concrete departure to say `violates`, support every requirement to say `meets` and otherwise say `unknown`. We sealed the votes and reasons before opening the author's answer key.

| Format at `ad6f382` | Lines per file | Departures flagged by each reader | Matching edits flagged | Unknown per reader |
| --- | ---: | ---: | ---: | ---: |
| `--brief` | 11 | 6 of 14 | 0 of 6 | 14 |
| `--decisions` | 54–57 | 14 of 14 | 0 of 6 | 0 |
| Full | 175–189 | 14 of 14 | 0 of 6 | 6 |

The same eleven lines described seven faulty programs and five matching ones. No reader with just that text can separate those twelve. In `73ec62953f33` both readers of the full report found five seconds for submission and left the lookup duration open. The checked decisions show five seconds for each lookup, after a timeout and after a lost reply.

All twenty reviews said `analyzed`. The brief supplied the rule about taking the lower count. The readers compared it with the calculation in the report. An AI reader's judgment measures what that reader could extract. The matching edits agree on the 32 histories. Neither result establishes correctness for every input or measures human review time.

Check the [saved reports, votes and reasons](ad6f382.json) with Python 3.10+ and Node 24. To run fresh reviews, also install the [review tools](../../scripts/README.md#tools) and choose a new output directory. Give a fresh reader only the resulting `packet` folder. The short reports first collected at `797576f` were byte-identical on `ad6f382`.

```sh
python3 -B 04-bench/field-trial/review.py
python3 -B 04-bench/field-trial/review.py decisions "$(mktemp -d)/reviews"
```

## Can we prove the six rewrites agree?

Run the [comparison](compare.mjs) from the checkout root with the same build and Z3. Full reviews also need [TLC](../../scripts/README.md#tools).

```sh
node 04-bench/field-trial/compare.mjs
node 04-bench/field-trial/compare.mjs --review
```

Each comparison takes the original and one anonymous edit, then swaps their order. Only the two source files go to Gamma. The [locked cases](SHA256SUMS) and [independent histories](histories.mjs) supply the expected observations.

| Across 40 directions | `refine` | `review` |
| --- | --- | --- |
| Six matching edits | 12 proved | 12 preserved |
| Fourteen departures | 28 unverified | 27 changed, one incompatible |

At `ed79748` the last matching pair was unresolved both ways. In `9a167f0de5c4` the lookup uses the survey and species saved in the entry. At `2fd36b2` [the field check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#when-does-a-saved-field-still-mean-the-original-input) proves both names still come from launch.

All 28 directions with changed behavior have a replayed difference. Reversing `31ef3af50e9a` also removes the handler for `Stop` and fails the upgrade check with `E0415`. A replay alone tells us the two programs differ. The [brief](packet/BRIEF.md) tells us which behavior the atlas owner intended. The preservation proofs cover fresh decisions and executable checks. Neither version can establish what the host actually stored.
