# What does the customer read?

16 December 2026

We moved a division from the decision to the public view. Now an accepted quote that equals the order quantity leaves a perfectly good integer in the database. Reading it as the divisor fails. The write survived every read failure in the [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-admission.test.mjs).

Our first attempt picked 1,000 for the order and quote. A rule admitted only 411. The read check stopped without trying another input. Adding the same rule to a separate search found 411 for both. SQLite committed the zero and reproduced the failure. Under a rule requiring a different amount, we can instead prove safety for this calculation on fresh writes. A second reply that saves a number without the rule defeats that proof.

The [checker](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/view-safety.mjs) still tries a proof without assumptions about these rules first. An independent check of 150 combinations of order, quote and predicate produced 75 commits including eleven unreadable results. In another case the launch and reply tests together bounded the two inputs on opposite sides of 411. Weakening either by one broke the read.

The report now distinguishes failures in the initial graph samples from a failure found using admitted inputs. A proved read says nothing about whether refusing an answer leaves the job stranded.
