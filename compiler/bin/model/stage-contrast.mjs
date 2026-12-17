// A caller can have the same two exits in successive states but reach
// them for opposite inputs. Keep both complete messages fixed across
// the change of state. No interpretation of the field as an ID is needed.
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly,decideEarly} from "./early-input-run.mjs";
import {checkedRules,replayEvent} from "./event-replay.mjs";
import {eventRule} from "./event-rules.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {substitute,valid} from "./source-inputs.mjs";

const bounds={steps:8,trials:16,rows:4};
const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));

// Accept either branch order. In particular a default terminal after
// an inequality is the equality case. No disjunctions or partial guards.
function gate(rule) {
  const {claim,complete}=rule, {cells}=claim;
  if (!complete || claim.timer || claim.boundary || claim.taskStop || cells.length!==2 ||
      cells.some(c=>c.queue || c.arm || c.requests)) return;
  const end=cells.find(c=>c.entered && c.terminal);
  const stay=cells.find(c=>!c.entered && !c.terminal && c.to===claim.state);
  if (!end || !stay) return;
  const first=cells.find(c=>c.condition?.all?.length===1);
  const other=cells.find(c=>c!==first);
  if (!first || !same(other.condition?.otherwise,[first.condition.all])) return;
  const [test]=first.condition.all;
  if (test.op!==(first===end?"==":"!=") || !/^input(\.\w+)*$/.test(test.left) ||
      !/^(start|saved)(\.\w+)*$/.test(test.right)) return;
  return {rule,end,stay,field:test.left,key:test.right};
}

function* candidates(rules) {
  const gates=rules.map(gate).filter(Boolean);
  for (const after of gates) for (const before of gates) {
    if (before.rule.state===after.rule.state || before.rule.event!==after.rule.event ||
        before.field!==after.field || before.end.to!==after.end.to ||
        before.key===after.key && before.key.startsWith("start.")) continue;
    const hints=after.rule.examples.filter(x=>x.inputs.length>=3 && x.inputs.length<=bounds.steps);
    if (hints.length) yield {before,after,hints};
  }
}

function verify(plan,p,rule) {
  const h=plan.handlers.find(h=>h.from===rule.state && h.event===rule.event);
  const {claim,script,expected}=eventRule(plan,p,h);
  requireThat(same(claim,rule.claim) && rule.proof.digest===hash(script) &&
    same(expected,rule.proof.expected),"Changed caller rule");
}

function decide(p,path,input) {
  const previous=path.at(-1);
  requireThat(!previous?.observation.done && input.atMs===0 && valid(p,input) &&
    (previous ? input.event?.eventId && p.machine.inputs.events.has(input.event.kind) &&
      !path.some(x=>x.input.event?.eventId===input.event.eventId) : input.init),"Expected fresh callers at launch time");
  const step=decideEarly(p,previous?.frame,structuredClone(input));
  requireThat(step?.steps.length===1 && !step.steps[0].ignored && !step.steps[0].deferred &&
    !step.frame.pending.length && !step.frame.timers.length && !step.frame.deferred.length &&
    !step.observation.emits.length && !step.observation.transfers.length,"Need isolated caller decisions");
  return step;
}

function propose(p,{before,after},inputs) {
  const path=[];
  for (const input of inputs.slice(0,-1)) path.push(decide(p,path,input));
  const trigger=path.at(-1).input, caller=inputs.at(-1);
  if (trigger.event.kind===caller.event.kind || path.at(-2).frame.state.tag!==before.rule.state ||
      path.at(-1).frame.state.tag!==after.rule.state) return;
  const value=({key},{frame})=>observed({start:frame.context,saved:frame.state.value},key);
  const a=value(before,path.at(-2)), b=value(after,path.at(-1));
  if (a===undefined || b===undefined || a===b) return;
  const messages=[a,b].map(v=>({...caller,event:{...caller.event,
    payload:substitute(caller.event.payload,{[before.field]:v},["input"])}}));
  return {path,messages};
}

