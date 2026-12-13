# Two ways to miss an input

13 December 2026

I tried to give [payout and Writer the same core](../03-designs/decision-core.md). Both can commit a decision about a particular piece of work. Only Writer needs a table in the small test. The identity problem was the same in both.

In my first payout model a lost reply had no attempt number. I replayed the first timeout after issuing the second attempt. It sent the second attempt into lookup. The interpreter and the model agreed because I had given both the same incomplete input. I added the attempt number to timeouts and made the compiler insert a matching check for correlated events in both programs.

Then I tried suppressing the successful bank acknowledgment. The existing safety and eventual completion checks passed. The bank could always time out. I added a rule requiring the acknowledgment to be possible. When I disconnected just that action from the model's next-step relation, the rule still passed. The named action was possible in isolation. The running model had lost 177 transitions.

Checking whether the whole relation can consume the acknowledgment caught the missing branch. I would now ask what a change made impossible as well as what it newly allowed. That question belongs in the independent policy. The compiler cannot infer which customer promises matter from the branches that happen to remain.
