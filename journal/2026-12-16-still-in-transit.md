# The bank was telling the truth

16 December 2026

Our crash tests already killed a process before the recipient committed and after it committed. The first case lost the original payment. In the second case a real row was already visible. Neither represented a perfectly ordinary third case. The transport had the message when the process died and would still deliver it.

The [extra schedule](../compiler/bin/model/delayed-write.mjs) keeps that one message. After a restart and a read with an empty recipient log, it lets the program finish or issue a replacement and wait. Then the original reaches the same service. We check the change to the recipient rows and the absence of any change to the client's stored rows.

The automatic examples still use synthetic answers. We therefore [changed the transport](../04-bench/automatic/delayed-write.test.mjs) in the introductory demo while retaining its actual bank lookup. The bank returned `Missing` at a time when there really was no debit. The original arrived later. The program that requested review saw one debit. Substituting a retry produced two. A unique order index brought that back to one.

A stronger proof of the same caller code cannot change what was visible when the bank answered. The recipient's acceptance rules change what happens next.
