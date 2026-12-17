// A probe is a read. We want to know whether its text and the answer
// suffice to reconstruct a later write. Exercise the wire representation
// independently of the term extractor and the symbolic path generator.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { auditAll } from "../auto-holdout/audit-all.mjs";
import { exchanges } from "../../compiler/bin/model/exchanges.mjs";
import { exchangeMessages } from "../../compiler/bin/model/exchange-text.mjs";
import { fixedFields } from "../../compiler/bin/model/exchange-fixed.mjs";
import { exchangeGroups, proveExchanges } from "../../compiler/bin/model/exchange-proof.mjs";
import { withDecisionScopes } from "../../compiler/bin/model/exchange-scopes.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke, stripped } from "./bare.mjs";
import { rerunProof } from "./choice-cases.mjs";
import { checkContinuation, checkStart, reproduce } from "./exchange-store.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const field = (row,name) => row.fields.find(f => f.name === name);
const code = `module Card
version 1
type Reply { first: String, last: String }
fn display(r: Reply) -> String { r.first + " " + r.last }
external Desk {
  send readonly probe(key: String, timeout: Duration) -> Seen(Reply) | TimedOut
  send file(user_id: String, label: String, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
event { Confirm }
states v1 { Checking Holding(Reply) Writing terminal End }
machine Card(owner: String, hint: String) uses Desk {
  init() => { send Desk.probe("record:" + owner + ":" + owner, timeout: 3s) enter Checking }
  state Checking {
    ignore Confirm
    on Desk.probe::Seen(reply) => enter Holding(reply)
    on Desk.probe::TimedOut => enter End
  }
  state Holding(data) {
    on Confirm => { send Desk.file(owner, display(data), timeout: 3s) enter Writing }
  }
  state Writing {
    ignore Confirm
    on Desk.file::{Ok | TimedOut | UncertainCrash} => enter End
  }
}`;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-exchange-terms-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return async source => {
    const file = join(dir, "sample.gamma");
    writeFileSync(file,source);
    const r = await exchanges(gamma,file,undefined,dir);
    assert.equal(r?.status, "analyzed", r?.error);
    const { bindings } = await compile(gamma,file);
    const [machine] = Object.values(bindings).filter(b => b?.protocol && b.step);
    return { rows:r.rows, machine, r, dir, file };
  };
}

function book(t,machine) {
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"book",nowMs:()=>0});
  t.after(()=>store.close());
  let id = 0;
  return (owner,hint,reply,again) => {
    const instance = String(++id);
    const claim = () => {
      const calls = store.claimPendingOutbox(instance,0,machine.protocol.command);
      assert.equal(calls.length,1);
      return calls[0];
    };
    const dispatch = event => assert.ok(store.dispatchEvent(machine,instance,event).accepted);
    const receive = (call,payload) => dispatch({kind:call.kind+"::Seen",attemptId:call.attemptId,claimGen:call.claimGen,payload});
    store.createInstance(machine,instance,{owner,hint});
    const call = claim();
    receive(call,reply);
    if (again) {
      dispatch({kind:"Refresh"});
      receive(claim(),again);
    }
    dispatch({kind:"Confirm"});
    const answer = claim();
    assert.equal(answer.kind,"Desk.file");
    return { key: JSON.stringify([call.payload,reply]), payload:answer.payload };
  };
}

test("a repeated immutable part and a single saved answer identify the two later fields", async t => {
  const sample = fixture(t);
  const values = ["","a","a:b","c","b:c","a:","📌","Ω"];
  for (const [source,unique] of [[code,true],[code.replace('":" + owner','":" + hint'),false]]) {
    const { machine,rows:[r] } = await sample(source);
    const user = field(r,"user_id"), label = field(r,"label");
    assert.equal(label.determinedBy,"exchange");
    assert.equal(label.derivation.occurrence,"only-handler-occurrence");
    if (unique) {
      assert.equal(user.determinedBy,"exchange");
      assert.equal(user.derivation.requestFields[0].name,"Desk.probe.key");
      assert.ok(user.derivation.requestFields[0].joined);
    } else assert.notEqual(user.determinedBy,"exchange");
    const groups = new Map(), run = book(t,machine);
    for (const owner of values) for (const hint of values) for (const first of values) {
      const {key,payload} = run(owner,hint,{first,last:"Z"});
      assert.deepEqual(payload,{userId:owner,label:first+" Z"});
      if (!groups.has(key)) groups.set(key,new Set());
      groups.get(key).add(payload.userId);
    }
    assert.equal([...groups.values()].every(set => set.size===1),unique);
  }
});

