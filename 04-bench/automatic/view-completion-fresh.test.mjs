import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { program } from "../../compiler/bin/model/compare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { freshCompletion,checkFresh } from "../../compiler/bin/model/view-completion-fresh.mjs";
import { invoke,stripped } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-view-writes-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {dir,file:join(dir,"main.gamma")};
}
function review(t,source) {
  const {dir,file}=setup(t);
  writeFileSync(file,source);
  const cmd=invoke(dir,bin,["review","main.gamma","--out","audit"]);
  assert.equal(cmd.status,0,cmd.stderr+cmd.stdout);
  const e=JSON.parse(readFileSync(join(dir,"audit/report.json"))).evidence;
  const v=e.currentExecutions.viewCompletion.versions[0];
  assert.equal(v.status,"open");
  const row=v.writes[0];
  if (row.proof) {
    const script=join(dir,"audit/current",row.proof.file);
    assert.equal(hash(readFileSync(script)),row.proof.digest);
    const replies=execFileSync("z3",[script],{encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(replies,row.proof.expected);
    assert.equal(replies.length,2*(row.literals.length+Number(row.type==="String")));
  }
  return {row,v,text:cmd.stdout,projection:e.current.projection};
}

test("three computed labels never appear while printing. A one-line edit loses that fact",t=>{
  const print=stripped("04-bench/exp6-first-use/print/main.gamma");
  const {row,v,text}=review(t,print);
  assert.equal(row.status,"separated");
  assert.match(text,/a fresh job, v1 means unfinished when it reads/);
  assert.deepEqual(row.writes,[8,6]);
  assert.deepEqual(row.unfinished,{values:["Checking spool","Writing job","Checking receipt"],other:false});
  assert.deepEqual(row.terminal,{values:["Queued","Conflict","Cancelled"],other:false});
  assert.equal(checkFresh(v,{v1:"Checking receipt"},true).check,"fresh view completion");
  assert.equal(checkFresh(v,{v1:"Queued"},true),undefined);
  const edited=review(t,print.replace('{ "Queued" } else','{ "Checking receipt" } else'));
  assert.equal(edited.row.status,"open");
  assert.equal(edited.row.proof,undefined);
});

test("an arbitrary shelf, a restricted shelf and a successful delivery are different cases",t=>{
  const pickup=stripped("compiler/starter/machine/main.gamma");
  assert.equal(review(t,pickup).row.status,"open");
  const fixed=pickup.replace("enter Ready(e.shelf)",
    'if e.shelf == "Collected" { stay Expected } else { enter Ready(e.shelf) }');
  const {row,v}=review(t,fixed);
  assert.equal(row.status,"separated");
  assert.equal(row.unfinished.other,true);
  assert.deepEqual(row.terminal,{values:["Collected"],other:false});
  assert.equal(checkFresh(v,{v1:"shelf never named in the source"},false),undefined);
  assert.equal(checkFresh(v,{v1:"shelf never named in the source"},true).check,"fresh view completion");
  const same=pickup.replace('Collected(shelf) => "Collected"','Collected(shelf) => shelf');
  assert.equal(review(t,same).row.status,"open");
});

const app=(a,b,c,d)=>`module Board
version 1
event { Finish { side: Bool } }
states v1 { Working(String) terminal Closed(String) }
machine Board(left: Bool) {
  init() => { if left { enter Working("${a}") } else { enter Working("${b}") } }
  state Working(x) {
    on Finish(e) => { if e.side { enter Closed("${c}") } else { enter Closed("${d}") } }
  }
}
view v1 -> String {
  Working(x) => x
  Closed(x) => x
}
`;

test("all 81 two-by-two label assignments agree with four executions per program",async t=>{
  const labels=["north","south","west"], {dir,file}=setup(t);
  const {projection}=review(t,app(...labels,"west"));
  let separated=0;
  for (const a of labels) for (const b of labels) for (const c of labels) for (const d of labels) {
    writeFileSync(file,app(a,b,c,d));
    const p=await program(bin,file,false);
    const v={status:"open",version:"v1"};
    const r=freshCompletion(bin,file,p,projection,{versions:[v]});
    assert.equal(r.gap,undefined);
    const different=![a,b].some(x=>x===c||x===d);
    assert.equal(v.writes[0].status,different?"separated":"open");
    separated+=Number(different);
    for (const left of [true,false]) for (const side of [true,false]) {
      const step=advance(p,undefined,{atMs:0,init:{left}});
      const last=advance(p,step.frame,{atMs:0,event:{kind:"Finish",payload:{side}}});
      assert.deepEqual([step.observation.views.v1,last.observation.views.v1],[left?a:b,side?c:d]);
      for (const {views,done} of [step.observation,last.observation])
        assert.equal(checkFresh(v,views,done),undefined);
    }
  }
  assert.equal(separated,18);
});

test("copy via a record view and keep an omitted calculation open",t=>{
  const pickup=stripped("compiler/starter/machine/main.gamma");
  const publish=pickup.slice(0,pickup.indexOf("view v1"))+`type Public { stored_value: String }
view v1 -> Public {
  Expected => Public { stored_value: "In transit" }
  Ready(shelf) => Public { stored_value: shelf }
  Collected(shelf) => Public { stored_value: "Collected" }
}`;
  const fixed=publish.replace("enter Ready(e.shelf)",'enter Ready("On shelf")');
  assert.equal(review(t,fixed).row.status,"separated");
  const joined=publish.replace("enter Ready(e.shelf)",'enter Ready("Co" + e.shelf)');
  assert.equal(review(t,joined).row.status,"open");
});

test("a copied Boolean has only two cells",t=>{
  const bits=app("north","north","south","south").replaceAll("String","Bool")
    .replaceAll('"north"',"true").replaceAll('"south"',"false");
  const {row}=review(t,bits);
  assert.equal(row.status,"separated");
  assert.deepEqual(row.unfinished,{values:[true],other:false});
  assert.deepEqual(row.terminal,{values:[false],other:false});
  assert.equal(review(t,bits.replace("Closed(false)","Closed(true)")).row.status,"open");
});
