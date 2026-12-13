# The second refusal

13 December 2026

We asked whether the old machine syntax could sit on top of the proposed task language. I had suggested the opposite direction because a compiler eventually needs to represent each wait. That skipped a question about what the task can do when it wakes up.

I [tried both directions](../04-bench/payout-translation.md). A task loop could run the old handlers if I let it return an entire transactional decision to the store. A restricted task could generate the old payout if I supplied the names and saved fields of each wait. The original, both translations and a run switching implementations mid-request agreed on 436 schedules.

Then I changed one rule. After a timeout, an inconclusive lookup and another attempt, a refusal should go to review. I used a local variable to remember whether this was the first attempt. Running the generator directly produced the new result. Compiling it produced exactly the previous Gamma source. My translator had built the handler for `Paying` on its first visit and reused it forever. The old checker and TLC both passed.

The old language could express this change by testing the stored attempt count. The problem was the assumption that a label alone said everything needed to resume. A different experiment found a real limit of today's interface. SQLite could identify which of two identical operations had replied, while the handler could not. We need to distinguish information lost while compiling from information that never reaches the program.
