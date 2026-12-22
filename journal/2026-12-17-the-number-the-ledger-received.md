# Did we send the number we displayed?

17 December 2026

It is possible for the [payment task](../04-bench/exp4-payments/payout-v2.gamma) to show the wrong number and still say `"Posted"`. The ticket can carry the authorization while the correct bank identifier is waiting for the ledger. It is also possible to show the right identifier and send the wrong one to the ledger.

At the remote commit we can now [trace both fields](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-the-ledger-get-the-number-on-my-ticket). Starting from the reply payload, check which value the task saves and which the public field reads. Check any reported shared leaf of the local request against the same term. The distinction survives the two edits. A missing equality by itself says nothing about what the programmer intended.

Refusal has its own trap. A `None` in one arm says nothing until we know which constructor was stored. The proof checks every outcome bit and the selected option. The [independent tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-task-reads.test.mjs) read tickets and inspect SQLite with a linked Writer. Changing its queued request or the stored terminal result invalidates the evidence.

Across the two payments and the publisher, 20 histories included two database reopens and eleven single-field changes. The 16 additional answers take the first 49 programs to 430 of 454. Twelve remaining questions ask about a later transaction where the Writer resumes the task. That one needs evidence from both participants.
