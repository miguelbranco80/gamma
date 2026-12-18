// A test desk with its own receipt book, independent of compiler metadata.
// Use only generated APIs, a public view, SQLite claims and synthetic replies.
import assert from "node:assert/strict";
import {join} from "node:path";

const cases={
  repeat:[[6,6],[2,2],[8,8]],
  partial:[[6,2],[3,3],[5,5]],
  refused:[[3,3],[6,"Refused"],[7,7]],
  finishWhileWaiting:[[6,2,"finish"]],
  overReported:[[6,7]],
  timedOut:[[6,"TimedOut"]],
  uncertain:[[6,"UncertainCrash"]],
  oversize:[[11,11],[10,10]],
};
export const allowance=10;
function scenario(SqliteGammaStore,{gardenMachine:machine,gardenViews:view},dbPath,steps,badMeter=false){
  const id="day";
  let boots=0,seq=0;
  const open=()=>new SqliteGammaStore({dbPath,bootId:"boot-"+(++boots),nowMs:()=>0});
  let db=open();
  const reboot=()=>{db.close();db=open()};
  const event=(kind,payload)=>db.dispatchEvent(machine,id,{kind,payload,eventId:"e-"+(++seq)});
  const display=()=>{
    const visible=view.v1(db.getState(id).state);
    return [visible.status,visible.left.tag==="Some"?visible.left.value:null];
  };
  const readings=[],commands=[],issues=[],trace=[];
  // Debit by summing the receipts, never by emulating the program's update.
  const total=()=>readings.reduce((sum,n)=>sum+n,0);
  const known=()=>allowance-total();
  let portal="ready";
  function check(stage,want){
    const got=display();
    if(got[0]!==want[0]||got[1]!==want[1]) issues.push({stage,want,got});
    return got;
  }
  try{
    db.createInstance(machine,id,{allowance});
    check("start",["ready",allowance]);
    for(const [i,[litres,answer,action]] of steps.entries()){
      const bed=["north","east","west"][i],shouldSend=portal==="ready"&&litres<=known();
      event("Water",{bed,litres});
      if(action==="finish"){
        event("Water",{bed:"busy",litres:1});
        event("Finish");
      }
      reboot();
      const pending=db.claimPendingOutbox(id,0,machine.protocol.command);
      if(pending.length!==Number(shouldSend)) issues.push({step:i+1,wantRequests:Number(shouldSend),got:pending.length});
      assert(pending.length<=1,"overlapping requests");
      const before=display(),claim=pending[0];
      if(claim){
        assert.equal(claim.kind,"Pump.pour");
        assert.deepEqual(claim.payload,{bed,litres});
        assert.equal(claim.timeoutMs,30000);
        assert.deepEqual(before,["waiting",null]);
        commands.push({bed,litres});
        const measured=typeof answer==="number";
        const result=db.dispatchEvent(machine,id,{
          kind:"Pump.pour::"+(measured?"Metered":answer),
          ...(measured&&{payload:badMeter ? litres : answer}),attemptId:claim.attemptId,claimGen:claim.claimGen,
        });
        assert.equal(result.accepted,true);
        if(measured&&answer<=litres) readings.push(answer);
        else if(answer!=="Refused") portal="check";
        if(action==="finish"&&portal!=="check") portal="closed";
      }
      reboot();
      const after=check("after "+(i+1),[portal,portal==="check"?null:known()]);
      const reported=claim ? (badMeter && typeof answer==="number" ? litres : answer) : null;
      trace.push({bed,litres,sent:!!claim,before,answer:claim?answer:null,reported,after,measuredTotal:total()});
    }
    if(portal!=="ready"){
      event("Water",{bed:"after",litres:1});
      assert.deepEqual(db.claimPendingOutbox(id,0,machine.protocol.command),[]);
      check("after terminal",[portal,portal==="check"?null:known()]);
    }
    return {commands,readings,measuredTotal:total(),trace,boots,issues};
  }finally{db.close()}
}

export function trials(Store,generated,dir) {
  return Object.fromEntries(Object.entries(cases).map(([name,steps])=>
    [name,scenario(Store,generated,join(dir,name+".sqlite"),steps)]));
}

// The adapter can report the requested amount while the independent
// receipt book still records how much was metered. No solver sees this.
export function faultyAdapter(Store,generated,dir) {
  const row=scenario(Store,generated,join(dir,"adapter.sqlite"),cases.partial,true);
  assert.ok(row.issues.length);
  return row;
}
