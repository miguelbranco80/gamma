// Hold the archived TLC graph fixed while changing the generated program.
// A visible difference on a single path is a translation control, not a
// claim that one of these two programs implements the intended application.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { graph, readArchive } from "./bounds/archive.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
function setup(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-answers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.gamma"), out = join(dir, "archive");
  if (source.includes('use "./protocol.gamma"')) {
    const app = source.includes("module Payout") ? "exp4-payments" : "exp5-publish";
    writeFileSync(join(dir, "protocol.gamma"), stripped("04-bench/" + app + "/protocol.gamma"));
  }
  writeFileSync(file, source);
  const run = invoke(dir, gamma, ["verify", file, "--automatic", "--out", out]);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const input = readArchive(out);
  return { dir, file, out, input, g: graph(input), projection: input.report.projection,
    probe: async (code = source) => {
      writeFileSync(file, code);
      return crosscheck(gamma, file, out);
    } };
}

const publisher = stripped("04-bench/exp5-publish/publish.gamma");
test("the same Returned state can mean the opposite public answer on the very same local reply", async t => {
  const { projection, g, input, probe } = setup(t, publisher);
  assert.deepEqual(projection.replyInputs, { "Catalog.publish::Decided": "accepted" });
  assert.deepEqual(projection.replyFlags, {});
  const decisions = g.edges.filter(e => e.event === "Catalog.publish::Decided");
  assert.equal(decisions.length, 2);
  for (const edge of decisions) {
    const v = g.vertices[edge.dst];
    assert.equal(v.tag, "Returned");
    assert.equal(v.visible["v1.status"], edge.replyInput.value ? "Published" : "Conflict");
  }
  const good = await probe();
  assert.equal(good.status, "sampled", good.error);
  assert.ok(good.explored.publicAnswers.snapshots > 0);
  assert.deepEqual(good.publicCoverage.modeledOnly, []);
  assert.deepEqual(good.publicCoverage.open.map(o => o.path), ["v1.revision"]);
  for (const [from, to] of [
    ['"Conflict"', '"Published"'],
    ["if decision.accepted", "if !decision.accepted"],
    ["Conflict(decision.revision)", "Published(decision.revision)"],
    ['status: "Pending"', 'status: "Closed"'],
  ]) {
    const changed = await probe(publisher.replace(from, to));
    assert.equal(changed.status, "disagreement", changed.error);
    const d = changed.disagreement;
    assert.ok(d.replayed);
    assert.equal(d.field, "views.v1.status");
    if (d.state === "Returned") {
      const e = d.trace.at(-1).event;
      assert.equal(e.kind, "Catalog.publish::Decided");
      assert.deepEqual(d.possible, [e.payload.accepted ? "Published" : "Conflict"]);
    } else assert.deepEqual(d.possible, ["Pending"]);
    assert.ok(!d.possible.includes(d.actual));
  }
  const absent = await probe(publisher.replace("Some(rev)", "None"));
  assert.equal(absent.status, "disagreement", absent.error);
  assert.equal(absent.disagreement.field, "views.v1.revision.tag");
  assert.deepEqual(absent.disagreement.possible, ["Some"]);
  assert.equal(absent.disagreement.actual, "None");
  // The body of Some is checked against an independent copy from the
  // saved revision. Its actual value never enters the finite model.
  const wrong = await probe(publisher.replace("Some(rev)", 'Some("X")'));
  assert.equal(wrong.status, "disagreement", wrong.error);
  assert.equal(wrong.disagreement.check, "view-copy");
  assert.equal(wrong.disagreement.field, "views.v1.revision.value");
  assert.equal(wrong.disagreement.actual, "X");
  assert.ok(wrong.disagreement.replayed);
  const reject = (edit, reason) => {
    const copy = structuredClone(input);
    edit(copy);
    assert.throws(() => graph(copy), reason);
  };
  reject(a => delete a.report.projection.views["v1.status"], /public paths/);
  reject(a => delete a.report.projection.views["v1.status"].Returned, /projected states/);
  reject(a => delete a.report.projection.views["v1.status"].Returned.Published, /result constructors/);
  reject(a => {
    delete a.report.projection.views["v1.status"].Returned.Published;
    delete a.report.projection.views["v1.revision.tag"].Returned.Published;
  }, /result domain/);
  reject(a => a.report.projection.viewSlot = "bogus", /result slot/);
  reject(a => a.tla = a.tla.replace(`slot_viewResult' = "Conflict"`,
    `slot_viewResult' = "Published"`), /result constructor/);
});

