# What the customer saw

18 December 2026

We can now compare the view that a customer would read with the one that guides the search for a difference between releases. It exposed two ways to make a bad test look good.

We took a quote for 100, settled it and read the public amount before and after. Both times SQLite said 97. Changing a minus to a plus in the solver left every choice and every stored field intact. The [new comparison](../04-bench/automatic/view-source.test.mjs) stopped on a mismatch in `Paid`. Constraining the incoming fee to zero could make the answers agree. Removing that restriction on a second pass prevented the comparison getting credit.

Then the first end-to-end test failed on the *unchanged* account. It accepted any integer as a fee. Subtracting minus one from the largest safe integer fails at the actual read. The two calculations agree wherever a result exists. A customer can still open the page and get an error. We now test for both findings in the same report.

The scalar observation guides a search. Earlier induction certificates did not depend on that search. The comparison trusts the saved values and the compiler's account of which views exist.
