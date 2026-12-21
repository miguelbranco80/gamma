// Count the submitted request, not just approvals the handler chose to use.
import assert from "node:assert/strict";
import { copyFileSync,mkdirSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRunner,SqliteGammaStore } from "../../runtime/src/index.ts";
import { build,edit,trial,verify } from "./run.mjs";

const dir = trial("payout");
const app = new URL("../exp2-payout/",import.meta.url);
const original = readFileSync(new URL("payout.gamma",app),"utf8");
const orders = ["ABC","ACB","BAC","CAB","BCA","CBA"];
const caller = Object.freeze({who:"bob",sig:"sig:p1:bob",epoch:1});

async function execute(machine,order,hostChange) {
  let now = 1000000;
  const calls = [];
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>now});
  try {
    const runner = createRunner(machine,store,{
      execEmit(){},
      async execSend({kind,payload}) {
        calls.push({kind,key:payload.key,amount:payload.amount,token:payload.token});
        return {tag:"Paid",value:"receipt"};
      }
    });
    runner.create("p1",{req:"p1",amount:120});
    const claims = store.claimPendingOutbox("p1",now);
    assert.equal(claims.length,2);
    let approval;
    for (const op of order) {
      if (op==="A") {
        const payload = hostChange ? {...caller,epoch:0} : caller;
        approval = runner.dispatch("p1",{kind:"Approve",eventId:"A",payload});
        assert.equal(approval.accepted,true);
      } else {
        const operation = op==="B" ? "Checks.run_budget" : "Checks.run_compliance";
        const {kind,attemptId,claimGen,payload} = claims.find(c=>c.kind===operation);
        assert.equal(payload.req,"p1");
        assert.equal(payload.amount,120);
        assert.equal(runner.dispatch("p1",{kind:kind+"::Pass",attemptId,claimGen}).accepted,true);
      }
    }
    await runner.pumpUntilQuiescent("p1");
    const first = runner.getState("p1").state;
    now += 86400001;
    await runner.pumpUntilQuiescent("p1");
    const final = runner.getState("p1").state;
    return {order,submitted:caller,accepted:approval.accepted,deferred:approval.deferred,first,final,calls};
  } finally { store.close(); }
}

const paid = {tag:"Paid",value:"receipt"};
const rejected = {tag:"Rejected",value:"approval_expired"};
const bank = {kind:"Bank.bank_payout",key:"payout:p1",amount:120,token:{req:"p1",approver:"bob",epoch:1}};
for (const [name,source] of [
  ["original",original],
  ["ignored",edit(original,"defer Approve","ignore Approve")],
  ["altered",original]
]) {
  const folder = join(dir,name);
  mkdirSync(folder);
  for (const file of ["approval.gamma","payout.policy"])
    copyFileSync(new URL(file,app),join(folder,file));
  const {payoutFlowMachine} = await build(folder,source);
  const rows = [];
  for (const order of orders) {
    const row = await execute(payoutFlowMachine,order,name==="altered");
    rows.push(row);
    const missed = name==="altered" || name==="ignored" && !order.endsWith("A");
    assert.deepEqual(row.final,missed ? rejected : paid);
    assert.deepEqual(row.calls,missed ? [] : [bank]);
    assert.equal(row.first.tag,missed ? "WaitingApproval" : "Paid");
  }
  writeFileSync(join(folder,"schedules.json"),JSON.stringify(rows,null,2)+"\n");
  console.log(name,rows.filter(r=>r.final.tag==="Paid").length+"/6 paid",rows.length,"accepted");
  if (name==="altered") continue;
  const options = ["--policy","payout.policy","--fixed-window","Bank.bank_payout=6d"];
  const required = ["Inv_payment_limit","Reach_fifth_payment_request"];
  const report = verify(folder,required,"met",false,options);
  const qs = report.subjects[0].questions;
  assert.ok(qs.some(q=>q.label==="payment_limit" && q.status==="proved" && q.trigger==="sat"));
  assert.ok(qs.some(q=>q.label==="fifth_payment_request" && q.status==="reached" && q.executions?.length));
  verify(folder,required,"met",true,options);
  console.log(name,"proved ceiling and reproduced fifth request");
}
