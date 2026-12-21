import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fixture,gamma } from "./choice-cases.mjs";
import { commitDeclarations } from "../../compiler/bin/model/declared.mjs";

const source = `module Seats
version 1
type Counts { used: Nat, free: Nat }
event { Take(Nat) }
states v1 { Open(Counts) }
machine Seats(capacity: Nat) {
  init() => enter Open(Counts { used: 0, free: capacity })
  state Open(s) {
    on Take(n) => {
      if n > s.free { stay Open(s) }
      else { stay Open(s with { used: s.used + n, free: s.free - n }) }
    }
  }
}
checks {
  invariant total in Open: saved.used + saved.free == start.capacity
  on init to Open { ensures empty: after.used == 0 }
  on Take in Open {
    let granted = if input > before.free { 0 } else { input }
    ensures moved: after.used == before.used + granted
  }
}`;

function cli(file,code,command,...args) {
  const r = spawnSync(gamma,[command,file,...args,"--json"],{
    maxBuffer:32<<20,encoding:"utf8",timeout:120000
  });
  assert.equal(r.status,code,r.error?.message ?? r.stderr+" "+r.stdout?.slice(-900));
  return JSON.parse(r.stdout);
}
const check = (file,code=0,...args)=>cli(file,code,"verify","--core",...args);
const status = (r,key)=>r.subjects[0].questions.find(q=>q.id==="check/"+key)?.status;

test("prove initial and all subsequent commits, including the unchanged exit",t=>{
  const {file,dir} = fixture(t,source);
  const out = join(dir,"proof");
  const r = check(file,0,"--out",out);
  assert.equal(r.status,"met");
  assert.deepEqual(r.required,["check/total","check/empty","check/moved","calculations"]);
  for (const name of ["total","empty","moved"]) assert.equal(status(r,name),"proved");
  const rows = r.subjects[0].questions;
  assert.equal(rows.find(q=>q.id==="check/total").coverage.length,3);
  assert.equal(rows.find(q=>q.id==="check/moved").coverage.length,2);
  assert.equal(check(file,0,"--recheck",out).recheck.status,"reproduced");
  const plain = fixture(t,source.split("checks {")[0]).file;
  assert.equal(check(plain,1,"--require","check/moved").status,"unverified");
  const moved = fixture(t,"\n"+source).file;
  const items = f=>commitDeclarations({commitChecks:check(f).subjects[0].commitChecks});
  assert.deepEqual(items(file).items.map(i=>i.body),items(moved).items.map(i=>i.body));
});

test("conservation and the requested movement are independent obligations",t=>{
  const still = fixture(t,source.replace("s with { used: s.used + n, free: s.free - n }","s")).file;
  const r = check(still,1);
  assert.equal(status(r,"total"),"proved");
  assert.equal(status(r,"moved"),"possible");
  assert.deepEqual(r.failures.map(f=>f.id),["check/moved"]);
  const lost = fixture(t,source.replace("free: s.free - n","free: s.free")).file;
  assert.notEqual(status(check(lost,1),"total"),"proved");
  const init = fixture(t,source.replace("free: capacity","free: 0")).file;
  assert.notEqual(status(check(init,1),"total"),"proved");
});

test("malformed scopes, hidden branches and missing fields fail closed",t=>{
  for (const text of [
    source.replace("on Take in Open","on Missing in Open"),
    source.replace("after.used == 0","after.typo == 0"),
    source.replace("ensures empty","ensures total"),
    source.replace("after.used == 0","before.used == 0"),
    source.replace("ensures moved: after.used == before.used + granted",""),
  ]) assert.equal(spawnSync(gamma,["check",fixture(t,text).file]).status,1);
  const extra = source.replace("Open(Counts)","Open(Counts) terminal Full")
    .replace("if n > s.free { stay Open(s) }","if n > s.free { enter Full }");
  assert.match(check(fixture(t,extra).file,1).failures[0].reason,/every exit/);
});

test("ordinary review checks the declared obligations and refuses an unresolved property",t=>{
  const {file} = fixture(t,source.replace("after.used == 0","after.used == 1"));
  const r = cli(file,2,"review");
  assert.equal(r.status,"unverified");
  assert.ok(r.evidence.currentChecks.failures.some(f=>f.id==="check/empty"));
});

test("a failed calculation cannot pass by removing a commit from the proof",t=>{
  const bad = source.replace("if n > s.free", "let faulty = 9 / (n - n) if n > s.free");
  const report = check(fixture(t,bad).file,1);
  assert.ok(report.failures.some(f=>f.id==="calculations"));
});

test("changing a claim changes review even when the executable stays identical",t=>{
  const old = fixture(t,source).file;
  const current = fixture(t,source.replace("after.used == 0","after.used >= 0")).file;
  const r = cli(old,1,"review",current);
  assert.ok(r.changes.some(c=>c.kind==="declaration-changed" && c.subject==="check empty"));
  assert.equal(r.evidence.currentChecks.status,"met");
});
