# A guard belongs to one reply

When a laboratory reports a measurement, the caller can insist that the answer names the requested lot. One launch can submit an initial request and then retry. To exclude disagreement on either answer, the verifier has to cover both requests.

I changed the [pending reply check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-outstanding.mjs) to use the same checked decisions and [retirement rules](../compiler/bin/core/world.mjs) as other proofs. A [measurement test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-admission.test.mjs) then failed. A search had attached the incoming guard to a copy of the handler. That projection was useful for finding accepted answers, but it was getting passed back as the basis for an induction over earlier decisions. The new coverage check correctly refused it.

The [decision proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-rules.mjs) now takes earlier facts from the untouched program. It can narrow the current reply only after that step. The rule still has to prove which branches disappeared. A concrete commit from the first search still contradicts an exclusion. An error during search now propagates instead of starting a second search with stronger premises. Only missing committed examples can trigger that search.

For another control, a worker receives two read requests. Staying after one answer can leave a sibling alive. With a fresh compilation that issues only one read, the same stay can retire the last one. The [two runs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-pending.test.mjs) force a proof of uniqueness before using it.
