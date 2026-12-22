# Can the program reach the reported violation?

16 December 2026

A maintainer sees a red model check and asks how to reproduce it. We already searched for positive examples. A failed state invariant supplies a related question. Can the program commit a state where the predicate is false?

[The new replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-running-program-violate-the-invariant) uses the negated predicate as a search target. At the end of an actual SQLite run the original predicate must evaluate to false. The review checks the formula supplied by the compiler, build identity when available, observations, requests and delivered inputs. A payment retry also exercises a worker replacement. The release comparison can still prove equivalence while the policy fails.

One control gave the model a branch requiring both `x < 5` and `x > 7`. The replay found no such start. A wider requirement about what the caller sees failed in a real execution after `Finish`. A third example hid the exact input that causes an error from the search. The owner can still supply that input and see the violation. This is why a miss never clears the failure.

I checked all three CLI presentations on the payment example. Each retained `E0807` and indicated the SQLite state. External replies and time are simulated. Progress over an infinite history needs a different argument.
