# What counts as the same answer?

Five worked examples give quite different meanings to search, sorting and collections. I read the linked sources and ran [the Gamma and Dafny experiment](../04-bench/exp17-computation/README.md). I did not run the other four toolchains.

## Three binary searches

| Source | Input promise | Result promised | What survives an iteration |
| --- | --- | --- | --- |
| [Dafny guide](https://dafny.org/dafny/OnlineTutorial/guide) | Sorted array | A matching index or evidence of absence | Candidates outside a half-open interval have been excluded |
| [Verus tutorial](https://verus-lang.github.io/verus/guide/binary_search.html) | Sorted vector and at least one match | A matching in-bounds index | An occurrence remains between the inclusive endpoints |
| [Local trial](../04-bench/exp17-computation/loop.dfy) | Sorted sequence of representable length | First position at least the key, possibly the end | Everything on the left is strictly smaller. Everything on the right is at least the key. |

On [4, 4, 9], returning 1 for a search for 4 satisfies both tutorial result contracts. It violates the third. Searching for 6 falls outside the Verus example's precondition. The Dafny example reports absence and the third returns 2. These differences belong to the contracts. They say little about the relative strength of the tools.

The Verus example computes a midpoint by adding half a difference to the lower endpoint. That keeps the intermediate within the vector's index range. The guide also walks through how an expression mentioning an indexed element lets the solver instantiate a quantified statement. Equivalent mathematical formulations can behave differently under automation. The local comparison shares a predicate between recursion and iteration and checks decrease separately. Its loop can preserve the partition forever if the lower endpoint sticks.

## What survives a sort?

The [F* quicksort study](https://fstar-lang.org/tutorial/book/part1/part1_quicksort.html) separates ordering from the relationship between output and input. It develops a permutation argument using counts and shows both a separate proof about a function and proof steps inside its definition. Termination uses a measure on the remaining input. Proving the two partitions smaller and proving they account for each occurrence are different obligations.

The [Liquid Haskell set measure](https://ucsd-progsys.github.io/liquidhaskell-tutorial/Tutorial_08_Measure_Set.html) assigns a mathematical set to a recursive list. Constructor equations relate a list to its head and tail. The chapter treats uniqueness separately and uses disjointness for the parts of a zipper. Set equality by itself forgets repeated occurrences. That loss is appropriate for membership queries. In the local sort, replacing equality of counts by equality of membership let a function collapse equal values. Even adding length in general leaves [1, 1, 2] and [1, 2, 2] indistinguishable under those two observations.

## One collection with two shapes

The [Why3 queue example](https://why3.org/doc/whyml.html) maintains front and rear lists with cached lengths and a balance condition. Its logical sequence concatenates the front with the reversed rear. A rebalancing operation changes concrete fields while preserving the sequence. A witness supplies an inhabitant of the representation invariant. This is a different question from whether arbitrary externally supplied fields describe a valid queue.

The local list also has several useful observations. Length is enough for a termination argument, indexed values express the search partition, counts describe sorting, and a sum describes inventory. Two holds of three units and one of six agree on the sum but behave differently on release. The local undo lemma consequently compares the entire record. A conversion lemma connects structural ordering to the indexed order used by the search. Keeping both views made that proof obligation explicit.

For the distinction between deciding a claim, discovering an invariant and checking a translation, see [the earlier solver study](verifying-translations-and-loops.md).