test("another occurrence of the same reply can replace the saved answer",async t=>{
  const { machine,rows:[r] } = await fixture(t)(code.replace("event { Confirm }","event { Confirm Refresh }")
    .replaceAll("ignore Confirm","ignore Confirm, Refresh")
    .replace("on Confirm =>",`on Refresh => { send Desk.probe("record:" + owner + ":" + owner, timeout: 3s) enter Checking }
    on Confirm =>`));
  assert.equal(field(r,"label").determinedBy,undefined);
  const run = book(t,machine), original = {first:"one",last:"A"};
  const a = run("x","y",original), b = run("x","y",original,{...original,first:"two"});
  assert.equal(a.key,b.key);
  assert.notEqual(a.payload.label,b.payload.label);
});

test("the second possible constructor of a request can erase the dependency",async t=>{
  const source = code.replace('send Desk.probe("record:" + owner + ":" + owner, timeout: 3s) enter Checking',
    `if hint == "other" { send Desk.probe("unused", timeout: 3s) enter Checking }
    else { send Desk.probe("record:" + owner + ":" + owner, timeout: 3s) enter Checking }`);
  const {machine,rows:[r]} = await fixture(t)(source);
  assert.notEqual(field(r,"user_id").determinedBy,"exchange");
  const run = book(t,machine), reply = { first:"a",last:"b" };
  const a = run("one","other",reply), b = run("two","other",reply);
  assert.equal(a.key,b.key);
  assert.notEqual(a.payload.userId,b.payload.userId);
});

test("a handled approval can be refused. A direct write uses that very payload",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"gamma-exchange-approval-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const name of ["approval","payout"]) {
    const file = name+".gamma";
    writeFileSync(join(dir,file),stripped("04-bench/exp2-payout/"+file));
  }
  // The public review supplies legal inputs discovered through its
  // independent runtime guard probes, including a valid signature.
  const review = invoke(dir,gamma,["review","payout.gamma","--json"]);
  assert.equal(review.status,0,review.stderr);
  const r = JSON.parse(review.stdout).evidence.currentExchanges;
  assert.equal(r.status,"analyzed",r.error);
  const payouts = r.rows.filter(x=>x.operation==="Bank.bank_payout");
  const direct = payouts.find(x=>x.event==="Approve" && !x.later);
  const any = payouts.find(x=>x.event==="Approve" && x.later);
  for (const name of ["token.approver","token.epoch"]) {
    assert.equal(field(direct,name).derivation.occurrence,"same-decision");
    assert.equal(field(direct,name).derivation.alsoScalar,true);
    assert.equal(field(direct,name).determinedBy,"exchange");
    assert.equal(field(any,name).status,"varies");
    assert.equal(field(any,name).determinedBy,undefined);
  }
  assert.deepEqual(direct.startChecks.equal,["start.req"]);
  for (const name of ["key","token.req"]) {
    assert.equal(field(direct,name).determinedBy,"exchange");
    assert.deepEqual(field(direct,name).derivation.fixedArguments,["start.req"]);
  }
  assert.deepEqual(any.startChecks.equal,[]);
  assert.equal(field(any,"key").status,"varies");
  assert.equal(field(direct,"amount").status,"varies");
  const lookup = payouts.find(x=>x.event==="Bank.bank_lookup::NotFound");
  assert.equal(field(lookup,"token.req").derivation.requestFields[0].name,"Bank.bank_lookup.key");
  assert.equal(field(lookup,"token.req").determinedBy,"exchange");
  assert.equal(field(lookup,"token.approver").status,"varies");
});

const source=name=>stripped("04-bench/auto-holdout/"+name+".gamma");
const warehouse=source("fresh/warehouse/app");
const posted=r=>r.rows.find(x=>x.receivedIn==="Open");
const claimOf=(r,row,name)=>{
  const f=field(row,name);
  assert.equal(f.status,"determined");
  assert.equal(f.determinedBy,"exchange");
  const claim=r.fixedFields.claims[f.fixedCheck];
  assert.equal(claim.field,"sent."+name);
  assert.equal(claim.operation,row.operation);
  return claim;
};

