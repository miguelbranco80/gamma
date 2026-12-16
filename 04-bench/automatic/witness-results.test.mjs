// A complete finite oracle for the result projection. Every two-input
// truth table becomes a guard in the same reachable decision state.
// Compare every reported exclusion to actual stored constructors.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const inputs = [0,1,2,3];
const tables = [...Array(16).keys()];
const each = f => tables.map(f).join("\n");

function formula(mask) {
  const rows = inputs.filter(i => mask & (1 << i));
  const literal = i => "("+(i&1 ? "a" : "!a")+" && "+(i&2 ? "b" : "!b")+")";
  return rows.map(literal).join(" || ") || "a && !a";
}

test("all sixteen two-input predicates agree with the complete SQLite result set", async t => {
  const dir = mkdtempSync(join(tmpdir(),"gamma-results-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"truth.gamma");
  writeFileSync(file,`module Matrix
version 1
type Decision = Accept | Reject
`+each(i=>"fn test"+i+"(a:Bool,b:Bool) -> Bool {"+formula(i)+"}")+`
event { `+each(i=>"Try"+i)+` }
states v1 { Start `+each(i=>"terminal Done"+i+"(Decision)")+` }
machine Matrix(a: Bool, b: Bool) {
  init() => enter Start
  state Start {
`+each(i=>"    on Try"+i+" => enter Done"+i+"(if test"+i+"(a,b) { Accept } else { Reject })")+`
  }
}
view v1 -> String {
  Start => "starting"
`+each(i=>'  Done'+i+'(d) => match d { Accept => "yes" Reject => "no" }')+`
}
contract {
  witness yes: view(v1) == "yes"
  witness no: !(view(v1) == "yes") && is_terminal
}`);
  const {bindings:{matrixMachine:m,matrixViews:v}} = await compile(gamma,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"matrix",nowMs:()=>0});
  t.after(()=>db.close());
  const real = new Set();
  for (const i of tables) for (const x of inputs) {
    const id = i+"-"+x;
    db.createInstance(m,id,{a:!!(x&1),b:!!(x&2)});
    const step = db.dispatchEvent(m,id,{kind:"Try"+i});
    const yes = !!(i & (1 << x));
    assert.equal(step.state.tag,"Done"+i);
    assert.equal(step.state.value.tag,yes ? "Accept" : "Reject");
    assert.equal(v.v1(step.state),yes ? "yes" : "no");
    real.add(step.state.tag+"."+step.state.value.tag);
  }
  assert.equal(real.size,30);
  const run = invoke(dir,gamma,["verify",file,"--json","--out","proof"]);
  assert.equal(run.status,0,run.stderr);
  const {witnesses} = JSON.parse(run.stdout);
  assert.deepEqual(witnesses.map(w=>w.sourceCheck.excludedResults),[["Done0.Accept"],["Done15.Reject"]]);
  const table = JSON.parse(readFileSync(join(dir,"proof","witness-states.json"),"utf8"));
  const checked = new Set();
  for (const state of table.states) for (const result of state.results ?? []) {
    const key = state.tag+"."+result.name;
    assert.equal(result.excluded,!real.has(key),key);
    checked.add(key);
  }
  assert.equal(checked.size,32);
});
