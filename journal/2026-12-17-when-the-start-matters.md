# When the start matters

17 December 2026

Two fresh parcel tasks can ask the same question, receive the same
reply and issue labels under different service keys. A guarantee for
equal service keys survives this example. The [exchange comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-continuations.mjs)
now records both facts. A comparison can also change one starting
value and the corresponding fields of other inputs. The selected
input stays fixed, even if another input of the same kind follows.

One [subtitle edit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/exchange-terms.test.mjs)
needed a different answer. The French lookup accidentally asks about
the English file. A later check still requires the returned French
file to agree with the starting value. That check applies on every
route capable of issuing the write or continuing to another handler.
The French file in each new request must match the checked reply.

We tried 648 SQLite starts on each of three versions with both reply
orders and values on either side of the allowed timing difference.
The edited version queued 24 writes, all matching the reply. Removing
the check produced 96 mismatches. Letting a failed check save the
position produced 48, all when the French reply arrived first.
Whether a service could return that particular file when asked about
another remains an assumption about the service.
