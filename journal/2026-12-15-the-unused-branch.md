# An unused branch in a verified counter

The maximum payment count is five. Does that tell us whether the generated
counter could distinguish a sixth request? In the owner model I changed the
saturated result of incrementing a saved five from six back to five. TLC
finished successfully with 702 states. After replacing the fingerprint IDs
with their state contents, all 1,498 labelled edges matched, including
multiplicities. This application correctly stops before it uses that case.

The new [arithmetic gate](../04-bench/counter-proofs/README.md#can-the-generated-counter-handle-a-sixth-request)
reads the actual numerals from both emitted counter functions and both
polarities of the attempt guard. Lean rejected the altered update. Moving
the retry threshold one step earlier also failed. Changing the increment
at only one of three payment sites failed extraction.

The distinction matters for the division of work. A complete check of the
finite program can leave a defect in a reusable operation untouched. Proving
the operation on arbitrary inputs covers that gap. It still leaves the
choice of operation, the association of its arguments and the translation
into Lean to be checked separately. The end-to-end application tests stay
in CI.
