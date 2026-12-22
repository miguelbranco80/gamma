# When the receipt counts

17 December 2026

We had a concrete replay in which another van still gave the crew a
successful hold. Would some other combination of bikes and revision
make a difference? A single example cannot answer that. The
[reply check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/receipt-criteria.mjs) can use
the whole partition of successful decisions. When exactly one case
leads to the chosen result, its full guard is necessary and sufficient
for that result in the named handler.

The [bike edits](../04-bench/exp12-transfer/README.md#how-much-must-the-reader-recompute)
show why there are two separate questions. In one version the
permit needs only the job and a nonempty code. That holds directly
and after a lost acknowledgement. In another, both routes check all
five fields but a repeated lookup can ask for the wrong job.
Conflating the receipt rule with the key used to fetch it loses
a real mistake.

On [181 historical programs](../04-bench/auto-holdout/README.md#will-it-offer-every-load-that-fits)
there were 89 such tests, four with visible omissions. The report
now shows both the guard and any concrete replay. A successful
decision producing a particular result leaves open other returned
values, the service's behavior and whether a reply ever arrives.
