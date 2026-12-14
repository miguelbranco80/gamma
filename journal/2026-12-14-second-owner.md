# A second owner changes the problem

One SQLite owner and one worker revealed useful ordering failures. They also serialized the very race I was most interested in. I gave each caller a database and let them share only the recipient.

In the [Git experiment](../04-bench/exp5-publish/owners.test.ts), A prepares its commit. Before A updates the ref, a second process publishes B, reads the decision back, commits the ticket and exits. A's conditional update fails. It rereads the head and records a conflict. Removing the expected old tip from one Git command in a disposable copy changes the result. Both tickets say Published. Both verifiers read the correct decision when called. Only A remains in the branch history. Checking a receipt once cannot guarantee future preservation of its evidence.

In [payments](../04-bench/exp4-payments/delivery.test.ts) both first batches have the same ID. The normal recipient uses each operation and both payments finish. Deduplicating by batch alone leaves one payment posted with no ledger entry after 100 watches. Rechecking the correct amount and payee does nothing to restore a missing entry.

The [shared model](../compiler/bin/model/Pair.tla.in) cannot overlap two active batches. We need to vary where queues live while keeping the caller contracts and the recipient fixed. The useful test is whether these same mistakes are invisible in one deployment and visible in the other.