test("a wrong-bin count can precede two different totals with an identical start",async t=>{
  const run=fixture(t), {r,machine}=await run(warehouse);
  const row=posted(r), x=field(row,"units");
  assert.equal(x.status,"varies");
  const p=checkContinuation(machine,row);
  assert.equal(row.pairs[x.pair],p);
  assert.equal(p.samePrefix,true);
  for (const s of [p.before,p.after]) {
    const {bin,sheet}=s.inputs[0].init;
    assert.equal(s.anchor,1);
    assert.notEqual(s.answer.payload.bin,bin);
    const [a,b]=s.inputs.slice(2).map(i=>i.event.payload);
    assert.equal(a.bin,bin);
    assert.equal(b.bin,bin);
    assert.notEqual(a.badge,b.badge);
    assert.equal(a.units,b.units);
    assert.deepEqual(s.write.payload,{sheet,bin,units:a.units});
  }
  assert.equal(field(r.rows.find(x=>!x.later),"units").determinedBy,"exchange");
  const different=checkStart(machine,row);
  assert.deepEqual(different.changed,["bin"]);
  assert.equal(field(row,"bin").determinedBy,"sameStart");
  for (const s of [different.before,different.after]) {
    assert.equal(s.anchor,1);
    assert.notEqual(s.answer.payload.bin,s.write.payload.bin);
    for (const i of s.inputs.slice(2)) assert.equal(i.event.payload.bin,s.write.payload.bin);
  }
  assert.match(exchangeMessages(r).join("\n"),/Identical inputs through Count/);
  const {r:guarded}=await run(warehouse+
    "\ncontract { enforce active on Inventory.post(book, site, amount) => amount == 0 }");
  assert.ok(guarded.explored.continuations.guarded>0);
  assert.equal(field(posted(guarded),"units").status,"open");
  assert.ok(posted(guarded).pairs.every(p=>p.from!=="continuation"));
});

test("an identical first offer can precede a different track and fade",async t=>{
  const {r,machine}=await fixture(t)(source("radio/app"));
  const [row]=r.rows, p=checkContinuation(machine,row);
  assert.equal(p.samePrefix,true);
  assert.ok(p.changed.includes("cue.track") && p.changed.includes("cue.fade"));
  for (const s of [p.before,p.after]) {
    const {window,slot,station,daytime}=s.inputs[0].init, room=window-5;
    assert.equal(s.inputs.at(-1).event.kind,"Take");
    const cuts=s.inputs.slice(1,-1).map(i=>i.event.payload.cut);
    const cost=c=>c.seconds>room ? 2*(c.seconds-room) : room-c.seconds;
    const [best]=cuts.filter(c=>(c.licence==="*" || c.licence===station) && (!daytime || c.clean) &&
      c.seconds>=room-3 && c.seconds<=room+(c.canFade?7:0)).sort((a,b)=>cost(a)-cost(b));
    assert.deepEqual(s.write.payload.cue,{station,slot,track:best.track,seconds:Math.min(best.seconds,room),
      fade:best.seconds>room});
  }
});

test("corrupting the new count comparison at the adapter or store suppresses its result",async t=>{
  const {file}=await fixture(t)(warehouse);
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent, claim=proto.claimPendingOutbox;
  for (const edit of ["adapter","store"]) {
    const skipped=new WeakSet();
    let changed=0;
    t.mock.method(proto,"dispatchEvent",function(machine,id,event){
      const before=this.getState(id).state.tag;
      const result=dispatch.apply(this,arguments);
      if (before==="Open" && event.kind==="Count" && this.getState(id).state.tag==="Open") skipped.add(this);
      return result;
    });
    t.mock.method(proto,"claimPendingOutbox",function(...args){
      const calls=claim.apply(this,args);
      for (const c of calls) if (skipped.has(this) && c.kind==="Inventory.post" && c.payload.units>0) {
        if (edit==="adapter") c.payload.units++;
        else this.db.prepare("UPDATE outbox SET timeout_ms=timeout_ms+1 WHERE attempt_id=?").run(c.attemptId);
        changed++;
      }
      return calls;
    });
    const r=await exchanges(gamma,file);
    t.mock.restoreAll();
    assert.ok(changed);
    assert.equal(r.status,"unverified",r.error);
    assert.match(r.error,/Different saved or dispatched/);
    assert.equal(field(posted(r),"units").status,"open");
  }
});

