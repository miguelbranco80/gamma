// No expected condition goes into the CLI. The assertions below are about
// what the source pass can establish and what the SQLite store actually did.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { inductionChanges, newPrerequisites, printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { invoke, stripped } from "./bare.mjs";
import { variants as counts } from "../auto-holdout/fresh/warehouse/variants.mjs";
import { variants as reviews } from "../auto-holdout/fresh/conference/variants.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const source = (vs, id = "original") => vs.find(c => c.id === id).source;
const rule = (r, target, from) => r.prerequisites.find(row => row.target === target && (!from || from === row.from));
const lost = (r,s) => inductionChanges(r,s).filter(row => row.kind === "prerequisite");
const output = r => { const a = []; printInduction(r, line => a.push(line)); return a.join("\n"); };

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-pre-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma");
  const prove = text => {
    writeFileSync(file, text);
    const result = sourceFacts(gamma, file);
    assert.equal(result.status, "proved", result.error);
    return result;
  };
  return { dir, file, prove };
}

test("every route to the inventory write needs two different badges and equal quantities before expiry", async t => {
  const { file, prove } = setup(t);
  const p = prove(source(counts));
  const row = rule(p,"Inventory.post");
  assert.deepEqual([row.kind, row.from, row.event], ["request", "Matching", "Count"]);
  assert.deepEqual(row.facts, [
    { a: "input.badge", op: "!=", b: "saved.badge" },
    { a: "input.bin", op: "==", b: "start.bin" },
    { a: "input.units", op: "==", b: "saved.units" },
    { a: "now", op: "<", b: "saved.deadline" },
  ]);
  assert.match(output(p), /Matching on Count → Inventory.post/);
  assert.match(output(p), /Count.badge ≠ saved.badge/);
  for (const id of ["second-reading", "scanner-filter", "deadline-first"]) {
    assert.deepEqual(lost(p, prove(source(counts, id))), [], id);
  }
  for (const [id, i, patch, ms] of [
    ["repeat-scan", 0, { badge: "A" }, 1],
    ["shared-scanner", 1, { bin: "other" }, 1],
    ["one-sided", 2, { units: 3 }, 1],
    ["inclusive", 3, {}, 300000],
  ]) {
    const r = prove(source(counts, id));
    const missing = lost(p,r).filter(x => x.subject.endsWith("Inventory.post"));
    assert.deepEqual(missing.map(d => d.fact), [row.facts[i]], id);
    const { bindings: { stocktakeMachine: m } } = await compile(gamma, file);
    let now = 0;
    const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "fork", nowMs: () => now });
    try {
      db.createInstance(m, "id", { sheet: "night", bin: "aisle" });
      const count = data => db.dispatchEvent(m, "id", { kind: "Count", payload: { bin: "aisle", units: 7, ...data } });
      assert.equal(count({ badge: "A" }).state.tag, "Matching");
      now = ms;
      assert.equal(count({ badge: "B", ...patch }).state.tag, "Posting", id);
      assert.deepEqual(db.claimPendingOutbox("id", now).map(c => c.payload), [{ bin: "aisle", sheet: "night", units: 7 }]);
    } finally { db.close(); }
  }
});

test("different successful routes are combined, including one guarded by an opaque expression", t => {
  const { prove } = setup(t);
  const original = source(counts);
  const branch = 'if e.bin != "X" { enter Review } else { send Inventory.post(sheet, bin, e.units, timeout: 2s) enter Posting(e.units) }';
  const extra = original.replace("if e.units != first.units { enter Review }", "if e.units != first.units { " + branch + " }");
  const p = prove(extra);
  const q = prove(extra.replace('e.bin != "X"', 'e.bin + "X" != e.badge'));
  for (const r of [p,q]) {
    const send = rule(r,"Inventory.post");
    assert.equal(send.lines.length, 2);
    assert.ok(!send.facts.some(f => f.a === "input.units"));
    assert.ok(send.facts.some(f => f.a === "input.badge" && f.op === "!=" && f.b === "saved.badge"));
  }
  assert.ok(q.gaps.some(s => s.includes("Either test result")));
});

