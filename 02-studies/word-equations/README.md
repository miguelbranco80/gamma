# Does a formatter preserve both arguments?

A minimal string problem has two inputs `x` and `y`. An independent description
of its result is `"after:" ++ x ++ "," ++ y`. The [SMT-LIB probe](formatter.smt2)
asks for a disagreement between this description and four implementations.
A fifth query asks whether two different pairs can have the same output.

## Run

Z3 4.16.0 was used locally. No Gamma build or network access is needed.

```sh
z3 -version
z3 02-studies/word-equations/formatter.smt2
```

Each query has a three-second solver limit. `sat` means there is a witness,
`unsat` excludes one in the stated theory and `unknown` settles neither.
The solver can choose different witnesses on other versions.

| Question | Observed | Explanation |
| --- | --- | --- |
| Can moving parentheses and inserting an empty string change the text? | `unsat` | Both expressions concatenate the same sequence. |
| Can dropping the second of two equal strings change the text? | `sat` | `x = y = "!0!"` is one witness. Even the separator matters. |
| Can an exceptional case for `"9e3A"` reverse the order? | `sat` | Set `x` to that string and `y` to the empty string. |
| Can copying `x` twice change the text if that branch requires `x = y`? | `unsat` | This equality uses a fact about the path. |
| Is the original pair ambiguous given its text? | `sat` | `(",", "")` and `("", ",")` both produce `"after:,,"`. |

Matching a specification and identifying an input uniquely are independent
properties. A system that also carries an operation identifier can use that
identifier to disambiguate records.

## Three forms of evidence

[Christensen, Møller and Schwartzbach](https://cs.au.dk/~amoeller/papers/strings/strings.pdf)
(sections 3–4) translate string operations and joins into a graph and then
a grammar. An upper bound on the possible outputs of an expression can
establish membership in a language. A language of the form `after:.*,.*` would allow a swap. Preserving the relationship between particular
input variables and their positions in the output is a different question.

[Kildall](https://haoxintu.github.io/files/1-A%20Unified%20Approach%20to%20Global%20Program%20Optimization.pdf)
defines a graph analysis where facts at an entry depend on facts from
predecessors. Consider tracking a fact such as “the first field is the
first string received in the review.” A join can keep that fact if every
incoming route has it. A conflicting assignment on a loop can invalidate
a fact inferred on the first visit. A conservative rejection can also
include an infeasible route. Equality with an exact solution over paths
needs stronger hypotheses about the transfer functions.

[Proof by reflection](https://www.cs.cornell.edu/courses/cs6115/2024fa/lectures/lec16_reflection.html)
includes a monoid simplifier. For concatenation, compare two flattened lists
of literals and input symbols. Prove once that evaluating the flattened
form preserves the value for any assignment. This treats empty literals and
reassociation cleanly. The fourth query demonstrates a limit of checking
each branch by itself. Under arbitrary assignments the two branches differ.

The [SMT-LIB theory](https://smt-lib.org/theories-UnicodeStrings.shtml) gives
`str.++` its string semantics. [Z3's guide](https://microsoft.github.io/z3guide/docs/theories/Strings/)
describes limits of the solver. These queries involve ASCII literals and
concatenation. Moving to indexing, string length or Unicode conversions
requires care about the representation in each runtime. The inputs here are
handwritten equations. The run checks neither their extraction from application
code nor the order in which effects occur.