const sample = `module Receipt
version 1
type Verdict = Kept | Returned
type Reply { final_answer: Bool, title: String }
external Desk { send readonly check(timeout: Duration) -> Found(Bool) | TimedOut }
states v1 { Start { viewResult: Verdict } terminal End(Verdict) }
machine Receipt uses Desk {
  init() => { send Desk.check(timeout: 1s) enter Start { viewResult: Kept } }
  state Start(s) {
    on Desk.check::TimedOut => enter End(Returned)
    on Desk.check::Found(b) => enter End(if b { Kept } else { Returned })
  }
}
view v1 -> Reply {
  Start => Reply { final_answer: false, title: "à traiter" }
  End(v) => match v {
    Kept => Reply { final_answer: true, title: "kept" }
    Returned => Reply { final_answer: false, title: "returned" }
  }
}`;
test("source field names, a conflicting slot name and SQLite claims agree for both values", async t => {
  const { file, probe, projection, input } = setup(t, sample);
  assert.equal(projection.viewSlot, "viewResult_");
  assert.deepEqual(projection.replyInputs, { "Desk.check::Found": "<payload>" });
  assert.doesNotMatch(input.tla, /à traiter/);
  const ok = await probe();
  assert.equal(ok.status, "sampled", ok.error);
  assert.equal(ok.publicCoverage.matched, 6);
  const { bindings: { receiptMachine: m, receiptViews } } = await compile(gamma, file);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "views", nowMs: () => 0 });
  t.after(() => db.close());
  for (const flag of [false, true]) {
    const key = String(flag);
    db.createInstance(m, key, {});
    const [c] = db.claimPendingOutbox(key, 0, m.protocol.command);
    db.dispatchEvent(m, key, { kind: "Desk.check::Found", payload: flag,
      attemptId: c.attemptId, claimGen: c.claimGen });
    const { state } = db.getState(key);
    assert.equal(state.value.tag, flag ? "Kept" : "Returned");
    assert.deepEqual(receiptViews.v1(state), { finalAnswer: flag, title: flag ? "kept" : "returned" });
  }
  const bad = await probe(sample.replace("final_answer: true", "final_answer: false"));
  assert.equal(bad.status, "disagreement");
  assert.equal(bad.disagreement.field, "views.v1.final_answer");
  assert.equal(bad.disagreement.actual, false);
  assert.deepEqual(bad.disagreement.possible, [true]);
});

// Going through text is outside the Boolean fragment, even when the
// generated program happens to implement the identity.
const opaque = `fn word(flag: Bool) -> String { if flag { "yes" } else { "no" } }
fn opaque(flag: Bool) -> Bool { word(flag) == "yes" }
`;

test("two matching fields on different constructors cannot satisfy one committed reading", async t => {
  const source = sample.replace("if b", "if opaque(b)")
    .replace("type Verdict", opaque + "type Verdict");
  const { probe, projection } = setup(t, source);
  assert.deepEqual(projection.replyInputs, {});
  const changed = await probe(source.replace('title: "kept"', 'title: "returned"'));
  assert.equal(changed.status, "disagreement", changed.error);
  assert.equal(changed.disagreement.field, "views.v1.title");
  assert.deepEqual(changed.disagreement.possible, ["kept"]);
  // Without a projected predicate the opposite mapping has the same set
  // of answers. An input sample cannot determine which one the model meant.
  const reversed = await probe(source.replace("opaque(b)", "!opaque(b)"));
  assert.equal(reversed.status, "sampled", reversed.error);
});

