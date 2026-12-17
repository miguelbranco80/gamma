// The independent desk never receives the verifier's traces or its chosen
// numbers. Compare all eight orders against all eight scanner readings.
import assert from "node:assert/strict";
import { SqliteGammaStore } from "../../runtime/src/index.ts";

export const warehouse = `module Dispatch
version 1
type Count = Int where self > 0 && self <= 96
type Scan { barcode: String, sheets: Count }
type Label { barcode: String, listed: Nat }

external Warehouse {
  send readonly weigh(order: String, timeout: Duration) -> Read(Scan) | TimedOut
  send ship(label: Label, box_count: Count, route: String, timeout: Duration)
    -> Sent | TimedOut | UncertainCrash
}
states v1 { Counting Shipping terminal End }

machine Dispatch(order: String, boxes: Count) uses Warehouse {
  init() => { send Warehouse.weigh(order, timeout: 2s) enter Counting }
  state Counting {
    on Warehouse.weigh::Read(s) =>
      if boxes * 12 != s.sheets { enter End } else {
        let label = Label { barcode: s.barcode, listed: 0 }
        send Warehouse.ship(label, boxes, order, timeout: 1s)
        enter Shipping
      }
    on Warehouse.weigh::TimedOut => enter End
  }
  state Shipping {
    on Warehouse.ship::{Sent | TimedOut | UncertainCrash} => enter End
  }
}`;

export function ship(machine,boxes,sheets) {
  const s = new SqliteGammaStore({dbPath:":memory:",bootId:"loading",nowMs:()=>73});
  const route = "west:📦", barcode = "box-91", id = "counter";
  try {
    const claim = ()=>s.claimPendingOutbox(id,73,machine.protocol.command);
    s.createInstance(machine,id,{order:route,boxes});
    const [scale] = claim();
    assert.equal(scale.kind,"Warehouse.weigh");
    assert.deepEqual(scale.payload,{order:route});
    assert.ok(s.dispatchEvent(machine,id,{kind:"Warehouse.weigh::Read",attemptId:scale.attemptId,
      claimGen:scale.claimGen,payload:{barcode,sheets}}).accepted);
    const calls = claim();
    if (!calls.length) {
      assert.equal(s.getState(id).state.tag,"End");
      return;
    }
    assert.equal(calls.length,1);
    assert.equal(calls[0].kind,"Warehouse.ship");
    const stored = s.db.prepare("SELECT status,payload_json FROM outbox WHERE instance_id=? ORDER BY attempt_id").all(id);
    assert.deepEqual(stored.map(r=>r.status),["Settled","Dispatched"]);
    assert.deepEqual(JSON.parse(stored[1].payload_json),calls[0].payload);
    const {label,boxCount,route:where} = calls[0].payload;
    assert.deepEqual([label.barcode,boxCount,where],[barcode,boxes,route]);
    return calls[0].payload;
  } finally { s.close(); }
}

export async function matrix(analyze) {
  let programs=0, histories=0, writes=0, collisions=0, determined=0;
  for (const size of [3,12]) for (const [listing,expected] of [
    ["0",()=>0],
    ["s.sheets",n=>size*n],
    ["s.sheets / 2",n=>Math.floor(size*n/2)],
    ["(s.sheets - "+size+") / "+(2*size),n=>Math.floor((n-1)/2)],
    ["boxes * 5 + 9",n=>5*n+9],
  ]) {
    const code = warehouse.replace("<= 96","<= "+(size*8))
      .replace("boxes * 12","boxes * "+size).replace("listed: 0","listed: "+listing);
    const {machine,report} = await analyze(code);
    programs++;
    const labels = new Set();
    for (let boxes=1;boxes<=8;boxes++) for (let scan=1;scan<=8;scan++) {
      histories++;
      const call = ship(machine,boxes,scan*size);
      if (boxes!==scan) { assert.equal(call,undefined); continue; }
      writes++;
      assert.equal(call.label.listed,expected(boxes));
      labels.add(JSON.stringify([call.label,call.route]));
    }
    const row = report.rows.find(r=>r.field==="box_count");
    const unique = labels.size===8;
    if (unique) determined++;
    else collisions++;
    assert.equal(row.status,unique?"determined":"varies",listing+" "+row.reason);
    assert.equal(row.pair.start,"start.boxes");
    assert.equal(row.pair.input,"Warehouse.weigh::Read.sheets");
    assert.equal(row.pair.otherRequests,false);
    assert.equal(row.pair.sameRecords,unique===false);
    for (const run of [row.before,row.after]) {
      const n = run.inputs[0].init.boxes;
      assert.equal(run.write.payload.boxCount,n);
      assert.equal(run.write.payload.label.listed,expected(n));
      assert.equal(run.answer.payload.sheets,n*size);
    }
  }
  return {programs,histories,writes,collisions,determined};
}
