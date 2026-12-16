import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { invoke } from "./bare.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { replayTickets } from "../../compiler/bin/model/ticket-lookup-run.mjs";
import { ticketLookups,ticketLookupLines } from "../../compiler/bin/model/ticket-lookups.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const losses = ["TimedOut","UncertainCrash"];
const desk = {write:"Depot.write_one",read:"Depot.find_it",triggers:losses};
const base = [{atMs:0,init:{ticketId:"prior",rack:"north",tone:"blue"}}];

function app(key="rack",color="tone",lookup='"shared"') {
  return `module Stock
version 1
external Depot {
  send write_one(reference: String, shade: String, timeout: Duration)
    -> Stored(String) | TimedOut | UncertainCrash
  send readonly find_it(place: String, label: String, timeout: Duration)
    -> Located(String) | TimedOut
}

task Stock(ticket_id: String, rack: String, tone: String) -> String key ticket_id uses Depot {
  let item: String = await Depot.write_one(${key}, ${color}, timeout: 5s) as Writing {
    Stored(x) => resume x
    TimedOut | UncertainCrash => await Depot.find_it(rack, ${lookup}, timeout: 5s) as Finding {
      Located(x) => resume x
      TimedOut => retry
    }
  }
  return item
}

view v1 -> String {
  Writing | Finding => "working"
  Returned(x) => x
}
`;
}

async function inspect(t,text,seed=base,route=desk,digest) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-two-tickets-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  writeFileSync(file,text);
  const c = await compile(bin,file);
  const seeds = {groups:new Map([[0,[seed]]]),gaps:[]};
  const r = await ticketLookups(bin,file,digest??c.digest,seeds,[route]);
  return {r,entry:c.bindings.gammaEntry};
}

// Separate public-service oracle. Vary equality of the two racks and the
// two tones independently and compare every field observed at the desk.
// No verifier proposals, operation names from reports or receipt matching.
async function tryPair(entry,left,right) {
  const writes = [], lookups = [];
  const service = entry.open({db:":memory:",externals:{Depot:{
    writeOne(args,ctx) { writes.push({args,id:ctx.instanceId}); return {tag:"TimedOut"}; },
    findIt(args,ctx) { lookups.push({args,id:ctx.instanceId}); return {tag:"Located",value:"one answer"}; }
  }}});
  try {
    const shop = service.for("store");
    const a = shop.submit("left",left), b = shop.submit("right",right);
    assert.equal(await service.step(),2);
    assert.equal(await service.step(),2);
    assert.deepEqual([a.status("v1"),b.status("v1")],["one answer","one answer"]);
    for (const calls of [writes,lookups]) assert.deepEqual(calls.map(c=>c.id).sort(),
      ['["store","left"]','["store","right"]']);
    return (writes[0].args.reference!==writes[1].args.reference || writes[0].args.shade!==writes[1].args.shade) &&
      lookups[0].args.place===lookups[1].args.place && lookups[0].args.label===lookups[1].args.label;
  } finally { await service.close(); }
}

test("12 programs, 192 pairs of real tickets, including two fields on the read",async t=>{
  const starts = ["north","south"].flatMap(rack=>["blue","red"].map(tone=>({rack,tone})));
  let observed = 0;
  for (const key of ["ticket_id","rack"]) for (const color of ["tone",'"plain"']) {
    for (const lookup of ["ticket_id","tone",'"shared"']) {
      const {r,entry} = await inspect(t,app(key,color,lookup));
      let pairs = 0;
      for (const a of starts) for (const b of starts) pairs += Number(await tryPair(entry,a,b));
      const expected = lookup==="ticket_id" ? 0 : key==="ticket_id" ? (lookup==="tone" ? 4 : 8) :
        (lookup!=="tone" && color==="tone" ? 4 : 0);
      const label = [key,color,lookup].join(" ");
      assert.equal(pairs,expected,label);
      observed += Number(pairs>0);
      assert.equal(r.status,pairs ? "sampled":"unreached",r.error??label);
      assert.deepEqual(r.samples.map(s=>s.loss),pairs ? losses : [],label);
      assert.equal(r.explored.runs,pairs ? 2 : 0);
      for (const s of r.samples) {
        const [a,b] = s.tickets;
        assert.equal(a.scope,b.scope);
        assert.notEqual(a.id,b.id);
        assert.notDeepEqual(a.calls[0].payload,b.calls[0].payload);
        assert.deepEqual(a.calls[1].payload,b.calls[1].payload);
        for (const ticket of s.tickets) {
          assert.equal(ticket.instanceId,JSON.stringify([ticket.scope,ticket.id]));
          assert.deepEqual(ticket.trace.map(t=>t.event),["Init",desk.write+"::"+s.loss,desk.read+"::Located"]);
          assert.equal(ticket.views.v1,s.answer.value);
        }
      }
    }
  }
  assert.equal(observed,5);
});

