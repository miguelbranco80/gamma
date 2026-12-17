// Independent examples. Only gamma build, ordinary SQLite and scripted
// replies. A TimedOut or UncertainCrash here is a tag, not a real failure.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { SqliteGammaStore } from "@gamma/runtime";
import { subjects } from "../auto-holdout/subjects.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const returns = subjects.find(s=>s.id==="returns/parallel").source;
const crates = readFileSync(join(import.meta.dirname,"../automatic/crates.gamma"),"utf8");
const swap = returns.replace("stay First(s)","stay First { a: s.b, b: s.a }");

// The second ordinary build adds a passive identity to each allocation.
// Mark what each send actually reads and what each close consumes. Neither
// the original branches nor any reply can depend on the extra field.
function marked(source) {
  const actor = source===crates ? "Dock" : "Desk";
  const id = {x:"A",y:"B",a:"A",b:"B",c:"C"};
  return source.replace(": String }",": String, origin: String }")
    .replace(/let (\w) = (?:Loan|Label) \{ [^}]+ \}/g,(line,v)=>
      line.slice(0,-2)+', origin: "'+id[v]+'" }')
    .replace("external "+actor+" {","external "+actor+" { emit closed(origin: String)")
    .replace(", timeout: Duration",", origin: String, timeout: Duration")
    .replace(/\(([\w.]+)\.(code|mark), timeout:/g,"($1.$2, $1.origin, timeout:")
    .replace(/close ([\w.]+)/g,"emit "+actor+".closed($1.origin) close $1");
}

async function build(t,source) {
  const dir = mkdtempSync(join(import.meta.dirname,".origins-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma"), ts = join(dir,"client.ts");
  writeFileSync(file,source);
  execFileSync(gamma,["build",file,ts]);
  const app = await import(pathToFileURL(ts).href);
  return app.returnsMachine ?? app.cratesMachine;
}

// Independent rules. A and B are first and second loan, or amber and
// blue. C is coral. The reply names a position, never a unique value.
function explore(source) {
  const dock = source===crates, start = dock ? "ABC" : "AB";
  const ok = dock ? "Loaded" : "Filed";
  const nodes = new Map(), paths = [];
  function visit(saved,queue,answered,path) {
    const key = [saved,queue,answered].join("/");
    if (!nodes.has(key)) nodes.set(key,{saved,queue,answered,path});
  }
  visit(start,start,"",[]);
  for (const {saved,queue,answered,path} of nodes.values()) {
    const target = dock ? saved.at(-1) : saved[0];
    for (const [slot,body] of [...queue].entries()) for (const reply of [ok,"TimedOut","UncertainCrash"]) {
      const success = reply===ok;
      const after = success ? saved.replace(target,"") : source===swap ? [...saved].reverse().join("") : saved;
      const sent = success ? after : target;
      const pending = success ? sent : queue.slice(0,slot)+queue.slice(slot+1)+sent;
      const seen = success ? [...new Set(answered+body)].sort().join("") : answered;
      const next = [...path,{slot,reply,success,target,after,sent,pending}];
      paths.push(next);
      visit(after,pending,seen,next);
    }
  }
  const endings = [...nodes.values()].filter(x=>!x.saved).map(x=>x.answered).sort();
  const queues = [...new Set([...nodes.values()].map(n=>n.saved+"/"+n.queue))].sort();
  return {start,paths,counts:[nodes.size,paths.length,endings,queues]};
}

function replay(machine,start,args,labels,path,wrongSlot=false) {
  const dock = start==="ABC";
  const values = dock ? {A:"amber",B:"blue",C:"coral"} : {A:args.first,B:args.second};
  const mark = id=>labels ? {origin:id} : {};
  const payload = id=>({[dock?"stamp":"code"]:values[id],...mark(id)});
  const item = id=>({[dock?"mark":"code"]:values[id],...mark(id)});
  const kind = dock ? "Dock.load" : "Desk.return_item";
  const db = new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>0});
  try {
    const rows = [], live = ()=>rows.filter(r=>r.status==="Dispatched");
    const outbox = db.db.prepare("SELECT attempt_id, status, payload_json FROM outbox ORDER BY attempt_id");
    function check(saved,sent,pending) {
      const claims = db.claimPendingOutbox("run",0,machine.protocol.command);
      assert.equal(claims.length,sent.length);
      for (const [i,c] of claims.entries()) {
        assert.deepEqual([c.attemptId,c.claimGen,c.kind],[rows.length+1,1,kind]);
        assert.deepEqual(c.payload,payload(sent[i]),"wrong queued argument");
        assert.equal(c.timeoutMs,dock ? {A:1000,B:2000,C:3000}[sent[i]] : 3000);
        rows.push({claim:c,status:"Dispatched"});
      }
      const actual = outbox.all();
      assert.deepEqual(actual.map(r=>[r.attempt_id,r.status]),rows.map(r=>[r.claim.attemptId,r.status]),
        "wrong attempt settled or cancelled");
      assert.deepEqual(actual.filter(r=>r.status==="Dispatched").map(r=>JSON.parse(r.payload_json)),
        [...pending].map(payload),"different live requests or order");
      const tag = (dock ? ["Aboard","One","Two","Three"] : ["Clear","Second","First"])[saved.length];
      const [a,b,c] = [...saved].map(item);
      const value = dock ? [null,a,{x:a,y:b},{x:a,y:b,z:c}] : [null,{current:a},{a,b}];
      assert.deepEqual(db.getState("run").state,saved ? {tag,value:value[saved.length]} : {tag});
    }
    db.createInstance(machine,"run",args);
    check(start,start,start);
    for (const {slot,reply,success,target,after,sent,pending} of path) {
      const active = live(), c = active[wrongSlot ? 1-slot : slot].claim;
      const result = db.dispatchEvent(machine,"run",{kind:kind+"::"+reply,attemptId:c.attemptId,claimGen:c.claimGen});
      assert.ok(result.accepted && !result.duplicate && !result.deferred);
      assert.deepEqual(result.emits.map(e=>e.payload),labels && success ? [{origin:target}] : []);
      if (success) for (const r of active) r.status="Cancelled";
      active[slot].status="Settled";
      check(after,sent,pending);
    }
  } finally { db.close(); }
}

