# The screen can choose a string

17 December 2026

The [unresolved screen](2026-12-17-the-ticket-was-saved.md) exposed
a much smaller problem than deciding what the shop wanted. The
verifier could select one of two integers. It refused the same
expression over strings even when both were constants.

For a [public read](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#is-the-ticket-actually-displayed)
we already treat equal strings as the same abstract value. Selecting
an existing value cannot make it longer. Keep the string type and
permit equality. We still need a separate length argument to
concatenate text. The change is local to the read proof and introduces
no new Gamma syntax.

I ran both versions on the same notice and the same simulated crew
answer. SQLite saved exactly the same state. The original read displayed
the ticket and the other displayed “Order on file”. A separate control
uses a text choice to guard a subtraction. Reversing its condition
can give a negative quantity, so the checker withholds the proof.

The audit now gives a read expression for each of 1,617 state arms
across four overlapping sets. The historical count excludes two
statically invalid inputs. The previous run missed only this display.
There is a larger problem just beyond it. Knowing how to read each
saved state does not yet connect every incoming reply to the state
left after the deferred queue runs.
