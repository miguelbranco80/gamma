// For a Writer the previous rule may refer to the first or second
// assigned caller. The candidate's queue correspondence has to survive
// retries and local replies before we can rely on it at later sends.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {CoverageError} from "./decision-coverage.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {guardPlan} from "./guard-provenance.mjs";
import {queueCertificate} from "./guard-queue.mjs";
import {assignments,writeAssignment} from "./guard-writer.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {earlier} from "./prior-request-run.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {solve} from "./source-prefix.mjs";

const expected=["sat","unsat","sat","sat","unsat"];
const proof=row=>row.proof?.digest && same(row.proof.expected,expected) && row.assignment?.sends>0 &&
  row.assignment.operation===row.queue;

function prove(target,row,plan,report,out,index) {
  const {query,operation}=target;
  requireThat(query?.queue===row.queue && row.queue,target.reason??"No assigned request projection");
  const {header,assertions,assigned,lines}=queueCertificate(plan,target);
  const sends=plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends)).filter(s=>s.operation===operation);
  requireThat(assigned.sends===sends.length && same(lines,[...new Set(sends.map(s=>s.line))].sort((a,b)=>a-b)),
    "Missing assigned request occurrence");
  const script="; "+operation+" at lines "+lines.join(", ")+"\n"+header+query.smt+
    assertions.map(a=>"(assert "+a+")\n").join("")+
    "; Candidate typed request. Does the prior protocol accept? Can it refuse?\n"+
    "(assert oldTyped)\n(check-sat)\n(push 1)\n(assert newAccepts)\n(check-sat)\n"+
    "(pop 1)\n(assert (not newAccepts))\n(check-sat)\n";
  const answers=solve(script,report.bounds,3000).split("\n");
  requireThat(answers.length===5 && answers.every(x=>x==="sat" || x==="unsat"),"Incomplete queue proof");
  row.assignment=assigned;
  row.lines=lines;
  row.proof={digest:hash(script),expected:answers};
  if (out) {
    row.proof.file="prior-queue-"+index+".smt2";
    writeFileSync(join(out,row.proof.file),script,{flag:"wx"});
  }
  if (answers[0]!=="sat" || answers[1]!=="unsat") row.reason="Cannot establish the current assignment";
  else if (answers[2]!=="sat") row.reason="No typed request";
  else if (answers[4]==="sat") row.reason="The projection permits a refusal";
}

export async function priorQueue(compiler,files,old,current,report,out,peer) {
  const [before,after]=files, pair=[current,old];
  // Reverse direction deliberately. oldTyped is the candidate type domain,
  // oldAccepts (candidate guards) is never assumed, newAccepts is the
  // earlier validator. Assignment is also typed by the candidate.
  const raw=guardPlan(compiler,[after,before]);
  if (!same([hash(raw.after),hash(raw.before)],report.digests))
    throw new CoverageError("Changed Writer during earlier request comparison");
  guardCoverage(pair,raw.checks);
  const plan=inductionPlan(compiler,after,current.info.digest,{exchange:true});
  requireThat(!plan.gaps.length && same(old.machine.local,current.machine.local),"Incomplete Writer projection");
  const rules=(old.layout.rules??[]).map(({operation,name,line,from,reply})=>({operation,name,line,from,reply}));
  const relevant=r=>r.reply===undefined && ["write","read"].includes(old.layout.operations[r.operation]?.mode);
  report.assigned=true;
  report.writer=plan.digest;
  report.scope="Earlier request checks on typed fresh Writer commands. Assumes atomic assignment of one or two callers and advance on a committed local reply. Replay simulates the external replies and accepts only exact echoes on the original subjects.";
  report.excluded=rules.filter(r=>!relevant(r));
  const targets=[],until=performance.now()+report.bounds.ms;
  for (const [operation,group] of Map.groupBy(rules.filter(relevant),r=>r.operation)) {
    const target=raw.checks.find(t=>t.operation===operation && t.reply===null);
    if (!target) throw new CoverageError("Missing prior Writer rule target");
    const row={operation,mode:old.layout.operations[operation].mode,rules:group,
      queue:group.find(r=>r.from)?.from,status:"open"};
    report.rows.push(row);
    if (!row.queue) {row.reason="No queue source";continue;}
    targets.push(target);
    try {
      requireThat(performance.now()<until,"Queue proof budget exhausted");
      prove(target,row,plan,report,out,targets.length);
    } catch (e) {row.reason=e.message.slice(0,150);}
  }
  const gaps=new Set(), stats={bounds:{},scope:""};
  const samples=await assignments(compiler,after,pair,stats,targets,gaps,performance.now()+6000,peer);
  report.caller=stats.local.task.compiled;
  report.examples={limits:stats.bounds.writer,count:samples.length,gaps:[...gaps]};
  for (const row of report.rows) {
    if (!row.queue) continue;
    for (const sample of samples.filter(s=>s.command.kind===row.operation)) {
      const {queue,context,command,run}=sample, request=command.payload;
      if (queue.operation!==row.queue || !earlier(current,row.operation,request,context,queue).accepted)
        throw new RequestMismatch("Committed Writer request disagrees with the current protocol");
      const prior=earlier(old,row.operation,request,context,queue);
      if (proof(row) && !prior.accepted) throw new RequestMismatch("Earlier protocol refused a proved Writer request");
      const advanced=run.path.some(step=>step.resume);
      if (row.example && prior.accepted && !advanced) continue;
      const inputs=await writeAssignment(sample,":memory:",false);
      row.example={operation:row.operation,inputs,queue,context,request,prior,advanced};
      if (!prior.accepted) {row.status="refused";break;}
      if (proof(row)) row.status="proved";
    }
    if (!row.example && !row.reason) row.reason="No confirmed Writer assignment";
  }
}

export function checkPriorQueue(row,report) {
  if (row.status==="open") return;
  const example=row.example;
  requireThat(report.caller && report.writer===report.digests[1] && row.queue && row.queue===example?.queue.operation &&
    example.operation===row.operation && example.inputs.length &&
    (row.status==="proved" && example.prior.accepted && proof(row) ||
    row.status==="refused" && example.prior.accepted===false),"Missing assigned caller, command or prior response");
}