// A separate calendar keeps one row per room and time. Both attempts
// reach the calendar and both replies disappear before the callers read.
async function calendar(entry) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE reservations(room TEXT, slot TEXT, owner TEXT, PRIMARY KEY(room,slot))");
  const write = db.prepare("INSERT OR IGNORE INTO reservations VALUES(?,?,?)");
  const read = db.prepare("SELECT owner FROM reservations WHERE room=? AND slot=?");
  const keys = new Set();
  const service = entry.open({db:":memory:",externals:{Calendar:{
    check() { return {tag:"Known"}; },
    claim({key,room,slot}) {
      keys.add(key);
      write.run(room,slot,key);
      return {tag:"TimedOut"};
    },
    lookup({room,slot}) { return {tag:"Holder",value:read.get(room,slot).owner}; }
  }}});
  try {
    const guests = ["Jo","Ali"].map((customer,i)=>service.for("lab").submit(String(i),
      {room:"workshop",slot:"noon",customer}));
    for (let n=0;n<3;n++) assert.equal(await service.step(),2);
    assert.equal(keys.size,2);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM reservations").get().n,1);
    return guests.map(g=>g.status("v1").status).sort();
  } finally { await service.close(); db.close(); }
}

test("a shared room lookup can distinguish the two tickets or confirm both",async t=>{
  const room = readFileSync(join(import.meta.dirname,"../exp6-first-use/rooms/main.gamma"),"utf8");
  const seed = [{atMs:0,init:{operation:"prior",room:"studio",slot:"morning",customer:"Ada"}},
    {atMs:0,event:{kind:"Calendar.check::Known",attemptId:1,claimGen:1}}];
  const route = {write:"Calendar.claim",read:"Calendar.lookup",triggers:losses};
  for (const edited of [false,true]) {
    const {r,entry} = await inspect(t,edited ? room.replace("owner == operation",'owner != ""') : room,seed,route);
    assert.equal(r.status,"sampled",r.error);
    assert.equal(r.program.enforcements,3);
    assert.deepEqual(await calendar(entry),["Booked",edited?"Booked":"Conflict"]);
    assert.deepEqual(r.samples.map(x=>x.loss),losses);
    for (const {tickets,answer} of r.samples) {
      assert.deepEqual(answer,{tag:"Holder",value:tickets[0].instanceId});
      assert.deepEqual(tickets.map(x=>x.views.v1.status),["Booked",edited?"Booked":"Conflict"]);
      for (const t of tickets) {
        assert.equal(t.calls[1].payload.key,t.instanceId);
        assert.deepEqual(t.calls[2].payload,{room:"studio",slot:"morning"});
      }
    }
    assert.match(ticketLookupLines(r)[0],/Two tickets .*Calendar.claim.*Calendar.lookup/);
    assert.match(ticketLookupLines(r)[1],edited ? /both tickets/ : /"Conflict"/);
  }
});

test("a rejected lookup differs from a sent lookup with no shared receipt",async t=>{
  const deny = app()+'contract { enforce own on Depot.find_it(place, label) => label == ticket_id }\n';
  const exclusive = app()+'contract { enforce own on Depot.find_it::Located(place, label, owner) => owner == ticket_id }\n';
  const {r:blocked} = await inspect(t,deny);
  assert.equal(blocked.status,"unreached",blocked.error);
  assert.ok(blocked.gaps.includes("ContractError"));
  assert.deepEqual(ticketLookupLines(blocked),[]);
  const {r} = await inspect(t,exclusive);
  assert.equal(r.status,"sampled",r.error);
  assert.equal(r.samples.length,2);
  for (const s of r.samples) {
    assert.equal(s.answer,undefined);
    for (const t of s.tickets) {
      assert.deepEqual(t.trace.at(-1).active,[desk.read]);
      assert.equal(t.views,undefined);
    }
  }
  assert.equal(ticketLookupLines(r).length,1);
});