test("a computed return leaves that terminal open while an explicit claim still requires a total mapping", async t => {
  const source = sample.replace("if b { Kept } else { Returned }", "s.viewResult");
  const { file, dir, projection, probe } = setup(t, source);
  assert.equal(projection.viewSlot, null);
  assert.deepEqual(projection.views["v1.title"], { Start: "à traiter" });
  const ok = await probe();
  assert.equal(ok.status, "sampled", ok.error);
  assert.deepEqual(ok.publicCoverage.open, [
    { path: "v1.final_answer", states: ["End"] },
    { path: "v1.title", states: ["End"] },
  ]);
  writeFileSync(file, source + '\ncontract { witness kept: view(v1.title) == "kept" }');
  const failure = invoke(dir, gamma, ["verify", file, "--json"]);
  assert.equal(failure.status, 1);
  assert.equal(JSON.parse(failure.stdout).diagnostics[0].code, "E0823");
});

test("an intermediate FIFO state is not a visible commit", async t => {
  const source = `module Entry version 1
event { Start Early }
states v1 { Idle Ready terminal Done }
machine Entry {
  init() => enter Idle
  state Idle { defer Early on Start => enter Ready }
  state Ready { ignore Start on Early => enter Done }
}
view v1 -> String { Idle => "initial" Ready => "before" Done => "after" }`;
  const { g, probe } = setup(t, source);
  assert.ok(g.vertices.some(v => v.tag === "Ready" && v.replay && v.visible.v1 === "before"));
  const ok = await probe();
  assert.equal(ok.status, "sampled", ok.error);
  assert.equal(ok.publicCoverage.matched, 3);
  assert.equal(ok.explored.publicAnswers.snapshots, ok.explored.tried);
  assert.ok(ok.explored.decisions > ok.explored.publicAnswers.snapshots);
  assert.deepEqual(ok.publicCoverage.modeledOnly, []);
});

test("a saved answer selects the public constructor even on a later caller input", async t => {
  const source = sample
    .replace("states v1", "event { Open }\nstates v1")
    .replace("terminal End", "Saved(Bool) terminal End")
    .replace("state Start(s) {", "state Start(s) { ignore Open")
    .replace("on Desk.check::Found(b) =>", "on Desk.check::Found(b) => enter Saved(b)\n  }\n  state Saved(b) { on Open =>")
    .replace("Start => Reply", "Start | Saved => Reply");
  const { projection, probe } = setup(t, source);
  assert.deepEqual(projection.replyInputs, { "Desk.check::Found": "<payload>" });
  assert.deepEqual(projection.savedBooleans, { value: ["Saved"] });
  const good = await probe();
  assert.equal(good.status, "sampled", good.error);
  const flipped = await probe(source.replace("if b", "if !b"));
  assert.equal(flipped.status, "disagreement", flipped.error);
  assert.equal(flipped.disagreement.check, "view");
  assert.deepEqual(flipped.disagreement.trace.slice(1).map(s => s.event.kind), ["Desk.check::Found", "Open"]);
});

test("a constructor named NONE and the inactive result slot remain distinct by state", async t => {
  const source = sample.replaceAll("Kept", "NONE");
  const { projection, probe } = setup(t, source);
  assert.equal(projection.views["v1.title"].End.NONE, "kept");
  const good = await probe();
  assert.equal(good.status, "sampled", good.error);
  assert.equal(good.publicCoverage.matched, 6);
});

test("a model answer can go unobserved even when every terminal tag is reached", async t => {
  const source = sample
    .replace("type Verdict", opaque + "type Verdict")
    .replace("if b", "if opaque(b) && !opaque(b)");
  const { probe } = setup(t, source);
  const good = await probe();
  assert.equal(good.status, "sampled", good.error);
  assert.deepEqual(good.terminalCoverage.modeledOnly, []);
  assert.deepEqual(good.publicCoverage.modeledOnly, [
    { state: "End", path: "v1.final_answer", value: true },
    { state: "End", path: "v1.title", value: "kept" },
  ]);
});

