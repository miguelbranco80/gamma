# Portable compressor recalls

A crew files an order at the river yard. Before the ticket comes back,
the compressor moves to the hill and another recall arrives. Then the shop
loses power. Which yard gets each order?

Read the [shop’s rules](OWNER.md) and the [Gamma program](main.gamma).
The [crew](crew.mjs) has its own SQLite file. It gives the same ticket
for repeated requests with the same compressor serial and notice number.

## Run the shop

Use Node 24 with npm and Rust with Cargo. From the repository root run

```sh
npm ci
npm run build:compiler
cd 04-bench/exp9-field-recalls
node run.mjs original
```

The command checks and builds the program, exercises all six histories
and removes its temporary databases. The [expected results](histories.mjs)
are written by hand. Each history checks the public answer after each
step, the sequence of requests, the crew’s saved orders in ticket order
and whether the shop has finished its work.

| History | What happens |
| --- | --- |
| rounds | A repeat, an old notice and a gap between notices |
| queue | Three orders with two moves before the first reply |
| lost | The crew saves the order but its reply times out |
| power | A worker exits after saving an order, with a move already waiting and another compressor on the same notice |
| backlog | A dispatch fails to arrive, the search times out and new notices arrive before the retry |
| late | The original request arrives after an empty search and before the replacement |

## Compare edits

To collect the source files without reading the answers, use a new directory.
The export contains only `original.gamma`, 22 edits and their SHA256 checksums.

```sh
node recipe.mjs export recall-sources
(cd recall-sources && shasum -a 256 -c SHA256SUMS)
```

Both the export and the runner check the [frozen inputs](SHA256SUMS),
including the owner brief, the histories and all generated edits.
The [recipe](recipe.mjs) recreates each edit from the original.
The compiler receives only a single Gamma source at a time.

```sh
node run.mjs
node run.mjs cc22
```

The full run checks the exact set of histories expected to differ for
each entry in the [answer key](answers.tsv). Use one ID to see the first
difference in each affected observation. In `cc22` the second search
asks about a yard instead of a serial. The final ledger and displayed
ticket both look right.

On Node 24.22.1 with Gamma at `b61e3e2`, all 25 builds and 150 histories
matched the key. Five refactors matched the original throughout. Fifteen
mistakes and two deliberate policy changes each affected at least one
history. The two remaining cases change only the crew. One loses the bay
number in a stored address. The other returns a different compressor’s
ticket after restart.

## Limits

The [driver](exercise.mjs) runs one worker at a time. It uses a real
process exit for the lost reply in `power` and supplies timeout replies
directly in other histories. It assumes one shop database and stable
serials. The crew’s unique key prevents duplicate rows even if the
original request arrives late. Six histories cannot establish equivalence
for every input or guarantee a reply from a crew that stays offline.
