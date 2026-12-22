# Who owns the room?

16 December 2026

The room desk checks that every lookup names the requested room and time. One payment-style identity question still slipped through. If two people ask for the same room, their identical reads tell each how to find the reservation. Neither lookup says who won.

In the [new comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-two-tickets-ask-the-same-question) two tickets share a store. Each hands a different write to the calendar. We lose both answers and give the two subsequent reads the same first ticket ID. The original desk shows Booked and Conflict. Replacing `owner == operation` with `owner != ""` tells both people Booked. The ordinary one-file review gives both answers with no policy or hand-written example. A separate calendar with one row per room and time confirmed the consequence. The release comparison independently exposed a change from Conflict to Booked on a direct reply.

I ran [192 pairs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/ticket-lookups.test.mjs) across twelve programs. The automatic comparison found all five programs with a common lookup in that finite experiment. It reached the same examples after timeout and after reopening with a new owner. Across 22 shipped programs, three met the conditions for the search. Only the rooms desk supplied such a pair.

A shared question can be entirely appropriate. What a caller does with the answer is the part I want to read. We still have to know whether this particular calendar permits two reservations.
