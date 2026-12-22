# When both versions succeed

16 December 2026

A program can get every type right, never throw, finish on time and still return a different result after a rewrite. In the [two weighings](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/source-pair.test.mjs) the old result was 1 and the new result was 2, but only on a particular combination of three inputs. A lost upper bound gave us a clue. The ordinary comparison tried 60 steps without finding the behavior change.

The [new search](../compiler/bin/model/source-product.mjs) gives both versions the same inputs and clock while keeping their saved state separate. It solves for an input sequence that could make a difference. We then run both builds against SQLite with their guards intact. The reporting threshold is a real difference in observations after the same deliveries. A different name or number inside the machine can be completely private.

That distinction mattered in the controls. I renamed a state, added one to a stored number, adjusted its use and exposed the same view. No observed change. A different timer deadline did show up. A reply blocked by either version supplied no evidence.

An [independent finite exercise](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/source-matrix.mjs) checked 1,024 concrete histories across 16 programs. All 108 distinguishable pairs yielded a replay with matching answers. The other 12 had no finding. Outside that small family, the search can miss changes. It cannot pronounce an edit safe.
