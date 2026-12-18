// Two different ways of receiving the same typed receipt. Start with
// two matching public results. Change one scalar on both routes and
// check that a different terminal and public result appear on just one.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEffects,CoverageError} from "./decision-coverage.mjs";
import {and,or} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {inspectFact,observed} from "./invariant-samples.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {input,start} from "./order-formula.mjs";
import {conditionFields,receiptEdits} from "./receipt-edit.mjs";
import {interruptReceipt,receiptStep} from "./receipt-paths.mjs";
import {answer,change,replayReceipts} from "./receipt-run.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";
import {program} from "./upgrade-store.mjs";
import {terminal} from "./write-observer.mjs";

const bounds={...prefixLimits,assignments:6,paths:8,questions:192,fields:24,hits:16};
// Two starting answers, two routes, three possible edits, two losses.
const threeFlagHits=2*2*3*2;
const threeFlags=({h})=>{
  const fields=Object.keys(h.shape).filter(input);
  return fields.length===3 && fields.every(k=>!k.includes("#") && h.shape[k]==="Bool");
};
const wire=k=>k.split(".").slice(1).map(wireKey);
const stamp=({evidence,...r})=>hash(JSON.stringify(r));

function* candidates(p,plan) {
  const ops=p.layout.operations,ends=p.machine.terminalTags;
  const replies=plan.handlers.filter(h=>h.from && h.event?.includes("::") &&
    !p.machine.keyedReplies?.has(h.event) && h.routes.some(r=>r.entered && ends.has(r.to)));
  const typeOf=(h,mode)=>{
    const [op,tag]=h.event.split("::"),item=ops[op];
    if (item?.mode!==mode || ["Expired","TimedOut","UncertainCrash"].includes(tag)) return;
    const type=item.replies[tag];
    if (type && Object.values(item.replies).filter(x=>same(x,type)).length===1) return type;
  };
  for (const direct of replies) {
    const type=typeOf(direct,"write");
    if (!type) continue;
    const reads=replies.filter(r=>same(type,typeOf(r,"read")));
    if (!reads.length) continue;
    const interior=Object.entries(direct.vars).filter(([k])=>start(k) &&
      ["Int","Nat"].includes(direct.shape[k])).map(([,x])=>"(> "+x+" 0)");
    const strings=Object.entries(direct.vars).filter(([k])=>start(k) && direct.shape[k]==="String");
    if (strings.length>1) interior.push("(distinct "+strings.map(([,v])=>v).join(" ")+")");
    yield {h:direct,goal:or(direct.routes.map(r=>r.when)),prefer:and(interior),target:{direct,type,reads}};
  }
}

function step(p,frame,item,gaps) {
  if (!item || !valid(p,item)) return;
  const s=receiptStep(p,frame,item,gaps);
  if (s?.steps.length===1 && !s.steps[0].ignored && !s.steps[0].deferred) return s;
}

function seed(p,steps,gaps) {
  let frame;
  const prefix=[];
  for (const s of steps.slice(0,-1)) {
    const one=inputsFor(p,s,frame,gaps).find(i=>valid(p,i));
    const done=step(p,frame,one,gaps);
    if (!done || done.frame.state.tag!==s.to) return;
    prefix.push(done);
    frame=done.frame;
  }
  if (frame && frame.state.tag===steps.at(-1).from) return prefix;
}

// One shared launch coordinate helps select a question. It need not
// identify a unique resource. Require both equations and both values.
function coordinate(facts,{write,read,frame}) {
  const fixed=c=>facts.outgoing.rows.filter(r=>r.operation===c.kind && r.scope==="operation")
    .flatMap(r=>r.facts.filter(f=>typeof f.b==="string" && start(f.b) && same(f,{a:f.a,op:"==",b:f.b})));
  for (const x of fixed(write)) for (const y of fixed(read)) if (x.b===y.b) {
    const v=observed({start:frame.context},x.b);
    if (v!==undefined && observed({sent:write.payload},x.a)===v && observed({sent:read.payload},y.a)===v)
      return {write:x.a,read:y.a,source:x.b};
  }
}

function route(p,r,hs,payload,gaps) {
  return hs.map((h,j)=>{
    const before=j?r.lost.frame:r.frame;
    const event={kind:h.event,payload,attemptId:(j?r.read:r.write).attemptId,claimGen:1};
    return step(p,before,{atMs:before.now,event},gaps);
  });
}