test("a permanently empty slot can force a literal on every write",async t=>{
  const run=fixture(t), correct=source("dispatch/dispatch");
  const {r,dir,machine}=await run(correct.replace("hill: Some(q)","pier: Some(q)"));
  assert.equal(r.rows.length,6);
  assert.equal(r.fixedFields.claims.length,1);
  const {query}=r.fixedFields.claims[0];
  const {expected}=r.fixedFields.proof;
  assert.deepEqual(expected.slice(query,query+3),["sat","unsat","unsat"]);
  rerunProof(r.fixedFields,dir,expected);
  for (const row of r.rows) {
    const c=claimOf(r,row,"quote.press");
    assert.equal(c.kind,"constant");
    assert.equal(c.value,"Pier");
    assert.deepEqual(c.absent,["saved.hill.#isSome"]);
    const p=checkContinuation(machine,row);
    for (const s of [p.before,p.after]) assert.equal(s.write.payload.quote.press,"Pier");
  }
  assert.match(exchangeMessages(r).join("\n"),/always carries "Pier".*Absent in Collecting.*hill/);
  const restored=await run(correct);
  assert.ok(!restored.r.fixedFields);
  for (const row of restored.rows) {
    const f=field(row,"quote.press");
    assert.equal(f.status,"varies");
    const {before,after}=row.pairs[f.pair];
    assert.notEqual(before.write.payload.quote.press,after.write.payload.quote.press);
  }
});

test("a dead return route preserves a saved reply, a possible return blocks this proof",async t=>{
  const run=fixture(t), blocked=source("badge").replace("{ enter Cooling(text) }",
    "{ if person == person { enter Cooling(text) } else { stay Rendering } }");
  const {r,dir}=await run(blocked), [row]=r.rows;
  const c=claimOf(r,row,"text");
  assert.equal(c.kind,"retained");
  assert.deepEqual(c.from,{input:"input"});
  assert.equal(c.slot,"saved");
  rerunProof(r.fixedFields,dir,["sat","unsat","unsat"]);
  assert.match(exchangeMessages(r).join("\n"),/Press.print.text keeps the value from Press.proof::Ready/);
  for (const p of row.pairs) for (const s of [p.before,p.after]) assert.equal(s.write.payload.text,s.answer.payload);
  const changed=await run(blocked.replace("person == person","person == order"));
  assert.equal(field(changed.rows[0],"text").status,"open");
  assert.ok(!changed.r.fixedFields);
});

test("a direct implication can survive retries only when each next send and saved update agrees",async t=>{
  const run=fixture(t), retry=source("pocket/pocket-copy").replace("on Album.save::{TimedOut | UncertainCrash} => {",
    "on Album.save::UncertainCrash => { send Album.save(request, recipe, timeout: 30s) enter Rendering(recipe) }\n"+
    "    on Album.save::TimedOut => {");
  const {r,dir,machine,file}=await run(retry), [row,direct]=r.rows;
  const c=claimOf(r,row,"recipe.format");
  assert.equal(c.kind,"retained");
  assert.equal(c.slot,"saved.format");
  assert.equal(c.from.directBase,direct.check);
  assert.equal(c.from.digest,r.proof.digest);
  assert.equal(r.proof.expected[c.from.directQuery],"unsat");
  rerunProof(r.fixedFields,dir,["sat","unsat","unsat"]);
  rerunProof({proof:{...r.proof,file:"exchanges.smt2"}},dir,r.proof.expected);
  const p=checkContinuation(machine,row);
  assert.ok(p.sameDecision && p.changed.includes("recipe.height"));
  for (const s of [p.before,p.after]) {
    assert.equal(s.anchor,s.inputs.length-1);
    assert.equal(s.write.payload.recipe.format,s.answer.payload.transparent?"png":"jpeg");
  }

  // Neither a missing direct implication nor an abandoned induction
  // counts as a proof. Rebuild groups from the same source for each run.
  const plan=inductionPlan(gamma,file,undefined,{exchange:true}), compiled=await program(gamma,file);
  const gaps=new Set(), groups=withDecisionScopes(exchangeGroups(plan,compiled,r.bounds,gaps),r.bounds,gaps);
  const {proof}=proveExchanges(plan,groups,r.bounds);
  for (const [i,g] of groups.entries()) g.row=structuredClone(r.rows[i]);
  const f=field(groups[0].row,"recipe.format");
  Object.assign(f,{status:"open",fixedCheck:undefined,determinedBy:undefined});
  const unknown={...proof,expected:proof.expected.with(c.from.directQuery,"unknown")};
  assert.equal(fixedFields(plan,groups,unknown,r.bounds,gaps),undefined);
  assert.equal(fixedFields(plan,groups,proof,{...r.bounds,bytes:16},gaps),undefined);
  assert.ok(gaps.has("fixed field bytes"));
  assert.equal(f.status,"open");

  for (const edited of [
    retry.replace("Album.save::UncertainCrash => { send Album.save(request, recipe,",
      'Album.save::UncertainCrash => { send Album.save(request, recipe with { format: "png" },'),
    retry.replace("timeout: 30s) enter Rendering(recipe) }",'timeout: 30s) enter Rendering(recipe with { format: "png" }) }'),
  ]) {
    const {rows:[all,now]}=await run(edited);
    assert.equal(field(now,"recipe.format").determinedBy,"exchange");
    assert.equal(field(all,"recipe.format").status,"open");
  }
});

