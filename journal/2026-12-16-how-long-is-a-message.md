# How long is a message?

16 December 2026

A sample approval builds a comparison from a prefix, request and reviewer. The same text operations occur in a room decision and in Pi's final response. Nine calculations were left opaque. The practical question for evaluation is how large each intermediate string can grow. Whether two different requests give the same text is another question.

Track the literal length and the number of copies of unknown inputs. Use UTF-16 units because that is how the runtime observes these strings. A branch may contribute more literal text and a sibling may repeat more inputs. Keeping both upper bounds is conservative. The solver checks that the proposed input limit fits the current runtime. A separate [SQLite experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluation-text.test.mjs) compares 128 actual outputs, including a supplementary character, combining marks and empty text. The test also catches a discarded integer overflow and forces a combined clock and string condition.

We can now account for 245 selected questions across the 22 programs. Of those, 219 need no additional margin, 14 need room for a clock calculation, nine need a string bound and three require more attempts to fail than the fresh store permits. The denominator is the compiler's list. It cannot tell us whether we asked every relevant question. We still need to compare it with what the executable actually evaluates.
