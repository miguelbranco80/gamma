// A legal origin somewhere in the program may have sent a different
// request from this candidate. Retry a refused final reply using sends
// on the proposed history. Only SQLite can identify the live attempt.
import { cells } from "./guard-terms.mjs";
import { and, or } from "./induction-logic.mjs";
import { pathProposals, rename } from "./source-prefix.mjs";

function onPath(path,bindings,limits) {
  const last=path.length-1;
  const answer=path[last].h,bind=bindings.get(answer);
  if (!bind) return;
  const [op]=answer.event.split("::");
  const choices=[];
  let bytes=0;
  for (let i=last-1;i>=0;i--) {
    const {r}=path[i];
    for (const s of r.sends) {
      if (s.operation!==op) continue;
      if (choices.length>=limits.sends || !s.when) return;
      const fields=cells("request",s.shape,s.fields);
      // Rename the actual send first. Its indexed symbols cannot be
      // mistaken for symbols of the receiving step, even on a retry.
      for (const v of fields.values()) v.term=rename(v.term,i);
      const {tests}=bind(fields);
      if (!tests.length) return;
      const condition=and([rename(s.when,i),...tests.map(t=>rename(t,last))]);
      if ((bytes+=condition.length)>limits.bytes) return;
      choices.push(condition);
    }
    if (r.entered) break;
  }
  if (choices.length) return or(choices);
}

const label=(path,target)=>[...path.slice(0,-1),{...path.at(-1),target}];

export function issuedInputs(plan,bindings,gaps) {
  const declined=new Set();
  function* offer(paths,report,other=false) {
    const labeled=paths.map(label);
    for (const {target,...candidate} of pathProposals(plan,labeled,report,gaps,report.limits)) {
      const item={path:paths[target],other};
      yield {...candidate,other,refused:()=>declined.add(item)};
    }
  }
  function* retry(report,steps) {
    if (!declined.size) return;
    const remaining=key=>[report,report.other,report.repeated].reduce(
      (n,r)=>n-(r?.explored[key]??0),report.limits[key]);
    const paths=remaining("paths"),assignments=remaining("assignments");
    if (!paths || !assignments) return;
    const limits={paths,assignments,steps,sends:32,bytes:report.limits.bytes,elapsedMs:report.limits.elapsedMs};
    const retry=[];
    for (const {path,other} of declined) {
      const condition=onPath(path,bindings,limits);
      if (condition) retry.push(label(path,{condition,other}));
      if (retry.length===paths) break;
    }
    if (!retry.length) return;
    const issued=report.issued={limits,explored:{assignments:0,declined:declined.size}};
    const restrict=path=>path.at(-1).target.condition;
    for (const {target,...candidate} of pathProposals(plan,retry,issued,gaps,limits,restrict))
      yield {...candidate,other:target.other};
  }
  return {offer,retry};
}