async function observe(p,fresh,r,hs,{target,i,key,original,edited},stats,gaps) {
  const baseline=route(p,r,hs,original,gaps),changed=route(p,r,hs,edited,gaps);
  if ([...baseline,...changed].some(s=>!s || !p.machine.terminalTags.has(s.frame.state.tag)) ||
      baseline.some(s=>s.frame.state.tag!==target) || changed[i].frame.state.tag===target ||
      changed[1-i].frame.state.tag!==target) return;
  const view=s=>answer(terminal(p,s.frame.state));
  if (!same(...baseline.map(view)) || same(...changed.map(view)) ||
      !same(view(baseline[1-i]),view(changed[1-i]))) return;
  const result=await replayReceipts(fresh,{...r,direct:changed[0],recovered:changed[1],
    control:{...r,direct:baseline[0],recovered:baseline[1]}},stats);
  const edit=change(original,edited,true);
  requireThat(result.difference && result.control.changed===(i?"recovered":"direct") &&
    same(edit?.path,wire(key)) && same(result.control.field,{path:edit.path,before:edit.after,after:edit.before}),
    "Different receipt edit on replay");
  return result;
}

// Independently check the condition again with actual JS values.
function explain(facts,r,hs,{i,key,original,edited,target}) {
  const rules=facts.prerequisites.filter(c=>c.event===hs[i].event && c.from===hs[i].from &&
    c.terminal && c.kind==="entry" && !c.excluded && c.target===target);
  const frame=i?r.lost.frame:r.frame;
  const vars=input=>({start:frame.context,saved:frame.state.value,now:frame.now,input});
  for (const rule of rules) for (const f of rule.facts) {
    if (!conditionFields(f).includes(key)) continue;
    if (inspectFact(vars(original),f)) throw new RequestMismatch("A receipt violated a proved entry condition");
    if (inspectFact(vars(edited),f)) return {fact:f,lines:rule.lines};
  }
}

export function receiptSource(facts) {
  const f=facts,o=f?.outgoing;
  if (f?.status==="proved" && f.digest && o?.status==="analyzed" && o.proof?.requires===f.proof?.digest &&
      o.proof?.digest && f.proof?.digest && f.assignments?.open===0 && f.assignments.unlisted===0 &&
      f.assignments.checked+f.assignments.inactive===f.assignments.fields &&
      same(f.proof.expected,["sat","unsat"]) && same(o.proof.expected,["unsat"]) &&
      f.guards?.checked===f.guards?.branches && f.guards?.rows?.length===f.guards?.branches &&
      f.prerequisites && o.rows.some(r=>r.scope==="operation" && r.kind==="write") &&
      o.rows.some(r=>r.scope==="operation" && r.kind==="read"))
    return hash(JSON.stringify([f.digest,f.proof,o.proof,f.prerequisites,o.rows,f.assignments,f.guards]));
}

export async function receiptAsymmetry(compiler,file,facts) {
  const source=receiptSource(facts);
  if (!source) return;
  const rows=[],gaps=new Set(),stats={assignments:0,queries:0,replays:0,timeouts:0,reopens:0,reads:0};
  const report={digest:facts.digest,source,stats,rows,bounds,
    scope:"A proved entry condition in one handler and four controlled SQLite histories per row. Simulated services. Clocks can differ between routes. No provider guarantee, shared key assumption or required outcome."};
  const finish=()=>{
    const r={...report,status:rows.length?"sampled":"open",gaps:[...gaps]};
    const sealed={...r,evidence:stamp(r)};
    requireThat(checkedAsymmetry(sealed,facts).length===rows.length,"Mismatched receipt evidence");
    return sealed;
  };
  try {
    const p=await enforcedProgram(compiler,file);
    requireThat(p.info.digest===facts.digest,"Different build for receipt comparison");
    if (p.machine.local) return;
    const plan=inductionPlan(compiler,file,facts.digest);
    checkEffects(plan);
    const targets=[...candidates(p,plan)];
    if (!targets.length) return;
    if (targets.some(threeFlags)) report.bounds={...bounds,hits:threeFlagHits};
    const fresh=await program(compiler,file,p),done=new Set();
    for (const {steps,target:{direct,type,reads}} of proposals(plan,targets,{explored:stats},gaps,bounds)) {
      const prefix=seed(p,steps,gaps);
      if (!prefix) continue;
      for (const loss of ["TimedOut","UncertainCrash"]) {
        const r=interruptReceipt(p,prefix,stats,gaps,loss);
        if (!r || !direct.event.startsWith(r.write.kind+"::")) continue;
        const link=coordinate(facts,r);
        if (!link) {gaps.add("No common launch field");continue;}
        for (const recovered of reads.filter(h=>h.from===r.lost.frame.state.tag && h.event.startsWith(r.read.kind+"::"))) {
          const hs=[direct,recovered],frames=[r.frame,r.lost.frame];
          for (const edit of receiptEdits(plan,facts.prerequisites,hs,frames,p.machine.terminalTags,stats,gaps,bounds)) {
            const id=JSON.stringify([direct.from,direct.event,recovered.from,recovered.event,loss,edit.key,edit.i,edit.target]);
            if (done.has(id)) continue;
            if (rows.length>=report.bounds.hits) {gaps.add("example limit");return finish();}
            const sample=await observe(p,fresh,{...r,type,matching:[link]},hs,edit,stats,gaps);
            if (!sample) {gaps.add("No controlled replay");continue;}
            const required=explain(facts,r,hs,edit);
            if (!required) {gaps.add("No confirmed entry condition");continue;}
            done.add(id);
            rows.push({direct:direct.event,recovered:recovered.event,loss,target:edit.target,
              field:edit.key,required,sample});
          }
        }
      }
    }
    return finish();
  } catch (error) {
    const failed=error instanceof CoverageError || error instanceof RequestMismatch;
    return {status:failed?"disagreement":"unverified",error:error.message.slice(0,190),digest:facts.digest};
  }
}