test("holding a service key fixed and changing it answer different questions",async t=>{
  const run=fixture(t), task=stripped("compiler/starter/main.gamma");
  const {r,machine}=await run(task), [row]=r.rows;
  const pair=checkStart(machine,row);
  assert.equal(pair.change.service,true);
  assert.deepEqual(pair.changed,["key"]);
  assert.equal(field(row,"key").determinedBy,"sameKey");
  assert.equal(field(row,"key").status,"varies");
  assert.equal(field(row,"parcel").determinedBy,"exchange");
  const keys=[pair.before,pair.after].map(s=>s.write.payload.key);
  assert.deepEqual(keys.map(k=>JSON.parse(k)),[["scope","request-1"],["scope","request-2"]]);
  assert.deepEqual(pair.before.inputs.slice(1),pair.after.inputs.slice(1));
  assert.match(exchangeMessages(r).join("\n"),/Different service key operation/);

  const observed=await run(task.replace("await Desk.check(parcel,","await Desk.check(operation,"));
  assert.equal(field(observed.rows[0],"key").determinedBy,"exchange");
  const blocked=await run(task+'\ncontract { enforce known on Desk.issue(id, sent) => id == "[\\"scope\\",\\"request-1\\"]" }');
  assert.ok(blocked.r.explored.startVariations.guarded);
  assert.equal(field(blocked.rows[0],"key").status,"conditional");
  assert.equal(field(blocked.rows[0],"key").determinedBy,"sameKey");
  assert.ok(!blocked.rows[0].pairs);
});

test("a different keyed handoff has to agree with the adapter and its saved row",async t=>{
  const {file,r:clean,machine}=await fixture(t)(stripped("compiler/starter/main.gamma"));
  assert.ok(auditAll(clean,machine).pairs>0);
  const proto=SqliteGammaStore.prototype, claim=proto.claimPendingOutbox;
  for (const side of ["stored","adapter"]) {
    let changed=0;
    t.mock.method(proto,"claimPendingOutbox",function(...args){
      const calls=claim.apply(this,args);
      for (const c of calls) if (c.kind==="Desk.issue" && JSON.parse(c.payload.key)[1]==="request-2") {
        if (side==="adapter") c.payload.key+="!";
        else this.db.prepare("UPDATE outbox SET timeout_ms=timeout_ms+1 WHERE attempt_id=?").run(c.attemptId);
        changed++;
      }
      return calls;
    });
    const untouched={};
    assert.throws(()=>auditAll(clean,machine,untouched));
    assert.deepEqual(untouched,{});
    assert.ok(changed);
    changed=0;
    const r=await exchanges(gamma,file);
    t.mock.restoreAll();
    assert.ok(changed);
    assert.equal(r.status,"unverified",r.error);
    assert.match(r.error,/Different saved or dispatched/);
    assert.ok(!r.rows[0].pairs);
  }
});

