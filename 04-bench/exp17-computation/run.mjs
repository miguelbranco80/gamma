import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from "node:fs";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";
import {source,edits} from "./cases.mjs";

const root = resolve(import.meta.dirname,"../..");
const scratch = join(root,"gamma-reports/trial17");
mkdirSync(scratch,{recursive:true});
const cwd = mkdtempSync(join(scratch,"run-"));
const gamma = (args,code=0)=>{
  const p = spawnSync(join(root,"compiler/bin/gamma"),args,{cwd,encoding:"utf8",timeout:30000,env:{...process.env,TMPDIR:cwd}});
  assert.ifError(p.error);
  assert.equal(p.status,code,p.stderr+p.stdout);
  return p.stdout+p.stderr;
};
async function compile(name,src) {
  writeFileSync(join(cwd,name+".gamma"),src);
  gamma(["check",name+".gamma"]);
  gamma(["build",name+".gamma",name+".ts","--local"]);
  return import(pathToFileURL(join(cwd,name+".ts")));
}
const f = await compile("pure",source);
const max = Number.MAX_SAFE_INTEGER;
const end = {tag:"End"};
const chain = a=>a.reduceRight((tail,item)=>({tag:"More",value:{item,tail}}),end);
const book = n=>({free:n,held:end,shipped:0});
// The proof requires a bound on the total, yet this is a well-typed host input.
assert.throws(()=>f.release({...book(max),held:chain([1])}),{name:"ArithmeticError"});
const roots = new Set([max,max-1]);
for(let i=0;i<4096;i++) roots.add(i);
for(let k=1;k<=94906265;k=k*2+1)
  for(const j of [k,94906266-k]) for(const delta of [-1,0,1]) roots.add(j*j+delta);
for(const n of roots) {
  const r = BigInt(f.root(n));
  assert.ok(r*r<=BigInt(n) && BigInt(n)<(r+1n)**2n);
}
let sorts=0,searches=0;
function inputs(a) {
  const sorted = [...a].sort((x,y)=>x-y);
  assert.deepEqual(f.sort(chain(a)),chain(sorted));
  sorts++;
  if(a.every((v,i)=>v===sorted[i])) {
    for(const k of [0,1,2,3,max]) {
      const j=sorted.findIndex(v=>v>=k);
      assert.equal(f.lowerBound(chain(a),k),j<0?a.length:j);
      searches++;
    }
  }
  if(a.length<6) for(const v of [0,1,2,max]) inputs([...a,v]);
}
inputs([]);
let steps=0;
function walk(n,b,held,shipped,depth) {
  if(!depth) return;
  for(const op of [0,1,2,"release","ship"]) {
    const free = n-shipped-held.reduce((a,x)=>a+x,0);
    let next,units=held,sent=shipped;
    if(typeof op==="number") {
      next=f.reserve(b,op);
      if(op>0 && op<=free) units=[op,...held];
    } else {
      next=f[op](b);
      if(op==="ship") sent+=held[0]??0;
      units=held.slice(1);
    }
    assert.deepEqual(next,{free:n-sent-units.reduce((a,x)=>a+x,0),held:chain(units),shipped:sent});
    steps++;
    walk(n,next,units,sent,depth-1);
  }
}
for(const n of [0,1,2,3,4,max]) walk(n,book(n),[],0,5);
console.log({roots:roots.size,sorts,searches,steps});

const bad = {};
for (const [id,src] of Object.entries(edits)) bad[id]=await compile(id,src);
assert.equal(bad.square.root(4),1);
assert.equal(bad.duplicate.lowerBound(chain([1,1]),1),2);
assert.deepEqual(bad.erase.sort(chain([1,1])),chain([1]));
assert.equal(bad.refund.release(f.reserve(book(10),3)).free,7);
assert.throws(()=>bad.stuck.root(4),RangeError);
assert.throws(()=>bad.overshoot.reserve(book(max),1),{name:"ArithmeticError"});
console.log("All six type-correct edits reproduced.");

// Probe the current frontends. A change in support should prompt a new study.
for(const name of ["root","lowerBound","sort","reserve","ship","release"])
  assert.match(gamma(["lean","pure.gamma",name],1),/E0810/);
const header="module Probe\nversion 1\n";
const id=await compile("wire",header+"fn identity(xs: List<Nat>) -> List<Nat> { xs }");
assert.deepEqual(id.identity([1,2]),[1,2]);
for (const body of ["fn get(xs: List<Nat>) -> Nat { xs[0] }","fn test(n: Nat) -> Nat { while n > 0 { n - 1 } }"]) {
  writeFileSync(join(cwd,"probe.gamma"),header+body);
  assert.match(gamma(["check","probe.gamma"],1),/parse error/);
}
const wrapper=await compile("wrapper",readFileSync(new URL("wrapper.gamma",import.meta.url),"utf8"));
const client=wrapper.createExample({db:":memory:",externals:{}});
try {assert.equal(client.create("sample",{n:81}).state.value,9);} finally {await client.close();}
const report=JSON.parse(gamma(["verify","wrapper.gamma","--core","--require","calculations","--json"],1));
assert.equal(report.subjects[0].questions.find(q=>q.kind==="evaluation").status,"open");
console.log("Public compiler checks and wrapper reproduced.");

// Count chain cells passed to structuredClone in a separate run. Time
// ordinary data, without instrumentation, until the host's first stack limit.
if (process.argv.includes("--cost")) for (const n of [64,128,256,512,1024,2048,4096]) {
  const values=Array.from({length:n},(_,i)=>i);
  const start=performance.now();
  try {
    assert.equal(f.lowerBound(chain(values),n),n);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    console.log(n,e.message);
    break;
  }
  const ms=Math.round(performance.now()-start);
  let sizeReads=0,searchReads=0;
  if(n<=512) {
    const copy=globalThis.structuredClone;
    let visits=0;
    try {
      globalThis.structuredClone = (value,...args)=>{
        for(let t=value;t?.tag==="More";t=t.value.tail) visits++;
        return copy(value,...args);
      };
      assert.equal(f.size(chain(values)),n);
      sizeReads=visits;
      visits=0;
      assert.equal(f.lowerBound(chain(values),n),n);
      searchReads=visits;
    } finally { globalThis.structuredClone=copy; }
  }
  console.log(n,ms+"ms",sizeReads||"-",searchReads||"-");
}
