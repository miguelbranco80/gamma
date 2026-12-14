# Whose revision is it?

I tried to reproduce the [false winner in the small model](../04-bench/pair-controls.mjs) with a real Git directory. Two editors posted the same file, both based on the empty channel. One won. I changed the losing lookup to say the previous revision was empty and the edit had succeeded. It still named the correct editor, operation, file and revision. Reading the file would have confirmed every byte.

With the [normal verifier](../04-bench/exp5-publish/archive.ts), SQLite rolled back the second answer and left the ticket pending. On reopening with a healthy lookup it returned the recorded conflict. With the [one-line control](../04-bench/exp5-publish/recovery.test.ts) that accepts any receipt, both clients got Published. The Git log still contained one winner and one conflict. The Gamma checks had correctly preserved both requests and checked both answers for internal consistency.

This narrows what I would promise about identity. Keeping an operation attached to its arguments across a queue matters. A service can do that perfectly and still report an outcome that never happened. The client needs a reason to trust the result, and that reason belongs in the model and in a test of the actual integration. The next question is whether a previously valid decision can later disappear when a second writer arrives.
