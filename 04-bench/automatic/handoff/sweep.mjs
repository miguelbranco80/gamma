// An independent oracle enumerates dispatch opportunities and actual
// adapter calls. Only then ask the verifier for its upper bound.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { compile } from "../../../compiler/bin/model/load.mjs";
import { issueCutoffs } from "../../../compiler/bin/model/issue-cutoff.mjs";

assert.equal(process.argv.length,3,"usage: node sweep.mjs NEW_DIRECTORY");
const dir=resolve(process.argv[2]);
mkdirSync(dir);
const cli=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const base=readFileSync(join(import.meta.dirname,"ticket.gamma"),"utf8");
const results=[];
for(let S=1;S<=6;S++) for(let D=1;D<=16;D++) {
  const prefix=join(dir,"s"+S+"d"+D);
  const file=prefix+".gamma";
  // Replace spacing in the source timer only to avoid e.g. 14ms -> 1Sms.
  const src=base.replace("after 4ms","after "+S+"ms").replace("now + 12ms","now + "+D+"ms");
  writeFileSync(file,src);
  const {bindings:{createTicket},digest}=await compile(cli,file);
  const counts=new Set();
  let runs=0;
  for(let gate=0;gate<=D+1;gate++) for(let lag=0;lag<=1;lag++) {
    const start=123;
    let time=start;
    const calls=[];
    const client=createTicket({
      db:":memory:",bootId:"test",nowMs:()=>time,
      externals:{BoxOffice:{hold:async(args,ctx)=>{
        calls.push({ms:time-start,id:ctx.attemptId,deadline:ctx.safeUntilMs-start});
        return {tag:"Occupied"};
      }}}
    });
    try {
      client.create("seat",{seat:"F-02"});
      const expected=[];
      // One attempt was queued at creation. Its first gate can be delayed.
      // Later retries issue at the first pump on or after each due time.
      for(let t=gate;t<D+2*(S+lag);t+=S+lag) {
        time=start+t;
        if(t<D) expected.push({ms:t,id:expected.length+1,deadline:D});
        const step=await client.runner.pump("seat");
        assert.equal(step.intentsDispatched,Number(t<D));
        assert.equal(step.intentsExpired,Number(t>=D));
      }
      assert.deepEqual(calls,expected);
      counts.add(calls.length);
      runs++;
    }finally{await client.close();}
  }
  const lo=Math.min(...counts),hi=Math.max(...counts);
  assert.equal(lo,0);
  const checked=await issueCutoffs(cli,file,digest);
  assert.equal(checked.status,"analyzed");
  assert.equal(checked.elapsed,undefined);
  assert.equal(checked.eligible?.rows[0].upperBound,hi,"D="+D+" S="+S);
  assert.equal(hi,Math.ceil(D/S));
  assert.equal(counts.size,hi+1);
  results.push({D,S,runs,lo,hi});
}
console.log("Programs",results.length,"schedules",results.reduce((s,t)=>s+t.runs,0),"all passed");
writeFileSync(join(dir,"summary.json"),JSON.stringify(results,null,2));
