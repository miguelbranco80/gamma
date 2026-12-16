// Ask about a program's own guards. An equivalent release can have
// exactly the same unreachable request. Treat a solver model only as a
// possibility. A committed or refused launch needs independent replay.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError,SqliteGammaStore } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { starts } from "./decision-model.mjs";
import { queueCertificate } from "./guard-queue.mjs";
import { guardCoverage } from "./guard-evidence.mjs";
import { guardEquations,guardPlan } from "./guard-provenance.mjs";
import { decision } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { hash,requireThat,same } from "./load.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { refusedReplies } from "./refused-replies.mjs";
import { valid,fault } from "./source-inputs.mjs";
import { solve } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds={arguments:24,bytes:4<<20,ms:8000};
const test=t=>"(push 1)\n(assert "+t+")\n(check-sat)\n(pop 1)\n";

function question(plan,target,out,index,until) {
  const {operation,reply,query}=target;
  const row={operation,reply,status:"open"};
  try {
    requireThat(query,target.reason??"No guard formula");
    const {lines,fields,assertions,strings,assigned,header=""}=query.queue
      ? queueCertificate(plan,target) : guardEquations(plan,target);
    // The type question precedes the rules. For a reply the header
    // already requires an admitted request, including request guards.
    const script="; "+operation+(reply?"::"+reply:"")+" at lines "+lines.join(", ")+"\n"+
      "; "+query.variables.map(v=>v.id+"="+v.field).join(" ")+"\n"+
      "; Text atoms "+JSON.stringify(strings)+"\n; Request equations "+JSON.stringify(fields)+"\n"+
      header+query.smt+assertions.map(s=>"(assert "+s+")\n").join("")+
      "(assert oldTyped)\n(check-sat)\n"+test("oldAccepts")+test("(not oldAccepts)");
    requireThat(performance.now()<until,"Guard budget exhausted");
    const answers=solve(script,bounds,3000).split("\n");
    requireThat(answers.length===(assigned?5:3) && answers.every(x=>x==="sat" || x==="unsat"),"Incomplete guard result");
    if (assigned) {
      row.assigned=assigned;
      requireThat(answers[0]==="sat" && answers[1]==="unsat","Could not establish the assigned queue");
    }
    const [typed,accepted,denied]=answers.slice(-3);
    requireThat((accepted==="sat" || denied==="sat")===(typed==="sat"),"Inconsistent response for typed values");
    row.proof={digest:hash(script),expected:answers};
    if (out) {
      row.proof.file="guard-at-source-"+index+".smt2";
      writeFileSync(join(out,row.proof.file),script,{flag:"wx"});
    }
    Object.assign(row,{lines,fields});
    if (typed==="unsat") row.reason="No typed inputs in the projected domain";
    else if (accepted==="unsat") row.status="none";
    else if (denied==="unsat") row.status="all";
    else row.reason="The projection allows either answer";
  } catch (err) { row.reason=err.message.slice(0,155); }
  return row;
}

export function launch(p,fresh,input,checks=[]) {
  if (!valid(p,input)) return;
  let decided,blocked;
  try { decided=decision(p,undefined,input); }
  catch (err) {
    if (err instanceof ContractError) blocked=p.checks.failure(err);
    else if (fault(err)) return;
    else throw err;
  }
  if (!blocked && !decided?.frame) return;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"check",nowMs:()=>input.atMs});
  try {
    try { db.createInstance(fresh.machine,"sample",structuredClone(input.init)); }
    catch (err) {
      if (!blocked || !(err instanceof ContractError) || !same(p.checks.failure(err),blocked))
        throw new RequestMismatch("Different guard refusal during SQLite startup");
      for (const table of ["envelopes","outbox","timers","machine_owners","deferred_inbox","consumed_events"])
        if (db.db.prepare("SELECT 1 FROM "+table+" LIMIT 1").get())
          throw new RequestMismatch("A rejected launch persisted data");
      if (checks.some(x=>!x.reply && x.operation===blocked.operation && x.status==="all"))
        throw new RequestMismatch("SQLite rejected a request proved to pass its guard");
      return {input,blocked};
    }
    if (blocked || !same(db.getState("sample").state,decided.frame.state) ||
        !same(db.getContext("sample"),decided.frame.context))
      throw new RequestMismatch("SQLite committed a different start");
    const rows=checkCommands({store:db,claims:[],calls:[]},[],decided);
    const operations=rows.map(c=>c.kind);
    if (checks.some(x=>!x.reply && x.status==="none" && operations.includes(x.operation)))
      throw new RequestMismatch("SQLite admitted a request proved to fail its guard");
    return {input,operations,state:decided.frame.state.tag};
  } finally { db.close(); }
}

