// Exhaust one accepted reply for every allowed start weight with the generated machine.
import {resolve} from "node:path";
import {readFileSync} from "node:fs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {roundLaws} from "../../compiler/bin/model/round-law.mjs";
import {RefinementError} from "../../runtime/src/index.ts";
import assert from "node:assert/strict";
const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const fresh=resolve(process.argv[2]);
const bytes=readFileSync(resolve(import.meta.dirname,"freeze.json"));
assert.equal(hash(bytes),"9340cfd1991d91a1685be1f79deb3d2bc434a73da4c6133892610113b40fa500");
const {applications}=JSON.parse(bytes);
for (const id of ["base","R05","R15"]) {
  const file=resolve(fresh,id,"main.gamma");
  assert.equal(hash(readFileSync(file)),applications[id].sha256);
  const {bindings:{intakeMachine:m},digest}=await compile(gamma,file);
  const report=await roundLaws(gamma,file,digest);
  const [row]=report.rows;
  const down=id==="R15";
  assert.equal(row.status,"proved");
  assert.equal(row.rounding,down?"floor":"ceil");
  assert.equal(row.numerator,1); assert.equal(row.divisor,100);
  const sent=[], totals={attempts:0,successes:0,rejected:0,undercounts:0};
  const event={kind:"Lab.test::Measured",claimGen:1,attemptId:1,payload:{lot:"sample",tenths:100}};
  for(let kg=1;kg<=44000;kg++) {
    totals.attempts++;
    const args={kg,lot:"sample",bin:"B",seed:true};
    m.protocol.arguments(args);
    const ctx=m.extractContext(args);
    const start=m.init(args,()=>1,0,ctx);
    m.protocol.decision(m.version,start,ctx);
    m.protocol.event(event);
    const expected=(down ? Math.floor : Math.ceil)(kg/100);
    let next;
    try {
      next=m.step(start.nextState,event,()=>2,1,ctx);
      m.protocol.decision(m.version,next,ctx);
    } catch (e) {
      assert(e instanceof RefinementError,e.stack);
      assert.equal(expected,0);
      totals.rejected++;
      continue;
    }
    assert(expected>0);
    assert.equal(next.outboxCmds.length,1);
    const [cmd]=next.outboxCmds;
    assert.equal(cmd.kind,"Yard.reserve");
    assert.deepEqual(cmd.payload,{lot:"sample",bin:"B",spaces:expected});
    totals.successes++;
    if (cmd.payload.spaces<Math.ceil(kg/100)) totals.undercounts++;
    if ([100,101,200,201,44000].includes(kg)) sent.push([kg,cmd.payload.spaces]);
  }
  assert.equal(totals.successes,down?43901:44000);
  assert.equal(totals.rejected,down?99:0);
  assert.equal(totals.undercounts,down?43461:0);
  console.log(id,totals,sent);
}
