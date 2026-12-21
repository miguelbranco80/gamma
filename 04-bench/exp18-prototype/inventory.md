# Verification module inventory

[Run the audit](README.md#architecture-audit) · [Frozen criteria](../../03-designs/prototype-criteria.md)

Read a block as file stems under the named directory in [compiler/bin](../../compiler/bin). Append `.mjs` to each stem. Each path has one primary role here. Many have more than one consumer. The [checker](inventory.mjs) assigns every path in the union of the baseline and the current tree exactly once. Use `--paths` for the individual disposition, source changes and command reachability.

The baseline contains 610 modules under `model` and 69 under `core`. We removed one whole module. The other deletions were within files, including the old source proof driver and alternate Rust lowerings. Eight new JavaScript files separate executable contracts and loops, step semantics, the solver and certificate serialization. That leaves 686 modules. This is still a large codebase.

A reachable module can still implement the wrong rule or duplicate another. The dependency count answers a narrower question. See the [architecture review](../../03-designs/verification-core/adoption.md) for what changed and the limits of the evidence.

## Execution and induction

One checked decision graph defines entry, exits, attempts and observations. The proof rule checks the final guesses against all relevant edges. Solver guesses and enumerated Boolean choices have no authority on their own.

```text core
analysis delivery enumerate exchange graph horn integers load population preservation proof
questions solver source strengthen text world
```

## Owner claims and loop obligations

Translate source predicates, fixed histories, arithmetic and loop annotations into questions. These files define the property or its passive memory. They do not decide whether the property holds.

```text core
bindings commits copy counts loops observe policy predicates terms tickets
```

## Finite schedules

Construct the labeled relation, ask TLC about schedules and match whole histories. Finite answers carry the selected bounds. Separation proposes a finer abstraction or a replay.

```text core
digraph fair finite history joint joint-cycles joint-history linked linked-tla routes schedule
separate temporal tla tlc-graph
```

## Runtime evidence

Search for inputs and compare generated decisions, actual SQLite commits, queue operations, timers and observed responses. A trace can demonstrate a reachable difference. It cannot prove a universal claim.

```text core
acceptance batch checkpoints compare cycles eligibility evidence failure group-run groups
local-history pair-search paired queue races replay search transport
```

## Release continuity

Check migration, continuation after deployment and interrupted publication against the actual state and observed frames.

```text core
frame-product frame-search frames publication restart restart-standalone saved upgrade
upgrade-live
```

## Proof records and gate

Bind the build and archive, check Lean laws and their concrete instances, then apply only the selected evidence requirements.

```text core
archive generations identity kernel outbox review wake-law
```

## Retired driver

The duplicate evaluation search and certification were deleted. The source report now uses core/questions for its triggers, side conditions and answers.

```text model
evaluations
```

## Checked translation

Read and cross-check assignments, decision inventories, primitive bounds, branch conditions, guard terms and view expressions. Independent readers can invalidate a translation. They do not replace missing decisions.

```text model
assignment-query assignment-source assignment-steps checked-plan decision-coverage
evaluation-limits expression-replay failure-guards guard-query guard-reference guard-source
guard-words guarded-expressions initial-guards view-safety view-source
```

## Induction inputs and derived quantities

Propose scalar relations and observations over the core graph. Retain the report and certificate formats for counters, ranking functions, reply balances and request limits. Candidate generation cannot certify a fact.

```text model
calculated-outcomes calculation-brief calculation-results evaluation-certificate
evaluation-queues evaluation-summary induction induction-logic induction-text invariant-replay
invariant-samples limit-history numeric-thresholds numeric-updates outgoing-facts
outgoing-recovery outgoing-text prerequisites quantity quantity-proof quantity-proposals
quantity-runs quantity-text ranking ranking-absence ranking-audit ranking-graph ranking-links
ranking-text relations reply-balance-audit reply-balance-text reply-balances reply-total-audit
reply-total-text reply-totals request-limit-audit request-limit-recovery request-limit-text
request-limits round-law scale-law shared-calculation
```

## Commands, values and presentation

Load generated programs, encode wire data and render evidence. Keep types, replay data and human-facing diagnostics separate from the gate.

```text model
brief control-archive decisions example-values load regressions render result-bands review-text
sample-facts sample-values solver-values value-probe
```

## Bounded models and recorded outcomes

Check finite traces, message composition, recurring obligations and independently recorded business outcomes. The observation belongs to the participating host or recipient.

```text model
check connections crosscheck deadlock-path deadlock-replay observe outcome-check outcome-client
outcome-clock outcome-concat outcome-graph outcome-lean outcome-probe outcome-static
outcome-witness recurrence recurrence-store recurrence-timed recurrence-timed-law
recurrence-timed-store
```

## Examples and mandatory safety checks

Check required positive examples by execution, exclusions by induction and mandatory calculation safety for liveness through the shared proof rules.

```text model
release-witness verify-evaluations witness-admission-inputs witness-condition witness-exclusions
witness-handles witness-issued-inputs witness-local witness-repeat witness-replay witness-search
witness-store
```

## Release comparison

Match builds, public displays, schema revisions, guarded admissions and prior requests. Refine checks structural or scalar equivalence. Search and paired execution can expose a change.

```text model
bound-replay bound-replay-store bound-replay-text compare compare-probe compare-revisit
compare-rules compare-runtime cutoff-pair declared display-carry display-fields display-options
display-proof earlier-retries earlier-writes guard-at-source guard-at-source-text
guard-calculation-replay guard-calculation-source guard-calculations guard-evidence guard-history
guard-joins guard-labels guard-provenance guard-queue guard-review guard-terms guard-writer
migration-history migration-targets migration-value paired-answer paired-path paired-reversal
prior-queue prior-replies prior-reply-assignment prior-reply-local prior-reply-run
prior-request-run prior-requests public-copies refine-launch source-pair source-product upgrade
upgrade-store validator-evidence validator-history validator-inputs
```

## Inputs and symbolic paths

Select typed values and paths for replay, including omitted, nested and computed data. A projected input or a solver model alone supplies no runtime verdict.

```text model
choice-law choice-proof choice-replay decision-formula decision-formula-text decision-model
decision-replies decision-rows decision-rule early-input-run early-inputs guided-replay
input-effect input-effect-proof input-effect-replay input-range-checks input-range-records
input-range-schema input-ranges launch-fields launch-interval-proof launch-intervals
launch-replay matching-examples option-expressions source-inputs source-prefix source-writers
split-proof split-proposals split-replay split-text start-assigned start-read start-replay
start-rule start-rule-text state-inputs text-assemblies text-choice text-choice-run
text-equations text-splits whole-record
```

## Caller intervention

Ask which events a caller can supply, whether they can wait and which fields, amounts or alternatives can affect an outcome. Retain the paired runs that reproduce the change.

```text model
allocation-brief allocation-context balance-contrast balance-contrast-text caller-action-run
caller-action-text caller-actions caller-amount-proof caller-amount-runs caller-amount-text
caller-amounts caller-boundaries caller-brief caller-classes caller-complement caller-crashes
caller-cycles caller-deferrals caller-deferrals-run caller-deferrals-source caller-exits
caller-read-rules caller-relations caller-strategy caller-strategy-branches
caller-strategy-inputs caller-strategy-inventory caller-strategy-proof caller-strategy-run
caller-values claim-contrast claim-contrast-proof claim-contrast-run claim-contrast-trial
correction-history correction-observations correction-proof correction-runs correction-search
correction-text corrections interval-contrast interval-contrast-multiples interval-contrast-proof
interval-contrast-run interval-contrast-text match-contrast match-contrast-proof
match-contrast-run offered-record offered-record-proof offered-record-runs offered-record-search
repeat-entry repeated-caller sibling-contrast single-contrasts stage-contrast stop-contrast
stop-contrast-replay stop-contrast-text terminal-amount-proof terminal-amount-text
terminal-amounts update-run
```

## Event handling

Relate admitted caller values to state, deferral, ordered requests, replies and visible results. Keep activation and refusal traces, including a contrast with a different input.

```text model
after-input event-activation-run event-activations event-admission event-boundary event-brief
event-calculation-text event-calculations event-coverage event-deferred event-formulas
event-message event-message-history event-multiple event-multiple-admission
event-multiple-payload event-multiple-proof event-multiple-refusal event-multiple-text
event-opening event-opening-inputs event-opening-text event-options event-paths
event-record-choice event-records event-records-proof event-refusal event-replay event-requests
event-rule-text event-rules event-stops event-string event-task-stop event-transaction
event-values event-witnesses event-words event-work event-work-text followup-admission
followup-peer followup-proof followup-replay forced-timer
```

## Replies and acknowledgements

Track the request a reply belongs to, eligible values, observable effects and corresponding local or remote continuations. Each additional equality or exclusion has its own scope.

```text model
admitted-replies after-handoff answer-fields answer-recovery answer-replay answer-text
authority-pairs crossed-fields handle-answers handle-contrast lost-replies public-answers
refused-replies remote-admission remote-assignments remote-commit remote-commit-proof
remote-domain remote-examples remote-fifo remote-fifo-exclusions remote-fifo-run
remote-fold-proof remote-fold-run remote-fold-text remote-mixed remote-peer remote-peer-check
remote-peer-proof remote-peer-writer remote-prefix-plan remote-prefix-proof remote-prefix-run
remote-prefix-text remote-replay remote-restart remote-rule-text remote-rules remote-same-clock
reply-assignment-run reply-assignments reply-blocks reply-certificate reply-committed-read
reply-conditions reply-contrasts reply-contrasts-run reply-contrasts-text reply-coverage
reply-crashes reply-decisions reply-fifo reply-fold reply-helper-proof reply-helper-run
reply-helpers reply-influence reply-influence-review reply-influence-run reply-influence-text
reply-inventory reply-local-plans reply-local-proof reply-local-reads reply-local-run
reply-local-store reply-outcomes reply-outstanding reply-prefixes reply-public-replay
reply-regions reply-result reply-table reply-table-local reply-table-run reply-table-text
reply-task-proof reply-task-reads reply-task-run reply-text-value reply-tickets
reply-variant-proof reply-variant-run reply-variants reply-window-inputs reply-window-run
reply-window-text reply-windows ticket-answers ticket-lookup-run ticket-lookups
```

## Issue and retry histories

Remember a selected issue, amount, order or loss across source steps. Check the relevant delivery premise and compare concrete requests or lookup results with the stored subject.

```text model
delayed-write direct-contrast-run exchange-continuations exchange-fixed exchange-insertions
exchange-proof exchange-replay exchange-routes exchange-scopes exchange-search exchange-terms
exchange-text exchange-variations exchanges issue-cutoff issue-origins issue-origins-text
issue-pump issue-replay issue-text loss-answer-proof loss-answer-text loss-details loss-proof
loss-review loss-samples record-agreement record-agreement-proof record-agreement-run record-flow
request-alternatives request-comparison-proof request-comparisons request-conditions
request-date-replay request-date-text request-dates request-direction request-direction-review
request-direction-run request-direction-text request-echoes request-record-replay
request-record-text request-records request-values retired-writes retry-contrast
retry-contrast-replay retry-contrast-text retry-count-run retry-counts retry-handoffs
retry-issuance saved-counters token-pair-proof token-pair-run token-pairs token-write-history
token-write-queries token-write-runs token-writes
```

## Visible and hidden results

Compare terminal tags, fields, read results and exposed views. A matching public value can conceal a wrong stored result. Replay exercises both separately.

```text model
after-read after-read-text endpoint-contrast final-read-run final-reads ordered-writes
ordering-contrast ordering-contrast-text read-answers read-calculations read-formula
read-influence read-influence-run read-influence-text read-results read-safety read-structure
receipt-actions receipt-asymmetry receipt-asymmetry-text receipt-criteria receipt-edit
receipt-equation receipt-evidence receipt-fields receipt-intervention-conditions
receipt-intervention-proof receipt-intervention-run receipt-intervention-search
receipt-intervention-text receipt-interventions receipt-origin receipt-origin-model
receipt-origin-proof receipt-origin-runs receipt-origin-search receipt-origin-text receipt-paths
receipt-run receipt-search receipt-view-proof receipt-views receipt-views-text restart-reads
view-ambiguity view-completion view-completion-fresh view-proof-text view-replay view-terminal
```

## Timing and available work

Relate firing, entry and rearming, consumed work and possible future handlers to the runtime clock and inventory. The check states the required delivery assumptions.

```text model
alarm-choice-brief alarm-choice-replies blocked-alarm blocked-alarm-run blocked-exit-evidence
blocked-exit-prefix blocked-exit-query blocked-exit-residues blocked-exits blocked-reply
blocked-reply-proof blocked-reply-run clock-contrast clock-contrast-replay clock-contrast-text
competing-deadlines cutoff-trial date-equation dispatch-windows elapsed-counts empty-slots
fixed-alarm fixed-alarm-run live-reply-exits live-work timeout-loops timer-alignment
timer-boundaries timer-dates timer-exits timer-history timer-paths timer-paths-run timer-rearm
timer-renewal timer-renewal-run timer-replay timer-text work-batches work-exclusion
```

## Recovery and transactions

Audit host behavior, local queues, ownership, settlement, batching and actual handoffs. Independent observations remain necessary because source proofs alone cannot establish a database write.

```text model
batch-attempts batch-attempts-graph batch-control batch-handles batch-idle batch-origins
batch-plan batch-probe batch-recovery batch-worker iteration measured-store order-formula
order-ranges order-replay order-replies order-request-formula order-requests order-samples
ownership ownership-choice ownership-dispatch ownership-field ownership-probe ownership-store
recover-local recover-probe recover-runtime recover-worker recovery recovery-bodies
recovery-dispatch recovery-fifo recovery-receipts recovery-search recovery-settlements
recovery-text recovery-timers replay replay-commands saved-slots scripted-peer scripted-run
worker worker-calls write-batch-replay write-batches write-dispatch write-observer write-outcomes
writer-batch writer-completion writer-completion-path writer-completion-run writer-exchanges
writer-retries
```
