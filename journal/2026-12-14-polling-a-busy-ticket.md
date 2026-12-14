# Polling a busy ticket

The generated client and the ticket service drive the same runner through different loops. Fixing the first left a guard in the second. Every poll skipped the entire instance if an earlier round for it was still outstanding. That was a way to avoid accidentally reclaiming a live call, but it could also suppress an independent alarm.

I gave a [test machine](../runtime/tests/service.test.ts) one read with a 60-second timeout and a timer due at 31 seconds. Its lease was 30 seconds. With simulated time, the service sent one request and stayed pending at 31 seconds. After the change, the read was still live at 30 seconds, the alarm ran at 31 seconds and closing the service interrupted the outstanding transport. No second read was sent.

The service still polls. It now tracks outstanding rounds for shutdown and relies on the store to decide whether the next round has runnable work. The test uses a handwritten machine, so it checks the service and runner interface independently of which waits the keyed task syntax can express.
