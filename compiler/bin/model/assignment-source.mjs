// Each group shares a path and an activation condition. Require an
// example for that condition as well as agreement on every such input.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {CoverageError} from "./decision-coverage.mjs";
import {assignmentQuery,assignments} from "./assignment-query.mjs";
import {declarations,comparisonHeader} from "./guard-query.mjs";
import {scalarAnswers,withCoverage} from "./guard-source.mjs";
import {hash} from "./load.mjs";

const cache=new Map();

function mismatch(header,row) {
  const requests=[...Object.values(row.vars),...row.terms.map(t=>t.bad)];
  const answer=scalarAnswers(header+row.header+row.query+
    "(get-value ("+requests.join(" ")+"))\n")??"";
  const values=new Map([...answer.matchAll(/\(([xg]\d+) (?:\(- (\d+)\)|(\d+|true|false))\)/g)]
    .map(([,key,n,v])=>[key,n?"-"+n:v]));
  const inputs=Object.entries(row.vars).filter(([,id])=>values.has(id))
    .map(([k,id])=>k+"="+values.get(id));
  const wrong=row.terms.filter(t=>values.get(t.bad)==="true").map(({slot:s})=>
    (s.reply?s.operation+" reply #"+s.reply+" L"+s.replyLine+" ":
      s.operation?s.operation+" #"+s.send+" ":s.to+" ")+s.field);
  throw new CoverageError("Solver values disagree with the source at "+row.at+
    (wrong.length?" for "+wrong.join(", "):"")+(inputs.length?" on scalar inputs "+inputs.join(", "):""));
}

export function checkSourceAssignments(plan,out) {
  return withCoverage(()=>compare(plan,out));
}

// The event projection keeps the arguments of each local reply.
export function checkLocalReplies(plan,out) {
  return withCoverage(()=>compare(plan,out,true));
}

function compare(plan,out,local=false) {
  const {fields,handlers,unlisted}=assignments(plan,local);
  const summary={fields,checked:0,inactive:0,open:fields,unlisted,rows:[]};
  if (plan.assignmentSource.task) summary.task=true;
  if (!handlers.length) return summary;
  const sorts=declarations(plan);
  // Declarations in one certificate share literal identity, including
  // values used only by source code that the projection does not keep.
  const reference={...plan,sourceWords:[...plan.strings]};
  const rows=handlers.map(item=>assignmentQuery(reference,sorts,item)).filter(Boolean);
  if (!rows.length) return summary;
  const header=comparisonHeader(reference,rows);
  const script=header+rows.map(r=>"(push 1)\n"+r.header+r.tests+r.query+"(pop 1)\n").join("");
  if (script.length>16<<20) return summary;
  const digest=hash(script);
  const answers=cache.get(digest)??scalarAnswers(script)?.split(/\s+/);
  if (!answers) return summary;
  let pos=0;
  for (const row of rows) {
    pos+=row.groups.length;
    if (answers[pos++]==="sat") mismatch(header,row);
  }
  if (pos!==answers.length || answers.some(x=>!["sat","unsat","unknown"].includes(x))) return summary;
  pos=0;
  for (const row of rows) {
    const diff=answers[pos+row.groups.length];
    const groups=row.groups.map(slots=>{
      const domain=answers[pos++];
      if (domain==="unsat") summary.inactive+=slots.length;
      else if (domain==="sat" && diff==="unsat") summary.checked+=slots.filter(s=>s.represented).length;
      return {domain,slots};
    });
    pos++;
    summary.rows.push({at:row.at,groups,difference:diff,...row.text?{text:"consistent concatenations"}:{}});
  }
  summary.open-=summary.checked+summary.inactive;
  if (summary.open<0) throw new CoverageError("Repeated assignment coverage");
  if (cache.size>=32) cache.clear();
  cache.set(digest,answers);
  summary.proof={digest,expected:[...answers]};
  if (out) {
    summary.proof.file=local?"source-local-replies.smt2":"source-assignments.smt2";
    writeFileSync(join(out,summary.proof.file),script,{flag:"wx"});
  }
  return summary;
}