test("extracting a repeated reply test into a helper cannot introduce an impossible public answer", async t => {
  const source = sample
    .replace("type Verdict", "fn impossible(value: Bool) -> Bool { value && !value }\ntype Verdict")
    .replace("if b", "if impossible(b)");
  const { projection, probe } = setup(t, source);
  assert.deepEqual(projection.replyInputs, { "Desk.check::Found": "<payload>" });
  const good = await probe();
  assert.equal(good.status, "sampled", good.error);
  assert.deepEqual(good.publicCoverage.modeledOnly, []);
  const changed = await probe(source.replace("value && !value", "value || !value"));
  assert.equal(changed.status, "disagreement", changed.error);
  assert.equal(changed.disagreement.replayed, true);
});

test("the Paid status can survive removal of the receipt or entry", async t => {
  const payout = stripped("04-bench/exp4-payments/payout.gamma");
  const { projection, probe } = setup(t, payout);
  assert.deepEqual(projection.views["v1.receipt"], {});
  assert.deepEqual(projection.views["v1.receipt.tag"].Returned,
    { Cancelled: "None", Declined: "None", Paid: "Some" });
  const ok = await probe();
  assert.equal(ok.status, "sampled", ok.error);
  assert.deepEqual(ok.publicCoverage.open.map(p => p.path), ["v1.receipt", "v2.entry", "v2.receipt"]);
  for (const [target, field, state] of [
    ["Some(r.posting)", "v1.receipt.tag", "Returned"],
    ["Some(s.posting)", "v2.receipt.tag", "Recording"],
    ["Some(r.entry)", "v2.entry.tag", "Returned"],
  ]) {
    const changed = await probe(payout.replace(target, "None"));
    assert.equal(changed.status, "disagreement", changed.error);
    const d = changed.disagreement;
    assert.deepEqual([d.state, d.field, d.actual, d.possible],
      [state, "views." + field, "None", ["Some"]]);
    assert.ok(d.replayed);
  }
  // A wrong posting ID can keep the very same constructor.
  const wrong = await probe(payout.replace("Some(r.posting)", "Some(r.entry)"));
  assert.equal(wrong.status, "disagreement", wrong.error);
  assert.equal(wrong.disagreement.check, "view-copy");
  assert.equal(wrong.disagreement.source, "saved.Paid.posting");
  assert.equal(wrong.disagreement.field, "views.v1.receipt.value");
  assert.notEqual(wrong.disagreement.actual, wrong.disagreement.expected);
  assert.ok(wrong.disagreement.replayed);

  // Rebuilding *both* from that edit consistently copies the entry instead.
  // Only an independent requirement can decide which field customers need.
  const other = setup(t, payout.replace("Some(r.posting)", "Some(r.entry)"));
  assert.deepEqual(other.projection.viewCopies.find(c => c.view === "v1").from, ["entry"]);
  assert.equal((await other.probe()).status, "sampled");
});

test("a scalar constructor and a field called tag have different public paths", async t => {
  const source = `module Tags version 1
type Receipt { tag: Option<String>, status_flag: Result<Int, String> }
states v1 { terminal End }
machine Tags { init() => enter End }
view v1 -> Option<Int> { End => Some(3) }
view v2 -> Receipt { End => Receipt { tag: None, status_flag: Ok(4) } }`;
  const { projection, probe } = setup(t, source);
  const ok = await probe();
  assert.equal(ok.status, "sampled", ok.error);
  assert.equal(projection.views["v1.tag"].End, "Some");
  assert.equal(projection.views["v2.tag.tag"].End, "None");
  assert.equal(projection.views["v2.status_flag.tag"].End, "Ok");
  for (const [from, to, path] of [
    ["Some(3)", "None", "v1.tag"],
    ["tag: None", 'tag: Some("v")', "v2.tag.tag"],
    ["Ok(4)", 'Err("missing")', "v2.status_flag.tag"],
  ]) {
    const changed = await probe(source.replace(from, to));
    assert.equal(changed.status, "disagreement", changed.error);
    assert.equal(changed.disagreement.field, "views." + path);
  }
});

