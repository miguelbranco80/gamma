# Same print request, different answer

16 December 2026

I reversed a comparison in the [parcel starter](../compiler/starter/main.gamma). Both releases produced the same print request, carried one rule and used the same original parcel. Only the first release could queue the print. In SQLite the second release rolled back the transition, leaving the preceding check outstanding.

The ordinary fresh comparison sets the rules aside so we can see changes to the request itself. [Keeping the rules](../compiler/README.md#finding-a-behavior-change) lets us ask a second question. Will the same transaction still succeed?

The subtle part was the answer. Two pending reads can invoke the same remote method. Each answer needs the request behind that particular attempt. A local receipt needs the entry handed to the Writer. The [tests](../04-bench/automatic/enforced.test.mjs) show the difference in a real paired run. A disposable SQLite implementation with the reply check removed accepted the other lane’s value.

A synthetic answer can be rejected for good reason. Both copies of the payment task refused 3,200 sampled decisions. We count these separately, require an accepted sample for every rule before a clean result and report workers as unverified when the queue is missing. There is still no evidence that a particular recipient will send any of those answers.
