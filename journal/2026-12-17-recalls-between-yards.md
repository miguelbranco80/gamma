# Which yard gets the next recall?

17 December 2026

For the next trial an independent application author got the public
language guides and examples. The author chose [equipment recalls](../04-bench/exp9-field-recalls/README.md)
and built the service without using `review` or `refine`. The
[crew](../04-bench/exp9-field-recalls/crew.mjs) keeps a separate database
with one work order per serial and notice. A move changes the yard for
later orders. A notice that already arrived belongs to the earlier yard.

The author froze the inputs and expectations at `b61e3e2`. I exported
the original and 22 anonymous edits and verified the hashes. The
[driver](../04-bench/exp9-field-recalls/exercise.mjs) runs one worker.
In one history it exits after the crew saves the order. The shop still
has a move waiting and a second compressor on the same notice. Timeouts
in other histories use injected replies. I ran all 25 builds, including
two host changes. All 150 histories matched the declared expectations.

The first decision report on the original accounted for four of six
reply handlers. The missing two were the successes. A ticket can make
the machine ready to process both waiting moves and waiting notices.
Our earlier approval proof handled one kind of caller. The limitation
made a particularly bad omission for a reader trying to understand a
service that works. We saved the first reading for comparison before
changing the checker.
