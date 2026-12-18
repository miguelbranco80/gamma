// In one transaction, the Writer must return the stored head subject.
// Bind the result to the actual local reply expression on every exit.
// Keep the incoming service guard, Writer guard and caller gate separate.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {CoverageError,checkEffects} from "./decision-coverage.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {guardPlan,priorReplyPlan} from "./guard-provenance.mjs";
import {cells,guardTerms} from "./guard-terms.mjs";
import {inductionPlan} from "./induction.mjs";
import {and,or} from "./induction-logic.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {ordinary} from "./recurrence-store.mjs";
import {load} from "./recovery.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {requestAlternatives} from "./request-alternatives.mjs";
import {rename,solve} from "./source-prefix.mjs";
import {atoms,priorTerm} from "./source-product.mjs";
import {exerciseLocalReplies} from "./prior-reply-run.mjs";
import {deriveAssignment} from "./prior-reply-assignment.mjs";

const query=t=>"(push 1)\n(assert "+t+")\n(check-sat)\n(pop 1)\n";
const kind=t=>t==="string"?"String":t==="boolean"?"Bool":"Int";
const names=prefix=>term=>rename(term,prefix)
  .replace(/\b(oldTyped|oldAccepts|newAccepts)\b/g,id=>prefix+"_"+id);
const suffix=key=>key.split(".").slice(1).map(wireKey).join(".");

function connect(q,h,plan,answer,translate,context) {
  const fields=new Map();
  if (context) for (const [key,v] of cells("context",plan.context,h.vars))
    fields.set(key,{...v,term:translate(v.term,v.type)});
  const subject=Object.entries(answer.subject), payload=Object.entries(answer.answer);
  for (const {field,type} of q.variables) {
    const path=field.split(".");
    if (path[0]==="context") continue;
    const source=path[0]==="request"?subject:payload;
    const [match,extra]=source.filter(([key])=>suffix(key)===path.slice(2).join("."));
    requireThat(match?.[1] && !extra && (path[0]==="request" || field.startsWith("reply.value")),
      "Incomplete local payload projection");
    fields.set(field,{type:kind(type),term:translate(match[1],kind(type))});
  }
  return fields;
}

function incoming(q,h,plan,answer,translate) {
  const shape=Object.fromEntries(Object.entries(h.shape).filter(([k])=>k==="input"||k.startsWith("input.")));
  const fields=new Map([...cells("reply.value",shape,h.vars),...cells("context",plan.context,h.vars)]);
  for (const v of fields.values()) v.term=translate(v.term,v.type);
  // SQLite checks this prefix on reply retirement. The immediately
  // following local reply must have this exact, unadvanced subject.
  if (q.queue) {
    requireThat(q.queue===answer.operation,"Different local queue");
    for (const v of q.variables.filter(v=>v.field.startsWith("queue.head"))) {
      const [match,extra]=Object.entries(answer.subject).filter(([key])=>
        suffix(key)===v.field.split(".").slice(2).join("."));
      requireThat(match?.[1] && !extra,"Incomplete queue projection");
      fields.set(v.field,{type:kind(v.type),term:translate(match[1],kind(v.type))});
    }
  }
  return fields;
}

