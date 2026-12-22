# What did the table count leave out?

17 December 2026

The earlier result of 63 proofs for 65 proposed tables answered a question about the search. It gave no idea how many questions the search chose to ask. In the new [race](../04-bench/sprint/README.md), for example, the status field has a table. Both numbers on the same screen can still be wrong.

I ran a [separate census](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-many-answers-did-we-forget-to-ask-about) starting with declarations. Of the 49 earlier programs, 28 have both a reply and a public view. Taking the fields of those views across the applicable states and operations gives 144 potential tables. The 63 successful tables cover 216 of the 454 individual questions. A named variant the analysis cannot handle still counts. So do the local Writer replies. Missed or unreachable handlers cannot make the count look better.

We compared the generated type layout and reply channels with the checked declarations and pending sends. Controls include a missing tag in an unreachable state, swapped input channels, imported aliases and a public record used twice. Rebuilding the old programs left their executable digests unchanged.

This measure has limits. It counts the time and status fields equally. It includes impossible paths. A program with no view can still emit the wrong command. The immediate use is to name an unexamined field and make it harder to forget it as the proof techniques change.
