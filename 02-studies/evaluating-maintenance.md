# How much of an editing task does a checker help with?

13 December 2026. Four empirical studies measure different failure modes. Their units matter when a change can preserve runtime behavior while breaking a check or change behavior while preserving the type.

## Humans doing bounded maintenance tasks

[Kleinschmager et al., ICPC 2012](https://pleiad.dcc.uchile.cl/papers/2012/kleinschmagerAl-icpc2012.pdf) compared maintaining similar code in Java and Groovy. Participants worked with both languages and the groups started in different orders. The study separates using unfamiliar classes, fixing type mistakes and fixing semantic errors. The advantage for static types did not carry over to the semantic errors. Familiarity with Java, the specific tasks and the programming environment limit generalization. This study says little about how linearity or a sufficiently strong postcondition would affect the third category. A postcondition can make a previously semantic error a checkable one.

## Agents maintaining their own changes

[Multi-step SWE, §§1–3](https://arxiv.org/pdf/2611.07166) gives each later task the actual preceding submission. This makes consequences of earlier design decisions visible. A hard last task can also depress success independently of history. The benchmark aligns task descriptions and graders with existing sources of truth, addressing the risk of grading an unstated implementation detail.

[SWE-CI, §§3–4](https://arxiv.org/pdf/2603.03823) tracks changes in test results across repeated rounds. A count of regressions catches a temporary breakage even if the final round repairs it. Passing a test for the first time and preserving a test that already passed answer different questions. A disappearing test or a weak assertion can conceal a regression in the behavior it was supposed to cover.

[SWE-Maintain, Pan et al.](https://arxiv.org/pdf/2610.14768) compares the same later task after a developer's preceding changes and after an agent's. Across 1,996 paired events, the reported average disadvantage after agent edits was 5.6 percentage points for the later task and 14 points when earlier tests also had to pass. In the subset that inherited passing tests and an unsolved task the estimate was +2.7 points, with a confidence interval spanning zero. The subset is selected, so this is insufficient evidence that repairing all earlier failures would erase the entire difference. It does illustrate how easily an inherited failure can be counted repeatedly.

The three agent studies are preprints. None compares Gamma to a TypeScript library.

## Three distinct observations

Suppose extracting a helper in release two leaves all externally observed outputs unchanged but the generated model stops validating. If the model continues to fail in releases three and four, that is one newly introduced discrepancy and three affected releases. If the model had also failed before the edit, the fault would already belong to the starting conditions. And if an old, suspended job can no longer complete while fresh jobs do, a source-only test can miss the entire problem.

These observations have different denominators. A successful build concerns one submission. A preserved result concerns one old input or history. A false alarm concerns a specific claimed property and needs independent evidence of what the program did. None directly measures how long a reviewer took to understand the change.
