# Two ways to pay again

The worker graph had accepted a payment for the wrong ID. The Pi crash experiment reached Done after writing twice. I wanted to know whether either result required a language change.

[The existing Pi policy](../04-bench/exp7-pi/proposal.policy) already rejected the precise retry edit on an uncertain result. The introductory payment policy caught the corresponding payout edit too. Then I retried after a *successful* payment. That version passed the original policy and sent two identical requests. The [new policy](../04-bench/exp8-outcomes/one-payment.policy) also covers a successful reply. It caught the second send and still admitted paths to direct payment and recovery in the original.

The wrong ID needed a different check. With [ordinary request predicates](../04-bench/exp8-outcomes/payment.gamma.in) the generated client refused to create the job. No adapter ran. TLC gave the two programs the same verdict. The model forgets the ID, and the request predicate runs only in the executable path.

These are useful checks at the point where a mistake is introduced. Both have limits. The caller might supply the wrong ID to begin with. A correct request might also produce two records. Counting requests alone would blame a safe duplicate delivery and miss two commits by one adapter.
