# Scoring the cold store programs

> To reproduce the commands including `corrections.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/cold-store/key/README.md) at `374f09b4`. The rebuild retired those review scripts.

Start with the [blind pass](../README.md). Only the test harness reads [the owner's examples](casebook.mjs). Run from the repository root after building the compiler. Keep `out` from that pass for the second command.

```sh
here=04-bench/automatic/cold-store
node --test --test-concurrency=1 "$here/key/cold-store.test.mjs"
node "$here/key/samples.mjs" "$out"
```

## The owner's rule

Load every crate that fits from the most recent order when the depot reports space. Each correction replaces the entire order. Use the opening order until the first correction. Once the command is queued, ignore further revisions. A full depot or read timeout stops the pickup.

The quantity must satisfy three conditions for every queued booking.

- It must fit the latest **order**.
- It must fit the **space** in the depot reply.
- Its **source** must be one of those two quantities.

| File | Change | Conditions broken in the examples |
| --- | --- | --- |
| main | Starting program | None |
| a | Compare the opening order to the space before choosing | Order, space |
| b | Use a helper and reverse the comparison | None |
| c | Hold back one crate on a tie above one | Source |
| d | Discard corrections | Order, source |
| e | Always send the latest order | Space |
| f | Choose the branch before queueing | None |
| g | Keep increases only | Order, source |
| h | Choose the greater quantity | Order, space |

## Scope

The [worker](exercise.mjs) runs all nine programs on nine hand-written examples per schedule. It checks a separate SQLite ledger. Each of four child processes exits with unresolved calls. The first three interrupt real outstanding reads before, partway through and after the planned corrections. For zero or one correction some cuts coincide. A new owner retries the read. The fourth exits after the haulier records a booking and before the owner receives the answer. Recovery should report uncertainty and issue no second call. The fifth schedule has no interruption.

The recipient records every request, even one for more crates than fit. A stale adapter and a duplicate insert demonstrate why a booking status alone is insufficient. The runs use local SQLite files, a simulated clock, one live recovery owner and simulated providers. They establish the observed examples only.

The [sample audit](samples.mjs) checks the saved remote decision and exchange examples against the three conditions. It counts each broken condition once per file, independent of the number of examples. A missing witness leaves the question open.

## Which quantity does review prove?

Run the separate [correction audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/cold-store/key/corrections.mjs) from the repository root with the automatic review prerequisites. It runs nine serial single-file reviews and cleans up its temporary files.

```sh
node 04-bench/automatic/cold-store/key/corrections.mjs
```

The audit checks the displayed claims and examples against the raw history and pending command. It replays each correction proof in Z3. As a negative control it shifts the latest order by one in each selected equation or inverts a proved comparison when the formula is open. It also changes a recorded command in the first run and an extra run. Each edit must invalidate the finding. A partial result receives no credit for a full equation.

At `1e5d41fe` on the frozen set the three minimum rules, the latest-only rule and the maximum rule entail 12 true conditions from the table above. Including the existing space bounds gives 15 of 17. Two true conditions still require additional reasoning. In a the command equals either the latest order or the space. In c the command always fits the latest order. Those facts alone would still permit the incorrect results in each program.

## Results at 1e5d41fe

All 405 recipient histories matched the independent expectations.
Each of five schedules ran all 81 program and example pairs. For 25
of the 81 the queued quantity violated the owner's policy. The worker
and recipient assertions also check the expected effect of a process
exit between committing a command and returning its receipt.

Each of nine programs has three owner questions. Seventeen of the 27
conditions hold. The one-file checker directly described five rules,
establishing twelve true conditions. Including existing bounds on
the amount of space gives 15 of 17. Four reports lacked a checked
selection rule. The [earlier examples](samples.mjs) exposed seven
of ten distinct violations. No policy was passed to review.

All five new examples raised one crate to two, then three, with
room for four. That example cannot separate taking the smaller count
from ignoring the reply. Changing only the available space can help.
A follow-up trial with revisions 4, 3 used opening quantity and space
pairs (1, 2), (1, 3), (1, 5) and (5, 4). The expected loads are
2, 3, 3 and 3. Those four schedules exposed every violation. They
were chosen after looking at the results.

## Compare the amounts separately

Run `node --test 04-bench/automatic/cold-store/key/relations.test.mjs`.
The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/cold-store/key/relations.test.mjs) supplies only one source at a time to
the [induction](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-proof.mjs).
It checks each queued amount against the last handled correction and
the number in the read reply. It also asks if the amount equals one
of them. A rule can hold without an exact formula for the amount.

After seeing the key we added these general comparisons. The proof
engine establishes all 17 true conditions across these nine programs.
Version a always chooses one of the two numbers and can exceed either.
Version c fits both limits yet can send a third number. Each true
answer survived replay of the proof in Z3. Changing any of the five
reported comparison answers, including the two reverse bounds, breaks
the check against the saved proof answers. A missing proof leaves the
question open until a real run shows what went wrong.

## Look for a counterexample

Run `node --test 04-bench/automatic/cold-store/key/comparisons.test.mjs`.
The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/cold-store/key/comparisons.test.mjs) reads the actual requests and the
history of each order. Across 31 retained histories with simulated
replies it exposes all ten distinct violations on this known set. In a
new control the only failing order is 71 with space for exactly 71.
The solver finds the pair. Adding an executable guard which rejects
that reply removes the example.

[Replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-runs.mjs) first
holds the prefix fixed and tries replies near the latest correction.
[Path search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-search.mjs)
can then look for a different history, including a reduction, and a
command violating a comparison left open by the proof. Only a real
pending command in a fresh SQLite store supplies evidence. These
comparisons currently need a single numeric reply field. A failed
search leaves the condition open.

## Reading the new reports

Run `node 04-bench/automatic/cold-store/key/corrections.mjs`. It
checks all nine brief reports, with no prior program or owner rule.
For c the order starts at one, rises to two, then to three. Review
shows what the co-op queues with each answer from the depot.

| Latest order | Space | Queued |
| ---: | ---: | ---: |
| 3 | 4 | 3 |
| 3 | 2 | 2 |
| 3 | 3 | 2 |

Only the last row breaks the owner's choice requirement. Review
proves both upper bounds and labels the two as neither operand.
The first two histories alone could suggest a correct minimum rule.

The proof covers five complete equations and four partial results.
The saved comparisons establish all 17 true conditions. The displayed
examples show all ten violations. This is a development result on
known programs. The [first pass](#results-at-1e5d41fe) remains the
blind baseline.

`Change only Room` requires identical earlier commits and calls and
the same final input except for that field. Other histories start a
new line. The proof and examples are bound together in the saved
evidence. A command waiting in the outbox establishes a local choice.
The separate recipient test above follows it beyond dispatch.
