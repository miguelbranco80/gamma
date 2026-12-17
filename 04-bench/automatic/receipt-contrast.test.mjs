import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname,join,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {receiptPaths} from "../../compiler/bin/model/receipt-paths.mjs";
import {invoke} from "./bare.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const item={key:"book-39",copies:12};
const seeds={groups:new Map([[0,[[{init:{item},atMs:17}]]]]),gaps:[]};
const strict='stamp.order == item && stamp.code != ""', loose="stamp.order.key == item.key";
// The index deliberately accepts a replacement quantity for an existing key.
const source=(direct=strict,lookup=loose)=>`module Print
version 1
type Order { key: String, copies: Nat }
type Stamp { order: Order, code: String }
external Desk {
  send book(job: Order, timeout: Duration) -> Printed(Stamp) | TimedOut | UncertainCrash
  send readonly find(original: Order, timeout: Duration) -> Listed(Stamp) | TimedOut
}
states v1 { Writing Reading terminal Filed(String) terminal Ask }
machine Print(item: Order) uses Desk {
  init() => { send Desk.book(item, timeout: 2s) enter Writing }
  state Writing {
    on Desk.book::Printed(stamp) => {
      if ${direct} { enter Filed(stamp.code) } else { enter Ask }
    }
    on Desk.book::{TimedOut | UncertainCrash} => {
      send Desk.find(item, timeout: 1s)
      enter Reading
    }
  }
  state Reading {
    on Desk.find::Listed(stamp) => {
      if ${lookup} { enter Filed(stamp.code) } else { enter Ask }
    }
    on Desk.find::TimedOut => enter Ask
  }
}
view v1 -> String { Writing | Reading => "busy" Filed(code) => code Ask => "check" }
`;

async function fixture(t,text=source()) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-nested-receipt-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"app.gamma");
  writeFileSync(file,text);
  const {bindings,digest}=await compile(gamma,file);
  const run=loss=>receiptPaths(gamma,file,digest,seeds,undefined,undefined,loss);
  return {bindings,run,file};
}

// Independent host. Persist the receipt for the original request before
// replying. Recovery can only read the row identified by that request.
async function host(machine,stamp,timeout) {
  let now=17;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"first",nowMs:()=>now});
  const index=new DatabaseSync(":memory:");
  try {
    index.exec("CREATE TABLE stamps(job TEXT PRIMARY KEY, receipt TEXT)");
    const runner=createRunner(machine,db,{execSend({kind,payload,timeoutMs}) {
      if (kind==="Desk.book") {
        assert.deepEqual(payload,{job:item});
        index.prepare("INSERT INTO stamps VALUES (?,?)").run(JSON.stringify(payload.job),JSON.stringify(stamp));
        if (timeout) { now+=timeoutMs;return {tag:"TimedOut"}; }
        return {tag:"Printed",value:stamp};
      }
      assert.deepEqual([kind,now,payload],["Desk.find",2017,{original:item}]);
      const row=index.prepare("SELECT receipt FROM stamps WHERE job=?").get(JSON.stringify(payload.original));
      return {tag:"Listed",value:JSON.parse(row.receipt)};
    }});
    runner.create("job",{item});
    await runner.pumpUntilQuiescent("job");
    const rows=db.db.prepare("SELECT status FROM outbox").all();
    assert.deepEqual(rows.map(r=>r.status),timeout?["Settled","Settled"]:["Settled"]);
    return runner.getState("job").state;
  } finally {db.close();index.close();}
}

