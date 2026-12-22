# What made the read safe?

16 December 2026

An estimate is optional on a repair job. If there is one, the store has already checked that it is positive. I would expect the view that copies it to work. Yet copying the estimate and work left [ten questions](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-did-the-store-check-before-commit) open in five states. The proof forgot what the commit had checked.

Using a separate condition for successful writes closes all ten. A control removes just that condition and opens them again. Reading an arbitrary snapshot is still a different question. I replaced a valid estimate with zero and a completed repair with empty work. In both cases the state validator and the generated reader refused the result.

A second loss happened at type aliases. A lower limit inherited from one type and an upper limit added by the next both matter. An omitted negative literal even led the search to propose inputs the store would reject. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/alias-domains.test.mjs) checks both limits independently across 25 versions and replays the nine successful proofs with Z3. A deliberately empty payload type still allows `None`. Requiring a value there would hide an actual failure in its sibling field.