test("a checked reply can determine a starting file even when the request used the other file",async t=>{
  const run=fixture(t), captions=source("field/subtitle/app");
  const wrong=captions.replace("send Catalog.locate.french(cut, french","send Catalog.locate.french(cut, english");
  const french=(r,later=true)=>r.rows.find(x=>x.event==="Catalog.locate.french::Found" && x.later===later);
  const {r,dir,machine}=await run(wrong), row=french(r);
  const c=claimOf(r,row,"french");
  assert.equal(c.kind,"checkedStart");
  assert.equal(c.start,"start.french");
  assert.equal(c.from.input,"input.file");
  const {expected}=r.fixedFields.proof;
  assert.deepEqual(expected.slice(c.query,c.query+3),["sat","unsat","unsat"]);
  rerunProof(r.fixedFields,dir,expected);
  assert.match(exchangeMessages(r).join("\n"),/Feed.attach.french matches Catalog.locate.french::Found.file/);
  for (const p of row.pairs) for (const s of [p.before,p.after]) {
    reproduce(machine,row,s);
    assert.notEqual(s.request.payload.file,s.answer.payload.file);
    assert.equal(s.write.payload.french,s.answer.payload.file);
  }
  // With an unchecked stay, one later English answer is sufficient.
  // The original French decision still checks the name before sending.
  const changed=await run(wrong.replace("!matches(fr, cut, french) { enter Held }",
    "!matches(fr, cut, french) { stay Checking(w with { other: Some(fr.at) }) }"));
  assert.equal(field(french(changed.r,false),"french").determinedBy,"exchange");
  assert.equal(field(french(changed.r),"french").status,"varies");
  assert.ok(!changed.r.fixedFields);
  const unchecked=await run(wrong.replace(" || !matches(fr, cut, french)",""));
  for (const later of [false,true]) assert.equal(field(french(unchecked.r,later),"french").status,"varies");
  assert.deepEqual(captionOutcomes(machine),[24,0,0]);
  assert.deepEqual(captionOutcomes(changed.machine),[84,48,0]);
  assert.deepEqual(captionOutcomes(unchecked.machine),[144,48,48]);
});

// Count actual queued writes and mismatching file names separately
// for the French reply arriving first and arriving last. All three
// machines ask both lanes about the English file.
function captionOutcomes(machine) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"captions",nowMs:()=>0});
  const files=["aa","bb","cc"];
  let starts=0,writes=0,first=0,last=0;
  try {
    for (const english of files) for (const french of files) if (english!==french)
      for (const en of files) for (const fr of files) for (const cut of ["cut","different"])
        for (const at of [0,120,121]) for (const frenchFirst of [true,false]) {
          const id=String(++starts);
          const claim=()=>db.claimPendingOutbox(id,0,machine.protocol.command);
          db.createInstance(machine,id,{cut:"cut",english,french});
          const calls=claim();
          assert.equal(calls.length,2);
          const isFrench=c=>c.kind.endsWith(".french");
          if (isFrench(calls[0])!==frenchFirst) calls.reverse();
          assert.equal(isFrench(calls[0]),frenchFirst);
          for (const c of calls) {
            assert.deepEqual(c.payload,{cut:"cut",file:english});
            const payload=isFrench(c) ? {cut,file:fr,at} : {cut:"cut",file:en,at:0};
            db.dispatchEvent(machine,id,{kind:c.kind+"::Found",attemptId:c.attemptId,claimGen:c.claimGen,payload});
          }
          for (const write of claim()) {
            writes++;
            assert.equal(write.kind,"Feed.attach");
            assert.equal(write.payload.french,french);
            if (write.payload.french!==fr) {
              if (frenchFirst) first++;
              else last++;
            }
          }
        }
  } finally { db.close(); }
  assert.equal(starts,648);
  return [writes,first,last];
}

test("the independent audit rejects omitted differences and stale start evidence",async t=>{
  const {r,machine}=await fixture(t)(stripped("compiler/starter/main.gamma"));
  const totals=auditAll(r,machine);
  assert.ok(totals.pairs && totals.differences && totals.serviceChanges);
  for (const edit of [
    (row,p)=>p.changed=[],
    (row,p)=>p.before.answer.kind+="!",
    (row,p)=>p.change.key="notAGivenKey",
    (row,p)=>p.before.write.attemptId--,
    (row,p)=>p.alsoChanged=[],
    row=>row.receivedIn="NoSuchState",
    row=>field(row,"key").determinedBy="exchange",
  ]) {
    const copy=structuredClone(r), [row]=copy.rows;
    edit(row,row.pairs.find(p=>p.from==="startVariation"));
    const untouched={};
    assert.throws(()=>auditAll(copy,machine,untouched));
    assert.deepEqual(untouched,{});
  }
});
