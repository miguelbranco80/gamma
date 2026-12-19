import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { attempts } from "../../compiler/bin/core/graph.mjs";
import { prove, verifyInvariants } from "../../compiler/bin/core/proof.mjs";
import { questions, solve } from "../../compiler/bin/core/questions.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { fixture, gamma } from "./choice-cases.mjs";
import { counts, rack, sound, broken, lots, kiln, decisions } from "./core-cases.mjs";

function check(t, source, archive = false) {
  const { dir,file } = fixture(t,source);
  const out = archive ? dir : undefined;
  const plan = inductionPlan(gamma,file,undefined,{ events:true });
  const graph = attempts(plan);
  const { model,proof } = prove(graph,undefined,out);
  const { rows,proofs } = solve(model,questions(model),out);
  if (out) for (const p of [proof,...Object.values(proofs)]) {
    const input = readFileSync(join(dir,p.file),"utf8");
    assert.equal(new Set(p.obligations).size,p.expected.length);
    assert.deepEqual(execFileSync("z3",["-in"],{input,encoding:"utf8"}).trim().split(/\s+/),p.expected);
  }
  return { graph,model,rows,plan };
}

test("induction across arbitrarily many overwrites respects the actual input bound", t => {
  for (const limit of counts) for (const pair of [...sound,...broken]) {
    const { rows } = check(t,rack(limit,...pair));
    assert.equal(rows.find(r => r.event === "Show").status, sound.includes(pair) ? "proved" : "possible",
      JSON.stringify({limit,pair,rows}));
  }
});

test("the 31-day timer, arithmetic and absence of a successful exit are independent", t => {
  for (const [divisor,stay,safe] of decisions) for (const index of lots.keys()) {
    const { rows } = check(t,kiln(index,divisor,stay), index === 2 && stay);
    assert.equal(rows.find(r => r.id === "launch").status,"possible");
    assert.equal(rows.find(r => r.event === "Empty").status,safe ? "proved" : "possible");
    assert.equal(rows.find(r => r.id === "exit/Cooling").status,stay ? "excluded" : "possible");
    const timer = rows.find(r => r.expression === "timer");
    assert.equal(timer.status,"conditional");
    assert.equal(timer.marginMs,31 * 86400000);
  }
});

test("an impossible input, a failed start and an absent effect are different questions", t => {
  const empty = check(t,rack("self > 4 && self < 4","1","s"),true);
  assert.equal(empty.rows.find(r => r.id === "launch").status,"excluded");
  assert.equal(empty.rows.find(r => r.event === "Show").status,"excluded");
  const bad = check(t,rack(counts[0],"1 / (lots - lots)","s"));
  assert.equal(bad.rows.find(r => r.id === "launch").status,"possible");
  assert.equal(bad.rows.find(r => r.id === "start").status,"excluded");
  assert.equal(bad.rows.find(r => r.kind === "evaluation").status,"possible");
});

test("rebuild the induction and reject false hypotheses or lost sites", t => {
  const { graph,model,plan } = check(t,rack(counts[1],...sound[1]));
  const state = model.states.get("Loading");
  state.excluded = true;
  assert.throws(() => verifyInvariants(graph,undefined,model.states),/Uncertified induction/);
  assert.throws(()=>prove({...graph,edges:graph.edges.slice(1)}),/Changed attempt graph/);
  assert.throws(()=>prove({...graph,sites:graph.sites.slice(1)}),/Changed attempt graph/);
  plan.handlers.at(-1).sites.length = 0;
  assert.throws(() => attempts(plan),/changed effects/);
});

test("retain a site whose match tag exceeds the projection depth", t => {
  const boxes = ["Size","A","B","C","D"].map((ty,i)=>"type "+"ABCDE"[i]+" { item: "+ty+" }");
  const { rows } = check(t,`module Trial
version 1
type Size = Small | Large
${boxes.join("\n")}
states v1 { terminal End(Int) }
machine Trial(n: E) {
  init() => enter End(match n.item.item.item.item.item { Small => 1 Large => 0 })
}`);
  const site = rows.find(r => r.kind === "evaluation");
  assert.equal(site.status,"open");
  assert.equal(site.label,"End");
  assert.ok(site.reason);
});
