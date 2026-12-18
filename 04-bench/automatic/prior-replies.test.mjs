import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {hash} from "../../compiler/bin/model/load.mjs";
import {priorReplies,checkPriorReplies,earlierReplies,priorReplyLines} from "../../compiler/bin/model/prior-replies.mjs";
import {corpus,stripped} from "./bare.mjs";

const root=resolve(import.meta.dirname,"../.."), gamma=join(root,"compiler/bin/gamma");
const payout="04-bench/exp4-payments/payout-v2.gamma", publish="04-bench/exp5-publish/publish.gamma";
const writer="04-bench/exp4-payments/writer.gamma", indexer="04-bench/exp5-publish/indexer.gamma";
const vault="04-bench/exp6-first-use/files/main.gamma";
const read=file=>readFileSync(join(root,file),"utf8");
const dir=t=>{
  const result=mkdtempSync(join(tmpdir(),"gamma-prior-replies-"));
  t.after(()=>rmSync(result,{recursive:true,force:true}));
  return result;
};
function candidate(t,file,text,other) {
  const folder=dir(t);
  if (file!==vault) copyFileSync(join(root,file,"../protocol.gamma"),join(folder,"protocol.gamma"));
  const path=join(folder,"candidate.gamma");
  writeFileSync(path,text);
  if (other) writeFileSync(join(folder,"peer.gamma"),other);
  return path;
}
function omit(text,...names) {
  for (const name of names) {
    const before=text;
    text=text.replace(new RegExp("^  enforce "+name+" .*$(?:\\n    .*$)*","m"),"");
    assert.notEqual(text,before);
  }
  return text;
}
const evidence=r=>({priorReplies:r,previousInduction:{digest:r.digests[0]},currentInduction:{digest:r.digests[1]}});
async function compare(old,after,opts) {
  const r=await priorReplies(gamma,[join(root,old),after],opts);
  assert.equal(r?.status,"analyzed",String(r?.error));
  const copy=JSON.parse(JSON.stringify(r));
  assert.equal(checkPriorReplies(copy,r.digests),copy);
  assert.equal(earlierReplies(evidence(copy)).length,r.rows.length);
  return r;
}
const byName=(r,name)=>r.rows.find(row=>row.name===name);
const verify=(proof,dir)=>{
  const path=join(dir,proof.file);
  assert.equal(hash(readFileSync(path)),proof.digest);
  const answers=execFileSync("z3",[path],{encoding:"utf8"}).trim().split(/\r?\n/);
  assert.deepEqual(answers,Object.values(proof.answers).flat());
};

test("eight old reply predicates separate types, local decisions and guards",async t=>{
  const sources={};
  for (const file of [payout,publish,indexer,vault]) {
    const out=dir(t), r=await compare(file,join(root,file),{out});
    assert.equal(r.localGap,undefined);
    for (const row of r.rows) {
      const b=row.boundary;
      assert.deepEqual(b.answers,{common:"sat",denied:"sat",weaker:"unsat"});
      assert.ok(b.denied.typed.accepted && !b.denied.prior.accepted && !b.denied.current.accepted);
      assert.ok(b.common.current.accepted && b.common.prior.accepted);
      verify(b,out);
      if (row.role!=="remote") {
        assert.ok(row.example.prior.accepted);
        assert.equal(row.local.sites.length,2);
        verify(row.local,out);
      }
      sources[row.name]=row.from;
    }
  }
  assert.deepEqual(sources,{own_receipt:"source",inspect_result:"enforcement",own_revision:"incoming",
    decision_matches:"enforcement",located_edit:"enforcement",answered_edit:"incoming",
    stored_digest:"enforcement",recovered_digest:"enforcement"});
});

