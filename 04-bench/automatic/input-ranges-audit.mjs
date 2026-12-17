// Count the executable wire schema before asking which queries succeeded.
// Reread the certificates from disk and probe a separate, uninstrumented build.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {checkedInputRanges,inputRanges} from "../../compiler/bin/model/input-ranges.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {layoutOf} from "../../compiler/bin/model/recover-runtime.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const runtime=new URL("../../compiler/bin/model/recover-runtime.mjs",import.meta.url).href;
const files=process.argv.slice(2);
assert.ok(files.length && new Set(files).size===files.length,"Pass distinct Gamma files");
const summary={files:files.length,numericPrograms:0,callerPrograms:0,channels:0,callers:0,numericChannels:0,
  fields:0,launch:0,callerFields:0,conditional:0,refined:0,proved:0,open:0,queries:0,trials:0};

function inventory({types,args,context,events}) {
  const keys=new Map();
  function read(t,path,event,declared=t,refined=false,depth=0) {
    assert.ok(depth<32,"Unbounded input shape");
    if (t===null) return;
    if (typeof t==="string") {
      if (Object.hasOwn(types,t)) return read(types[t],path,event,declared,refined,depth+1);
      if (t==="Bool" || t==="String") return;
      assert.ok(["Int","Nat","Duration","Instant","AttemptId"].includes(t));
      assert.ok(!keys.has(path));
      keys.set(path,{event,type:declared,base:t,refined});
      return;
    }
    const [kind,a,b]=t;
    if (kind==="refined") return read(a,path,event,declared,true,depth+1);
    const sub=kind==="record"?a:kind==="Option"?{"#Some":a}:kind==="Result"?{"#Ok":a,"#Err":b}:
      kind==="variants"?Object.fromEntries(Object.entries(a).map(([k,t])=>["#as_"+k,t])):
      kind==="Map"?{"#key":a,"#value":b}:{"#item":a};
    for (const [key,v] of Object.entries(sub)) read(v,path+"."+key,event,v,false,depth+1);
  }
  for (const [name,t] of Object.entries(args)) read(t,(Object.hasOwn(context,name)?"start.":"init.")+name,null);
  for (const [event,t] of Object.entries(events)) read(t,"event."+event,event);
  return keys;
}

function test(protocol,row) {
  const {intervals,example,event}=row;
  const values=new Set(intervals.flatMap(([a,b])=>[a-1,a,b,b+1]));
  for (const n of values) {
    const copy=structuredClone(example);
    let parent=copy,field="init";
    if (event!==null) {
      assert.equal(copy.event.kind,event);
      parent=copy.event;
      field="payload";
    }
    for (const k of row.wire.split(".").slice(event===null?1:2)) {
      parent=parent[field];
      if (k.startsWith("#")) {
        assert.equal(parent.tag,k.replace(/^#(as_)?/,""));
        field="value";
      } else field=k;
    }
    assert.ok(Object.hasOwn(parent,field));
    parent[field]=n;
    const validate=()=>event===null?protocol.arguments(copy.init):protocol.event(copy.event);
    if (intervals.some(([a,b])=>a<=n && n<=b)) validate();
    else assert.throws(validate,e=>["ProtocolError","RefinementError","ArithmeticError"].includes(e.name));
    summary.trials++;
  }
}

const machine=build=>Object.values(build.bindings).find(m=>m?.protocol && typeof m.step==="function");
for (const file of files) {
  const observed=await compile(gamma,file,runtime);
  const layout=layoutOf(machine(observed).protocol);
  const expected=inventory(layout);
  const dir=mkdtempSync(join(tmpdir(),"gamma-ranges-"));
  try {
    const r=JSON.parse(JSON.stringify(await inputRanges(gamma,file,observed.digest,dir)));
    assert.ok(checkedInputRanges(r,observed.digest),file+" "+r.error);
    assert.equal(r.rows.length,expected.size);
    assert.deepEqual(new Set(r.callers),new Set(Object.keys(layout.events)));
    assert.equal(r.totals.channels,1+Object.keys(layout.events).length);
    assert.equal(r.totals.numericChannels,new Set([...expected.values()].map(s=>s.event)).size);
    assert.equal(r.totals.fields,expected.size);
    assert.equal(r.totals.conditional,[...expected.keys()].filter(k=>k.includes(".#")).length);
    assert.equal(r.totals.refined,[...expected.values()].filter(s=>s.refined).length);
    assert.equal(r.totals.callerFields,[...expected.values()].filter(s=>s.event!==null).length);
    if (expected.size) summary.numericPrograms++;
    if (r.totals.callerFields) summary.callerPrograms++;
    for (const [key,n] of Object.entries(r.totals)) summary[key]+=n;
    for (const {proof} of r.declarations) {
      const path=join(dir,proof.file),script=readFileSync(path,"utf8");
      assert.equal(hash(script),proof.digest);
      assert.ok(script.includes(observed.digest));
      const answers=execFileSync("z3",[path],{encoding:"utf8"}).trim().split("\n");
      assert.deepEqual(answers,["sat","unsat","unsat"]);
      summary.queries++;
    }
    if (!expected.size) continue;
    const fresh=await compile(gamma,file);
    assert.equal(fresh.digest,observed.digest);
    for (const row of r.rows) {
      const {event,type,base}=row;
      assert.deepEqual(expected.get(row.wire),{event,type,base,refined:!!row.assertion});
      expected.delete(row.wire);
      if (row.status==="open") console.log(file,row.field,"open",row.reason);
      else test(machine(fresh).protocol,row);
    }
    assert.equal(expected.size,0);
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
assert.equal(summary.fields,summary.proved+summary.open);
console.log(JSON.stringify(summary));
