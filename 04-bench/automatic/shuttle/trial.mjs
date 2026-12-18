// Fixed, independently specified outcomes. Do not load a Gamma report.
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {join} from "node:path";
const scenarios=JSON.parse(readFileSync(new URL("cases.json",import.meta.url)));
const status=message=>["Full","Call depot","Ready"].includes(message);

export function trial(bindings,Store,dir,{fault=false}={}) {
  const {shuttleMachine:m,shuttleViews:v}=bindings;
  const cases=scenarios.filter(([name])=>!fault || name==="grew");
  return cases.map(([id,initial,changes,quote,result,book,reserved,message,party,late])=>{
    const trip="school/"+id,bus="Coach-37";
    const path=join(dir,id+".sqlite"),remote=join(dir,id+"-depot.sqlite");
    const want={book,reserved,message,party};
    const depot=new DatabaseSync(remote);
    depot.exec("CREATE TABLE booking(trip TEXT PRIMARY KEY, bus TEXT, requested INTEGER, reserved INTEGER)");
    let now=0,boots=0,edits=0,command=null;
    const open=()=>new Store({dbPath:path,bootId:"owner"+ ++boots,nowMs:()=>now});
    let db=open();
    const reopen=()=>{db.close();db=open();};
    const screen=()=>v.v1(db.getState(id).state);
    const claim=()=>{
      const [one,...extra]=db.claimPendingOutbox(id,now,m.protocol.command);
      assert.equal(extra.length,0);
      return one;
    };
    const reply=(c,tag,payload)=>{
      now+=tag==="TimedOut"?c.timeoutMs:1;
      assert.equal(db.dispatchEvent(m,id,{kind:c.kind+"::"+tag,
        attemptId:c.attemptId,claimGen:c.claimGen,...(payload?{payload}:{})}).accepted,true);
    };
    const correct=passengers=>{
      now++;
      db.dispatchEvent(m,id,{kind:"Correct",payload:{passengers},eventId:"edit-"+ ++edits});
    };
    try {
      db.createInstance(m,id,{trip,initial});
      const q=claim();
      assert.deepEqual([q.kind,q.payload,q.readonly],["Depot.quote",{trip,passengers:initial},true]);
      for (const n of changes) {
        correct(n);
        assert.equal(screen().party.value,n);
      }
      if (typeof quote==="string") reply(q,quote);
      else reply(q,"Offered",{bus,asked:quote[0],seats:quote[1]});
      reopen();
      const c=claim();
      if (c) {
        assert.ok(Array.isArray(quote));
        assert.deepEqual([c.kind,c.payload.trip,c.payload.bus,c.readonly],["Depot.book",trip,bus,false]);
        command=c.payload.passengers;
        if (late) {
          const before=screen();
          correct(late);
          assert.deepEqual(screen(),before);
        }
        // A provider refuses oversized orders, or answers as scripted.
        // A dropped confirmation still leaves a reservation at the depot.
        const refused=command>quote[1] || result==="Declined";
        const count=typeof result==="number"?result:command;
        depot.prepare("INSERT INTO booking VALUES(?,?,?,?)").run(trip,bus,command,refused?null:fault?count+1:count);
        if (refused) reply(c,"Declined");
        else if (result==="TimedOut") reply(c,"TimedOut");
        else reply(c,"Confirmed",{passengers:count});
      }
      assert.equal(claim(),undefined);
      reopen();
      assert.ok(status(screen().message));
      const final=screen();
      const row=depot.prepare("SELECT * FROM booking WHERE trip=?").get(trip);
      assert.equal(row?.requested??null,command);
      const actual={book:command,reserved:row?.reserved??null,message:final.message,party:final.party.value??null};
      const wrong=Object.keys(want).filter(k=>want[k]!==actual[k]);
      return {id,initial,changes,quote,result,want,actual,wrong,boots};
    } finally {
      db.close();
      depot.close();
      const sql=new DatabaseSync(path,{readOnly:true});
      try {
        const rows=sql.prepare("SELECT * FROM outbox ORDER BY attempt_id").all();
        assert.equal(rows.length,command===null?1:2);
        assert.ok(rows.every(r=>r.status==="Settled" && r.claim_gen===1));
        if (command!==null) assert.equal(JSON.parse(rows[1].payload_json).passengers,command);
      } finally {sql.close();}
    }
  });
}
