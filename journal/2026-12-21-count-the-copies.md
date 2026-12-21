# Count the copies

21 December 2026

I had called Gamma's pure core weak without establishing what it could express. The [four programs](../04-bench/exp17-computation/pure.gamma) all compiled and ran, including a recursive sort with a variable-length input. There was no workflow step per iteration.

The surprise was the cost of the binary search. I used a linked list because the tested indexing syntax was rejected. That already means walking the list to find the midpoint. But computing just the length of 512 items passed 131,328 nonempty cells through the host snapshot operation. The complete search passed more than a million.

At first I counted field reads on the original argument. That gave 512. Snapshotting occurs before validation, so the later calls are reading independent copies. Counting at the copy boundary explained the result. A direct call with 2,048 items exhausted the stack here.

The [bounded tests](../04-bench/exp17-computation/README.md) and the six deliberately broken programs separate three questions. Can we write it? Can the current compiler verify it? Does a mathematically terminating implementation run on the target? The first had a better answer than I expected. The cost of crossing a trust boundary inside every recursive call was a different problem.
