# A radio desk we had never seen

16 December 2026

A separate author picked a community radio desk and wrote a small [playout service](../04-bench/auto-holdout/radio/README.md) from the language guidance. They could compile their code and exercise its public interface. They withheld the expected outcomes, adapters and classification until the first review runs finished. We gave the CLI only a source, then a source with process loss, then two sources.

The release check flagged all eight errors and one of three deliberate policy changes. It proved two equivalent rewrites and left three open. The one-file check stopped one error. Even that needs a careful reading. The owner wanted no new command at air time. Gamma discovered that adding a second could overflow the integer clock. Both observations are useful. They answer different questions.

In a [separate host control](../04-bench/auto-holdout/radio/exercise.mjs) the console stored an extra second of audio and returned the expected cue. Reading the panel would never catch it. An independent reader of the stored playlist did.

The two policy misses and three open refactors are a good way to see where the automatic checks need work. Comparing the choice between two offers requires looking through optional saved records. Proving some innocuous changes requires tracking full record inputs and when scoring code can fail. The [first scores](../04-bench/auto-holdout/radio/first.json) stay frozen.