// Each row pins node and edge counts, terminal sets of answered origins,
// and every saved order/live queue independently of how it was reached.
const equal = {first:"same",second:"same"}, distinct = {first:"left",second:"right"};
for (const [name,source,expected] of [
  ["returns",returns,[7,24,["AB","B"],["/","AB/AA","AB/AB","AB/BA","B/B"]]],
  ["swapping returns",swap,[11,36,["A","AB","B"],["/","A/A","AB/AB","AB/BB","B/B","BA/AA","BA/BA"]]],
  ["crates",crates,[19,87,["A","AB","ABC","AC"],["/","A/A","AB/AB","AB/BB","ABC/ABC","ABC/ACC","ABC/BCC","ABC/CCC"]]]
]) test(name+" · every ordered queue, slot and reply in SQLite",async t=>{
  const {start,paths,counts} = explore(source);
  assert.deepEqual(counts,expected);
  for (const labels of [false,true]) {
    const m = await build(t,labels ? marked(source) : source);
    for (const args of source===crates ? [{}] : [distinct,equal])
      for (const path of paths) replay(m,start,args,labels,path);
  }
});

test("even equal arguments expose a different retry origin or settlement slot",async t=>{
  const {start,paths} = explore(returns);
  const path = paths.find(p=>p.length===1 && p[0].reply==="TimedOut");
  const changed = returns.replace("s.a.code","s.b.code");
  const plain = await build(t,changed), tagged = await build(t,marked(changed));
  replay(plain,start,equal,false,path);
  assert.throws(()=>replay(plain,start,distinct,false,path),/wrong queued argument/);
  assert.throws(()=>replay(tagged,start,equal,true,path),/wrong queued argument/);
  const baseline = await build(t,returns);
  assert.throws(()=>replay(baseline,start,equal,false,path,true),/wrong attempt settled or cancelled/);
});
