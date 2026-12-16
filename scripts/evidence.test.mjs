import { test } from "node:test";
import { tlcSummary } from "@gamma/cli/tlc.mjs";
import { requireSends, sendCoverage } from "./send-evidence.mjs";
import { replayCoverage } from "./pairs.mjs";
import { policies, policyCoverage, windowOptions } from "./policies.mjs";
import assert from "node:assert/strict";
import { controlArchive, modelCoverage, renderSummary } from "./evidence.mjs";

test("CI requires the named claims in the evidence it publishes", () => {
  const program = { name: "Probe", file: "probe.gamma", required: ["Inv_safe"], rules: { destination: "Store.save" } };
  const report = { schema: 1, status: "bounded", file: program.file, distinctStates: 12,
    inputCoverage: { states: 12, edges: 22, inputs: 15, invariantChecks: 12, progressChecks: 0, witnessSteps: 1, openGuards: [] },
    witnesses: [{ name: "Reach_ready", status: "reached", trace: [{ event: "init" }] }],
    runtimeOnly: [{ name: "destination", target: "Store.save", line: 7 }],
    runtimeChecks: [{ name: "destination", target: "Store.save", line: 7, sendCheck: "not-requested" }],
    claims: [{ name: "Inv_safe", line: 8, status: "bounded" }], diagnostics: [],
    assumptions: [], weakFairness: ["timer"], limitations: ["single"], bounds: { instances: 1, maxDeferred: 2 } };
  const good = modelCoverage(program, report);
  assert.equal(good.ok, true);
  const timers = { timerDeclarations: [{ state: "Idle", event: "Alarm", afterMs: 2, line: 6, deferred: true }] };
  const bounds = { instances: 1, maxDeferred: 4, maxDeferredCallers: 2, maxDeferredTimers: 2 };
  assert.equal(modelCoverage(program, { ...report, bounds, projection: timers }).ok, true);
  assert.equal(modelCoverage(program, { ...report, bounds }).ok, false);
  assert.equal(modelCoverage(program, { ...report, projection: timers }).ok, false);
  assert.equal(modelCoverage(program, { ...report, projection: timers, bounds: { ...bounds, maxDeferredTimers: 1 } }).ok, false);
  const promised = { ...program, fair: ["Store.save::Done"] };
  const assumes = { ...report, assumptions: [{ name: "fair Store.save::Done" }] };
  assert.equal(modelCoverage(promised, assumes).ok, true);
  assert.equal(modelCoverage(program, assumes).ok, false);
  assert.equal(modelCoverage(promised, report).ok, false);
  assert.equal(modelCoverage(promised, { ...assumes, assumptions: [{ name: "fair Store.save::Lost" }] }).ok, false);
  assert.match(renderSummary([good]), /\| Probe \| 12 \| 1 \| 0 \| 1 \|/);
  for (const patch of [
    { file: "other.gamma" }, { status: "unverified" }, { distinctStates: 0 },
    { inputCoverage: undefined }, { inputCoverage: { ...report.inputCoverage, inputs: 23 } },
    { inputCoverage: { ...report.inputCoverage, openGuards: [{ line: 3, source: null }] } },
    { inputCoverage: { ...report.inputCoverage, invariantChecks: 11 } }, { witnesses: [] },
    { inputCoverage: { ...report.inputCoverage, witnessSteps: 0 } },
    { inputCoverage: { ...report.inputCoverage, progressChecks: undefined } },
    { claims: report.claims.concat({ name: "Live_ready", status: "bounded", line: 9 }) },
    { runtimeChecks: [{ ...report.runtimeChecks[0], sendCheck: "matched" }] },
    { runtimeOnly: [] }, { runtimeOnly: [{ name: "destination", target: "Other.save", line: 7 }] },
    { claims: [] }, { claims: report.claims.concat(report.claims) }, { limitations: [] },
    { claims: [{ ...report.claims[0], status: "unverified" }] },
    { bounds: { instances: 1, maxDeferred: 1 } }, { diagnostics: [{}] },
  ]) {
    const broken = modelCoverage(program, { ...report, ...patch });
    assert.equal(broken.ok, false);
    const text = renderSummary([broken]);
    assert.match(text, /Failed.*Evidence Probe/);
    assert.doesNotMatch(text, /\| Probe \|/);
  }
});

