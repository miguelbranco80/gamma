# One confirmation or two?

16 December 2026

The [two-read experiment](../04-bench/auto-holdout/checklist.gamma) suggested a weakness in the way we described a successful path. If the implementation accidentally cleared a person after just one of two confirmations, every path still required the very same event. Saying “requires Listed” would be true and incomplete.

The [analysis](../compiler/src/verify/coverage/automatic/history.rs) now computes a minimum for each handled event at each reached snapshot. For a new request or a terminal, include the handler that leads there. A minimum of two means that two handling steps are necessary in the model. Both steps might still concern the same person or job. Different minima can occur on different paths. The language has made no claim about what the right number should be.

I checked the algorithm against all 19,683 three-state graphs with an absent edge, a free edge or a charged edge between each pair. Another [dispatch example](../04-bench/automatic/history.test.mjs) has a reset loop and needs two confirmations before sending a command. One edit skips straight to dispatch. Verification on each release reports its minimum. Comparing the releases says that it fell from two to one for both the request and completion.

This is a more useful question to put to a maintainer than asking them in advance to formalize every prerequisite.
