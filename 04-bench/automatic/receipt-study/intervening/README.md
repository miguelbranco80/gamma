# A recount while the studio looks for the slip

The studio stored three pieces from batch Clay-7. After the desk loses
the reply it asks the studio for its record. Someone counts again and
reports four while that read is already in progress.

[The desk](kiln.gamma) ignores a recount before a loss. While checking
the record it remembers a new count for the same batch. Which count must
agree with the receipt?

## Run the independent control

Use Node 24 and Rust from the repository root. Install TLC and Z3 as
described in [the compiler instructions](../../../../compiler/README.md)
for the review.

```sh
npm ci
npm run build:compiler
b=04-bench/automatic/receipt-study/intervening
node --test "$b/kiln.test.mjs"
compiler/bin/gamma review "$b/kiln.gamma" --out "$(mktemp -d)"
```

[Predictions](predictions.json) and source were frozen before the
original review at `bd0cb5d2`. The [test](kiln.test.mjs) checks both
digests. It uses a separate SQLite database for the actual studio,
checks the request and the stored count, then controls what the adapter
returns. Each row fixes the receipt for the entire comparison.

| Slip | Direct | Lookup | Recount 4 | Recount 3 | Other batch | Compare with original |
| --- | --- | --- | --- | --- | --- | --- |
| Truthful 3 | Filed | Filed | Check | Filed | Filed | Filed |
| Altered 4 | Check | Check | Filed | Check | Check | Check |

There were 32 histories. For each slip we tried one direct reply and
five lookup variants after each of three losses. One waited for a
timeout. One also reopened the desk before lookup. One interrupted
the adapter after the studio committed and recovered with a fresh
owner. The runner checks that it still owns the lookup through the
recount. The final column changes the program to check the slip against
the original load, keeping the same live correction.

The original review proved that the two immediate paths agreed. It
explicitly excluded other decisions. It found a surprising count and a
change in how the desk handles Recount. Those findings left open what a
single intervention could change with the exact same slip. The desk
owner has to decide whether Filed certifies what was packed or what
someone last counted.