test("remove every contract and replay seven actual simulated failures",async t=>{
  const bare=join(dir(t),"bare");corpus(bare);
  const failures=[];
  for (const file of [payout,publish,indexer,vault]) {
    const r=await compare(file,join(bare,file));
    for (const row of r.rows) {
      assert.equal(row.boundary.answers.weaker,"sat");
      if (row.name==="own_receipt") {
        assert.equal(row.status,"committed");
        assert.equal(row.from,"source");
        assert.equal(row.callers.length,2);
        continue;
      }
      failures.push(row.name);
      assert.equal(row.status,"refused",row.name);
      const e=row.example;
      assert.equal(e.prior.error,"ContractError");
      assert.ok(e.prior.message.includes(" "+row.name+" "));
      if (row.role==="remote") {
        assert.ok(e.replayed && e.current.accepted);
        assert.equal(e.current.status,"Settled");
        assert.equal(e.command.attemptId,e.event.attemptId);
        if (file===vault) {
          assert.equal(e.current.state,"Archived");
          assert.notEqual(e.context.sha256,e.event.payload);
        }
      } else {
        assert.equal(e.answeredAfter[e.slot],true);
        assert.equal(e.writer.digest,r.local.writer.compiled);
        assert.equal(e.history.at(-1).instanceId,e.batch);
        assert.equal(e.history.at(-2).instanceId,e.instance);
        if (row.name!=="decision_matches") assert.notDeepEqual(e.input.event.payload.change,e.subject);
      }
    }
  }
  assert.deepEqual(failures,["inspect_result","own_revision","decision_matches","located_edit",
    "answered_edit","stored_digest","recovered_digest"]);
});

test("relax both the Payout caller and its Writer in lockstep",async t=>{
  const worker=read(writer).replace(" && item.posting == receipt.posting","");
  const caller=read(payout).replace(" && proof.posting == item.posting","");
  const r=await compare(payout,candidate(t,payout,caller,worker)), [row]=r.rows;
  assert.equal(row.status,"refused");
  assert.equal(row.example.input.event.payload.operation,row.example.context.operation);
  assert.notEqual(row.example.input.event.payload.posting,row.example.subject.posting);
  assert.equal(row.example.state.tag,"Returned");
  assert.deepEqual(row.local.answers.source,["sat","sat","sat"]);
  assert.match(priorReplyLines(evidence(r),true)[0],/Ledger.record::Recorded.*own_receipt/);
  const guarded=await compare(payout,candidate(t,payout,read(payout),worker));
  assert.equal(guarded.rows[0].status,"implied");
  assert.equal(guarded.rows[0].from,"enforcement");
  assert.equal(guarded.rows[0].local.proof,undefined);
});

test("a changed helper, a logically equivalent spelling and a closed gate are distinct",async t=>{
  function withHelper(body) {
    return read(vault).replace("machine Archive(","fn equal(a: String, b: String) -> Bool { "+body+" }\n\nmachine Archive(")
      .replaceAll("result == sha256","equal(result, sha256)");
  }
  const old=candidate(t,vault,withHelper("a == b"));
  const same=await priorReplies(gamma,[old,candidate(t,vault,withHelper("b == a"))]);
  assert.deepEqual(same.rows.map(r=>r.status),["implied","implied"]);
  const weaker=await priorReplies(gamma,[old,candidate(t,vault,withHelper("a == a"))]);
  assert.deepEqual(weaker.rows.map(r=>r.status),["refused","refused"]);
  const closed=await priorReplies(gamma,[old,candidate(t,vault,withHelper("a != a"))]);
  for (const row of closed.rows) {
    assert.equal(row.boundary.answers.common,"unsat");
    assert.equal(row.status,"open");
  }
});

test("a Publisher decision can be wrong despite matching revisions and echoed evidence",async t=>{
  const caller=omit(read(publish),"decision_matches");
  const r=await compare(publish,candidate(t,publish,caller,read(indexer)));
  assert.equal(byName(r,"own_revision").status,"committed");
  const row=byName(r,"decision_matches"), e=row.example;
  assert.equal(row.status,"refused");
  const receipt=e.input.event.payload;
  assert.deepEqual(receipt.change,e.subject);
  assert.ok(receipt.accepted!==(e.subject.base===receipt.previous) ||
    receipt.accepted!==(receipt.previous!==receipt.revision));
  assert.deepEqual(e.history.at(-1).answer,receipt);
});

test("isolate the incoming Writer rule from its local output guard",async t=>{
  const caller=omit(read(publish),"own_revision");
  for (const [disabled,source] of [[["answered_edit"],"incoming"],[["located_edit"],"writer"],
      [["located_edit","answered_edit"],undefined]]) {
    const worker=omit(read(indexer),...disabled);
    const r=await compare(publish,candidate(t,publish,caller,worker));
    const row=byName(r,"own_revision");
    assert.equal(row.from,source);
    assert.equal(row.status,source?"committed":"refused");
    assert.equal(row.boundary.answers.weaker,"sat");
  }
});

