# The approval nobody handled

A missing approval is surprisingly hard to see if we start counting at the handler. In the [new TLC exercise](../04-bench/exp17-computation/review.md#what-the-observer-can-see) the customer decided when to submit the approval. Removing the defer rule left the machine free to ignore it. Asking for payment whenever the machine handled the approval then passed on all six schedules. Four customers would have gone home empty-handed.

Making the observer count offers caught the edit. Keeping the approval check explicit mattered just as much. An environment that lets the bank reply promptly cannot make an invalid approval valid. Leaving the decision abstract allowed a failure even for the original program.

I changed the threshold in the imported validator. The [exported model](../04-bench/exp17-computation/review.md#identical-model-opposite-answer) stayed byte-for-byte identical. For the fixed input all six real outcomes reversed. Comparing the releases immediately found an example.

I would keep the bounded model. It told us something quite precise about where scheduling mattered. I would also ask what entitled the model to take a particular arm on the caller's input. That answer can expire when a helper changes even though the state machine diagram stays exactly the same.
