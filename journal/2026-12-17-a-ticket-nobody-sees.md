# A ticket nobody sees

17 December 2026

In [equipment recall](../04-bench/exp9-field-recalls/main.gamma) the crew returns a ticket. Gamma saves it correctly. Does the user see it?

That depends on the inbox. A new notice can start another job before the same transaction commits. A move before that notice changes the displayed destination. A move after it waits. Looking only at the line that handles the receipt gives a convincing wrong answer.

The new [composition check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-does-a-caller-see-when-a-reply-commits) reuses three existing facts. Which reply branches can run? What is saved at commit, after any waiting callers? What does the public reader compute from that record? The proof needs all the fields and a complete reader from the same build. We also compare each retained SQLite answer to the formula and generated function. Changing only the display to “Order on file” changed the answer while preserving the saved ticket.

On 17 versions of the radio poll this brought 238 of 272 questions to 272. In the recall trial it accounted for 136 of 138 previously open questions. Both gaps occur when a lookup starts and a waiting caller can still change the displayed yard. We knew the state name and which request survived. We still needed the final record.

This measures whether a review can explain behavior. A wrong song and a hidden ticket can each have perfectly complete explanations. We need an independent expectation to object to either one.
