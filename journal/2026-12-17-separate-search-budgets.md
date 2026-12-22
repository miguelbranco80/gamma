# Why did the history test find only two examples?

17 December 2026

A clean full run at `38dcb60` failed the [retained input test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/validator-history.test.mjs). It expected six different histories of a rejected value nested under thirty possible fields. It got two in over six seconds. Alone it passed in 438 ms. Both versions of the program and the database scripts were unchanged.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/validator-history.mjs) had two independent reasons to stop. It could collect six results, or it could run out of wall time while the runner was busy. The test assumed the count would always win. That made the elapsed cutoff a plausible explanation. The failed assertion did not capture the original gap list.

I separated the two controls. The thirty-field case now holds only the search clock steady. It still needs six separate SQLite histories, the correct path in each and exactly one populated optional value. A second test forces the clock past the five-second limit before the first trial. The lost value remains visible as unreplayed and the report records the time limit. A normal clock must still find the smaller example.

The production limit is unchanged. All 20 validator tests and the full group of 39 saved-instance tests passed locally. The bigger lesson for [reviewing upgrades](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#could-the-old-program-really-store-that-value) is to keep the stopping reason beside the results.