test("CI distinguishes two flushes, one remaining waiter and each public outcome", () => {
  const pair = { outcomes: { FirstWins: ["Published", "Conflict"] } };
  const tables = { callers: Array.from({ length: 2 }, () => ({ nodes: [{ view: "Conflict" }, { view: "Published" }] })) };
  const flush = (...active) => ({ event: "Flush", active });
  const good = {
    witnesses: { Batch12: [flush(1, 2)], Batch21: [flush(2, 1)],
      SeparateBatches: [flush(1), flush(2)], FirstWins: [{ pc: [1, 0] }] },
    replayed: { Batch12: 1, Batch21: 1, SeparateBatches: 2, FirstWins: 1 },
  };
  assert.equal(replayCoverage(pair, good, tables), true);
  for (const change of [
    r => { delete r.witnesses.Batch12; },
    r => { r.witnesses.Batch21 = [flush(1, 2)]; },
    r => { r.witnesses.SeparateBatches = [flush(1, 2), { event: "Reply", active: [2] }]; },
    r => { r.witnesses.SeparateBatches = [flush(1), flush(1)]; },
    r => { r.witnesses.FirstWins = [{ pc: [0, 1] }]; },
    r => { r.replayed.FirstWins = 0; },
    r => { r.replayed.extra = 10; },
  ]) {
    const bad = structuredClone(good);
    change(bad);
    assert.equal(replayCoverage(pair, bad, tables), false);
  }
});

test("two-owner histories must reproduce the actual race", () => {
  const tables = {
    callers: [1, 2].map(() => ({ nodes: [{ view: "Posted" }, { view: "Paid" }, { view: "Published" }] })),
    worker: { nodes: [{ effect: "Idle" }, { effect: "Repository.apply/empty" }, { seq: 1 }, { seq: 2 }] },
  };
  const step = (worker1, worker2, caller, event, pc = [0, 0]) => ({
    stores: [{ worker: worker1, active: [1] }, { worker: worker2, active: [2] }], caller, pc, event,
  });
  const check = (concurrent, trace) => replayCoverage({ independent: true, concurrent, outcomes: {} }, {
    witnesses: { Overlap: [step(2, 2, 2, "Flush")], [concurrent]: trace },
    replayed: { Overlap: 1, [concurrent]: trace.length },
  }, tables);
  assert.ok(check("StaleProposal", [step(1, 0, 2, "reply", [0, 2])]));
  assert.ok(!check("StaleProposal", [step(1, 0, 2, "reply", [2, 0])]));
  assert.ok(!check("StaleProposal", [step(0, 0, 2, "reply", [0, 2])]));
  const data = seq => [step(2, seq, 2, "Flush"), step(2, seq, 1, "Storage.write::Submitted"),
    step(2, seq, 2, "Storage.write::Submitted"), step(0, seq, 1, "reply", [1, 0])];
  assert.ok(check("SameBatch", data(2)));
  assert.ok(!check("SameBatch", data(3)));
});

