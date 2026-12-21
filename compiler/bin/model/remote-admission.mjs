// Keep the ordinary partition and search first. If a case is missing,
// the executable checks on the incoming exchange can guide a second
// search. Only an unsatisfiable exit can be removed from the proof.
import { isolated } from "../core/solver.mjs";
import {admittedReplies} from "./admitted-replies.mjs";
import {remoteRule} from "./event-rules.mjs";
import {and} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {shorterAssignments} from "./remote-assignments.mjs";
import {MissingReplyExamples,remoteBounds,remoteExamples} from "./remote-examples.mjs";
import {replayRemote} from "./remote-replay.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {textChoice} from "./reply-assignments.mjs";
import {solve} from "./source-prefix.mjs";

export function standaloneReply(plan,p,h) {
  return partitionFor(plan,p,h);
}

function partitionFor(source,p,h,admission) {
  const rule=refine=>remoteRule(source,p,h,refine,{standalone:true,admission});
  const first=rule();
  const partition=first.claim.cells.some(c=>c.unknown.length) ? rule((plan,h,cells)=>textChoice(plan,h,cells,true)) : first;
  const result=shorterAssignments(admission?.plan??source,admission?.handler??h,partition,rule);
  if (result.excluded) result.claim.excluded=result.excluded;
  return result;
}

const query=(h,r)=>isolated(and([h.domain,h.valid,r.when]));

// The admitted projection includes an alternative for *each* issuing
// site, including retries, linked only by request and immutable context.
// Missing links leave extra values possible. Do not assume the previous
// state is the issuing state, or infer which attempt was settled.
export function standaloneExamples(compiler,file,source,p,search) {
  let admitted;
  function retry(h) {
    const [operation,tag]=h.event.split("::");
    const rules=(p.layout.rules??[]).filter(r=>r.operation===operation && (!r.reply || r.reply===tag));
    if (p.machine.local || h.routes.length<2 || !rules.some(r=>r.reply)) return;
    admitted??=admittedReplies(compiler,file,source,p)??false;
    const index=source.handlers.indexOf(h),site=admitted && admitted.evidence.sites.find(s=>s.handler===index);
    if (!site) return;
    const handler=admitted.plan.handlers[index];
    // Narrow only the handler being proved. No guard from another
    // decision or another reply tag may rule out any of its branches.
    const plan={...admitted.plan,handlers:source.handlers.with(index,handler)};
    const script=plan.smt+h.routes.map(r=>query(h,r)+query(handler,r)).join("");
    const replies=solve(script,remoteBounds).split("\n");
    if (replies.length!==2*h.routes.length || replies.some(x=>x!=="sat" && x!=="unsat") ||
        !h.routes.some((_,i)=>replies[2*i+1]==="sat")) return;
    const blocked=h.routes.flatMap(({line,to,sends},i)=>replies[2*i]==="sat" && replies[2*i+1]==="unsat" ?
      [{index:i,line,to,sends:sends.map(s=>s.operation)}] : []);
    if (!blocked.length) return {plan,handler};

    // Replay the original satisfiability questions in the same archive.
    // The ordinary decision proof checks each removed exit separately
    // under the new precondition and checks every remaining assignment.
    const partition=partitionFor(source,p,h,{plan,handler});
    const {claim,excluded}=partition;
    requireThat(claim.cells.every(c=>!c.unknown.length) &&
      blocked.every(b=>excluded?.some(x=>x.index===b.index && x.line===b.line)),
      "Incomplete admitted reply partition");
    const admission={rules,site,blocked};
    claim.fresh={...claim.fresh,admission};
    partition.script=source.smt+"; Without incoming admission, these exits are satisfiable in the projection\n"+
      blocked.map(b=>"; Exit "+b.index+" L"+b.line+" to "+b.to+"\n"+query(h,h.routes[b.index])).join("")+
      "(reset)\n; Fresh matching requests with incoming admission "+JSON.stringify(admission)+"\n"+partition.script;
    partition.expected.unshift(...blocked.map(()=>"sat"));
    requireThat(solve(partition.script,remoteBounds)===partition.expected.join("\n"),"Incomplete admitted reply proof");
    return {plan,handler,partition};
  }
  return async (fresh,h,partition,gaps)=>{
    // An earlier SQLite commit is evidence even if a different branch
    // lacked a witness. Never let narrowing silently erase such a case.
    const seen=new Set();
    const replay=async(...args)=>{
      const e=await replayRemote(...args);
      seen.add(e.index);
      return e;
    };
    const examples=(plan,h)=>remoteExamples(plan,p,fresh,h,partition.claim,search,gaps,replay);
    try { return {examples:await examples(source,h),partition}; }
    catch (e) {
      if (!(e instanceof MissingReplyExamples)) throw e;
      const alt=retry(h);
      if (!alt) throw e;
      partition=alt.partition??partition;
      if (partition.excluded?.some(x=>seen.has(x.index)))
        throw new RequestMismatch("A committed reply contradicts its admission proof");
      return {examples:await examples(alt.plan,alt.handler),partition};
    }
  };
}

export function checkAdmission(row) {
  const {claim:c}=row, a=c.fresh?.admission;
  if (!a) return;
  const [operation,tag]=c.event.split("::");
  requireThat(!c.peer && a.site.from===c.state && a.site.event===c.event &&
    a.rules.some(r=>r.reply===tag) && a.rules.every(r=>r.operation===operation && (!r.reply || r.reply===tag) &&
      r.name && Number.isSafeInteger(r.line)) &&
    a.blocked.length && a.blocked.every((b,i)=>(!i || b.index>a.blocked[i-1].index) && b.to &&
      b.sends.length===row.requests[b.index] && c.excluded?.some(x=>x.index===b.index && x.line===b.line)),
    "Changed admitted reply evidence");
}
