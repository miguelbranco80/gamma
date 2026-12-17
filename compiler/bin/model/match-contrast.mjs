// A field can appear in a guard without being required on its own.
// Keep the proof about the selected decision separate from observed
// adapter calls in fresh stores with one fixed direct history.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkedRules} from "./event-replay.mjs";
import {duration} from "./event-rule-text.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {agrees,expectedMatches,limits,matchQuestion,proveMatches,subject} from "./match-contrast-proof.mjs";
import {auditMatches,matchTrial,replayMatches} from "./match-contrast-run.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const disagreement=e=>e instanceof RequestMismatch || e instanceof CoverageError;

export async function matchContrast(compiler,file,digest,e,out) {
  if (!digest) return;
  const rules=checkedRules(e?.eventRules,digest).filter(r=>r.complete && !r.claim.timer && !r.claim.taskStop);
  if (!rules.length) return;
  const rows=[],gaps=new Set(),explored={pairs:0,examples:0,decisions:0,stores:0};
  const report={digest,limits,explored,rows,
    scope:"In a committed caller decision, the named write is queued or the named state reached exactly for the listed match patterns under the clock guard, if any. Bit j matches field j. Each pattern also has a fresh SQLite run at one common clock with the same prefix and observed adapter calls.",
    assumptions:"Trust the checked projection, Z3 and runtime. Guards can prevent a commit. Later replays can retire requests. Examples use direct inputs, simulated replies and isolated writes. No guarantee of delivery, progress or business intent."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    let p,fresh;
    for (const rule of rules) {
      const question=matchQuestion(plan,rule);
      if (!question) continue;
      if (explored.pairs===limits.pairs) {gaps.add("Caller budget");break;}
      explored.pairs++;
      try {
        const result=proveMatches(plan,question);
        if (!result) {gaps.add("No exact caller match rule");continue;}
        const {row,script,proof}=result;
        requireThat(explored.stores+2**row.fields.length<=limits.stores,"SQLite budget");
        p??=await enforcedProgram(compiler,file);
        requireThat(!p.machine.local && p.info.digest===digest &&
          p.machine.source.states[row.state].on[row.event]===row.line,"Changed caller inventory");
        const active=x=>row.operation ? x.request?.kind===row.operation : x.state.tag===row.to;
        const count=rows.length;
        for (const example of rule.examples.toSorted((a,b)=>Number(active(b))-Number(active(a)))) {
          requireThat(explored.examples<limits.examples,"Example budget");
          explored.examples++;
          const trial=matchTrial(p,row,example,explored);
          if (!trial) continue;
          fresh??=await enforcedProgram(compiler,file,p);
          const replay=await replayMatches(fresh,row,trial,explored);
          if (out) {
            proof.file="match-contrast-"+explored.pairs+".smt2";
            writeFileSync(join(out,proof.file),script,{flag:"wx"});
          }
          rows.push({...replay,proof});
          break;
        }
        if (rows.length===count) gaps.add("No common direct history with all isolated outcomes");
      } catch (err) {
        if (disagreement(err)) throw err;
        gaps.add(err.message.slice(0,160));
      }
    }
    if (!explored.pairs) return;
    report.status=rows.length?"sampled":"open";
    report.gaps=[...gaps];
    report.evidence=stamp(report);
  } catch (err) {
    report.status=disagreement(err)?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return report;
}

export function checkedMatchContrasts(report,digest) {
  try {
    if (digest && report?.digest===digest && report.status==="sampled" && report.evidence===stamp(report)) {
      for (const row of report.rows) {
        auditMatches(row);
        if (!row.proof?.digest || !row.proof.expected || row.proof.subject!==subject(digest,row.proof.digest,row) ||
            !same(row.proof.expected,expectedMatches(row))) return [];
      }
      return report.rows;
    }
  } catch {return [];}
  return [];
}

function timing({gate,prior,context,runs}) {
  if (!gate) return "";
  const delta=runs[0].inputs.at(-1).atMs-observed({saved:prior.value,start:context},gate.ref);
  const offset=Number.isSafeInteger(delta) && delta ? duration(Math.abs(delta))+" " : "";
  return offset+(delta<0?"before ":delta>0?"after ":"at ")+gate.ref+", ";
}

export function matchContrastLines(report,digest) {
  return checkedMatchContrasts(report,digest).map(row=>{
    const {state,event,fields,operation,to,accepted,runs}=row;
    const start="From "+state+", "+timing(row), action=operation?"called "+operation:"led to "+to;
    const other=operation?"made no write call":"kept the machine in "+state;
    const names=fields.map(f=>event+f.input.slice(5)), [a,b]=names;
    if (names.length===1) return start+"matching "+a+" to "+fields[0].ref+" "+
      (accepted[0]?action:other)+". Changing only "+a+" "+(accepted[0]?other:action)+".";
    if (names.length===2 && same(accepted,[3]))
      return start+"matching both "+a+" and "+b+" "+action+". Changing either or both "+other+".";
    if (names.length===2 && same(accepted,[1,2,3])) {
      const identical=operation && accepted.every(i=>same(runs[i].calls,runs[3].calls));
      return start+"matching just "+a+", just "+b+" or both "+
        (identical?"produced the same "+operation+" call":action)+". Matching neither "+other+".";
    }
    if (names.length===2 && accepted.length===2) {
      const single=accepted[0]===1;
      return start+"matching exactly one of "+a+" and "+b+" "+(single?action:other)+
        ". Matching both or neither "+(single?other:action)+".";
    }
    const one=accepted.length===1;
    const mask=one?accepted[0]:runs.findIndex((_,i)=>!accepted.includes(i));
    const pattern=names.map((name,i)=>name+(agrees(mask,i)?" matched":" differed")).join(", ");
    return start+"only one of "+runs.length+" combinations "+(one?action:other)+". In that case, "+
      pattern+"."+(one?"":" Every other combination "+action+".");
  });
}

// Translate the proved masks separately from the sample handoffs.
// Name the other side of every comparison, even when the names match.
export function matchRuleLines(report,digest,short=false) {
  return checkedMatchContrasts(report,digest).map(row=>{
    const {state,event,operation,to,gate,accepted,fields}=row;
    const action=operation?"queues "+operation:"goes to "+to;
    const name=f=>short?f.input.slice(6):f.input;
    const comparison=(f,yes)=>name(f)+(yes?" = ":" ≠ ")+f.ref;
    let matches;
    if (fields.length===2 && accepted.length===2) {
      const [a,b]=fields.map(f=>comparison(f,true));
      matches=accepted[0]===1?"exactly one of ("+a+") and ("+b+") holds":
        "the tests ("+a+") and ("+b+") agree";
    } else {
      // Either one accepted pattern, or one rejected pattern.
      const one=accepted.length===1;
      const mask=one?accepted[0]:row.runs.findIndex((_,i)=>!accepted.includes(i));
      matches=fields.map((f,j)=>comparison(f,agrees(mask,j)===one)).join(one?" and ":" or ");
      if (!one && gate) matches="("+matches+")";
    }
    const condition=gate?"now "+gate.op+" "+gate.ref+" and "+matches:matches;
    const pre=short?"Proved · ":"Proved · On a successful decision, ";
    return pre+state+" + "+event+" "+action+" exactly when "+condition+".";
  });
}