test("a nested ticket field can separate bodies even when the outer field and rack agree",async t=>{
  const record = app("ticket_id").replace("external Depot", "type Ref { rack: String, owner: String }\nexternal Depot")
    .replace("label: String", "label: Ref")
    .replace('rack, "shared", timeout:', 'rack, Ref { rack: rack, owner: ticket_id }, timeout:');
  const {r:separate} = await inspect(t,record);
  assert.equal(separate.status,"unreached",separate.error);
  assert.ok(separate.explored.comparisons>0);
  const {r:shared} = await inspect(t,record.replace("owner: ticket_id","owner: tone"));
  assert.equal(shared.status,"sampled",shared.error);
  for (const t of shared.samples[0].tickets) assert.deepEqual(t.calls[1].payload.label,{rack:"north",owner:"blue"});
});

test("a checked preflight must echo each ticket, and a missing route leaves the search open",async t=>{
  const guarded = app().replace("external Depot {",`external Depot {
  send readonly check(asked: String, timeout: Duration) -> Ready(String) | TimedOut`)
    .replace("let item:",`let proof: String = await Depot.check(ticket_id, timeout: 1s) as Checking {
    Ready(key) => resume key
    TimedOut => retry
  }
  let item:`).replace("Writing | Finding","Checking | Writing | Finding")+
    "contract { enforce echoed on Depot.check::Ready(asked, seen) => asked == seen }\n";
  const seed = [...base,{atMs:0,event:{kind:"Depot.check::Ready",payload:"prior",attemptId:1,claimGen:1}}];
  const {r} = await inspect(t,guarded,seed);
  assert.equal(r.status,"sampled",r.error);
  for (const s of r.samples) for (const t of s.tickets) assert.equal(t.calls[0].reply.value,t.instanceId);
  const {r:missing} = await inspect(t,guarded,[...base,{...seed[1],event:{...seed[1].event,payload:"wrong"}}]);
  assert.equal(missing.status,"unreached",missing.error);
  assert.equal(missing.explored.runs,0);
  const {r:long} = await inspect(t,guarded,[...base,...Array(r.bounds.steps).fill(seed[1])]);
  assert.equal(long.status,"unreached",long.error);
  assert.ok(long.gaps.includes("prefix"));
  const {r:other} = await inspect(t,guarded,seed,{...desk,read:"Elsewhere.find_it"});
  assert.equal(other,undefined);
});

test("a changed adapter, a different program or a missing service key cannot supply the example",async t=>{
  const {r,entry} = await inspect(t,app());
  const sample = r.samples[0];
  const pair = sample.tickets.map(t=>({...t,calls:t.calls.map(({reply,...request},i)=>
    ({request,state:t.trace[i].state,reply})),read:t.calls[1]}));
  const changed = {...entry,open(opts) {
    const read = opts.externals.Depot.findIt;
    opts.externals.Depot.findIt = (args,ctx)=>read({...args,label:"changed"},ctx);
    return entry.open(opts);
  }};
  await assert.rejects(replayTickets(changed,pair,sample.loss,sample.answer),/Different adapter/);
  const {r:stale} = await inspect(t,app("ticket_id"),base,desk,r.program.digest);
  assert.equal(stale.status,"unverified");
  assert.deepEqual(stale.samples,[]);
  const {r:unkeyed} = await inspect(t,app().replace("key ticket_id uses","uses"));
  assert.equal(unkeyed,undefined);
});

test("ordinary review supplies both traces and the answer with no owner files or restart flag",t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-two-ticket-review-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const room=readFileSync(join(import.meta.dirname,"../exp6-first-use/rooms/main.gamma"),"utf8");
  writeFileSync(join(dir,"app.gamma"),room.replace("owner == operation",'owner != ""'));
  const r=invoke(dir,bin,["review","app.gamma","--brief","--out","review"]);
  assert.equal(r.status,0,r.stdout);
  assert.match(r.stdout,/Two tickets sent different Calendar.claim.key/);
  assert.match(r.stdout,/"Booked" on both tickets/);
  const {evidence}=JSON.parse(readFileSync(join(dir,"review/report.json"),"utf8"));
  assert.equal(evidence.recovery,undefined);
  assert.deepEqual(evidence.ticketLookups.samples.map(x=>x.loss),losses);
  for (const s of evidence.ticketLookups.samples) {
    assert.equal(s.tickets.length,2);
    const [a,b]=s.tickets;
    assert.notEqual(a.instanceId,b.instanceId);
    assert.equal(s.answer.value,a.instanceId);
    assert.deepEqual(a.calls.at(-1),b.calls.at(-1));
    assert.deepEqual(s.tickets.map(t=>t.views.v1.status),["Booked","Booked"]);
  }
});
