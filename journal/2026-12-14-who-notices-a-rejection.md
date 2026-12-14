# Who notices a rejection?

The first experiment stopped at the lease boundary. That was enough to catch the missing release notification. It could not tell us whether the worker would eventually recover. The [shared TLA+ worker](../04-bench/exp7-pi/driver/model/README.md#try-to-break-it) suggested two different answers.

I linked the same generated Payout to three versions of the runtime. Each bank call recorded a payment and threw. With the original runtime the lookup had already resolved the payment at 200 ms. Removing the release signal delayed that lookup until 1000 ms, the default error retry. On Pi, both a failed initial call and a failed final write were still waiting at 999 ms and resolved one millisecond later.

Then I [removed both signals](../04-bench/exp7-pi/driver/README.md#what-if-both-notifications-disappear). Payout was still waiting after five seconds even though every wake query since lease expiry reported runnable work. A single manual sweep performed the lookup and found the receipt. No variant sent a second payment.

The two delays matter for different reasons. The model gives us a possible infinite execution when the signals disappear. The controlled clock tells us the time cost of dropping just one. Either check can expose a mistake that the other leaves alone.
