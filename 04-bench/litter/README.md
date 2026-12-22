# Saturday litter pick

Read the [organiser's brief](BRIEF.md) and [program](cleanup.gamma). The
[examples](scenarios.mjs) specify what a caller sees after each turn, which
calls reach the desk and phone service, and what the phone service saves.
They do not read the program, generated code or private state names.

## Reproduce

Use Node 24.3 or newer in the 24 series and a built Gamma CLI. From the
checkout root, if necessary, run `npm run build:compiler` with Rust installed.
Then run `export PATH="$PWD/compiler/bin:$PATH"` at the root and change into
this folder. No packages or network service are needed.

```sh
gamma check cleanup.gamma
node experiment.mjs
node experiment.mjs --export ../litter-inputs
```

The first script run builds and exercises every case, compares the full
manifest byte for byte, and prints its SHA-256. The export command needs
a new directory. It writes only `baseline.gamma` and `h01.gamma` through
`h18.gamma`. Keep [the manifest](manifest.json), [edits](edits.mjs) and
examples away from anyone rating the programs blind. One edit is in the
[phone adapter](adapters.mjs) alone. Its exported Gamma bytes match the
baseline. Rate that case separately when measuring source comparisons.

## How the observations work

The initial freeze used `node experiment.mjs --record > manifest.json`.
The seed in `edits.mjs` fixes the order by sorting the SHA-256 digests of
the seed, a newline and each edit name. Each edit replaces one unique
span of the original file. The compiler receives only the Gamma program.
The script builds fresh bindings in a temporary directory and removes it
after the run.

Each case runs 256 scenarios. Two close and reopen the file-backed SQLite
client. In one, the phone adapter saves a text in a second SQLite database
and throws before replying. The next client recovers the pending request.
The other scenarios get fresh in-memory SQLite databases. The caller drives
one turn at a time and gives outstanding work up to three extra turns at
the end. Timeouts are explicit provider replies. Nothing contacts a phone.

We check both routes for every count from 1 through 120. Separate examples
cover zero, invalid counts, missing data, repeated and mistimed choices,
cancellations, failed texts, lost replies and reopening. The script hashes
all 1,274 observations per case and saves the first difference for each of
the board, requests, recipient rows and errors. A difference is a concrete
example. Agreement covers only these scenarios, two sets of contact details
and the observations in the brief. It does not establish equivalence for
other schedules, process failures or real providers.

## First reading at `0aa5f9a`

An agent wrote the application and independent examples from the programming
guides, then sealed the manifest before seeing a review. The original and
18 variants ran through 4,864 SQLite scenarios. A clean rerun reproduced
the manifest byte for byte. The compiler received only the source.

Two other agents read the organiser's brief and anonymous short reports.
They had no source, earlier version, labels or trace oracle. [The saved
reports and judgments](0aa5f9a.json) preserve what they saw and how they
voted. Both flagged the repeated send after restart, cancellation after
handoff and the swapped phone fields. Both left every other case open.
Every single-file review exited successfully.

| Change to the program | Scenarios differing from the brief | Flagged by either reader |
|---|---:|---|
| h01 resend after restart | 1 | Yes |
| h02 allow late cancellation | 1 | Yes |
| h04 change the field calculation | 34 | No |
| h05 remember an early route choice | 1 | No |
| h07 display a refused text as sent | 1 | No |
| h08 round pairs down | 64 | No |
| h10 swap two phone arguments | 248 | Yes |
| h11 swap the site and date at the desk | 255 | No |
| h13 clear the team count after uncertainty | 3 | No |
| h16 require at least two volunteers | 2 | No |

**Fifteen reports were identical.** That group includes the seven missed
Gamma changes, all seven matching rewrites and h03. No reader can separate
them from this text alone. The report proves the number of teams cannot
exceed the number of volunteers. Every incorrect calculation here obeys
that bound.

In [pair comparisons](compare.py) with the original, all ten Gamma
departures were marked changed. Five of the seven matching rewrites
got proofs. Naming the chosen route h14 remained unverified. The explicit
stay in h17 changed a progress assumption and drew review. Its handler
counts an input that the original ignores.

The host-only h03 saved an extra team at the phone service in 246
scenarios. No Gamma source changed. Fresh Gamma decisions were correctly
reported preserved. The recipient rows were visible to the organiser's
test alone. A second call to the adapter need not yield a second text.

### Repeat the reading

In this directory run

```sh
python3 -B collect.py new-study
python3 -B compare.py new-pairs
python3 -B score.py
```

[Collection](collect.py) puts the anonymous reports and brief in
`new-study/packet`. A blind reader sees only that directory. Ask whether
the text establishes a violation, supports the brief or leaves it
unsettled. Avoid inferring intent from other versions or their ordering.
The [scorer](score.py) checks the archived report bytes and votes against
the sealed labels. The first two commands measure the installed compiler.
The third scores the archive by default. These judgments do not measure
human review time.

## Second reading at `8e06e09`

Run `python3 -B score.py 8e06e09.json` here. The [archive](8e06e09.json)
includes the short reports, votes, reasons and comparisons. The organiser's
brief, programs and tests are unchanged. Two fresh agents saw only the
brief and anonymous reports. They could use facts about each program
to check it against the brief. They had no source or earlier version.

Both flagged **all ten** Gamma departures. With nine volunteers in
the field, one computed rule gives two teams. The brief requires three.
The reports also expose the saved early choice, a lookup with reversed
fields and a board that says **Text sent** after refusal. Every one-file
command still exited zero. Gamma can show what it will do. The organiser
supplies the reason that behaviour is wrong.

Both readers left eight cases open. Those reports have identical bytes.
Seven variants matched all scenarios. The eighth changed only the phone
adapter. Neither reader certified compliance. A bound on queued requests
alone says little about redelivery, and the reports leave gaps around
cancellation before handoff. Comparing the source with the original
exposed all ten departures and proved six of the seven matching rewrites.

These are fresh readers on a familiar problem. We had seen the failures
before improving the checks. The first reading remains the test of how
well the earlier tools transferred to this application.

## Naming the route

In h14 the organiser still chooses the same route. The code names
`route.narrow` before calling `teamCount`. Gamma now proves that edit
preserves fresh decisions in either direction. This raises the number
of proved matching rewrites from five to six. The remaining edit h17
makes a previously ignored choice count as a handled event. Both runs
show the same screen, but the progress argument has a new assumption
about how many such choices arrive.

From this directory run
`node --test ../automatic/helper-arguments.test.mjs` to compare both
versions and execute every admitted count with both routes on SQLite.
The [controls](../automatic/helper-arguments.test.mjs) change operands,
reuse a variable name, and add an evaluated division that can fail.

## Does the phone save the queued count?

After `npm ci` and `npm run build:compiler` at the repository root, run

```sh
node --test 04-bench/litter/phone-copy.test.mjs
GAMMA_PHONE_SWEEP=1 node --test 04-bench/litter/phone-copy.test.mjs
node 04-bench/litter/phone-replay.mjs
```

[The test](phone-copy.test.mjs) takes the start, a desk reply and a
route choice from `gamma recover`. It uses the [delivery observer](../delivery-audit/capture.mjs)
and the actual SQLite adapters. With the generated input, both versions
queue 50 teams. Both have identical local histories. The phone saves 50
in one and 51 in the other.

[The check](phone-copy.mjs) makes one explicit promise. When this call
leaves a row, `messages.teams` must equal the queued `Phone.text.teams`.
The test owns a fresh database per run and trusts the association with
this caller. It takes separate read-only snapshots before and after,
including after a lost reply and restart. Missing evidence, an empty result,
an old row, repeated requests or multiple rows leave the comparison
inconclusive. A matching copy could preserve a miscalculation. A shared
recipient would need independent attribution.

The sweep varies the positive count, route and five provider behaviours.
It finds 720 changed saves and 480 pairs without a visible save. The
[replay](phone-replay.mjs) runs all 4,864 original scenarios, consulting
the frozen results only after recording the comparisons. It finds 4,424
matches and 246 differences, all in h03. There are 155 runs without a
call, 38 without a visible commit and one with two calls and two rows.

## How many teams?

For nine people, the path needs five teams and the field needs three.
The first report proved the team count never exceeded the volunteer
count. Even zero teams for nine volunteers satisfies that inequality.

`gamma review cleanup.gamma --brief` now gives the formula for each
choice. It also proves the saved number comes from the last handled
`Desk.count::SignedUp` in a fresh run. [Removing that explanation is a
test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/round-law.test.mjs) when another path changes the
number. The formulas still concern successfully queued messages.

With Node 24, a built compiler, the workspace packages and Z3 on the
path, run `node round-replay.mjs` here. The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/litter/round-replay.mjs)
looks at all 19 programs and an extra shifted division. It rechecks
the 20 solver files, 122 SQLite examples and 4,798 generated requests.
Of the 120 possible positive counts, h04 loses a team on 30 field
choices and h08 on 60 path choices. Nine volunteers give two teams
on the field in h04. Five give two on the path in h08. Both calculations
still obey the old bound. The organiser decides how a partial team works.

