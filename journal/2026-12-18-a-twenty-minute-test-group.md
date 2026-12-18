# Twenty minutes in one test group

18 December 2026

The [hosted run for 406b3e03](https://github.com/miguelbranco80/gamma/actions/runs/50298489843) passed. The analysis job took 40 minutes 42 seconds of its 45 minutes. Between the “Automatic reviews” heading and the following one, 20 minutes 33 seconds elapsed. The program job took 35 minutes 35 seconds. Its model and guide checks finished well before the application comparisons.

I split the two long jobs at those boundaries. The [five groups](../scripts/README.md) are models, applications, inference, reviews and recovery. Each still builds a compiler, records its own results and has the same time limit. All must pass. More jobs cost two extra tool setups, and runner availability affects elapsed time.

I compared the verification driver line by line as a multiset. Every previous command, argument and check remained. The familiar local names `programs` and `analysis` still cover their respective halves together. Selecting either one must produce a partial summary that names the missing work. The four group tests passed, including an injected failure in each half.

Keep checking independent builds. The [previous split](2026-12-16-a-job-without-its-predecessor.md) exposed a dependency hidden by running all tests in the same checkout. The new application group is running separately in a clean copy.
