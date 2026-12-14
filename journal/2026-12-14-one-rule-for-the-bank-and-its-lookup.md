# One rule for the bank and its lookup

The previous experiment could demonstrate a fault, but a developer starting another program still had to copy a script. I moved the comparison into [the runtime](../runtime/src/outcome.ts) and exposed [an offline command](../compiler/README.md#checking-an-archived-history). A rule describes the intended write, the lookup and the caller's confirmation. It can use any JSON record for the request. The stored instruction supplies the inputs. The recipient supplies the receipt.

One deliberate choice is to wrap both methods together. A developer who checked only the first positive answer could lose that refusal on restart through an unchecked lookup. The [runtime tests](../runtime/tests/outcome.test.ts) exercise both paths, including a handoff of the order to another operation while the call is outstanding. The wrapper takes an independent copy before sending and checks ownership again on return.

The archive check has four outcomes. A missing result or partial statement cannot establish a match. A known duplicate still fails in an incomplete statement. An input error has its own exit code. The example ID in the history is deliberately absent from the examples in the rule. A live debit is judged against its real authorization.

This solves the comparison and the integration hook. The remaining pre-deployment work is to connect the same rule to the actual generated client and model checking.
