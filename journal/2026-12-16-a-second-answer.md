# A second answer

16 December 2026

The state graph appeared to allow an unsettling sequence. One check failed, the program stayed in Checking, both checks passed, and a queued approval released the payment. Our earlier tool could only say it had never seen this happen. I wanted the absence to have an explanation someone could check.

The crucial fact was already in the executable program. Staying on failure requires the handle to be absent. The earlier answer which removed it also retired the only pending attempt. A second reply has nothing to settle. [Track both facts](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/after-input.mjs) and ask Z3 whether all source branches preserve the explanation. This works even if approval is already waiting and we give the environment more scheduling freedom than the runtime supplies.

The [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/after-input.test.mjs) changes the rejection when compliance has already passed. It still closes every handle. Only the budget guarantee disappears. With the modified program SQLite queues payment on both early and late approval. That distinction is why counting linear resources alone would have been insufficient.

Across 22 programs the wider inventory has 49 questions, with 37 witnessed and eight excluded. Four still lack an answer. A proof here rules out newly queued work from the selected handler onward. It says nothing about delivery of an earlier request. [Reproduce it](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-failed-check-still-lead-to-payment).
