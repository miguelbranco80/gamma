# Which order did we approve?

The new request checks gave us a reason to test the meaning of the word “order”. The [experiment](../04-bench/delivery-audit/orders.test.mjs) keeps a copy outside the worker and SQLite. The compliance adapter accepts amounts up to 50. The original request for 100 should end in rejection.

Changing just the compliance request to 1 failed the existing rule and left both checks pending. Changing both requests and the saved order to 1 let the checks run. Restoring the order to 100 before approval let the simulated bank post 100. The offline audit caught the disagreement between decision and call after the posting. When the caller accidentally submitted 1 at creation, even the history looked fine. The program had no evidence of the original 100.

We repeated both cases with [checkedSend](../runtime/src/checked-send.ts) evaluating the generated rules against the separate order. Both runs made zero calls. SQLite showed two dispatched claims in each run. We now have a concrete reason to check the order earlier. An independent comparison in the same transaction as the claim should leave those rows pending and permit a clean retry after correction. The host still has to supply a trustworthy answer for each instance.