export async function guardsAtSource(compiler,file,info,out) {
  if (!info?.ignoredEnforcements) return;
  const result={status:"unverified",bounds,checks:[],examples:[],tried:0,
    scope:"Guards on typed remote requests of this build with the inferred equations at all sends. Replies assume an admitted request.",
    limits:"Assumes scalar translation, Z3 and, for assigned queues, SQLite assignment and advance on local replies. A possible input may be unreachable. No imported records, delivery or recipient effects. Ordinary launch examples use a fresh SQLite instance."};
  try {
    const p=await enforcedProgram(compiler,file);
    requireThat(info.digest===p.info.digest,"Build changed before checking guard domains");
    const raw=guardPlan(compiler,[file,file]);
    requireThat(info.digest===hash(raw.before) && raw.before===raw.after,"Different guard build");
    guardCoverage([p,p],raw.checks);
    if (!raw.checks.length) return;
    // A distinct budget for one concrete command, independent of the
    // source projection and the later all-sites guard questions.
    const refused=await refusedReplies(compiler,file,p,raw.checks,out);
    if (refused) result.refusedReplies=refused;
    const plan=inductionPlan(compiler,file,info.digest,{exchange:true});
    result.digest=plan.digest;
    // The compiler emits every arm of an unknown match, with weaker
    // conditions. Request equations independently cover *all* sites.
    if (plan.gaps.length) {
      result.widened=plan.gaps;
      requireThat(plan.gaps.every(g=>/^(Unknown match arm|Either (test result|borrow arm)) at L\d+$/.test(g)),
        "Incomplete decision translation. "+plan.gaps.join(", "));
    }
    const rules=p.layout.rules;
    const targets=raw.checks.filter(c=>rules.some(r=>r.operation===c.operation && (r.reply??null)===c.reply));
    const until=performance.now()+bounds.ms;
    result.checks=targets.map((t,i)=>question(plan,t,out,i,until));
    const init=plan.handlers.filter(h=>h.from==null);
    const routes=init.flatMap(h=>h.routes);
    const atStart=row=>!row.reply && routes.some(r=>r.sends.some(s=>s.operation===row.operation));
    if (!p.machine.local && result.checks.some(atStart)) {
      const fresh=await program(compiler,file,p),seen=new Set();
      for (const input of starts([p],bounds)) {
        if (result.tried>=bounds.arguments) break;
        result.tried++;
        const sample=launch(p,fresh,input,result.checks);
        if (!sample) continue;
        const key=JSON.stringify(sample.blocked??sample.operations);
        if (!seen.has(key)) result.examples.push(sample);
        seen.add(key);
      }
      // This requires a real rejection as well as an unconditional send
      // in every successful initial decision. Sampling alone never suffices.
      const impossible=init.length===1 && result.checks.find(row=>row.status==="none" && atStart(row) &&
        routes.every(r=>r.sends.some(s=>s.when==="true" && s.operation===row.operation)) &&
        result.examples.some(s=>s.blocked?.operation===row.operation));
      if (impossible) {
        if (result.examples.some(s=>!s.blocked)) throw new RequestMismatch("An excluded start committed");
        result.blockedStart=impossible.operation;
      }
    }
    result.status="analyzed";
  } catch (err) {
    result.status=err instanceof RequestMismatch?"disagreement":"unverified";
    result.error=err.message.slice(0,160);
  }
  return result;
}
