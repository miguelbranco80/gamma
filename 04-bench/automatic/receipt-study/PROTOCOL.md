# How the questions were chosen

The first run used `98ccd5a0`. Separate coding agents prepared the requirements and the ranking procedure. The first agent held back each answer key until the second agent returned its predictions. The four [fixtures](README.md) are unchanged. The two frozen procedures share an implementation here. We compared every question, declined candidate, omitted reply and recorded example against the original executions on 22 stripped programs in each round, four held-out cases and two retrospective reruns. All 50 results matched.

## Selection and scoring

Each proposed equality needs an admitted matching and mismatching execution. We compare fresh SQLite runs from the same prefix. A generated request and its simulated answer must belong to the same attempt. Types, assignments and changes to observed values supply candidates. Field names appear in output but spelling similarity never chooses a pair. Each distinct question consumes one slot, even a redundant one. The limit is three, breaking ties in search order.

Round one considered these groups in order.

1. A unique shared named record changes within a receipt while the visible result stays fixed. For a linked Writer substitute a real second queued ticket.
2. The same immutable starting field reaches a request and a terminal display despite a different reply.
3. A reply goes to a subsequent operation. Compare it to the only request argument of its type.
4. A decision bit changes the public result after a fixed earlier write on the same subject with a single Boolean.

Round two first tries a proved prerequisite for a terminal reached by a direct reply. Vary the same receipt field directly and after timeout, requiring the result to change only directly. Next come maximal record questions, then a single unobserved Boolean with a matching record, then groups 2–4 above. Suppress group 3 if the subsequent operation already receives the original value separately.

Search is incomplete. Ordinary prefixes use three initial samples, at most seven steps and a 160-item frontier scan. They retain one prefix per state tag and operation. Display and paired Writer probes have separate bounds. The two Writer roots are examined through callers. A missing question conveys no guarantee.

## Held-out answers and actual predictions

* **Captions** required the whole Feed and requested active bit on both replies. Normalization may change the language. The console and slot are independent. Ranked in order were patch target, patch target’s nested show, inspect target, inspect target’s nested show and normalized value versus label. Only the first three were shown.
* **Exchange** required the permit on both replies, already checked on issue. Policy P also required the origin on both, allowing unit and destination changes. Policy Q instead required the unit on both, allowing both stops to change. Either permits a new barcode. The source is identical. No questions were proposed.
* **Cutting** required the design, batch and minimum width on both successes. Only the design check on scan was missing. The sole question was about design on cut.
* **Dub** needed only the already guarded segment equality. Language and words can change. The sole question equated the new clip to the source reference.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/propose.test.mjs) preserve exact ordering and both false suggestions. A passing test means the experiment was reproduced. The original ranker file SHA-256 hashes before consolidation were `c5ce22b4cd709a6813dd3089b39af5e043a6609e63622d002d6f7341153493be` and `201a799be7f0b7777eb6f9f8026672613067ba5937a5ef390c2209a83c578eaa`.