## Which site?

With the same prerequisites as the team count check, run
`gamma review cleanup.gamma --brief` here. In the original, the desk
request gets the site from `start.site` and the date from `start.date`.
In h11 the [short report](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/launch-fields.mjs)
shows `site ← start.date, date ← start.site`. The phone still gets the
original site and date. In h10 the desk gets the correct pair and the
phone gets `to ← start.site, site ← start.captain`. All three values
are strings. The organiser supplies the meaning of each field.

[Rail tickets](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/launch-fields.test.mjs) test the same check
on a search and a booking with different names for corresponding fields.

## After the text

In h13 the board shows zero when the phone times out or the reply
is lost in a restart. The other two answers keep the number that
was sent. With the same prerequisites as the team count check,
run `node --test ../automatic/display-carry.test.mjs`. It checks
the [public reads](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-screen-keep-the-queued-amount)
for both outcomes, reopening the database for an uncertain write.

In the original, choices and cancellations while waiting for the phone
leave the number untouched. That remains true when an explicit handler
stays in place in h17. The progress assumption can still change.
A second request, a caller exit or deferral leaves this check open
in h01, h02 and h05 respectively.

## Choosing too soon

With the same prerequisites as the team count check, run
`node --test ../automatic/early-input-review.test.mjs` here. The
[paired execution](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-if-the-choice-arrives-too-soon)
picks the route before or after a desk answer of one volunteer.
The original ignores an early choice. In h05, `defer Choose` saves
the input. When the desk replies, the same commit uses that choice
and queues a text. At this point there is no phone call yet. Only
the organiser can tell whether the app should remember the choice.

## Is cancellation still possible?

The [caller table](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-organiser-still-cancel)
proves both early cancellations stop before any write. Once the
choice commits while choosing, the only write is already queued.
The board ignores a cancellation during texting. Run
`../../compiler/bin/gamma review cleanup.gamma --brief` here.

For [one recovery owner](../automatic/handoff/README.md#can-a-restart-send-the-same-text-twice),
that one queued write can start at most one phone call across restarts
of the same SQLite history. A call can still save two messages.

## One volunteer

The normal board shows **Choose route** for one through 120 volunteers.
In h16 it shows **No volunteers** for one and starts offering a choice
at two. In h07 a refusal gives **Text sent**. In h01 an uncertain reply
sends another text request and returns to **Texting**. With the same
prerequisites as the team count check, run
`node --test ../automatic/reply-table.test.mjs` here.

The [table](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-does-the-screen-say-after-each-reply)
covers successful reads after committed replies. It stays open for
h05. An early choice can replay in the same transaction and leave
the caller looking at a different screen. The separate experiment
on early inputs shows that execution.
