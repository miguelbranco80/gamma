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

  // Switch from existential witnesses to a universal rule in the
  // same finite application. Exclude two different negative cases.
  const source=readFileSync(file,"utf8").split("contract {")[0];
  const invariant=last=>"contract { invariant results: always (!((in Done0 && view(v1) == \"yes\") || "+
    "(in Done"+last+" && view(v1) == \"no\"))) }";
  for (const last of [15,14]) {
    writeFileSync(file,source+invariant(last));
    const run=invoke(dir,gamma,["verify",file,"--json"]);
    assert.equal(run.status,1,run.stdout.slice(0,280));
    const {claims,diagnostics}=JSON.parse(run.stdout);
    assert.deepEqual(diagnostics.map(d=>d.code),["E0807"]);
    const [{sourceCheck:s,execution:x}]=claims;
    const targets=["Done0.Accept","Done"+last+".Reject"];
    assert.deepEqual(s.candidateResults,targets);
    assert.deepEqual(s.excludedResults,targets.filter(tag=>!real.has(tag)));
    if (last===15) {
      assert.equal(s.status,"all-excluded");
      assert.equal(x.status,"unreplayed");
    } else {
      assert.notEqual(s.status,"all-excluded");
      assert.equal(x.observed.result,"Done14.Reject");
      assert.equal(x.proof.holds,false);
    }
  }
});

// For a join equal to a literal, every contributing string is a substring
// of that literal. Include the empty string, splits between surrogates,
// and a fresh outsider so that both truth values can be observed.
test("word guards agree with independent SQLite results for each possible split", async t => {
  const rows = [
    ["x + x", "abc", x=>x+x],
    ["x + x", "ab", x=>x+x],
    ["x + x", "", x=>x+x],
    ['"a" + x + "a"', "azb", x=>"a"+x+"a"],
    ['"a" + x + "a"', "aza", x=>"a"+x+"a"],
    ["pair(x,x)", "ab", x=>x+x],
    ["pair(x,y)", "ab", (x,y)=>x+y],
    ["pair(x,y)", "😀", (x,y)=>x+y],
    ["twice(x)", "😀", x=>x+x],
    ["twice(x)", "😀😀", x=>x+x],
    ["twice(pair(x,y))", "abba", (x,y)=>x+y+x+y],
    ["twice(pair(x,y))", "abab", (x,y)=>x+y+x+y],
    ['"ab" + "ba"', "abba", ()=>"abba"],
  ];
  const eachRow = f => rows.map(([word,target],i)=>{
    const value = JSON.stringify(target);
    const [a,b] = i%2 ? [value,word] : [word,value];
    return f(i,a+(i%3 ? " == " : " != ")+b);
  }).join("\n");
  const dir = mkdtempSync(join(tmpdir(),"gamma-words-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"words.gamma");
  writeFileSync(file,`module Words
version 1
fn pair(a:String,b:String) -> String { a + b }
fn twice(s:String) -> String { let copy = s copy + s }
type Decision = Yes | No
event { ${eachRow(i=>"Try"+i)} }
states v1 { Start ${eachRow(i=>"terminal Done"+i+"(Decision)")} }
machine Words(x:String,y:String) {
  init() => enter Start
  state Start {
    ${eachRow((i,guard)=>"on Try"+i+" => enter Done"+i+"(if "+guard+" { Yes } else { No })")}
  }
}
view v1 -> String {
  Start => "waiting"
  ${eachRow(i=>'Done'+i+'(d) => match d { Yes => "yes" No => "no" }')}
}
contract { witness yes: view(v1) == "yes" witness no: view(v1) == "no" }`);
  const { bindings:{wordsMachine:m,wordsViews:v} } = await compile(gamma,file);
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"word",nowMs:()=>0});
  t.after(()=>db.close());
  const real = new Set();
  let count = 0;
  for (const [i,[,target,assemble]] of rows.entries()) {
    const words = new Set(["","!"]);
    for (let start=0;start<target.length;start++) {
      for (let end=start+1;end<=target.length;end++) words.add(target.slice(start,end));
    }
    for (const x of words) for (const y of words) {
      const key = String(count++);
      db.createInstance(m,key,{x,y});
      assert.ok(db.dispatchEvent(m,key,{kind:"Try"+i}).accepted);
      const { state } = db.getState(key);
      const yes = (assemble(x,y)===target) === (i%3!==0);
      assert.equal(state.tag,"Done"+i);
      assert.equal(state.value.tag,yes ? "Yes" : "No");
      assert.equal(v.v1(state),yes ? "yes" : "no");
      real.add(state.tag+"."+state.value.tag);
    }
  }
  const run = invoke(dir,gamma,["verify",file,"--json","--out","proof"]);
  assert.equal(run.status,0,run.stderr);
  const { states } = JSON.parse(readFileSync(join(dir,"proof","witness-states.json"),"utf8"));
  const results = states.flatMap(s=>(s.results??[]).map(r=>[s.tag+"."+r.name,r.excluded]));
  assert.equal(results.length,2*rows.length);
  for (const [key,excluded] of results) assert.equal(excluded,!real.has(key),key);
});
