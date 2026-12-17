// Independent oracle. Only gamma build, ordinary SQLite and scripted
// replies. A TimedOut or UncertainCrash here is a tag, not a real failure.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { SqliteGammaStore } from "@gamma/runtime";
import { batchControl } from "../../compiler/bin/model/batch-control.mjs";
import { handleLines } from "../../compiler/bin/model/handle-answers.mjs";
import { batchHandles } from "../../compiler/bin/model/batch-handles.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { writeBatches } from "../../compiler/bin/model/write-batches.mjs";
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
function explore(source,ordered=false) {
  const dock = source===crates, start = dock ? "ABC" : "AB";
  const ok = dock ? "Loaded" : "Filed";
  const nodes = new Map(), paths = [];
  function visit(saved,queue,answered,path) {
    const history = ordered ? path.filter(a=>a.success).map(a=>a.body+a.target).join("") : "";
    const key = [saved,queue,answered,history].join("/");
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
      const next = [...path,{slot,reply,success,body,target,after,sent,pending}];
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

async function analyze(t,source,status="proved") {
  const dir = mkdtempSync(join(import.meta.dirname,".handles-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,source);
  const batch = await writeBatches(gamma,file,inductionPlan(gamma,file).digest);
  const control = await batchControl(gamma,file,batch);
  assert.equal(control.status,"proved",control.reason);
  const g = control.handles;
  assert.equal(g.status,status,g.reason);
  if (status!=="proved") assert.equal(g.nodes,undefined);
  return {g,file,batch,control};
}

const shared = app=>app.replace("code: second","code: first");

test("compare every request and actual close to the ordered SQLite histories",async t=>{
  for (const [rules,text,size,edges,must] of [
    [returns,returns,7,24,[1]],[returns,shared(returns),7,24,[1]],
    [swap,swap,12,36,[]],[swap,shared(swap),12,36,[]],[crates,crates,22,90,[0]],
  ]) {
    const {start,paths} = explore(rules,true);
    const m = await build(t,marked(text));
    const {g,control} = await analyze(t,text);
    assert.deepEqual([g.nodes.length,g.edges,g.required,g.matched],[size,edges,must,must]);
    if (rules!==text) assert.equal(control.origins.bodies.length,1);
    const seen = new Set(), labels = ids=>ids.map(i=>start[i]).join("");
    for (const path of paths) {
      replay(m,start,rules===crates ? {} : equal,true,path);
      let at=0;
      const history = [];
      for (const {slot,reply,success,body,target,pending,after} of path) {
        const n = g.nodes[at];
        seen.add([at,slot,reply].join("/"));
        const step = n.steps.find(s=>s.slot===slot && s.reply===reply);
        assert.ok(step);
        if (success) history.push({answer:start.indexOf(body),closed:start.indexOf(target)});
        at = step.to;
        const next = g.nodes[at];
        assert.equal(labels(next.pending),pending);
        assert.equal(labels(Object.values(next.saved)),after);
        assert.deepEqual(next.history,history);
      }
    }
    assert.equal(seen.size,edges);
    assert.equal(paths.length,edges);
  }
});

test("a required answer can belong to a different loan than the actual terminal close",async t=>{
  const wrong = shared(returns).replace("close s.a\n      send Desk.return_item(s.b.code, timeout: 3s)",
    "send Desk.return_item(s.a.code, timeout: 3s)\n      close s.a")
    .replace("send Desk.return_item(s.current.code, timeout: 3s)","");
  const {g} = await analyze(t,wrong);
  assert.deepEqual(g.required,[0]);
  assert.deepEqual(g.matched,[]);
  const history = [{answer:1,closed:0},{answer:0,closed:1}];
  assert.deepEqual(g.endings[1],{tag:"Clear",history});
  const path = [
    {slot:1,reply:"Filed",success:true,target:"A",after:"B",sent:"A",pending:"A"},
    {slot:0,reply:"Filed",success:true,target:"B",after:"",sent:"",pending:""}
  ];
  replay(await build(t,marked(wrong)),"AB",equal,true,path);
  const stopped = await analyze(t,returns.replace("send Desk.return_item(s.b.code, timeout: 3s)",""));
  assert.deepEqual([stopped.g.endings,stopped.g.required,stopped.g.matched],[[],[],[]]);
  assert.deepEqual(handleLines(stopped.control),[]);
  assert.equal(stopped.g.example,undefined);
  assert.deepEqual(stopped.g.withoutFailures,{endings:0,matched:[]});
});

test("swaps, repeated reads, pure moves and unsupported rebuilds",async t=>{
  const app = shared(returns);
  const reverse = await analyze(t,app.replace("a: x, b: y","a: y, b: x"));
  assert.deepEqual(reverse.g.slots,["saved.b","saved.a"]);
  assert.deepEqual(reverse.g.required,[0]);
  const retry = await analyze(t,app.replace("s.a.code","s.b.code"));
  const step = retry.g.nodes[0].steps.find(s=>s.reply==="TimedOut" && s.slot===0);
  assert.deepEqual(retry.g.nodes[step.to].pending,[1,1]);
  const via = await analyze(t,app.replace("external Desk","fn relay(h: Loan) -> Loan { h }\nexternal Desk")
    .replace("b: y","b: relay(y)").replace("current: s.b","current: relay(s.b)"));
  assert.deepEqual(via.g.required,[1]);
  const computed = await analyze(t,returns.replace("code: first",'code: first + "!"'));
  assert.equal(computed.control.origins.status,"unsupported");
  assert.deepEqual(computed.g.required,[1]);
  for (const text of [
    app.replace("close s.current","let v = s.current.code let h = s.current with { code: v } close h"),
    app.replace("stay First(s)",'if first == "rare" { stay First { a: s.b, b: s.a } } else { stay First(s) }'),
    app.replace("s.a.code","first")
  ]) await analyze(t,text,"unsupported");
});

test("changed projections disagree even with identical request and saved values",async t=>{
  const {file,control,batch} = await analyze(t,shared(returns));
  const runtime = new URL("../../compiler/bin/model/ownership-probe.mjs",import.meta.url).href;
  const build = await compile(gamma,file,runtime,{observeReleases:true});
  for (const change of [
    rows=>rows[0].sends[0].source="new.2",
    rows=>{
      // A coordinated relabeling preserves the apparent relation between
      // the request and the saved slot. Only the constructor can reject it.
      rows[0].saved = {"saved.a":"new.2","saved.b":"new.1"};
      for (const s of rows[0].sends) s.source=s.source==="new.1" ? "new.2" : "new.1";
    },
    rows=>rows.find(r=>r.from==="First" && r.event.endsWith("::TimedOut")).saved=
      {"saved.a":"saved.b","saved.b":"saved.a"},
    rows=>rows.find(r=>r.to==="Clear").closes[0].ordinal++,
    rows=>rows.find(r=>r.to==="Clear").closes.pop(),
    (_,m)=>m.resource="Other",
    (_,m)=>m.sites[0].line++,
    (_,m)=>m.sites.reverse()
  ]) {
    const copy = structuredClone(build.observed.$batchMoves);
    change(copy.rows,copy);
    const result = await batchHandles(gamma,file,control,batch,{...build,observed:{...build.observed,$batchMoves:copy}});
    assert.equal(result.status,"disagreement",result.reason);
    assert.equal(result.nodes,undefined);
  }
});

test("constructor positions survive same-line declarations and unrelated external definitions",async t=>{
  const app = shared(returns).replace("external Desk",`external Elsewhere {
    send other(c: String, timeout: Duration) -> Done closes Loan | TimedOut | UncertainCrash
  } external Desk`).replace(/\s*\n\s*/g," ");
  const {g} = await analyze(t,app);
  assert.deepEqual(g.sites,[{index:0,line:1},{index:1,line:1}]);
  assert.deepEqual(g.matched,[1]);
});

test("close observations must come from the same state and reply",async t=>{
  const {file,control,batch} = await analyze(t,shared(returns));
  const runtime = new URL("../../compiler/bin/model/ownership-probe.mjs",import.meta.url).href;
  const build = await compile(gamma,file,runtime,{observeReleases:true});
  const {returnsMachine:m,$releases} = build.observed;
  for (const wrong of [{event:{kind:"Desk.return_item::TimedOut"}},{state:"Wrong"}]) {
    const changed = {...m,step(...args) {
      const d = m.step(...args);
      for (const actual of $releases) Object.assign(actual,wrong);
      return d;
    }};
    const observed = {...build.observed,returnsMachine:changed};
    const g = await batchHandles(gamma,file,control,batch,{...build,observed});
    assert.equal(g.status,"disagreement",g.reason);
    assert.match(g.reason,/Different handle closed/);
    assert.equal(g.endings,undefined);
  }
});

test("a long sequence of swaps and later retries still closes the two original objects",async t=>{
  const {g} = await analyze(t,shared(swap));
  let saved = "AB", pending = "AB", at = 0;
  const path = [];
  function append(slot,reply) {
    const success = reply==="Filed", target = saved[0];
    saved = success ? saved.slice(1) : [...saved].reverse().join("");
    const sent = success ? saved : target;
    pending = success ? sent : pending.slice(0,slot)+pending.slice(slot+1)+sent;
    path.push({slot,reply,success,target,after:saved,sent,pending});
    at = g.nodes[at].steps.find(s=>s.slot===slot && s.reply===reply).to;
  }
  for (let i=0;i<129;i++) append(i%2,i%3 ? "TimedOut" : "UncertainCrash");
  append(1,"Filed");
  for (let i=0;i<128;i++) append(0,"TimedOut");
  append(0,"Filed");
  replay(await build(t,marked(shared(swap))),"AB",equal,true,path);
  assert.deepEqual(g.nodes[at].history.map(h=>h.closed),[1,0]);
});

test("an interruption can remove an agreement that holds on every clean completion",async t=>{
  const normal = await analyze(t,shared(returns));
  assert.match(handleLines(normal.control)[0],/Even with retries.*Clear.*original First.b.*its code/);
  const {g,control} = await analyze(t,shared(swap));
  assert.deepEqual(g.withoutFailures,{endings:2,matched:[1]});
  assert.deepEqual(g.lost,[1]);
  const {path,atStep,terminal} = g.example;
  assert.equal(terminal,"Clear");
  assert.deepEqual(path.map(e=>e.reply),["TimedOut","Filed","Filed"]);
  assert.equal(path[atStep].source,0);
  assert.equal(path[atStep].closed,1);
  const x = g.execution;
  assert.equal(x.status,"replayed");
  assert.deepEqual([x.samePath,x.source,x.closed,x.attemptId],[true,0,1,3]);
  assert.deepEqual(x.trace.map(t=>t.atMs),[0,3000,3000,3000]);
  assert.deepEqual(x.trace.slice(1).map(t=>t.input.event.attemptId),[1,3,4]);
  assert.match(handleLines(control)[0],/SQLite.*3000 ms.*Filed #3.*First.a.*First.b/);
  assert.match(handleLines(control)[1],/Queue model.*Clear.*First.b.*TimedOut/);
  const {paths} = explore(swap,true);
  const found = paths.find(p=>p.length===path.length && p.every((s,i)=>
    s.slot===path[i].slot && s.reply===path[i].reply && s.body==="AB"[path[i].source] &&
    (!s.success || s.target==="AB"[path[i].closed])));
  assert.ok(found);
  replay(await build(t,marked(shared(swap))),"AB",equal,true,found);
  const single = await analyze(t,shared(returns).replace("y.code","x.code"));
  assert.deepEqual(single.g.matched,[0,1]);
  assert.equal(single.g.example,undefined);
  assert.deepEqual(single.g.lost,[]);
});

test("a slower head changes which actual timeout exposes the lost close",async t=>{
  const {g} = await analyze(t,shared(swap).replace("x.code, timeout: 3s","x.code, timeout: 7s"));
  const x = g.execution;
  assert.equal(x.status,"replayed");
  assert.equal(x.samePath,false);
  assert.deepEqual([g.example.path[0].slot,x.choices[0].slot],[0,1]);
  assert.deepEqual(x.trace.slice(1).map(t=>t.input.event.attemptId),[2,3,4]);
  assert.deepEqual([x.source,x.closed,x.attemptId],[0,1,3]);
});

test("two swaps in one recovery sweep can undo the model's first swap",async t=>{
  const crash = shared(swap).replace("on Desk.return_item::{TimedOut | UncertainCrash} => {",
    "on Desk.return_item::TimedOut => { send Desk.return_item(s.a.code, timeout: 3s) stay First(s) } on Desk.return_item::UncertainCrash => {");
  const two = await analyze(t,crash);
  assert.deepEqual(two.g.lost,[1]);
  assert.equal(two.g.execution.status,"open");
  assert.match(handleLines(two.control)[0],/Queue model.*UncertainCrash/);
  const {g} = await analyze(t,crash.replace("send Desk.return_item(s.a.code, timeout: 3s) stay First(s)","stay First(s)"));
  const x = g.execution;
  assert.equal(x.status,"replayed");
  assert.equal(x.samePath,false);
  assert.deepEqual(x.choices.map(s=>s.reply),["TimedOut","UncertainCrash","Filed","Filed"]);
  assert.deepEqual(x.reboots,[{attemptId:2,kind:"Desk.return_item",atMs:3000,boot:1}]);
  assert.deepEqual(x.calls.map(c=>c.boot),[1,1,2,2]);
  assert.deepEqual([x.source,x.closed,x.attemptId],[0,1,3]);
});

test("an altered claim or a different equal-valued close only on real attempts invalidates the history",async t=>{
  const {file,control,batch} = await analyze(t,shared(swap));
  const runtime = new URL("../../compiler/bin/model/ownership-probe.mjs",import.meta.url).href;
  const build = await compile(gamma,file,runtime,{observeReleases:true});
  const {returnsMachine:m,$releases} = build.observed;
  const changed = {...m,step(...args) {
    const d = m.step(...args);
    if (args[1].attemptId===3) $releases.at(-1).handle=d.nextState.value.current;
    return d;
  }};
  const observed = {...build.observed,returnsMachine:changed};
  const g = await batchHandles(gamma,file,control,batch,{...build,observed});
  assert.equal(g.status,"disagreement",g.reason);
  assert.match(g.reason,/Different handle closed/);
  assert.equal(g.execution,undefined);
  const proto = SqliteGammaStore.prototype, original = proto.claimPendingOutbox;
  t.mock.method(proto,"claimPendingOutbox",function(...args){
    return original.apply(this,args).map(c=>c.attemptId===3 ? {...c,timeoutMs:c.timeoutMs-1} : c);
  });
  const rejected = await batchControl(gamma,file,batch);
  assert.equal(rejected.status,"disagreement",rejected.reason);
  assert.match(rejected.reason,/claim|command/i);
  assert.equal(rejected.handles,undefined);
});