test("a required witness and rule must come from the separately reviewed file", () => {
  const p = policies.PayoutFlow;
  const w = { name: "Reach_can_issue_payment", line: 6, file: p.file, status: "reached",
    trace: ["init", "Checks.run_compliance::Pass", "Checks.run_budget::Pass", "Approve"].map(event => ({ event })) };
  const retry = { ...w, name: "Reach_retry_after_crash", trace: [...w.trace,
    { event: "Bank.bank_payout::UncertainCrash" }, { event: "Bank.bank_lookup::NotFound" }, { event: "RetryNow" }] };
  const fifth = { ...w, name: "Reach_fifth_payment_request", trace: [...w.trace, ...Array.from({ length: 4 },
    () => retry.trace.slice(-3)).flat()] };
  let issued = 0;
  fifth.trace = fifth.trace.map(s => {
    if (s.event === "Approve" || s.event === "RetryNow") issued++;
    return { ...s, sent: { "Bank.bank_payout": issued } };
  });
  const fatal = { event: "Bank.bank_payout::Fatal", sent: { "Bank.bank_payout": 1 }, state: "F", views: { v1: "Rejected" } };
  const first = { ...w, name: "Reach_first_failure", trace: [...w.trace, fatal] };
  const disputed = { ...w, name: "Reach_retry_disputed", trace: [...retry.trace,
    { ...fatal, sent: { "Bank.bank_payout": 2 }, state: "U", views: { v1: "NeedsReconciliation" } }] };
  const good = { policy: p.file, status: "bounded", claims: p.required.map(name => ({ name, file: p.file })),
    replay: "gamma verify payout.gamma --fixed-window Bank.bank_payout=518400000ms",
    requestWindows: [{ operation: "Bank.bank_payout", durationMs: 518400000, status: "bounded", firstLines: [50], retryLines: [100] }],
    projection: {
      views: { v1: { F: "Rejected", U: "NeedsReconciliation" } },
      sent: { "Bank.bank_payout": { saturatesAt: 6 } },
      expiry: { linked: ["Bank.bank_payout"], independent: [], renewable: false },
      timerDeclarations: [
        { event: "CheckTimedOut", afterMs: 30000, line: 10 },
        { event: "ApprovalExpired", afterMs: 86400000, line: 20 },
        { event: "RetryNow", afterMs: 5000, line: 90 },
      ],
    }, witnesses: [w, retry, fifth, first, disputed] };
  assert.deepEqual(windowOptions(p), ["--fixed-window", "Bank.bank_payout=518400000ms"]);
  const summary = renderSummary([{ ok: true, owner: "PayoutFlow", states: 702, checks: p.required.length, paths: Object.keys(p.paths).length, windows: good.requestWindows }]);
  assert.match(summary, /Bank.bank_payout.*6 days/);
  assert.ok(policyCoverage(p, good, p.hash));
  assert.ok(!policyCoverage(p, good, "new hash"));
  for (const change of [
    r => { r.claims[0].file = "program.gamma"; },
    r => { r.witnesses[0].file = "program.gamma"; },
    r => { r.witnesses[0].trace.pop(); },
    r => { r.witnesses[0].trace.at(-1).action = "Defer_Checking_Approve"; },
    r => { r.witnesses[1].trace.splice(-2, 1); },
    r => { r.witnesses[1].trace.splice(1, 0, ...r.witnesses[1].trace.splice(-2, 1)); },
    r => { r.witnesses[2].trace.pop(); },
    r => { r.witnesses[3].trace.at(-1).views.v1 = "NeedsReconciliation"; },
    r => { delete r.witnesses[4].trace.at(-1).views; },
    r => { r.witnesses[4].trace.at(-1).sent["Bank.bank_payout"] = 1; },
    r => { r.witnesses[4].trace.splice(-2, 1); },
    r => { r.projection.views.v1.U = "Rejected"; },
    r => { delete r.projection; },
    r => { r.replay = "gamma verify payout.gamma"; },
    r => { delete r.requestWindows; },
    r => { r.requestWindows[0].firstLines = []; },
    r => { r.requestWindows[0].retryLines = []; },
    r => { r.requestWindows[0].operation = "Bank.bank_lookup"; },
    r => { r.requestWindows[0].status = "unverified"; },
    r => { r.requestWindows[0].durationMs = 8 * 86400000; },
    r => { r.projection.expiry.renewable = true; },
    r => { r.projection.expiry.linked = []; },
    r => { r.projection.timerDeclarations[1].afterMs = 3600000; },
    r => { r.projection.timerDeclarations.pop(); },
    r => { r.projection.timerDeclarations.push({ event: "RetryNow", afterMs: 500, line: 50 }); },
    r => { r.witnesses[2].trace.at(-1).sent["Bank.bank_payout"] = 4; },
    r => { r.witnesses[2].trace.at(-2).sent["Bank.bank_payout"] = 5; },
    r => { delete r.witnesses[2].trace[1].sent; },
    r => { r.witnesses[2].trace.at(-1).action = "Defer_Wait_RetryNow"; },
    r => { r.witnesses[0].status = "unreachable"; },
    r => { r.witnesses.push(w); },
  ]) {
    const r = structuredClone(good);
    change(r);
    assert.equal(policyCoverage(p, r, p.hash), false);
  }
});

test("the stored evidence must contain a fresh read after each reset", () => {
  const p = policies.Indexer;
  const good = { policy: p.file, status: "bounded", claims: p.required.map(name => ({ name, file: p.file })),
    witnesses: Object.entries(p.paths).map(([name, events]) => ({
      name, line: 9, file: p.file, status: "reached", trace: ["init", ...events].map(event => ({ event })),
    })) };
  assert.ok(policyCoverage(p, good, p.hash));
  for (const i of [0, 1]) {
    const r = structuredClone(good);
    r.witnesses[i].trace.pop();
    assert.equal(policyCoverage(p, r, p.hash), false);
  }
});

test("a progress report or ten remaining states cannot establish completion", () => {
  const done = "Model checking completed. No error has been found.";
  const summary = "2,144 states generated, 1,024 distinct states found, 0 states left on queue.";
  const good = done + "\n" + summary;
  const unfinished = summary.replace(", 0 states left", ", 10 states left");
  assert.deepEqual(tlcSummary(good, 0), { states: 1024, success: true });
  assert.deepEqual(tlcSummary(unfinished, 1), { states: 1024, success: false });
  for (const log of [
    "Progress(1): " + summary + "\n" + done, done + "\nProgress(1): " + summary,
    done + "\n" + unfinished, good + "\n" + unfinished, good + "\nError: exception",
    good + "\n5 states generated, 3 distinct states found", good.replace("1,024", "0"),
  ]) assert.equal(tlcSummary(log, 0).success, false, log);
  assert.equal(tlcSummary(good, 1).success, false);
});

