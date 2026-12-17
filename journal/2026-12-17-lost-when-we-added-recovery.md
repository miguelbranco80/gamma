# Which mistakes disappeared when we tested restart?

17 December 2026

Two fresh AI readers each caught all eleven departures in the [radio station](../04-bench/aircheck/README.md#second-reading-at-2aff719), up from four. Both left all seven matching edits open. They saw only the brief and the short reviews from `2aff719`. We tuned on this program, so the improvement says what the tool can show here. It leaves the question of generalizing to a new application open.

Take the edit that lets one DJ clear a live excerpt. A producer can replace the stored DJ while the screen still says a second signature is required. Both readers reconstructed the three signatures from the new decision sequence. The one-file verdict remains `ANALYZED`. The brief supplied the meaning of two distinct eligible DJs.

We archived [all three modes](../04-bench/aircheck/2aff719.json) separately. The ordinary short review went from eight distinct reports to seventeen with no group mixing departures and matches. With `--recover` it still put the same six mistakes and five matching edits together. The eight-line selection loses the entire sign-off sequence when recovery takes two lines. Neither reader saw that version.

The 342 SQLite traces still reproduce exactly, including 33 differing histories. Both independent host changes broke an example. The verification suite now runs those checks from the repository root.