test("one changed quantity separates direct and recovered answers for the same stamp",async t=>{
  const {bindings,run}=await fixture(t);
  for (const loss of ["TimedOut","UncertainCrash"]) {
    const report=await run(loss);
    assert.equal(report.status,"sampled",report.error);
    assert.equal(report.explored.replays,4);
    assert.equal(report.search,undefined);
    const [s]=report.samples, c=s.control;
    const stamp=x=>x.direct.history.inputs[0].event.payload;
    assert.equal(c.changed,"direct");
    assert.deepEqual(c.field,{path:["order","copies"],before:stamp(s).order.copies,after:item.copies});
    assert.notEqual(c.field.before,c.field.after);
    assert.deepEqual(stamp(c),{order:item,code:stamp(s).code});
    assert.equal(stamp(s).order.key,item.key);
    assert.ok(stamp(c).code);
    for (const x of [s,c]) {
      const {direct,recovered}=x;
      const [lost,last]=recovered.history.inputs;
      assert.equal(lost.event.kind,"Desk.book::"+loss);
      assert.deepEqual(last.event.payload,stamp(x));
      assert.deepEqual(recovered.history.read.payload,{original:item});
      assert.deepEqual(direct.history.records,[{method:"Desk.book",payload:{job:item}}]);
      assert.deepEqual(direct.history.records,recovered.history.records);
      const filed={tag:"Filed",value:stamp(x).code};
      for (const [lookup,path] of [[false,direct],[true,recovered]]) {
        const wanted=lookup || x===c ? filed : {tag:"Ask"};
        assert.equal(path.ending.tag,wanted.tag);
        assert.equal(path.ending.views.v1,wanted.value??"check");
        if (loss==="TimedOut") assert.deepEqual(await host(bindings.printMachine,stamp(x),lookup),wanted);
      }
    }
  }
});

test("either route can be stricter, and a guard can exclude the changed payload",async t=>{
  const reverse=await fixture(t,source(loose,strict));
  assert.equal((await reverse.run()).samples[0].control.changed,"recovered");
  const guarded=source()+`contract {
  enforce stored on Desk.find::Listed(original, receipt) => receipt.order == original && receipt.code != ""
}
`;
  for (const text of [source(strict,strict),guarded]) {
    const {run}=await fixture(t,text);
    const report=await run();
    assert.equal(report.status,"sampled",report.error);
    if (text===guarded) assert.ok(report.gaps.includes("ContractError"));
    assert.equal(report.samples[0].control,undefined);
    assert.equal(report.samples[0].difference,undefined);
  }
});

test("full and brief reports use the first differing field in display order",async t=>{
  const text=source().replace("type Order", "type Panel { phase: String, code: String }\ntype Order")
    .replace(/view v1 .*/, `view v1 -> Panel {
      Writing | Reading => Panel { phase: "busy", code: "" }
      Filed(c) => Panel { phase: "printed", code: c }
      Ask => Panel { phase: "check", code: "" }
    }`);
  const {file}=await fixture(t,text);
  const dir=dirname(file);
  const result=invoke(dir,process.execPath,[join(dirname(gamma),"review.mjs"),gamma,"app.gamma","--out","report"]);
  assert.equal(result.status,0,result.stdout+result.stderr);
  const report=JSON.parse(readFileSync(join(dir,"report/report.json")));
  assert.equal(report.status,"analyzed");
  assert.match(result.stdout,/views\.v1\.phase → "check" directly, "printed" via lookup/);
  assert.match(result.stdout,/Changing order\.copies .* changed only the direct answer/);
  assert.match(brief(report),/Same receipt · v1\.phase was "check" directly and "printed" after lookup/);
  assert.match(brief(report),/Changing only order\.copies changed only the direct answer/);
});

test("a different build or a corrupted stored lookup cannot supply a contrast",async t=>{
  const {run,file}=await fixture(t);
  writeFileSync(file,source(strict,strict));
  assert.equal((await run()).status,"unverified");
  writeFileSync(file,source());
  const {dispatchEvent}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args) {
    const result=dispatchEvent.apply(this,args);
    this.db.exec("UPDATE outbox SET payload_json='{}' WHERE readonly=1 AND status='Pending'");
    return result;
  });
  const result=await run();
  assert.equal(result.status,"unverified");
  assert.match(result.error,/Different persisted request/);
  assert.deepEqual(result.samples,[]);
});
