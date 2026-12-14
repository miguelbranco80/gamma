# A name changed while compiling

A payment adapter can compare every field correctly and still be given the wrong name before it starts. I built a Gamma helper containing `Zürich → 東京 💶`. The generated TypeScript contained the bytes of the original string interpreted as separate characters. Removing whitespace before a quoted Japanese city made the compiler panic instead. The punctuation scanner had sliced a UTF-8 character in half while looking ahead for an operator.

The [lexer](../compiler/src/parser.rs) now takes a whole character at a time in strings and looks ahead without slicing across character boundaries. Unknown escapes produce a diagnostic instead of silently dropping the backslash. The TypeScript generator quotes the resulting text using the same escaping routine as the JSON reporter.

The [CLI test](../04-bench/verify-cli.test.mjs) exercises the actual compiler with a Unicode filename, combines strings with quotes, tabs and newlines, and reopens the saved value through a compiled client. It checks that two visually similar key spellings with different code points stay distinct. Gamma preserves the supplied representation. A host that wants another identity policy must choose it before creating a ticket.

The distinction matters for replay. Normalizing the saved operation differently on restart could send the same customer to a different ticket. Preserving exact values here keeps that decision with the caller.
