# What to try first

The old front page described an extensive verification suite before a reader had a program to change. The six [first-use trials](../04-bench/exp6-first-use/README.md) suggest a better order. First let someone recover a real record, then let them make a mistake. Make it easy to choose a task or a machine for the next program. The [full setup](../scripts/README.md) has its own page.

In a fresh directory whose name contained a space, I built the compiler from a source archive in 3.98 seconds on this machine. Neither the checkout nor either new app had installed packages. Both pairs of starter tests passed. The help example reported a missing reply, recovered its label and declined cancellation after completion. A test now executes the JSON lines from the [CLI help](../compiler/src/usage.rs).

There is a real cost to depending on more tools. One [hosted job](https://github.com/miguelbranco80/gamma/actions/runs/49301561236) received HTTP 403 fetching TLC. It stopped before checking any program. The downloader now uses bounded retries, checks the same pinned digest and still accepts an offline archive. I downloaded the release again and compared its bytes with the earlier verified copy.

The remaining adoption question is whether a human can read the failed change, understand the boundary of the guarantee and make a correct repair. Agent timings cannot answer that question.