test("whole values and nested copies use wire names and the state actually stored in SQLite", async t => {
  const source = `module Copies version 1
type Keys { posting_id: String, journal_id: String }
type Link { posting: String, book_entry: Option<String> }
type Ticket { link: Link, display: String }
fn label(input: String) -> String { "Paid " + input }
states v1 { terminal Done(Keys) }
machine Copies {
  init(row: Keys) => enter Done(row)
}
view v1 -> Keys { Done(row) => row }
view v2 -> Ticket {
  Done(row) => Ticket {
    link: Link { posting: row.posting_id, book_entry: Some(row.journal_id) },
    display: label(row.posting_id)
  }
}`;
  const { probe, file, out, input, projection } = setup(t, source);
  assert.deepEqual(projection.viewCopies.map(r => [r.view, r.from, r.to]), [
    ["v1", [], []], ["v2", ["posting_id"], ["link", "posting"]],
    ["v2", ["journal_id"], ["link", "book_entry", "value"]],
  ]);
  const ok = await probe();
  assert.equal(ok.status, "sampled", ok.error);
  assert.ok(ok.explored.viewCopies.byRow.every(n => n > 0));
  const { bindings: { copiesMachine, copiesViews } } = await compile(gamma, file);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "copies", nowMs: () => 0 });
  try {
    db.createInstance(copiesMachine, "case", { row: { postingId: "P71", journalId: "L99" } });
    const { state } = db.getState("case");
    assert.deepEqual(copiesViews.v1(state), { postingId: "P71", journalId: "L99" });
    assert.deepEqual(copiesViews.v2(state), {
      link: { posting: "P71", bookEntry: { tag: "Some", value: "L99" } },
      display: "Paid P71",
    });
  } finally { db.close(); }
  const wrong = await probe(source.replace("Some(row.journal_id)", "Some(row.posting_id)"));
  assert.equal(wrong.status, "disagreement", wrong.error);
  assert.equal(wrong.disagreement.source, "saved.journal_id");
  assert.equal(wrong.disagreement.field, "views.v2.link.book_entry.value");
  assert.equal(wrong.disagreement.line, projection.viewCopies[2].line);
  // The computed label is outside both the literal and copy checks.
  assert.equal((await probe(source.replace('"Paid "', '"Pending "'))).status, "sampled");
  projection.viewCopies[1].from = ["journal_id"];
  writeFileSync(join(out, "report.json"), JSON.stringify(input.report));
  const stale = await probe();
  assert.equal(stale.status, "disagreement", stale.error);
  assert.equal(stale.disagreement.field, "views.v2.link.posting");
  delete projection.viewCopies;
  writeFileSync(join(out, "report.json"), JSON.stringify(input.report));
  const missing = await probe();
  assert.equal(missing.status, "unverified");
  assert.match(missing.error, /public copy table/);
});

const selected = sample.replace("type Reply", `type Signal { ready: Bool, has_key: Bool }
type Data = Signal
type Answer = Verdict
fn classify(keyed: Bool, allowed: Bool) -> Verdict {
  let old = keyed
  let keyed = allowed
  if old && keyed { Kept } else { Returned }
}
fn decide(row: Data) -> Answer {
  let r = row
  let row = r with { ready: !r.ready }
  let keyed = row.has_key
  let choice = classify(row.ready,keyed)
  let keyed = !keyed
  let copy = choice
  copy
}
type Reply`)
  .replace("Found(Bool)","Found(Signal)")
  .replace("if b { Kept } else { Returned }","decide(b)");

