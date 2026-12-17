# Which submission supplied the witness?

17 December 2026

The [new depot exercise](../04-bench/depot/README.md#which-vote-did-four-readers-miss) separates three kinds of evidence. An automatic comparison with the previous program found fourteen behavior changes. It also proved four matching rewrites and left two open. In a review of one file, no prior program says which changes to look for.

Two AI readers of the short report independently flagged two of fourteen departures. Eight departures and all six matching rewrites shared one identical summary. Two other readers got the long reports from the same executable and each caught thirteen. Nobody flagged a matching version or vouched for one as a whole. This measures a narrow reporting task. It says nothing about the speed or accuracy of real human reviewers.

One faulty program was indistinguishable even in the long output. On the third vote it credited the first counter when the second counter agreed. The compiler traced the witness to a badge entered on a scanner. The report still lacked the assignment of the second vote and the choice between the first and second badges.

I froze both sets of votes and reran `python3 -B 04-bench/depot/review.py` with and without `full`. [Independent history observations](../04-bench/depot/observations.json) determine the score. Next check both the choice of counter and whether the outgoing quantity belongs to that same vote.
