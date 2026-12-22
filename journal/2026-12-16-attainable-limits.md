# Can a shift of 129 get through?

16 December 2026

The caption service compares two cue positions with a tolerance of 120. In one version the comparison uses ten-unit bins. The outgoing shift still uses the original positions. The compiler can expose the practical difference without asking the author to write a property about bins.

The [queue experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-far-can-an-outgoing-value-move) finds that the first program can send shifts from −120 up to 120. The second reaches −129 and 129. A third change moves just the lower bound. These are extrema over the modeled launch and pair of ordinary answers. The parcel example can send only even values between its two endpoints.

It was surprisingly easy to get a plausible answer from the solver and stop too soon. With a squared difference, one search returned 111. We now treat that as a suggestion. We ask for a larger value, then narrow the interval. Every published limit needs a separate satisfiability check at the endpoint, an exclusion of values beyond it, and an actual pair of SQLite runs. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/order-requests.test.mjs) try neighboring values directly and change the stored command at just one endpoint. A missed replay leaves the bound open. Which tolerance the customer expects is still a question for the customer.