test("local result helpers retain each immediate and saved reply's constructor", async t => {
  const event = "Desk.check::Found";
  for (const saved of [false,true]) for (const copy of [false,true]) {
    const direct = saved ? selected
      .replace("states v1", "event { Finish }\nstates v1")
      .replace("terminal End", "Saved(Data) terminal End")
      .replace("state Start(s) {", "state Start(s) { ignore Finish")
      .replace("on Desk.check::Found(b) =>", "on Desk.check::Found(b) => enter Saved(b)\n  }\n  state Saved(b) { on Finish =>")
      .replace("Start => Reply", "Start | Saved => Reply") : selected;
    // Neither shadowing the argument nor rebinding the first result
    // changes the copy, even when the replacement flips the decision.
    const source = copy ? direct.replace("enter End(decide(b))", `{
      let result = decide(b)
      let first = result
      let b = b with { ready: !b.ready }
      let result = decide(b)
      enter End(first)
    }`) : direct;
    const { file, g, input, projection, probe } = setup(t,source);
    assert.deepEqual(input.report.inputCoverage.openGuards,[]);
    assert.deepEqual(projection.replyInputs,{[event]:["has_key","ready"]});
    assert.equal(projection.viewSlot,"viewResult_");
    const { bindings:{ receiptMachine:m, receiptViews:v } } = await compile(gamma,file);
    const db = new SqliteGammaStore({dbPath:":memory:",bootId:"choice",nowMs:()=>0});
    t.after(()=>db.close());
    const routes = g.edges.filter(e=>e.event===event);
    assert.equal(routes.length,4);
    for (const ready of [false,true]) for (const hasKey of [false,true]) {
      const key = ready+"-"+hasKey, fields = {ready,has_key:hasKey};
      const choices = routes.filter(e=>e.replyInputs.every(r=>r.value===fields[r.field]));
      assert.equal(choices.length,1);
      let at = choices[0].dst;
      db.createInstance(m,key,{});
      const [{ attemptId, claimGen }] = db.claimPendingOutbox(key,0,m.protocol.command);
      assert.ok(db.dispatchEvent(m,key,{kind:event,payload:{ready,hasKey},attemptId,claimGen}).accepted);
      if (saved) {
        const next = [...g.outgoing[at].values()].map(i=>g.edges[i]).filter(e=>e.event==="Finish");
        assert.equal(next.length,1);
        at = next[0].dst;
        assert.ok(db.dispatchEvent(m,key,{kind:"Finish"}).accepted);
      }
      const { state } = db.getState(key);
      const kept = !ready && hasKey, title = kept ? "kept" : "returned";
      assert.equal(state.value.tag, kept ? "Kept" : "Returned");
      assert.deepEqual(v.v1(state),{finalAnswer:kept,title});
      assert.equal(g.vertices[at].visible["v1.title"],title);
      assert.equal(g.vertices[at].visible["v1.final_answer"],kept);
    }
    const ok = await probe();
    assert.equal(ok.status,"sampled",ok.error);
    const wrong = await probe(source.replace("!r.ready","r.ready"));
    assert.equal(wrong.status,"disagreement",wrong.error);
    assert.equal(wrong.disagreement.check,"view");
  }
});

test("one opaque result inside a helper keeps the entire terminal unprojected", t => {
  const source = sample.replace("type Reply",`fn decide(b: Bool, previous: Verdict) -> Verdict {
  if b { Kept } else { previous }
}
type Reply`).replace("if b { Kept } else { Returned }","decide(b,s.viewResult)");
  const { dir, file, projection } = setup(t,source);
  assert.equal(projection.viewSlot,null);
  assert.deepEqual(projection.views["v1.title"],{Start:"à traiter"});
  writeFileSync(file,source+'\ncontract { witness kept: view(v1.title) == "kept" }');
  const failure = invoke(dir,gamma,["verify",file,"--json"]);
  assert.equal(failure.status,1);
  assert.equal(JSON.parse(failure.stdout).diagnostics[0].code,"E0823");
});

const scoped = (args,body) => `module Scope
version 1
type Verdict = Yes | No
fn decide(b:Bool) -> Verdict { if b { Yes } else { No } }
states v1 { terminal End(Verdict) }
machine Scope(${args}) {
  init() => {
    let result = decide(true)
    ${body}
  }
}
view v1 -> String { End(d) => match d { Yes => "yes" No => "no" } }`;

