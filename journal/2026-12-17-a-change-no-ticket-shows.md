# Why keep a replay if nothing changed on screen?

17 December 2026

The [wrong-entry edit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#would-a-different-entry-show-up) exposed a bias in our search. We were looking for evidence that changing one field could change a public answer. If the answer stayed the same we threw that history away. In this case that history was exactly the one worth keeping.

The short review can now say that `v2.receipt` and `v2.entry` both show `input.posting`. The source proof covers the accepted commit and a successful read. For a separate experiment we changed only the entry in the Writer's answer. On each ticket the stored result changed and every public view stayed the same. The [paired replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-local-run.mjs) checked the request, subject, local payload, earlier caller inputs and sibling. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-local-reads.test.mjs) also withdraw the highlight if a saved example is removed.

Keeping the same bank posting across versions is intentional, so we compare fields inside one view. A repeated value can still be deliberate there. The verdict stays `ANALYZED`. The reviewer has a specific question to judge against the service's purpose.

We ran the edit with recovery too. The same two lines fit alongside the process deaths and duplicate-delivery evidence. In the publisher we also found that a long field list could cut off a qualification about executable rules. We now shorten that list first.