test("summary keeps host-model and scheduling evidence separate from their limits", () => {
  const worker = { name: "Worker", ok: true, workerModels: 4, snapshots: 111, deliveries: 185, controls: 9, fairnessRuns: 36 };
  const wake = { name: "Wake", ok: true, schedule: "schedule_sound", witnesses: 5, samples: 448, truncated: 68 };
  const good = renderSummary([worker, wake]);
  assert.match(good, /111 projected snapshots and 185 separate deliveries/);
  assert.match(good, /changed payment ID passed/);
  assert.match(good, /36 additional TLC runs/);
  assert.match(good, /Delaying, Recording, Looking/);
  assert.match(good, /5 proved counterexamples/);
  assert.match(good, /448 captured SQLite answers/);
  assert.match(good, /68 answers incorrect/);
  assert.match(good, /excludes callback delivery/);
  const bad = renderSummary([{ ...worker, ok: false }, { ...wake, ok: false }]);
  assert.match(bad, /Failed/);
  assert.doesNotMatch(bad, /SQLite agreed|Lean checked schedule_sound|additional TLC runs/);
});

test("an outcome report requires a complete audit and distinguishes evidence from proof", () => {
  const entry = { name: "Outcomes", ok: true, models: 12, recipientRuns: 22, outcomeCases: 23, auditedHistories: 23, kills: 8,
    violations: 15, comparisons: 259, stale: 36 };
  const summary = renderSummary([entry]);
  assert.match(summary, /23 local recipient histories with 8 process kills/);
  assert.match(summary, /15 expected violations/);
  assert.match(summary, /gamma audit command independently classified all 23/);
  assert.match(summary, /remains inconclusive/);
  assert.match(summary, /standard policy checks abstract the payment ID/);
  assert.match(summary, /22 additional TLC runs/);
  assert.match(summary, /fixed approvals and atomic insertion/);
  assert.match(summary, /259 short payment histories/);
  assert.match(summary, /36 false acknowledgments/);
  assert.doesNotMatch(renderSummary([{ ...entry, ok: false }]), /Lean proved|expected violations/);
});

test("the summary only counts outcomes with complete verified evidence", () => {
  const item = { name: "Outcome Example", verifiedOutcome: "Example", ok: true,
    copies: 3, states: 36, orders: 2, histories: 4, rejected: 6 };
  assert.match(renderSummary([item]), /\| Example \| 3 \| 36 \| 2 \| 4 \| 6 \|/);
  const failed = renderSummary([{ ...item, ok: false }]);
  assert.match(failed, /Failed.*Outcome Example/);
  assert.doesNotMatch(failed, /Outcomes checked by gamma verify/);
});

