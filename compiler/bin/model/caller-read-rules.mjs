// Every entry to a read has two jobs. Prove what the selected caller
// queues and saves, then check those exact equations on a real commit.
// Failure to find an example leaves the broader action table intact.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {checkEarly,decideEarly} from "./early-input-run.mjs";
import {replayEvent} from "./event-replay.mjs";
import {eventRule} from "./event-rules.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {ContractError} from "../../../runtime/src/index.ts";
import {fault,inputsFor,valid} from "./source-inputs.mjs";

// The first short trace often reuses the stored code. When possible
// change the last input payload so a copy of the previous code would
// produce a different stored value or a different command.
async function second(p,fresh,path,claim) {
  const {input}=path.at(-1), {frame}=path.at(-2);
  const step={event:claim.event,fields:{now:input.atMs}};
  if (input.event.payload===undefined) return;
  for (const candidate of inputsFor(p,step,frame,new Set())) {
    const payload=candidate.event.payload;
    if (payload===undefined || same(payload,input.event.payload)) continue;
    const changed={...input,event:{...input.event,payload}};
    if (!valid(p,changed)) continue;
    let next;
    try { next=decideEarly(p,frame,changed); }
    catch (e) {
      if (fault(e) || e instanceof ContractError) continue;
      throw e;
    }
    if (next) return replayEvent(fresh,[...path.slice(0,-1),next],claim);
  }
}

export async function certifyReads(compiler,file,p,fresh,report,out) {
  const {claim:{rows},samples,digest}=report;
  let plan, jobs=0;
  for (const [i,row] of rows.entries()) {
    if (row.kind!=="read") continue;
    const read=row.read={status:"open"};
    try {
      const sample=samples.find(s=>s.cell===i);
      requireThat(sample,"No committed example");
      requireThat(++jobs<=8,"Direct read budget");
      plan??=inductionPlan(compiler,file,digest,{events:true});
      const h=plan.handlers.find(h=>h.from===row.state && h.event===row.event);
      requireThat(h?.line===row.line && h.routes.length===1,"Expected one exit at this caller");
      const {claim,script,expected}=eventRule(plan,p,h);
      const [c]=claim.cells;
      requireThat(!claim.timer && !claim.boundary && claim.cells.length===1 &&
        c.entered && c.to===row.to && c.queue?.kind==="read" && c.queue.operation===row.operation,
        "Different decision or effect");
      const path=[];
      for (const input of sample.inputs) {
        requireThat(valid(p,input),"Invalid example for this read");
        const step=decideEarly(p,path.at(-1)?.frame,input);
        requireThat(step,"No decision on this input");
        path.push(step);
      }
      const example=await replayEvent(fresh,path,claim);
      checkEarly(same(sample.inputs,example.inputs) && same(sample.result,example.state) &&
        same(sample.views,example.views) && same(sample.timers,example.timers),
        "Different read result on repeated caller replay");
      const other=await second(p,fresh,path,claim);
      if (other) {
        checkEarly(same(other.prior,example.prior) && same(other.context,example.context),
          "Different read prefix on repeated caller replay");
        read.alternative=other;
      }
      const proof={digest:hash(script),expected};
      if (out) {
        proof.file="caller-read-"+(i+1)+".smt2";
        writeFileSync(join(out,proof.file),script,{flag:"wx"});
      }
      Object.assign(read,{status:"proved",decision:c,proof,example});
    } catch (e) {
      if (e instanceof RequestMismatch) throw e;
      read.reason=e.message.slice(0,160);
    }
  }
}