test("a total of nine implies a four-point floor on each score, even though the explicit floor is three", t => {
  const { prove } = setup(t);
  const p = prove(source(reviews)), oral = rule(p,"Oral"), poster = rule(p,"Poster");
  for (const name of ["input.score","saved.score"]) {
    assert.ok(oral.facts.some(f => f.a === name && !f.plus && f.op === ">=" && f.b === 4));
    assert.ok(poster.facts.some(f => f.a === name && !f.plus && f.op === ">=" && f.b === 3));
  }
  assert.ok(oral.facts.some(f => f.a === "input.score" && f.plus === "saved.score" && f.op === ">=" && f.b === 9));
  assert.ok(oral.facts.some(f => f.a === "input.expert" && f.op === "or" && f.b === "saved.expert"));
  assert.ok(poster.facts.some(f => f.plus === "saved.score" && f.op === "<=" && f.b === 8));
  for (const id of ["poster-first", "neither-expert"]) assert.deepEqual(lost(p, prove(source(reviews, id))), []);
  for (const [id, field] of [["repeat-reader","saved.reviewer"], ["wrong-exclusion","start.author"]]) {
    const changes = lost(p, prove(source(reviews, id)));
    assert.deepEqual(changes.filter(d => d.fact.a === "input.reviewer" && d.fact.b === field).map(d => d.subject),
      ["Declined", "Oral", "Poster"].map(tag => "OneReport on Review → " + tag));
  }
  const stronger = prove(source(reviews, "expert-unanimity"));
  const added = newPrerequisites(p, stronger).filter(d => d.kind === "additional-prerequisite" && d.subject.endsWith("Oral"));
  assert.ok(added.some(d => d.text === "New proof of Review.expert = true"));
  assert.ok(added.some(d => d.text === "New proof of saved.expert = true"));
  assert.ok(!lost(p, stronger).some(d => d.fact.op === "or"));
  const floor = newPrerequisites(prove(source(reviews, "six-point-scale")), p);
  assert.ok(floor.some(d => d.text === "New proof of saved.score ≥ 4" && d.subject.endsWith("Oral")));
  const changes = lost(p, prove(source(reviews,"second-withdrawal")));
  assert.deepEqual(changes.map(d => d.subject), ["OneReport on Withdraw → Withdrawn"]);
  const impossible = prove(source(reviews).replace("total >= 9", "total >= 999"));
  assert.equal(rule(impossible,"Oral").excluded, true);
  assert.deepEqual(rule(impossible,"Oral").facts, []);
});

test("a false inferred rule fails on a fresh witness, including its earlier saved and incoming values", async t => {
  const { dir, file, prove } = setup(t);
  const r = prove(source(reviews));
  const out = join(dir, "graph");
  assert.equal(invoke(dir,gamma,["verify",file,"--automatic","--out",out]).status,0);
  const check = () => crosscheck(gamma, file, out, undefined, r);
  const good = await check();
  assert.equal(good.status, "sampled", good.error);
  assert.ok(good.explored.induction.prerequisites > 0);
  const total = rule(r,"Oral").facts.find(f => f.plus === "saved.score" && f.op === ">=");
  total.b = 11;
  const bad = await check();
  assert.equal(bad.status, "disagreement", bad.error);
  const d = bad.disagreement;
  assert.equal(d.replayed, true);
  assert.deepEqual([d.check,d.from,d.event,d.target],["induction","OneReport","Review","Oral"]);
  assert.ok(d.left + d.other >= 9 && d.left + d.other <= 10);
  assert.equal(d.trace.at(-1).event.payload.score, d.left);
});

test("the deadline condition is specific to the event that entered NoShow", t => {
  const { prove } = setup(t);
  const original = stripped("04-bench/exp6-first-use/appointments/main.gamma");
  const p = prove(original);
  assert.deepEqual(p.prerequisites.map(row => row.event), ["CheckIn","CheckIn"]);
  assert.deepEqual(rule(p, "Present").facts, [{ a: "now", op: "<", b: "saved" }]);
  const late = prove(original.replace("now >= deadline", "now > deadline"));
  assert.deepEqual(rule(late, "Present").facts, [{ a: "now", op: "<=", b: "saved" }]);
  assert.deepEqual(lost(p, late).map(d => d.text), ["Lost proof of now < saved"]);
  assert.deepEqual(lost(late, p).map(d => d.text), ["Lost proof of now > saved"]);
});