test("a nested binding cannot overwrite the surrounding result or its sibling branch", async t => {
  const local = scoped("input:Option<Verdict>",`
    if let Some(result) = input { let result = decide(false) }
    enter End(result)`);
  const { g:outer } = setup(t,local);
  assert.deepEqual(outer.starts.map(s=>outer.vertices[s.at].visible.v1),["yes"]);
  const source = scoped("input:Option<Verdict>, flip:Bool",`
    if let Some(result) = input { let result = decide(false) }
    if flip { let result = decide(false) enter End(result) }
    else { enter End(result) }`);
  const { file, g } = setup(t,source);
  assert.deepEqual(g.starts.map(s=>g.vertices[s.at].visible.v1).sort(),["no","yes"]);
  const { bindings:{scopeMachine:m} } = await compile(gamma,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"scope",nowMs:()=>0});
  t.after(()=>db.close());
  for (const flip of [false,true]) for (const input of [{tag:"None"},{tag:"Some",value:{tag:"No"}}]) {
    const id = input.tag + flip;
    db.createInstance(m,id,{input,flip});
    assert.equal(db.getState(id).state.value.tag,flip ? "No" : "Yes");
  }
});

test("a replacement or match payload hides the old helper instead of publishing a stale result", t => {
  for (const source of [
    scoped("input:Verdict","let result = input enter End(result)"),
    scoped("input:Option<Verdict>",`match input {
      Some(result) => enter End(result)
      None => enter End(result)
    }`),
    scoped("input:Verdict","let other = dynamic(input) enter End(other)")
      .replace("states v1","fn dynamic(result:Verdict) -> Verdict { result }\nstates v1"),
  ]) {
    const { dir, file, projection } = setup(t,source);
    assert.equal(projection.viewSlot,null);
    writeFileSync(file,source+'\ncontract { witness yes: view(v1) == "yes" }');
    const failure = invoke(dir,gamma,["verify",file,"--json"]);
    assert.equal(failure.status,1);
    assert.equal(JSON.parse(failure.stdout).diagnostics[0].code,"E0823");
  }
});

test("the committed view has the exact count even when TLC tracks no number", async t => {
  const source = `module Posters version 1
type Notice { has_key: Bool, door_no: Int, text: String }
type Board { door_label: Notice, extra: Int }
fn label(n: Int) -> Int { n + 1 }
states v1 { terminal Posted(Int) }
machine Posters {
  init(n: Int) => enter Posted(n)
}
view v1 -> Board {
  Posted(n) => Board {
    door_label: Notice { has_key: false, door_no: 73, text: "A \\"ticket\\" \\\\ B" },
    extra: label(n)
  }
}
view v2 -> Int { Posted => 42 }`;
  const { probe, file, out, input, projection } = setup(t, source);
  const plan = inductionPlan(gamma, file);
  assert.deepEqual(projection.viewConstants, plan.viewConstants);
  const rows = plan.viewConstants;
  assert.deepEqual(rows.map(r => [r.state, r.view, r.to.join("."), r.value]), [
    ["Posted", "v1", "door_label.has_key", false],
    ["Posted", "v1", "door_label.door_no", 73],
    ["Posted", "v1", "door_label.text", 'A "ticket" \\ B'],
    ["Posted", "v2", "", 42],
  ]);
  assert.deepEqual(projection.viewCopies, []);
  const ok = await probe();
  assert.equal(ok.status, "sampled", ok.error);
  assert.equal(ok.explored.viewConstants.byRow.length, 4);
  assert.ok(ok.explored.viewConstants.byRow.every(n => n > 0));
  for (const [old, changed, i] of [["73", "74", 1], ["42", "41", 3]]) {
    const miss = await probe(source.replace(old, changed));
    assert.equal(miss.status, "disagreement", miss.error);
    assert.equal(miss.disagreement.check, "view-literal");
    assert.equal(miss.disagreement.field, ["views", rows[i].view, ...rows[i].to].join("."));
    assert.equal(miss.disagreement.expected, Number(old));
    assert.equal(miss.disagreement.actual, Number(changed));
    assert.equal(miss.disagreement.line, rows[i].line);
  }
  assert.equal((await probe(source.replace("n + 1", "n + 2"))).status, "sampled");
  projection.viewConstants[1].value = 1.5;
  writeFileSync(join(out, "report.json"), JSON.stringify(input.report));
  const broken = await probe();
  assert.equal(broken.status, "unverified");
  assert.match(broken.error, /public literal table/);
});
