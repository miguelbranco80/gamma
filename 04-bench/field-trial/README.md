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
