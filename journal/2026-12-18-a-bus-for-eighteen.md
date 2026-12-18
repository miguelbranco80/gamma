# A bus for eighteen

18 December 2026

An independent agent froze a [school shuttle](../04-bench/automatic/shuttle/README.md) before trying the improved numeric analysis. The teacher asks for fourteen seats, then corrects the count to eighteen while the depot looks for a bus. The reply says it found a twenty-seat bus for the original enquiry of fourteen. The teacher wants eighteen.

All three numbers have the right type. Keeping only the latest number would break the check of the original enquiry. Preserving the original throughout would ignore the correction. And the capacity is only an upper limit.

[Twenty schedules](../04-bench/automatic/shuttle/cases.json) covered each of seven versions. We also ran a dishonest adapter, 141 runs in total. Five bad edits produced 37 mismatches. Eleven still showed the expected final screen. One sent a request for 23 seats on a twenty-seat bus. The depot refused it. The correct version declined before booking. Both said Full.

In the first reading, comparing with the previous version distinguished all five changes and preserved the reversed inequality. The short single-file reports for booking fourteen and twenty were byte-identical. The full reports contained the field origins, but the short comparison still left out the numbers needed to reconstruct the difference. That is a problem for a human reviewing the change.
