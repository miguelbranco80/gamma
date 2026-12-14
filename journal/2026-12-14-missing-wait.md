# Pending without a way to wake up

I changed a saved operation from customer A's request to a valid string naming B's request. The compiled service accepted the database on restart. I restored the operation and set the terminal flag on the waiting record instead. The public view still reported Pending. The next recovery sweep did no work.

A derived flag and a context field can both have the correct types while contradicting the state they index. A missing outbox row has no payload for a decoder to inspect.

A keyed task has one useful property here. Each suspension waits on exactly one outstanding external request or one outstanding local call. We can require this at startup. [The service](../runtime/src/service.ts) now checks the canonical customer and request pair against the immutable context and counts both kinds of waits after migration. The store also compares current terminal flags with the state tag. For a local call assigned to a batch, [the queue](../runtime/src/local.ts) checks that a live Writer holds the assignment and that a live Writer owns one or two unanswered calls.

The [restart tests](../04-bench/exp4-payments/boundary.test.ts) check rollback and successful reopening after correcting the backing data. These checks assume an exclusive recovery owner. They cannot tell whether someone rewrote every copy consistently. Explicit machines also support multiple simultaneous operations. A single-wait rule there would reject valid programs.
