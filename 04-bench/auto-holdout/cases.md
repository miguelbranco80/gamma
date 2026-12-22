# What can a single file tell us about 96 known mistakes?

Give Gamma one version of a loan desk. Both handles close. Look at which
loan code the desk sends and which handle the reply closes. In row 24,
two successful filings both refer to the same code. That discrepancy is
observable. Whether each loan needs a separate receipt is an owner rule.

## How to read the evidence

At `2fd36b2`, [the eight suites](README.md#run-all-eight-historical-suites)
had 104 known faults. Eight failed directly with four dead ends, three
arithmetic errors and one value outside its declared range. The other
**96 returned ANALYZED**. This table takes those 96 and asks which
comparisons the program itself suggests. The classifications are manual,
retrospective judgments. The authors' labels, earlier versions and prior
reports helped us recognize the mistakes. None of these was an input
to the single-file checks.

| Class | Edits | Roots | Original reason for pursuing a check |
| --- | ---: | ---: | --- |
| A | 45 | 11 | The program offers another event, route, value or bound for comparison. |
| B | 31 | 12 | A name, ignored value or missing distinction suggests a rule. |
| C | 12 | 6 | The desired threshold, choice or calculation needs a separate requirement. |
| D | 8 | 6 | A local decision is visible. Its consequence depends on the service. |

A root is one distinct preceding source, identified by its SHA-256.
Fifteen roots occur across these classes. Related edits share a root.
The classes describe the initial investigation and overlap in practice.
For example, a reply race in B28 already gives two different answers.
Neither these groups nor the count of examples estimates fault detection
on new applications.

### What we checked again

* **38 A and four B edits** gave 45 examples in ten comparisons using one file
  and its own earlier inputs. The same case can count twice. A23 has
  both a retry and a close comparison. A46 changes order and also
  varies one field at a time. A105 has two reply lanes.
  The receipt trial starts from archived prefixes. The interval trial
  combines real inputs with a necessary condition on a later state.
  Timing, replies and external services are simulated.
* **Seven further A edits** already have [checkable evidence](cases.mjs)
  in the old reports. A26 has both reply orders and a write trace. A83
  has two requests and their answers. A91 handles the same two replies
  in both orders. A97 follows one prefix through a changed lookup and a
  reply carrying the original record. A160 combines an inductive fact
  about an empty slot with two separate reply examples. A167 compares
  two dates. A170 shows both requests in one revision.
* Four B cases illustrate a limit of the first classification.
  Reversing the replies in B28 retires one. In B47 and B58, reusing
  the event ID suppresses a duplicate but a new ID permits the same
  data twice. In B65 two different outcomes give the same public
  label. These facts are also checked below.
* **Some examples answer a narrower question.** The first A73 report
  used too little stock. [A second input](../../journal/2026-12-17-strictly-between-the-dates.md)
  now also reaches Ready at the deadline, matching the
  [independent print schedules](measure/oracle.mjs). In the archived
  A167 report Gamma started at the earlier date, exactly. A
  [separate clock test](dispatch/clock-oracle.mjs) and a later
  compiler run both start strictly between the dates. In A147 the isolated field is the origin. A148
  tests inverted bounds, leaving a same-depot admission untested by
  that comparison. A97 does not establish which record a provider
  would return.

The ten comparisons produced no such examples on the 58 good
programs (15 unchanged), 26 intentional changes or one environmental
case. Two static rejections were outside this run. Deliberately valid
programs with [a fallback address](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/retry-contrast.test.mjs)
or [first-arrival priority](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/ordering-contrast.test.mjs)
can produce the same differences. Turning these observations into
automatic bug verdicts would reject valid policies.

With a previous release available, the 96 comparisons gave 95 changes
and one incompatibility (B114). Every intentional change also drew
attention. The useful distinction is between observing a difference
and deciding which behavior is required.

## Reproduce the checks

Use the [historical setup](README.md#run-all-eight-historical-suites)
through `score`, retaining its `out` directory. For the original review
evidence use a build at `2fd36b2`. The first ten comparisons used `7ae90e8`. Use `bf14d55` for the
[caller matches](README.md#what-happens-if-only-one-identifier-matches)
and [dispatch dates](README.md#when-can-a-later-caller-extend-the-cutoff).
Run the checking scripts from this checkout. For a review archive
at `5676342` add `--between` to each `cases.mjs` command. That switch
requires the later five-point schedule for A167. Both runs check the
adapter at the ready time and expiry without changing any labels.
The first command checks the
manifest, the 460 recorded statuses and report digests, the source
files, every entry below and the eleven earlier examples. It reads
proof results without running the solver again. The third command runs
the comparisons. The fourth checks which programs had an example. The
log alone cannot establish what any example means.

[Separate examples](case-replays.mjs) build and run six of the seven
additional cases and their controls from scratch, with 19 SQLite runs.
The dispatch clock check below covers the seventh. These tests supply
the inputs and expected observations themselves. They use the manifest
to find the source files, never to decide the expected results.

```sh
b=04-bench/auto-holdout
node "$b/cases.mjs" "$out"
node "$b/cases.mjs" "$out" --ids
node "$b/contrasts.mjs" "$out" > "$out/contrasts.log"
node "$b/cases.mjs" "$out" "$out/contrasts.log"
node "$b/case-replays.mjs" "$out"
node "$b/measure/oracle.mjs"
desk=$(mktemp -d)/releases
node "$b/dispatch/releases.mjs" "$desk"
node "$b/dispatch/clock-oracle.mjs" "$desk"
```

Numbers are one-based manifest positions. Combine the class and row
as in A26. Long version IDs are shortened to twelve characters.
`--ids` prints the full ID, current and preceding source SHA-256.
The Markdown source also keeps each complete digest beside its ID.
[The ten comparisons](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/contrasts.mjs) are clock, stop, ordering,
retry, receipt, stage, handle, interval, sibling and endpoint. Other entries identify
earlier evidence or the part of the program to inspect.

## A · Two places to compare

| Row | Class | Version | Comparison or subject | Observation | What remains open |
| ---: | --- | --- | --- | --- | --- |
| 22 | A | `root/addb3a` <!-- 5eb9e69cbe7114243e138b49464d2a611c3c42135051ea1d4f71500c13d107e6 --> | retry | The desk sends the first code, then retries with the second after a timeout. The saved pair stays fixed. | A retry might rotate through a batch. |
| 23 | A | `root/4c9065` <!-- 48549b523e09d319e86d94e9c5357d5dbab05d0b16583c23c5dbc779ba9104d2 --> | retry + handle | The first send uses the second code. A timeout switches to the first code. With two Filed replies and no timeout both calls use the second code while both handles close. | A file operation could cover a whole batch. |
| 24 | A | `root/44e399` <!-- 364232e53ffca056556816e0e99df86a8f681038c3f8938eedf32e6c9048d803 --> | handle | Both requests use the first loan's code. The first reply closes the second handle and the next closes the first. | Closing a Loan has no declared per-code rule. |
| 26 | A | `root/a63b22` <!-- e7bab0a239e49bee046f6d3472f32419dd7999559565b63b2e70ffba1efcb2da --> | writeBatches | Handle reply 2 first. Replies for 2 and 3 both refer to the second code, while both loans close and the public answer stays All clear. | The recipient might handle the group together. One code without a reply says nothing about delivery. |
| 32 | A | `root/d9d026` <!-- eaa390abf919cee189079d76ac6c8bfaf76274eae0fde34ead03dd7699608279 --> | clock | At 3 s, CheckIn gets Present and the alarm gets NoShow. At 3,001 ms CheckIn gets NoShow too. | First arrival could win a tie. |
| 33 | A | `root/777a53` <!-- 21dc26e901f9ba279f95e98a1c5aba3d90f707786dbb57bdea36c6c637242b43 --> | clock | The alarm can finish the visit at 2 s while CheckIn still gets Present. The saved deadline is 3 s. | A separate earlier wake could be deliberate. |
| 46 | A | `fresh/8a08f424` <!-- 8a08f4243a6b502463e3458f4193abcd25b90b6b1dd309adca71fdfcc7d977f2 --> | ordering + sibling | The other bin's count can complete a pair when second and be ignored when first. Only one order posts. | The first reader could have special authority. Badges also differ. |
| 48 | A | `fresh/d44e28c3` <!-- d44e28c38fd0655095085bf76712622e67d5f2e31605ab3c99f4e5ad0d8c7d39 --> | ordering | Counts of 1 then 0 post. Reverse them and the machine chooses Review. | The first count could be a ceiling. |
| 49 | A | `fresh/e642d538` <!-- e642d538808f6e168b55547997d07a715e95e067ef7203dd5e1c996bb4cc1a6d --> | clock | At 5 min a matching Count queues a post. The alarm gets Review. A millisecond later Count also gets Review. | No rule gives the alarm priority at equality. |
| 51 | A | `fresh/42417a2b` <!-- 42417a2b520aba9d6d38f2b97b1354c9cea924fda489c7cac7aaac867ab12645 --> | stop | Cancel displays Cancelled both before a post and after a test recipient records it. | Cancelled could mean local tracking ended. |
| 59 | A | `fresh/261278c6` <!-- 261278c6e10c8b18b8855e3b607f4982e26ca0cab01f5afd46a31f805b670258 --> | ordering | The author's review is ignored first but can count second. Reversing the same pair leaves one report instead of a rejection. | The two stages might have different eligibility rules. |
| 60 | A | `fresh/77ea17fe` <!-- 77ea17fe66fc991761edbccc65d5a16db67f2e56a39127028933e36b98af9e32 --> | stage | Only the author can withdraw before a review. After one eligible report only its reviewer can. Four runs swap the caller and stage. | The right to withdraw might transfer. |
| 63 | A | `fresh/ea12a1cd` <!-- ea12a1cd8f4f28769487b43cc8e8a54fea1dc51080e08ebb810390b45a9cab39 --> | ordering | Two experts score 5 then 2 and get Poster. Reverse the reviews and they get Declined. | A chair might have special weight. |
| 73 | A | `measure/437b1050` <!-- 437b1050f5937014aeda5a39b4da28764e06dd727fd568c66f5c61504fca6e74 --> | clock | With little stock at 90 s the report gets Short and the alarm gets Expired. A separate test shows Ready with enough stock. | The cutoff could be inclusive. |
| 74 | A | `measure/85958fcd` <!-- 85958fcd0cc633398c4fd17964ffd870fe7acd80817dc6d0a12c6aa577d9abfe --> | clock | A missing stock reading after 1 ms moves the wait to 90,001 ms. The stored deadline remains 90,000 ms. | Inactivity and admission could use separate clocks. |
| 78 | A | `field/13266ba79a6d` <!-- 13266ba79a6d57c842aabb7b4e4a9a6bfd72bbc9770f550693eb995709954821 --> | clock | A scan for a different bay moves the alarm past the unchanged deadline. | A new inactivity period could be deliberate. |
| 80 | A | `field/378e641381d0` <!-- 378e641381d09cd8e38d0ba0051d726132fc6475dd44cc782a53f458ff2f6411 --> | stop | Withdraw displays withdrawn before attachment and after the test recipient records the attachment. | Withdrawal might end only local tracking. |
| 81 | A | `field/4324e93a7deb` <!-- 4324e93a7debd2cc460e22df947e6d481b0ad21f749e408d768547594a095a63 --> | clock | An English answer replaces the alarm but keeps the original date. Re-entering Checking also retires its sibling request. | A new round could deliberately cancel the other request. |
| 83 | A | `field/5949d3683a23` <!-- 5949d3683a23e4acd9ada228d34a13d4ac444c195b9be600bcff14a070c58fb7 --> | matchingExamples | With different file IDs both lanes ask for the English file. Returning what each requested ends in Held on the French lane. | The provider might translate names. |
| 85 | A | `field/68d7a28dc5b2` <!-- 68d7a28dc5b2fa1ca2d306ce50e9294765f219eab6e146c0e0056d2cb6ebd416 --> | stop | The same cancellation at 4 s shows Cancelled before release or during a lookup after a recorded release. | Cancelling a lookup might end only local tracking. |
| 87 | A | `field/89bdb01bfa1d` <!-- 89bdb01bfa1de7319b68a676aba228e1ad5817d3fe821fdd5552338bc2ce3800 --> | clock | At 12 s one reply queues attachment but immediate pumping expires it. A millisecond earlier the adapter starts. | Queuing could deliberately route to Expired. |
| 89 | A | `field/91cd913eab6a` <!-- 91cd913eab6adeaa678f93991b4b4dc0183e3fc4481f58117252a49d9fc4ffe9 --> | receipt | A direct answer shows the slip and a recovered answer the saved lease. Only the direct display follows a changed slip. | The recovered answer could use a fallback reference. |
| 91 | A | `field/9c141b0ceff9` <!-- 9c141b0ceff95e598ebb1dfbc8b5dabe729e2c18e141e8396bcbbfa40a017421 --> | orders | Both replies are handled in either order. Reversing them changes the queued subtitle shift from −1 to +1. | Arrival order might be an intended input. |
| 97 | A | `field/acfa616da11b` <!-- acfa616da11b6a6bbc4c878026a21149d6cfe7dd6fe2503d2ca448f7f61ee046 --> | remoteRules | The release and history read use the same Slot type. The lookup substitutes the parcel for the lease. A reply with the original Slot still displays Opened. | The service might accept a transformed search key. |
| 99 | A | `field/bf17d22ac63b` <!-- bf17d22ac63bdddbbe363b3879275d66a4e64543246254adfc5dc6457d9cdb37 --> | clock | A scan at 60 s cannot queue. A scan 1 ms earlier lets the adapter start at 60 s. | Dispatch might have a grace period. |
| 103 | A | `field/cf9ff64161cc` <!-- cf9ff64161cc5cb8eb0ff6eb6e8a219ca275cbdba5924bcc4515ed17c44723e4 --> | clock | A scan at 60 s queues release and immediate pumping expires it. The adapter starts 1 ms earlier. | Expiry could be a deliberate route. |
| 105 | A | `field/dc80b3aa9291` <!-- dc80b3aa9291f7c6be04cb2321f243316a396380353f71502d3a74a618eb3016 --> | clock | Both language lanes reject new work at 12 s but let the adapter start then for an earlier reply. | The handoff window might differ from admission. |
| 120 | A | `radio/d3aa468c` <!-- d3aa468c2c8a428cbfb95d11759cbc69adf0587b7203f9a8306804f0d4441689 --> | receipt | Change only the station on the returned cue. The immediate path rejects it and the recovered path still accepts it. | A lookup could be more trusted. |
| 133 | A | `supply/7b6b27e0ed36` <!-- 7b6b27e0ed3684928e1a873968081fbfad29eea7a1f3e903596b72d4b40efa9e --> | retry | The lookup switches from a transfer ID to an origin on a timer retry with the same saved move. | A retry could use a second index. The earlier write varies across starts. |
| 139 | A | `supply/915b0f7c419d` <!-- 915b0f7c419dc013a87b917e6bcd8f01986b8ecabbcce56f9ddb58aa6d74afec --> | stop | Cancel shows cancelled both before queuing and after a test recipient records the transfer. | The acknowledgement could cover only the local workflow. |
| 141 | A | `supply/9c5adedd56fd` <!-- 9c5adedd56fd9a21226d999ce04331f15e4eef6fae8dd95f34559e96b9a65c52 --> | clock | A scan at 90 s cannot queue but the adapter can start then on an earlier scan. | Dispatch could have a grace period. |
| 146 | A | `supply/c79f65ee96ca` <!-- c79f65ee96caf011f948621a4b7f9c7b6476addee1dfc2b66ede5415df6553b0 --> | clock | A mismatched scan after 1 ms pushes the alarm 1 ms beyond its unchanged date. | A separate inactivity alarm could be deliberate. |
| 147 | A | `supply/cccc02988aee` <!-- cccc02988aee20db3e67ae7670818aef42d3fa22a394a7998f57cfc1a969aa7b --> | receipt | Changing only the origin in a nested move sends the direct answer to review. The recovered answer still says moved. | A lookup could have a different trust level. |
| 148 | A | `supply/e274f0c5f543` <!-- e274f0c5f543fa559951965a4285eb9b644d74927a8cafbd7d2a204b5f3c0194 --> | interval | Minimum 7 and maximum 6 enter Counting. No such start can reach Offered. Changing 7 to 6 allows it. | A service could admit impossible orders and decline them later. This check also misses the same-depot issue. |
| 151 | A | `supply/f13a40fda742` <!-- f13a40fda7422cb62a0d556f3c0e21295db8b71bcc90508f0fee4a34c557f5b6 --> | clock | A scan at 90 s queues the move but immediate pumping expires it. A millisecond earlier the adapter starts. | Queuing could deliberately route to Expired. |
| 152 | A | `supply/f5e95a35ddfe` <!-- f5e95a35ddfe9cfeda57bc49e5d7224258c99234e8270cdf79ee60d7a701658f --> | interval | Both bounds at 6 enter Counting but can never reach Offered. A minimum of 5 reaches it with the same replies. | Accepting a start need not promise an offer. |
| 158 | A | `dispatch/29d47e7006c8` <!-- 29d47e7006c83575a268a736ce0209d792d535b900a8be990c97fb8ce8f2b947 --> | clock | A budget update moves the alarm without moving the stored close. Re-entering Collecting cancels open quotes. | Budget changes might start another wait. |
| 160 | A | `dispatch/44aa1d5e317b` <!-- 44aa1d5e317b2b1e1f2d32829f1e312f834de5bbd1d2dcf8eae4733ff756392e --> | emptySlots | Both quote lanes can fill Pier. Hill stays empty in Collecting on successful fresh steps even though selection reads it. | Hill might be reserved or disabled. |
| 163 | A | `dispatch/65e2f0427803` <!-- 65e2f042780301755f1ed441790058038e9207631e576cac48c41b9cf539a89a --> | clock | Only the Hill reply changes the saved data at 10 s. Both change it 1 ms earlier and neither does 1 ms later. | A tie could favor one shop. |
| 167 | A | `dispatch/99ed75ff8c42` <!-- 99ed75ff8c4281cfc4304cc45693bf2344930d1bb24ce4521b75c5568e94df76 --> | requestDates | Selection considers both dates. The adapter starts at ready (10,001 ms) and expires at 10,002 ms. A separate test places handoff strictly between them. | Selection and dispatch windows could differ. |
| 170 | A | `dispatch/bb9ad14d98d8` <!-- bb9ad14d98d8d5c97545adf23fc47be8002afc4aeee6503fbf05d51abba0b658 --> | eventMultiple | One revision queues both quote requests. Pier gets the new run and Hill the old run. | The shops could receive different questions. |
| 171 | A | `dispatch/bbc7d928ace6` <!-- bbc7d928ace69beaad71313f399c60c2e0d94bf1ef604c23fccfbd514e250880 --> | stop | The same withdrawal at 10 s shows Withdrawn before scheduling or after a booking reaches the test recipient. | The stop could deliberately leave the booking alone. |
| 177 | A | `pocket/0f251bb0e587` <!-- 0f251bb0e5876352dd390a187d17380988fcfafa6878939c9746fd4076bd5a7a --> | receipt | Change the file ID on a receipt. Only the immediate display changes. Recovery shows the request ID. | A fallback reference could be deliberate. |
| 183 | A | `pocket/6c6c6f1999e4` <!-- 6c6c6f1999e4b08460a47a8375187fccd7fee3cf3b6f8ad9e12bc78248a806f1 --> | retry | A manual retry switches the lookup from request to photo with the same recipe. | A search could use another index. The earlier save also changes across starts. |
| 191 | A | `pocket/c8cf34f607aa` <!-- c8cf34f607aa5c5a7ef1882ad83604b0f6aeb4235da12477a137d09a781e2870 --> | stop | Cancel shows Cancelled before queuing or after a test recipient saves the copy. | The label might describe only the local ticket. |

## B · Clues that still need a rule

| Row | Class | Version | Comparison or subject | Observation | What remains open |
| ---: | --- | --- | --- | --- | --- |
| 14 | B | `root/3cb5c8` <!-- 35473ee055f317d278d11ac61a8094ed2a043c24228a659b332842ca2bfd1b80 --> | Refresh | Refreshing can restart a seven-second wait indefinitely without changing the text. | The delay could measure inactivity. No stored date disagrees. |
| 16 | B | `root/f75139` <!-- a273158f9f9b0bd81f4d4be458930f1403b4917f060bf0c5bd0d45b61d8809f4 --> | Press | The receipt lookup puts person in the order field. The write uses order. | The two methods could take different lookup keys. |
| 17 | B | `root/9dc475` <!-- 2e9a6579e73d313e4832a440ed3f675a6cdd79b856e8ab4c96325e0355bc6afc --> | Press | The machine saves text from the proof but prints the person's name instead. | A badge might contain only a name. |
| 18 | B | `root/873e3f` <!-- 162c594e09f7d887f35177bfb9b58be84b14bfe1c34200c26059987e224c0db9 --> | Badge | The display always says Badge issued and ignores the returned code. | The public screen could suppress identifiers. |
| 28 | B | `root/2d425a` <!-- 3307d28ed34b7d65aa4aaff7fd1ec38173aeb3e0a1b2f2a1648dade4fb07f86b --> | orders | Both Listed branches clear. When Listed and Absent compete, their order decides Ready or Blocked and retires the other reply. | One positive answer could suffice. The stale Boolean alone does not imply a two-answer rule. |
| 35 | B | `root/2fb6d8` <!-- 4d61827740a1556dde69689adafd8a8b57b405f184cde65f99a3cd70693ab194 --> | Loan | Only a different patron can take the loan. The equal case prints the hold-owner-only message. | Enforcing that sentence requires interpreting its meaning. |
| 38 | B | `root/3e9c1d` <!-- fe1ee44b9fac2c9e424e4c259d0a346e53cb434ce46f9fe5f2a0182b3db0483a --> | Claim | The lookup repeats the checked room in both positions. The claim also received a slot. | The two lookups could use different keys. |
| 39 | B | `root/4667ca` <!-- db95c3d669e30ca02b7114ec64beb6fbe4a49258fd67ef290bebc5b0ecc032c2 --> | Claim | The request sends the operation in place of the customer while the public view uses the customer. | Display names and provider identities could differ. |
| 40 | B | `root/368b3c` <!-- 411fde73ffc4d1d14f6ad12ff8cc5413436e73f68d9f62d1a4858923408ba0e9 --> | Holder | A matching holder gets Conflict. A different holder gets Booked. | The names alone impose no ownership policy. |
| 47 | B | `fresh/38f3ea7a` <!-- 38f3ea7a53d164d0b7493cd76f22f35a28428dda8d0f607d15604d4e7bdcedf5 --> | repeatedCallers + sibling | Two identical Count bodies with fresh event IDs can post. Reusing the event ID was ignored. | The same badge could be allowed to submit twice. |
| 50 | B | `fresh/74ba1b0f` <!-- 74ba1b0f5548414bb9086811ba9e699d90d3d3b4eb8947e9420343874d0964d6 --> | Inventory | The post swaps the launch fields called sheet and bin. | Both are strings. The adapter might use another naming convention. |
| 53 | B | `fresh/3ba78828` <!-- 3ba788289dae04d25e9c3b7db294cee800eb1b26ceb9c441638d84c7aeb4a682 --> | Inventory | Accepted and Rejected reach the same state and display. | The declared shape of an ordinary tag says nothing about its meaning. |
| 58 | B | `fresh/82f2946a` <!-- 82f2946ae301d46906fab2b54535346958d37a2ac65119dc12eeafde75172320 --> | repeatedCallers | One reviewer's identical reports with new event IDs can produce Declined, Poster or Oral across examples. | Repeat reviewing could be allowed. |
| 65 | B | `fresh/480182d7` <!-- 480182d70f27ec0a6a10b924a88ec35eb69ee1988faa2172e840d510f5fa212b --> | matchingExamples | Both Poster and Oral reach the display Oral. Declined stays distinct. | The screen could group both accepted formats. |
| 71 | B | `measure/1b81deb3` <!-- 1b81deb3df9b57609fd52a441ab846c3dae8f1e709d0db59d73513e7431c2f7e --> | sibling | Changing the press left the state unchanged. Changing the job prevented acceptance. | The job could run on interchangeable presses. |
| 72 | B | `measure/77dec4c0` <!-- 77dec4c0a50b989573f2aa10fdefdf95b88eb001060f95cff8c3b52d1e65c73c --> | Stock | A missing stock reading and too little stock both reach Short. | An unavailable quantity could deliberately fail closed. |
| 77 | B | `field/12f3f8f0141b` <!-- 12f3f8f0141b8267dfa710bfc26cba2638018439ae5fc7f7bd00e2d51a6ae3da --> | Catalog | Both lookups send the cut. An answer can match by file despite another cut. | The catalog could guarantee globally unique file IDs. |
| 84 | B | `field/5d43d4b5fa5e` <!-- 5d43d4b5fa5ee471105442fa40d0b901630c448c5e361d2c9b55d11db5aa2306 --> | Proof | Three Slot fields must match. Another lease can still pass. | A lease might rotate during release. |
| 94 | B | `field/a7aca2e18c23` <!-- a7aca2e18c23dafa31b0187f0f572c7bfea8e5bb796e902afaa4e3ab52fc6da0 --> | Directory | A reply with a different station can pass while the parcel must match. | The directory could redirect a parcel. |
| 113 | B | `radio/821186b6` <!-- 821186b620fd7c658f68ad302fcbf5928e63cfd5e7858e9b6cddae21468be2cf --> | Trim | The trim flag is set but the duration sent still exceeds the available time. | The recipient could apply the trim. |
| 114 | B | `radio/90cdfc26` <!-- 90cdfc26bb7de76755eaead389663881dea5ed558e0d4c6a7f33788ac461acd3 --> | Skip | Skip is ignored everywhere. The declared Skipped screen is unreachable. | The event or screen could be reserved for compatibility. |
| 119 | B | `radio/c9fe69b1` <!-- c9fe69b1e76a46b8715167bc8948f9a96b3983c9a1fc946723e22215de4229e0 --> | Playout | The write carries a station and slot. The lookup puts the track in the slot field. | The service could offer another lookup key. |
| 127 | B | `supply/3ecd785a3da4` <!-- 3ecd785a3da4e76b5acede52ef96edf6e63db7da6a2f4dfce66185b5f079db21 --> | endpoint | The sizing helper ignores its limit argument and can exceed the requested maximum. | The limit might be advisory. |
| 131 | B | `supply/7390f2115af7` <!-- 7390f2115af7a59e28c2490ad784dea714730ae8cfb982f256db30d643f9e598 --> | Scan | Either matching field permits the write despite the other field disagreeing. | Either match might authorize the move. |
| 132 | B | `supply/7a103c2d4356` <!-- 7a103c2d4356e6e398634a5e3eb638968ce1081fbbadf4ef92b35724265c0166 --> | Depot | Stock from a third depot can pass, while the space answer must match its request. | The operations could have different contracts. |
| 137 | B | `supply/874d805d9fc7` <!-- 874d805d9fc79ec87c8e8ca174af733bb034e5f11a5854dd923f8b970ca872f7 --> | endpoint | Rounding to the nearest multiple of six can exceed the smallest of three available quantities. | Those quantities could be targets. |
| 140 | B | `supply/9a0337a179f9` <!-- 9a0337a179f93d9a2aaffc04864eaace5c139fdf0f96fe8200e66a0f3aef238e --> | Revision | Both revision fields take the stock revision. The space revision is ignored. | A single revision might bind both readings. |
| 150 | B | `supply/ec8c0b5e59a8` <!-- ec8c0b5e59a869e0fb91635d549746a363fc695052a0ea825c5e89b564b09296 --> | Reference | The receipt reference must be nonempty but the display shows the transfer ID. | A private reference can be checked without showing it. |
| 155 | B | `dispatch/19f44bccde46` <!-- 19f44bccde460705e153f8cc76d84a809fc75ab99400359f8d6504bbfbe5e3a7 --> | Quote | Artwork can match even when the copy count differs inside the same Run type. | Artwork alone could identify a quote. |
| 168 | B | `dispatch/9b1fde44402c` <!-- 9b1fde44402ce860d5076c902b243e8128f7a2b5ae6582d1bfc0c2df9c5203fe --> | Receipt | The press and ticket must match but the order can differ. | The press and ticket together could be authoritative. |
| 175 | B | `dispatch/f3722c3729a7` <!-- f3722c3729a701c69bdc21610356a8611da3f3c80fea6427feae063fdddeee9a --> | Booking | The write receives a ticket as its order ID. The receipt check expects the launch order. | The service could translate between the two identifiers. |

## C · Choices an owner must specify

| Row | Class | Version | Comparison or subject | Observation | What remains open |
| ---: | --- | --- | --- | --- | --- |
| 15 | C | `root/d3c63a` <!-- 12bb7f52bf5490c4e51aed2e0e98b70509ff785b264d05f317136fb986b18b7f --> | Dry | The printer waits six seconds. | The desired drying time appears nowhere else. |
| 61 | C | `fresh/98a5cae2` <!-- 98a5cae2589e7b2acea97855c5978da7017b677b66e61d2e007dd4224ae6d8b1 --> | Score | The shared range accepts scores up to six. | No declaration sets five as the maximum. |
| 64 | C | `fresh/91f855de` <!-- 91f855de7c18fd383d6c17b0ce3eef534b7a63cf99aca664063baa715b3bdc6b --> | Expert | Both reviews must be from experts. | The desired minimum number of experts is unstated. |
| 68 | C | `measure/edd42d8b` <!-- edd42d8ba5df9b5ac2829f5966e5967de2d183a20900356a3a7b412f1734d5e7 --> | Duplex | The sheet count pools all copies before dividing by two. | The printer decides whether copies can share a sheet. |
| 69 | C | `measure/ca179575` <!-- ca1795756a74976891f2b273b0305c28ca07ab9216630603e9c1f63f698cd157 --> | Reams | Exactly 500 sheets require two reams under the formula. | An extra ream could be intentional. |
| 70 | C | `measure/de49787c` <!-- de49787c13d6afd60077bb32f0817e25ee73ee65431c61df4ceb3b002c2c93e1 --> | Stock | Exactly enough stock is Short. | The owner could require a spare. |
| 101 | C | `field/c6d994337038` <!-- c6d9943370386ba6d28309581f941041b473fb0f1e60c7fc2eaad4e12927c963 --> | Shift | Dividing before comparison admits a shift of 129 because integer division gives 12. | The intended tolerance is unstated. |
| 110 | C | `radio/04c0c09d` <!-- 04c0c09d8ac088411ae101d20d2553ccf93d3d5f9c073940a1019603b1293a02 --> | Cost | An equally priced later track replaces the first. | No tie priority is declared. |
| 115 | C | `radio/92582c26` <!-- 92582c26ad556a6848edba809ba84bf49838e3837d39f6ca7147a2666f24c3f5 --> | Fade | The upper limit excludes a seven-second overrun. | The rule for exact equality is unstated. |
| 123 | C | `radio/e6f56403` <!-- e6f5640358025e6cfb923c9690e4c4e9b579c02a876acf5c74bd2e9a04ca849d --> | Daytime | The cleanliness test always passes in daytime. | The intended polarity needs a broadcast rule. |
| 126 | C | `supply/34a876557041` <!-- 34a876557041e1ddee4794d1921b8bc0757a29f733957b82d2313cfd22b475ac --> | Receipt | An empty reference can pass validation. | String permits empty text. No separate nonempty requirement exists. |
| 134 | C | `supply/7fdc449bf300` <!-- 7fdc449bf300eb28f65cd7f73690eb0d9b21e9f143e3fbfc53f1f572aa246916 --> | Stock | Stock must exceed eight but the calculation withholds none. | A threshold need not be a reserve. |

## D · Consequences beyond the machine

| Row | Class | Version | Comparison or subject | Observation | What remains open |
| ---: | --- | --- | --- | --- | --- |
| 52 | D | `fresh/30578849` <!-- 30578849374054fb069871dd7abc08e5fc5b3d4eda07c49c14230e89c1a54789 --> | Inventory | After a lost reply, another post can reach the service. | Safety depends on duplicate handling and whether repetition is allowed. |
| 82 | D | `field/49891d6c83ee` <!-- 49891d6c83ee0ba2f48337929b8ecd123152c38fa0cb8215a458a81b1d17116b --> | Locker | After a negative read the machine can issue another release with a fresh cutoff. | Does absence exclude delayed execution? Does the service deduplicate? |
| 88 | D | `field/8db44e712355` <!-- 8db44e712355d94951acdea73bac48637cf458deda9332d31578b2fc5b9f6396 --> | Feed | An unanswered write reaches Held after crash recovery and Audit after a timeout. | The two failures could have different external consequences. |
| 135 | D | `supply/8539fb6bf0eb` <!-- 8539fb6bf0ebcfc288a94b9bfd8398a4d374c230f7f09c3ec796a3eb20b51ec1 --> | Lookup | Pending ends with the same response as refusal. | The service defines what may still commit. |
| 145 | D | `supply/c0bfcbc0410c` <!-- c0bfcbc0410c7a8d468ae0b3e99b43255170604c53439240355d8270262bc38d --> | Transfer | An interrupted write gives the same stock-changed answer as refusal. | The external effect and meaning of this status remain unknown. |
| 166 | D | `dispatch/80008537dcc2` <!-- 80008537dcc2daddfa6360c3363598a87bb5e001105eef7058e8b002c6f6cc17 --> | Booking | A second booking can be sent after losing the first reply. | Duplicate booking depends on the recipient. |
| 178 | D | `pocket/163b7065aebe` <!-- 163b7065aebe9cbce913acb0439f625c3f9a35beb1e6dcde2784b1d9ffcca7db --> | Save | After a crash another save can reach the album service. | Whether another copy is created depends on duplicate handling. |
| 189 | D | `pocket/8495ff2470ab` <!-- 8495ff2470ab50a7a454fe71ed9df908dd4ad20dd0b8fd8f3850a7aa363004bd --> | Lookup | A missing record ends with the same answer as a definite rejection. | Only the service can say whether a delayed write could still arrive. |
