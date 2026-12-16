# Which job finished?

16 December 2026

One answer per close still permits the wrong child. The request can contain the parent task's ID, the answer can be genuine and the handler can close the only live child. Counting resources and authenticating the answer both succeed.

I tried one small addition at the interface. `Drained closes ChildHandle(child_id)` means that a handler using this answer must close a handle whose `child_id` matches the request argument of that name. Different names work too. [The checker](../compiler/src/verify/forward/identity.rs) starts at the close and follows the field back through every decision that can issue or retain this request. A saved field swap during an unrelated event matters. Two arrivals of the same event may have different values.

[Controls](../04-bench/automatic/keyed-close.test.mjs) add the declaration to the scheduler and both optional payout cancellations after stripping contracts. All three work. Replacing the subject with the task or payment ID now fails before execution. With two jobs of the same type even swapping their slots on a later `stay` fails.

The [delivery transaction](../runtime/src/sqlite-store.ts) also checks the original request, including after recovery. The tests alter one saved value at a time and check rollback. I chose equality on one scalar. It can reject a correct expression that needs algebra. It cannot certify that two identical IDs identify one real job or prevent a corrupted command leaving the machine.