function prove(job,{task,writer,checks,own},out,bounds) {
  const {row,target,index}=job, q=target.query, caller=row.role==="task";
  requireThat(!q.queue && !q.joins.length && !task.gaps.length && !writer.gaps.length,
    "Incomplete local answer projection");
  checkEffects(task);
  checkEffects(writer);
  const strings=[...new Set([...task.strings,...writer.strings,...q.strings,...(own?.strings??[]),
    ...checks.flatMap(c=>c.query?.strings??[])])];
  const {translate}=atoms(writer.strings,strings,128);
  const {bind}=guardTerms(q,new Map(),strings,128,t=>t);
  let script=q.smt+priorTerm(writer.smt);
  if (caller) {
    const paths=requestAlternatives(task,{...target,local:true},bind,names("c"),
      {sends:96},bounds.bytes-script.length);
    requireThat(paths?.sites.length,"No complete caller request projection");
    script+=paths.header+"(assert "+paths.condition+")\n";
    row.callers=paths.sites;
  }
  const groups={source:[],incoming:[]},sites=[],assignments=new Map();
  if (caller && own) groups.writer=[];
  for (const h of writer.handlers) for (const [exit,r] of h.routes.entries()) {
    const replies=r.localAnswers??[];
    if (replies.length!==r.localReplies.length) throw new CoverageError("Incomplete local answer inventory");
    if (!replies.length) continue;
    const [a]=replies;
    requireThat(replies.length===1 && a.operation===row.operation && r.localReplies[0]==="true" &&
      h.domain && h.valid && r.when && sites.length<96,"Unsupported local answer occurrence");
    const id=sites.length;
    const raw=bind(connect(q,h,writer,a,translate,!caller));
    const required=q.variables.filter(v=>!caller || !v.field.startsWith("context.")).length;
    requireThat(raw.linked.length===required,"Missing local variables");
    const tests=[...raw.tests,...[h.domain,h.valid,r.when].map(priorTerm)];
    const site={from:h.from,event:h.event,exit,line:a.line};
    groups.source.push(and(tests));
    const rule=checks.find(t=>t.reply && h.event===t.operation+"::"+t.reply);
    const remote=rule?.query;
    if (remote && !remote.joins.length) {
      if (!remote.queue && !assignments.has(rule)) {
        assignments.set(rule,deriveAssignment(writer,rule,a.operation,out,index+"-"+id,bounds));
      }
      const relation=assignments.get(rule), linked=relation?.query??remote;
      const local=names("r"+id);
      const gate=guardTerms(linked,incoming(linked,h,writer,a,translate),strings,128,local);
      if (relation) site.assignment=relation.evidence;
      if (relation?.term) tests.push(local(relation.term));
      script+=gate.header;
      tests.push(gate.condition);
      site.admission=gate.linked;
    }
    groups.incoming.push(and(tests));
    if (groups.writer) {
      requireThat(!own.joins.length,"Text join in local enforcement");
      const gate=guardTerms(own,connect(own,h,writer,a,translate,true),strings,128,names("w"+id));
      script+=gate.header;
      groups.writer.push(and([...tests,gate.condition]));
    }
    sites.push(site);
    requireThat(script.length<=bounds.bytes,"Local reply proof budget exhausted");
  }
  requireThat(sites.length,"No Writer reply in the checked decisions");
  // The caller's local gate never enters this question. In particular
  // a rule that always rejects cannot establish that a Writer is correct.
  script+="(assert oldTyped)\n";
  for (const [stage,choices] of Object.entries(groups)) {
    const when=or(choices);
    script+="; "+stage+"\n"+query(when)+query(and([when,"newAccepts"]))+query(and([when,"(not newAccepts)"]));
  }
  const answers=solve(script,bounds,2500).split("\n");
  requireThat(answers.length===Object.keys(groups).length*3 && answers.every(a=>a==="sat"||a==="unsat"),
    "Incomplete local proof");
  const evidence={digest:hash(script),sites,answers:{}};
  if (out) {
    evidence.file="prior-local-"+index+".smt2";
    writeFileSync(join(out,evidence.file),script,{flag:"wx"});
  }
  for (const stage of Object.keys(groups)) {
    const result=evidence.answers[stage]=answers.splice(0,3);
    if (!evidence.proof && same(result,["sat","sat","unsat"])) evidence.proof=stage;
  }
  return evidence;
}

export async function localReplies(compiler,file,current,jobs,report,options) {
  const {peer,out,deadline}=options;
  try {
    const pair=await load(compiler,file,false,peer);
    const role=current.machine.local.role;
    if (pair.local?.[role]?.compiled!==current.info.digest) throw new CoverageError("Changed local endpoint");
    report.local=pair.local;
    const p=await ordinary(compiler,pair);
    const task=inductionPlan(compiler,pair.file,p.info.digest,{events:true});
    const writer=inductionPlan(compiler,pair.writer.file,p.writer.info.digest,{events:true});
    const ws=[pair.writer.file,pair.writer.file], raw=guardPlan(compiler,ws), local=priorReplyPlan(compiler,ws);
    if (![raw.before,raw.after,local.before,local.after].every(x=>hash(x)===writer.digest))
      throw new CoverageError("Different Writer at reply check");
    guardCoverage([p.writer,p.writer],raw.checks);
    const own=local.checks.find(t=>t.operation+"::"+t.reply===pair.local.reply)?.query;
    for (const job of jobs) try {
      requireThat(performance.now()<deadline,"Local proof budget exhausted");
      job.row.local=prove(job,{task,writer,checks:raw.checks,own},out,report.bounds);
    } catch (e) {
      if (e instanceof CoverageError) throw e;
      job.row.localGap=e.message.slice(0,180);
    }
    await exerciseLocalReplies(compiler,pair,p,jobs,report,options);
  } catch (e) {
    if (e instanceof CoverageError || e instanceof RequestMismatch) throw e;
    report.localGap=e.message.slice(0,180);
  }
}