async function replay(p,fresh,{before,after},{path,messages},explored) {
  async function stage(gate,prefix,matching) {
    const {rule,key,end,stay}=gate, prior=prefix.at(-1).frame.state;
    const runs=[];
    for (const [i,input] of messages.entries()) {
      const step=decide(p,prefix,input);
      explored.stores++;
      const x=await replayEvent(fresh,[...prefix,step],rule.claim);
      checkEarly(x.index===(i===matching?end:stay).index && same(x.prior,prior) &&
        same(x.inputs,[...prefix.map(s=>s.input),input]),"Different caller or exit on replay");
      if (i!==matching) requireThat(same(x.state,prior),"The stay also changed the saved data");
      runs.push({state:x.state,views:x.views,index:x.index});
    }
    return {prior,key,line:rule.line,proof:rule.proof.digest,runs};
  }
  const prefix=path.slice(0,-1);
  return {event:before.rule.event,field:before.field,to:before.end.to,prefix:prefix.map(s=>s.input),
    trigger:path.at(-1).input,messages,before:await stage(before,prefix,0),after:await stage(after,path,1)};
}

export async function stageContrast(compiler,file,digest,e) {
  const pairs=[...candidates(checkedRules(e?.eventRules,digest))];
  if (!pairs.length) return;
  const rows=[], explored={trials:0,stores:0}, gaps=new Set();
  const report={digest,rows,explored,bounds,
    scope:"Two checked caller rules. Four fresh SQLite histories at time zero differ only in one caller field and whether the intervening input ran.",
    limits:"Direct caller decisions without outstanding work. A field comparison does not identify a person or establish who ought to act."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    const p=await enforcedProgram(compiler,file), fresh=await enforcedProgram(compiler,file,p);
    requireThat(p.info.digest===digest && !p.machine.local,"Changed program or local peer");
    const verified=new Set();
    outer: for (const pair of pairs) for (const hint of pair.hints) {
      if (explored.trials===bounds.trials || rows.length===bounds.rows) { report.truncated=true; break outer; }
      explored.trials++;
      try {
        const trial=propose(p,pair,hint.inputs);
        if (!trial) continue;
        for (const {rule} of [pair.before,pair.after]) if (!verified.has(rule)) {
          verify(plan,p,rule);
          verified.add(rule);
        }
        rows.push(await replay(p,fresh,pair,trial,explored));
        break;
      } catch (err) {
        if (err instanceof RequestMismatch || err instanceof CoverageError) throw err;
        gaps.add(err.message.slice(0,150));
      }
    }
    report.status=rows.length?"sampled":"open";
    report.gaps=[...gaps];
    return {...report,evidence:stamp(report)};
  } catch (err) {
    const mismatch=err instanceof RequestMismatch || err instanceof CoverageError;
    return {...report,status:mismatch?"disagreement":"unverified",error:err.message.slice(0,180)};
  }
}

export function checkedStageContrasts(report,digest) {
  if (!digest || report?.digest!==digest || report.status!=="sampled" || stamp(report)!==report.evidence) return [];
  return report.rows;
}

const label=r=>r.event+r.field.slice(5);
const guard=s=>s.prior.tag+" requires "+(s.key==="saved"?"the saved value":s.key);

export function shortStage(report,digest) {
  const [r]=checkedStageContrasts(report,digest);
  if (r) return "SQLite · "+label(r)+" → "+r.to+" · "+guard(r.before)+". After "+r.trigger.event.kind+
    ", "+guard(r.after)+".";
}

export function stageContrastLines(report,digest) {
  return checkedStageContrasts(report,digest).map(r=>{
    const [a,b]=r.messages.map(x=>JSON.stringify(observed({input:x.event.payload},r.field)));
    return label(r)+" → "+r.to+" · "+guard(r.before)+". After "+r.trigger.event.kind+", "+guard(r.after)+
      ". In four fresh SQLite runs at 0 ms, "+a+" finished only before "+r.trigger.event.kind+
      " and "+b+" only afterward. The other two runs stayed in their prior states.";
  });
}
