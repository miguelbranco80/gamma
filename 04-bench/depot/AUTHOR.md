# Depot cycle counts

The [brief](packet/BRIEF.md) describes the handheld workflow. The
[121-line machine](packet/baseline.gamma) compiled on the first attempt.
The language guide's event and option examples helped me separate voting
from delivery. The generated TypeScript made the callback shape and the
view export easy to find. The runtime guide explained when to drive the
queue manually and how to reopen a dispatched write.

Use Node 24.3 or newer in the 24 series, npm and Rust with Cargo. From the
checkout root build the compiler once, then run the trial locally.

```sh
npm run build:compiler
cd 04-bench/field-trial
../../compiler/bin/gamma check packet/baseline.gamma
node run.mjs --details
shasum -a 256 -c SHA256SUMS
```

The runner builds fresh clients with `gamma build --local`. It drives the
same [18 histories](histories.mjs) through each client, stopping an individual
history at its first discrepancy. Each run opens the worker and simulated
register databases five times and removes them afterwards. The register
records calls separately from inserts. One adapter throws after insertion
to leave a dispatched write for the next worker. This simulates interruption
within one process. The timeout case uses a scripted reply.

With Node 24.22.1, the baseline and six rewrites matched all examples.
Each of 14 source mistakes and two changes to the host alone produced the
predicted discrepancy. The examples cover selected histories. They cannot
establish equivalence for every input.

For blind review share only `packet/`. Keep the [answer key](recipe.mjs)
private. Run `node recipe.mjs` here to regenerate the anonymous variants
from the baseline and recheck the hashes.