test("unbound callers, stale digests and edited evidence cannot certify a reply",async t=>{
  const file=candidate(t,payout,stripped(payout));
  const missing=await compare(payout,file);
  assert.equal(missing.rows[0].status,"open");
  assert.match(missing.localGap,/No matching local peer/);
  const r=await compare(payout,file,{peer:join(root,writer)});
  assert.equal(r.rows[0].status,"committed");
  const stale=await priorReplies(gamma,[join(root,payout),file],{digests:r.digests.toReversed()});
  assert.equal(stale.status,"disagreement");
  for (const change of [x=>x.local.sites.pop(),x=>x.local.answers.source.pop(),
    x=>delete x.example,x=>x.example.input.event.payload.operation="other",x=>x.boundary.answers.weaker="unsat"]) {
    const v=structuredClone(r);
    change(v.rows[0]);
    assert.deepEqual(earlierReplies(evidence(v)),[]);
  }
  const e=evidence(r);
  for (const side of ["previous","current"]) {
    const stale={...e,[side+"Executions"]:{program:{digest:"other"}}};
    assert.deepEqual(earlierReplies(stale),[]);
  }
  e.recovery={local:{writer:{compiled:"other"}}};
  assert.deepEqual(earlierReplies(e),[]);
  e.recovery.local.writer.compiled=r.local.writer.compiled;
  assert.equal(earlierReplies(e).length,r.rows.length);
  e.priorRequests={writer:"other"};
  assert.deepEqual(earlierReplies(e),[]);
});

// A deliberately independent "ledger" can disagree with a matching
// receipt. Keep every Gamma guard present in all three executions.
test("Payout can bind receipt fields without knowing an external entry exists",async()=>{
  const {createRunner,SqliteGammaStore,sameValue}=await import("../../runtime/src/index.ts");
  const {ordinary}=await import("../../compiler/bin/model/recurrence-store.mjs");
  const {load}=await import("../../compiler/bin/model/recovery.mjs");
  const pair=await ordinary(gamma,await load(gamma,join(root,payout)));
  const operation="transfer", posting="post", entry="ref";
  for (const [strict,written] of [[false,false],[true,false],[true,true]]) {
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"probe",nowMs:()=>0});
    try {
      const ledger=new Map(), evidence={operation,posting,entry};
      const link=store.linkWriter(pair.machine,pair.writer.machine,(item,result)=>
        sameValue(result,evidence) && (!strict || sameValue(item,ledger.get(result.entry))));
      const adapter={execSend({kind,payload}) {
        if (kind==="Approvals.check") return {tag:"Granted",value:"grant"};
        if (kind==="Bank.post") return {tag:"Posted",value:posting};
        if (kind==="Storage.write") {
          if (written) ledger.set(entry,payload.head);
          return {tag:"Submitted"};
        }
        assert.equal(kind,"Storage.watch");
        return {tag:"Confirmed",value:evidence};
      },execEmit(){assert.fail("Unexpected notification");}};
      const caller=createRunner(pair.machine,store,adapter),worker=createRunner(pair.writer.machine,store,adapter);
      caller.create(operation,{operation,payee:"A",currency:"EUR",gross:10000});
      await caller.pump(operation);await caller.pump(operation);
      const batch=link.flush();await worker.pump(batch);
      const waiting=store.getState(operation), watching=store.getState(batch);
      const status=()=>store.db.prepare("SELECT status FROM outbox WHERE kind='Storage.watch'").get().status;
      const saved=()=>store.db.prepare("SELECT answer_json FROM local_calls").get().answer_json;
      if (strict && !written) {
        await assert.rejects(worker.pump(batch),/Unconfirmed local evidence/);
        assert.deepEqual(store.getState(operation),waiting);
        assert.deepEqual(store.getState(batch),watching);
        assert.equal(status(),"Dispatched");
        assert.equal(saved(),null);
      } else {
        await worker.pump(batch);
        assert.equal(store.getState(operation).state.value.tag,"Paid");
        assert.equal(status(),"Settled");
        assert.deepEqual(JSON.parse(saved()),evidence);
      }
      assert.equal(ledger.has(entry),written);
    } finally {store.close();}
  }
});

