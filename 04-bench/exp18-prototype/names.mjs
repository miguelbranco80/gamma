// Change vocabulary, not decisions. Keep literals, protocol events such
// as TimedOut and library syntax intact. Never modify the original files.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { edit,gamma,trial,verify } from "./run.mjs";

const output=trial("names");
const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
const rename=(text,names)=>text.replace(/\/\/[^\n]*|"(?:[^"\\]|\\.)*"|[a-zA-Z_]\w*/g,
  token=>Object.hasOwn(names,token)?names[token]:token);

const cases=[
  {
    id:"search",main:"search.gamma",entries:[],
    words:{Search:"Indexing",lowerBound:"position",xs:"values",key:"target",lo:"startIndex",
      hi:"endIndex",mid:"pivot"},
    fault:["lo = mid + 1","lo = mid"],
    goal:"loop/position/decreases",
  },
  {
    id:"warehouse",main:"warehouse.gamma",entries:[],
    words:{Warehouse:"Dispatch",Ticket:"Parcel",Inventory:"Register",Order:"Reference",
      Reserve:"Assign",Cancel:"Undo",Fulfil:"Complete",Open:"Available",order:"reference",
      available:"free",fulfilled:"delivered",units:"quantity",record:"updateDesk",
      stock:"accounting",ship_units:"movement"},
    fault:["fulfilled: book.fulfilled + old.units","available: book.available + old.units"],
    goal:"check/movement",other:["check/accounting"]
  },
  {
    id:"payout",main:"../exp2-payout/payout.gamma",
    entries:[["approval.gamma","../exp2-payout/approval.gamma"],["intent.policy","../exp2-payout/payout.policy"]],
    words:{PayoutFlow:"Forwarder",Bank:"Carrier",Checks:"Inspection",RequestId:"ParcelCode",
      Amount:"Weight",PaymentV1:"OrderV1",PaymentV2:"OrderV2",Checking:"Inspecting",Paying:"Posting",
      bank_payout:"submit",bank_lookup:"locate",run_budget:"weigh",run_compliance:"scan",
      attempts:"tries",payment_limit:"submit_limit",fifth_payment_request:"fifth_submission"},
    fault:["p.attempts >= 5","p.attempts >= 6"],
    goal:"Inv_submit_limit",other:["Reach_fifth_submission"],
    options:["--policy","intent.policy","--fixed-window","Carrier.submit=6d"]
  },
  {
    id:"writer",main:"../exp4-payments/writer.gamma",
    entries:[["protocol.gamma","../exp4-payments/protocol.gamma"],["client.gamma","../exp4-payments/payout-v2.gamma"]],
    words:{Writer:"Binder",PayoutV2:"Submission",Payout:"Client",Storage:"Archive",Ledger:"Catalog",
      Payment:"Article",Entry:"Document",Evidence:"Certificate",record:"submit",Recorded:"Stored",
      write:"insert",watch:"observe",matches:"agrees",posting:"revision",
      item:"article",receipt:"stamp",Writing:"Saving",Watching:"Reading",own_receipt:"same_revision"},
    fault:[" && item.posting == receipt.posting",""],
    goal:"caller/Catalog.submit/same_revision",other:["batch/subject","batch/cursor"],
    options:["--peer","client.gamma"]
  }
];

for(const c of cases) {
  const code=read(c.main);
  for(const bad of [false,true]) {
    const name=c.id+(bad?"-changed":"");
    const folder=join(output,name);
    mkdirSync(folder);
    for(const [to,from] of c.entries) writeFileSync(join(folder,to),rename(read(from),c.words));
    const fresh=rename(bad?edit(code,...c.fault):code,c.words);
    assert.notEqual(code,fresh);
    writeFileSync(join(folder,"app.gamma"),fresh);
    const r=verify(folder,[c.goal,...(c.other??[])],bad?"unverified":"met",false,c.options);
    // An unrelated change to another claim cannot earn detection credit.
    if (bad) {
      assert.ok(r.failures.some(f=>f.id===c.goal && ["possible","refuted"].includes(f.reason)),JSON.stringify(r.failures));
      assert.ok((c.other??[]).every(k=>!r.failures.some(f=>f.id===k)));
    }
    console.log(name,c.goal,r.status);
  }
}

// Assignment has a public input record. Renaming fields of that record
// breaks compatibility with runtime/src/local.ts, even for a fresh app.
const folder=join(output,"writer");
const app=readFileSync(join(folder,"app.gamma"),"utf8");
writeFileSync(join(folder,"bad-input.gamma"),rename(app,{head:"current",tail:"remaining"}));
const result=spawnSync(gamma,["verify","bad-input.gamma","--core","--json","--peer","client.gamma",
  "--require","batch/subject"],{cwd:folder,encoding:"utf8",maxBuffer:32<<20,timeout:180000,
    env:{...process.env,TMPDIR:folder}});
if (result.error) throw result.error;
assert.equal(result.status,1,result.stderr);
const report=JSON.parse(result.stdout);
assert.equal(report.status,"unverified");
assert.ok(report.failures.some(f=>f.id==="inventory" && f.reason.includes("local assignment")));
console.log("incompatible runtime assignment rejected");
