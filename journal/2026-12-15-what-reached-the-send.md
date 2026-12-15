# What reached the send

A helper in isolation can be correct while its caller supplies the two arguments in reverse. An example at the send can also be correct while an untested branch passes something else. The [forwarding pass](../compiler/src/verify/forward.rs) has a useful starting point for both problems. It already follows an argument from one decision to the next and requires agreement on every incoming route.

I extended the facts it can keep. A path can start at an event or reply payload. Field selection and local helpers can carry that path to a send. Literal strings and the grouping of additions survive too. The result is visible in `outcomes/origins.json`. In the two [Pi](../04-bench/exp7-pi/proposal.gamma) sends, both text expressions contain `Tools.review::Checked.first` followed by `Tools.review::Checked.second`. Reversing a field or using a different result for equal items is visible to this analysis.

Expansion has a budget. A recursive helper stops producing a fact instead of making the verifier recurse forever. A missing fact can block a required argument copy. The expression tree alone cannot establish that a particular reply belongs to this approval, or that its text is what the owner wanted. Those obligations still require independent input.