test("the archived control graph accounts for every generated state", () => {
  const report = { distinctStates: 1, inputCoverage: { states: 1, edges: 2, inputs: 2 } };
  const log = "Finished computing initial states: 1 distinct state generated at 13:00.\nModel checking completed. No error has been found.\n3 states generated, 1 distinct states found, 0 states left on queue.";
  const dot = '7 [label="one",style = filled]\n7 -> 7 [label="A"]\n7 -> 7 [label="B"]\n7 -> 7 [style="dashed"]';
  assert.equal(controlArchive(report, dot, log), true);
  assert.equal(controlArchive(report, dot.replace('label="A"', ''), log), false);
  assert.equal(controlArchive(report, dot.replace('7 [label="one",style = filled]', ''), log), false);
  assert.equal(controlArchive(report, dot, log.replace("3 states", "4 states")), false);
  assert.equal(controlArchive(report, dot, log.replace("0 states", "1 states")), false);
  const merged = log.replace("3 states", "4 states")
    .replace("1 distinct state generated", "2 states generated, with 1 of them distinct");
  assert.equal(controlArchive(report, dot, merged), false);
  report.inputCoverage.initialPaths = 2;
  report.inputCoverage.initialStates = 1;
  assert.equal(controlArchive(report, dot, merged), true);
  assert.equal(controlArchive(report, dot.replace(",style = filled", ""), merged), false);
});
test("publish evidence includes the selected input and its corresponding visible answer", () => {
  const p = policies.Publish;
  const decision = "Catalog.publish::Decided";
  const step = event => ({ event, action: "Step" });
  const witness = ([name, events]) => {
    const trace = [step("init"), ...events.map(step)];
    if (name === "Reach_new_revision" || name === "Reach_retained_revision") {
      const won = name === "Reach_new_revision";
      const label = won ? "Published" : "Conflict";
      Object.assign(trace.at(-1), {
        state: "Done", viewVariant: won ? "Win" : "Loss", views: { "v1.status": label },
        replyFlag: { field: "accepted", value: won }, seenFlags: [decision + ".accepted=" + won],
      });
    }
    return { file: p.file, line: 1, status: "reached", name, trace };
  };
  const good = {
    policy: p.file, status: "bounded", claims: p.required.map(name => ({ file: p.file, name })),
    witnesses: Object.entries(p.paths).map(witness),
    projection: { replyFlags: { [decision]: "accepted" }, views: { "v1.status": { Done: { Win: "Published", Loss: "Conflict" } } } },
  };
  assert.ok(policyCoverage(p, good, p.hash));
  const separate = structuredClone(good);
  for (const w of separate.witnesses) {
    const last = w.trace.at(-1);
    if (!last.viewVariant) continue;
    last.state = last.viewVariant;
    delete last.viewVariant;
    separate.projection.views["v1.status"][last.state] = last.views["v1.status"];
  }
  delete separate.projection.views["v1.status"].Done;
  assert.ok(policyCoverage(p, separate, p.hash));
  for (const name of ["Reach_new_revision", "Reach_retained_revision"]) {
    for (const edit of [
      step => { step.replyFlag.value = !step.replyFlag.value; },
      step => { delete step.replyFlag; },
      step => { step.seenFlags.push(decision + ".accepted=" + !step.replyFlag.value); },
      step => { step.views["v1.status"] = "Missing"; },
      step => { step.viewVariant = "Unknown"; },
      (_, r) => { delete r.projection.replyFlags; },
    ]) {
      const r = structuredClone(good);
      edit(r.witnesses.find(w => w.name === name).trace.at(-1), r);
      assert.equal(policyCoverage(p, r, p.hash), false, name);
    }
  }
});
test("the archive has to show both source arguments for every printed job", () => {
  const first = {
    name: "Send_correct_job", target: "Spool.create", line: 47, sites: [26],
    equalities: [
      { field: "key", equals: ["arg", "operation"] }, { field: "content", equals: ["arg", "content"] },
    ],
  };
  const second = {
    name: "Send_correct_lookup", target: "Spool.inspect", line: 48, sites: [19, 19, 29, 29],
    equalities: [{ field: "key", equals: ["arg", "operation"] }],
  };
  const good = {
    sendAgreements: [first, second],
    runtimeOnly: [first, second].map(({ name, target, line }) => ({ name: name.slice(5), target, line })),
    runtimeChecks: [first, second].map(({ name, target, line }) =>
      ({ name: name.slice(5), target, line, sendCheck: "matched" })),
    replay: "gamma verify print.gamma --require 'Send_correct_job' --require 'Send_correct_lookup'",
  };
  assert.deepEqual(requireSends("PrintJob"), ["--require", first.name, "--require", second.name]);
  const ok = sendCoverage("PrintJob", good);
  assert.deepEqual(ok, { sendRules: 2, sites: 5, comparisons: 6 });
  assert.match(renderSummary([{ ok: true, program: "PrintJob", ...ok }]), /\| PrintJob \| 2 \| 5 \| 6 \|/);
  for (const edit of [
    r => { delete r.sendAgreements; },
    r => { r.sendAgreements.push(r.sendAgreements[0]); },
    r => { r.sendAgreements[1].sites.pop(); },
    r => { r.sendAgreements[0].sites[0] = 0; },
    r => { r.sendAgreements[0].equalities.pop(); },
    r => { r.sendAgreements[0].equalities[0].equals[1] = "content"; },
    r => { r.sendAgreements[1].target = "Spool.create"; },
    r => { r.runtimeOnly[1].line--; },
    r => { delete r.runtimeChecks; },
    r => { r.runtimeChecks[0].sendCheck = "not-requested"; },
    r => { r.runtimeChecks[1].sendCheck = "unverified"; },
    r => { r.runtimeChecks[1].name = r.runtimeChecks[0].name; },
    r => { r.runtimeOnly.push(r.runtimeOnly[0]); r.runtimeChecks.push(r.runtimeChecks[0]); },
    r => { r.replay = "gamma verify print.gamma"; },
  ]) {
    const bad = structuredClone(good);
    edit(bad);
    assert.equal(sendCoverage("PrintJob", bad), null);
  }
});
