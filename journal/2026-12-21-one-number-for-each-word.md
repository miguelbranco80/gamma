# One number for each word

The compiler used to compile decisions twice when review needed the public answer. One run added the view expressions. Adding a word such as a display label could then change the integer representing an existing constant. We guarded against mixing the two outputs by saving two sets of certificates and testing their identities.

There is no reason to renumber the same program twice. The normal [decision walk](../compiler/src/refine/scalar/induction.rs) now calculates the public expressions at the commit where their inputs are available. It keeps one table of words. I removed the separate compiler command and the branch that wrote alternate guard and assignment certificates.

Agreement between the saved values and the public answer remains a separate question. A [second reader](../compiler/bin/model/view-source.mjs) checks each view expression. Swapping a fee and a gross amount in the projection still stops review. The [old example with two numberings](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/receipt-study/view-certificates.test.mjs) now requires identical handlers, solver text and words. It replaces each source certificate with the other and checks that the displayed claim loses its evidence. The 62 focused tests passed. These checks still rely on the declared public view matching what the host chooses to show.
