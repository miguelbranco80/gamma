# Does a pending request survive another message?

17 December 2026

It was possible to read all the explicit branches of the depot program and still miss an important part of the brief. Once filing starts, new scanner and feed messages must leave the request alone. The old caller search skipped the program. None of its explicit caller handlers always queued the same operation or always stopped.

I kept the full input and state inventory and tried the inputs that reached the end of a proved decision. The [replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-happens-to-the-next-caller) reconstructs the history in fresh storage before sending the next message. At the depot the write is still pending. At the print desk the timer pump has already started the adapter. At the locker a new worker recovers the earlier write and starts a read before it accepts another caller. A manufactured gap inside the pump would give the wrong answer.

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-actions-audit.mjs) confirmed 141 simple cases on 32 programs. The remaining 43 combinations in these tables require information about the handler itself. They stay separate. Changing an ignored feed event into a real handler changes the inventory. Damaging either the pending request or the consumed input ID during the ignored event contradicts the replay.

The proof still excludes deferral and local peers. An ignored message can consume its ID. That detail matters if a caller takes “accepted” to mean its vote counted.
