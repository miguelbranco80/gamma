# Paired bird counts

Give a reviewer only [packet/](packet/). It contains the [field brief](packet/BRIEF.md), [baseline](packet/baseline.gamma) and twenty standalone edits. The remaining files include the answers.

## Reproduce

Use Node 24.3 or later in the 24 series, npm, Rust with Cargo and the repository checkout. From its root, install the workspace dependencies and build Gamma once.

```sh
npm ci
npm run build:compiler
cd 04-bench/field-trial
shasum -a 256 -c SHA256SUMS
node generate.mjs --check
node run.mjs
```

To see the public answers, outgoing calls and committed rows for one history, use the same directory.

```sh
node run.mjs lost-after-store
```

To rebuild the packet from the private sources, run the following commands. The first overwrites the listed packet files. The generator fixes the twenty random 12-digit hexadecimal names and writes them in name order. Its check mode compares both membership and bytes.

```sh
node generate.mjs
node generate.mjs --check
shasum -a 256 -c SHA256SUMS
```

[SHA256SUMS](SHA256SUMS) covers the packet, generator, key, tests, adapter and notes. Use `shasum -a 256 SHA256SUMS` for the commitment to the entire set. The checksum file excludes itself.

## What the run checks

[run.mjs](run.mjs) runs `gamma check` and `gamma build` for all 21 programs, imports the resulting TypeScript clients and opens a new pair of SQLite databases per history. It also rejects out-of-range counts and gaps and checks rollback on every build. Temporary files live here during the run and are removed on exit.

[histories.mjs](histories.mjs) specifies 32 histories by hand. They give the expected v1 answer after creation and each action, the ordered atlas calls including arguments and timeouts, and all recipient records. The desk and the atlas use different database files. Reopening the desk leaves the atlas running. The histories include the two gap boundaries, corrections, zero, 100,000, both report orders, a second species, repeated names, late inputs, failures and one damaged confirmation field at a time on each success route.

[atlas.mjs](atlas.mjs) implements the local atlas. Its append-only table preserves duplicate writes. The timeout cases supply the declared reply directly. In two interruption cases the adapter throws without answering, once before insertion and once after. Closing the client and reopening the same file under a fresh boot exercises SQLite recovery. The runner checks that exactly one abandoned claim was recovered in each interruption. This is a controlled restart in one process. It does not measure elapsed transport time or reproduce a power failure.

## Private key and limits

[key.mjs](key.mjs) gives each source replacement, its classification and the reason. Each changed case specifies all expected affected histories and a concrete difference at a public view, outbound call or recipient row. Array indices start at zero. The first view is the result of creation. The runner checks the full set of affected histories and the exact before and after values of the named field. The unchanged cases require equality of every observation. The arguments for equivalence concern valid histories from a fresh census, including reopened reachable states. Finite tests alone cannot establish equivalence.

The two host controls edit separate lines of the atlas adapter and reuse the compiled baseline. One stores a wrong observer while the direct answer and call still agree. The other reads the wrong accession despite a correct database row. Both changes must register at the expected boundary.

The local run at checkout `797576f` passed 736 histories across the 21 builds and two host controls. No release comparison or proof command was used. See the [field notes](2026-12-17-paired-counts.md).