const keep=["inspect_result","decision_matches","located_edit","stored_digest","recovered_digest"];
function subset(t,remove) {
  const bare=join(dir(t),"candidate");corpus(bare);
  const chosen=keep.filter(k=>k!==remove);
  const retained=[];
  for (const file of [publish,indexer,vault]) {
    const rules=read(file).match(/^  enforce .*$(?:\n    .*$)*/mg).filter(l=>chosen.includes(l.split(" ")[3]));
    retained.push(...rules.map(l=>l.split(" ")[3]));
    writeFileSync(join(bare,file),stripped(file)+"\ncontract {\n"+rules.join("\n")+"\n}\n");
  }
  assert.deepEqual(retained,chosen);
  return bare;
}

test("five retained checks suffice for these 35 earlier payload obligations on the nine controls",async t=>{
  const {priorRequests,checkedPriorRequests}=await import("../../compiler/bin/model/prior-requests.mjs");
  const bare=subset(t);
  const controls=[payout,writer,publish,indexer,vault,"04-bench/exp2-payout/payout.gamma",
    "compiler/starter/main.gamma","04-bench/exp6-first-use/print/main.gamma","04-bench/exp6-first-use/rooms/main.gamma"];
  let requests=0,replies=0;
  for (const file of controls) {
    const after=join(bare,file), out=dir(t);
    const report=await priorRequests(gamma,[join(root,file),after]);
    const rows=checkedPriorRequests(report,report.digests);
    assert.ok(rows.length,file+" "+report.error);
    for (const row of rows) {
      assert.equal(row.status,"proved",file+" "+row.operation);
      requests+=row.rules.length;
    }
    if (![payout,publish,indexer,vault].includes(file)) continue;
    for (const row of (await compare(file,after,{out})).rows) {
      replies++;
      assert.equal(row.status,keep.includes(row.name)?"implied":"committed",row.name);
      if (!["own_revision","answered_edit"].includes(row.name)) continue;
      const proof=row.local.sites[0].assignment;
      assert.deepEqual(proof.proved,["edit"]);
      assert.deepEqual(proof.answers,["sat","unsat","sat","unsat"]);
      verify(proof,out);
    }
  }
  assert.deepEqual([requests,replies],[27,8]);
});

test("a hidden stale queue update or altered retry invalidates the inferred request identity",async t=>{
  const source=omit(read(indexer),"find_queued","answered_edit");
  const task=omit(read(publish),"own_revision");
  for (const [worker,expected] of [
    [source.replace("stay Reading(s)",'stay Reading { head: s.head with { blob: "lost" }, tail: s.tail }'),
      ["sat","sat","sat","unsat"]],
    [source.replace("find(s.head, timeout: 5s)\n      stay", 'find(s.head with { blob: "lost" }, timeout: 5s)\n      stay'),
      ["sat","unsat","sat","sat"]],
  ]) {
    assert.notEqual(worker,source);
    const row=byName(await compare(publish,candidate(t,publish,task,worker)),"own_revision");
    assert.equal(row.status,"open");
    assert.equal(row.example.prior.accepted,true);
    assert.deepEqual(row.local.sites[0].assignment.answers,expected);
    assert.deepEqual(row.local.sites[0].assignment.proved,[]);
  }
});

test("each of the five checks prevents a distinct committed refusal when removed alone",async t=>{
  const {priorRequests,checkedPriorRequests}=await import("../../compiler/bin/model/prior-requests.mjs");
  for (const [remove,files,failures] of [
    ["inspect_result",[publish],["inspect_result"]],
    ["decision_matches",[publish],["decision_matches"]],
    ["located_edit",[publish,indexer],["own_revision","located_edit","answered_edit"]],
    ["stored_digest",[vault],["stored_digest"]],
    ["recovered_digest",[vault],["recovered_digest"]],
  ]) {
    const bare=subset(t,remove), fired=[];
    for (const file of files) {
      const r=await compare(file,join(bare,file));
      for (const row of r.rows) {
        assert.notEqual(row.status,"open",row.name);
        if (row.status==="refused") {
          assert.equal(row.example.prior.accepted,false);
          fired.push(row.name);
        }
      }
    }
    assert.deepEqual(fired,failures);
    if (remove==="inspect_result") {
      const r=await priorRequests(gamma,[join(root,publish),join(bare,publish)]);
      const bad=checkedPriorRequests(r,r.digests).filter(row=>row.status==="refused");
      assert.deepEqual(bad.map(row=>row.operation),["Catalog.publish"]);
      assert.equal(bad[0].example.prior.rule.name,"original_edit");
    }
  }
});
