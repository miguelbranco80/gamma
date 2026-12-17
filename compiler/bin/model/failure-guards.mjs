// The model comparison deliberately omits enforcement. Do those exact
// failing executions also get through the program's executable rules?
import { ContractError,sameValue } from "../../../runtime/src/index.ts";
import { enforcedProgram,supported } from "./compare-rules.mjs";
import { markRead } from "./decision-model.mjs";
import { launch } from "./guard-at-source.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { requireThat,same } from "./load.mjs";
import { checkCommands,outbox } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";

export const limits={histories:96,steps:512,replays:24,bytes:2<<20};

function locate(p,failure) {
  let frame;
  for (const [i,input] of failure.trace.entries()) {
    const site={};
    try {
      frame=decision(p,frame,input,markRead(site)).frame;
      requireThat(frame,"Input refused outside an executable guard");
    } catch (e) {
      if (!site.view && e instanceof ContractError) return {index:i,rule:p.checks.failure(e)};
      if (i===failure.trace.length-1 && e.name===failure.error && e.message===failure.message &&
          site.view===failure.view) return;
      throw e;
    }
  }
  throw Error("Different decision with executable rules");
}

async function confirm(p,fresh,trace,rule) {
  if (trace.length===1) {
    const result=launch(p,fresh,trace[0]);
    requireThat(same(result?.blocked,rule),"Different startup refusal");
    return {state:null,attempts:0};
  }
  let confirmed;
  try {
    await scriptedRun(fresh,async run=>{
      let frame;
      const issued=[];
      for (const input of trace.slice(0,-1)) {
        const next=decision(fresh,frame,input);
        requireThat(next.frame,"Input lost during replay");
        await commitStep(run,{input,steps:next.steps});
        checkCommands(run,issued,next);
        frame=next.frame;
        requireThat(sameValue(run.state(),frame.state),"Changed state before refusal");
      }
      const input=trace.at(-1), count=run.trace.length;
      try {await run.step(input);}
      catch (e) {
        if (!(e instanceof ContractError)) throw e;
        requireThat(same(p.checks.failure(e),rule),"Different guard refusal");
        const rows=outbox(run);
        requireThat(run.trace.length===count && sameValue(run.state(),frame.state) &&
          rows.length===issued.length,"Refusal changed committed work");
        const event=input.event;
        if (event.attemptId) {
          const row=rows.find(r=>r.attemptId===event.attemptId);
          requireThat(row?.status==="Dispatched" && row.claimGen===event.claimGen &&
            row.kind===event.kind.split("::")[0] &&
            run.calls.some(c=>c.kind===row.kind && c.attemptId===row.attemptId &&
              c.claimGen===row.claimGen && sameValue(c.payload,row.payload)),
            "Missing matching outstanding adapter call after refusal");
        }
        confirmed={state:frame.state.tag,attempts:rows.length};
        throw e;
      }
    },{startMs:trace[0].atMs});
  } catch (e) {
    // A pump may also propagate the same rejection when it closes.
    if (!(confirmed && e instanceof ContractError && same(p.checks.failure(e),rule))) throw e;
  }
  requireThat(confirmed,"SQLite did not reproduce refusal");
  return confirmed;
}

export async function checkFailures(compiler,file,info,failures,total) {
  if (!info.ignoredEnforcements) return;
  const report={status:"incomplete",limits,total,checked:0,steps:0,refusals:[],
    scope:"Compare failing samples with executable rules. Each distinct refused prefix must replay on SQLite. "+
      "Coverage is limited to these inputs. A refused job or reply can itself be a problem."};
  try {
    requireThat(failures.length===total,"Too many failing histories");
    const probe=await enforcedProgram(compiler,file);
    requireThat(probe.info.digest===info.digest,"Different build before guarded replay");
    supported([probe]);
    requireThat(!probe.machine.local,"A local queue requires paired replay");
    const fresh=await enforcedProgram(compiler,file,probe);
    let bytes=0;
    for (const failure of failures) {
      const covered=report.refusals.find(x=>same(x.prefix,failure.trace.slice(0,x.prefix.length)));
      if (covered) {covered.histories++;report.checked++;continue;}
      report.steps+=failure.trace.length;
      bytes+=JSON.stringify(failure.trace).length;
      requireThat(report.steps<=limits.steps && bytes<=limits.bytes,"Failure input budget exhausted");
      const at=locate(probe,failure);
      if (!at) return {...report,status:"repeated",failure};
      requireThat(report.refusals.length<limits.replays,"Refusal replay budget exhausted");
      const prefix=failure.trace.slice(0,at.index+1);
      const result=await confirm(probe,fresh,structuredClone(prefix),at.rule);
      report.refusals.push({rule:at.rule,prefix,histories:1,...result});
      report.checked++;
    }
    report.status="refused";
  } catch (e) { report.reason=e.message.slice(0,180); }
  return report;
}

export function allRefused(runs) {
  const checked=runs?.withGuards;
  return runs?.status==="failed" && !runs.disagreement && checked?.status==="refused" &&
    checked.total>0 && checked.total===runs.explored.failed && checked.checked===checked.total &&
    checked.refusals.reduce((n,r)=>n+r.histories,0)===checked.total;
}

export function refusalLines(runs,value) {
  if (!allRefused(runs)) return [];
  const {rule,prefix}=runs.withGuards.refusals[0];
  const at=prefix.at(-1),input=at.init??at.event?.payload;
  const step=at.event?.kind??"start";
  const message=runs.firstFailure.message.replace(/^Gamma \/ /,"");
  return [
    "With rules off, the sample hit "+message+". SQLite refused "+(runs.explored.failed===1?"that input":"all "+runs.explored.failed+" failing samples from that graph search")+".",
    "Rule "+rule.name+" (line "+rule.line+") refused "+step+(input===undefined?"":"("+value(input)+")")+". Check how the caller handles a refusal.",
  ];
}