function checkRow(facts,{direct,recovered,loss,target,field,required,sample:s}) {
  const {control:c,write}=s;
  const other=c.changed==="direct"?"recovered":"direct";
  const read=s.recovered.history.read;
  const from=c.changed==="direct"?s.start.state.tag:s.recovered.history.steps[0].state;
  const trigger=c.changed==="direct"?direct:recovered;
  const rule=facts.prerequisites.find(r=>r.from===from && r.event===trigger && r.target===target &&
    r.kind==="entry" && r.terminal && !r.excluded && same(r.lines,required.lines));
  const before=c.direct.history.inputs[0].event.payload,after=s.direct.history.inputs[0].event.payload;
  const edit=change(after,before,true);
  const vars=input=>({input,start:s.start.inputs[0].init});
  if (!rule?.facts.some(f=>same(f,required.fact)) || !conditionFields(required.fact).includes(field) ||
      inspectFact(vars(before),required.fact) || !inspectFact(vars(after),required.fact) ||
      !same(edit?.path,wire(field)) || !same(c.field,edit) || !s.difference ||
      !same(s.difference,change(answer(s.direct.ending),answer(s.recovered.ending))) ||
      !same(answer(c.direct.ending),answer(c.recovered.ending)) ||
      !same(answer(c[other].ending),answer(s[other].ending)) ||
      !same(s.matching,[coordinate(facts,{write,read,frame:{context:vars().start}})])) return false;
  if (!["UncertainCrash","TimedOut"].includes(loss) || write.readonly || !read.readonly ||
      !direct.startsWith(write.kind+"::") || !recovered.startsWith(read.kind+"::") ||
      write.kind.split(".")[0]!==read.kind.split(".")[0]) return false;
  for (const pair of [s,c]) {
    const h=pair.recovered.history,d=pair.direct.history;
    const [immediate]=d.inputs,[lost,found]=h.inputs;
    const reboot=Number(loss==="UncertainCrash");
    if (d.inputs.length!==1 || h.inputs.length!==2 ||
        immediate.event.kind!==direct || lost.event.kind!==write.kind+"::"+loss || found.event.kind!==recovered ||
        immediate.event.attemptId!==write.attemptId || lost.event.attemptId!==write.attemptId ||
        found.event.attemptId!==read.attemptId || !same(immediate.event.payload,found.event.payload) ||
        immediate.atMs!==write.atMs || found.atMs!==read.atMs || lost.atMs!==read.atMs ||
        lost.atMs!==write.atMs+(reboot?0:write.timeoutMs) || read.boot!==1+reboot ||
        h.reboots.length!==reboot || d.reboots.length || !same(h.read,read) ||
        pair[other].ending.tag!==target || (pair[c.changed].ending.tag===target)!==(pair===c)) return false;
  }
  return true;
}

export function checkedAsymmetry(report,facts,out) {
  try {
    if (report?.status!=="sampled" || !facts?.digest || !report.source ||
        report.source!==receiptSource(facts) || report.digest!==facts.digest || report.evidence!==stamp(report) ||
        !report.rows.length || ![bounds.hits,threeFlagHits].includes(report.bounds.hits) ||
        report.rows.length>report.bounds.hits || report.stats.replays!==4*report.rows.length ||
        report.stats.queries>bounds.questions) return [];
    if (out) {
      const files=[[facts.proof,"induction"],[facts.outgoing.proof,"outgoing"]];
      if (facts.guards.branches) files.push([facts.guards.proof,"source-guards"]);
      if (facts.assignments.fields) files.push([facts.assignments.proof,"source-assignments"]);
      for (const [proof,name] of files) if (proof.file!==name+".smt2" ||
        hash(readFileSync(join(out,proof.file)))!==proof.digest) return [];
    }
    if (report.rows.every(r=>checkRow(facts,r))) return report.rows;
  } catch {}
  return [];
}
