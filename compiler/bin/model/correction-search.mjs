// Prefer two changing inputs so a stored first correction and the
// latest one differ. The induction uses no preferred numbers or path.
// A feasible solver path by itself is never reported as an execution.
import {bounds} from "./correction-history.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {query as ask} from "./reply-result.mjs";
import {model} from "./solver-values.mjs";
import {query,rename,solve} from "./source-prefix.mjs";

function* prefixes(plan,{choice,rows,operation}) {
  const read=rows[0].event.split("::")[0];
  const paths=plan.handlers.flatMap(h=>h.routes.map(r=>({h,r})));
  const middle=paths.filter(({h,r})=>h.event===choice.event && !r.sends.length);
  const last=paths.filter(({h,r})=>h.event===rows[0].event && r.sends.length===1 &&
    r.sends[0].operation===operation);
  for (const n of [2,1]) for (const head of paths) {
    if (head.h.from!==null || head.r.sends.length!==1 || head.r.sends[0].operation!==read) continue;
    function* append(path,left) {
      const from=path.at(-1).r.to;
      for (const next of left?middle:last) if (next.h.from===from) {
        if (!left) yield [...path,next];
        else yield* append([...path,next],left-1);
      }
    }
    yield* append([head],n);
  }
}

function suggest(plan,path,{choice:{start,input,key},rows},stats) {
  const q=query(path,plan,{elapsedMs:0,exampleMagnitude:128});
  const header=path.map((_,i)=>rename(plan.smt,i)).join("\n")+"\n";
  const last=path.length-1;
  const term=(i,k)=>rename(path[i].h.vars[k],i);
  const values=path.slice(0,last).map((_,i)=>term(i,i?input:start));
  const fields=rows[0].fields.map(k=>term(last,k));
  const required=[q.test,rename(path[last].r.sends[0].when,last),"(distinct "+values.join(" ")+")"];
  if (key) for (let i=1;i<last;i++) required.push("(= "+term(i,key.id)+" "+term(0,key.start)+")");
  const separate=or(fields.map(f=>"(distinct "+[f,...values].join(" ")+")"));
  const small=and([...values.map((v,i)=>"(= "+v+" "+(i+1)+")"),
    ...fields.map(v=>"(<= 1 "+v+" "+(values.length+1)+")")]);
  const preferences=[and([small,separate]),and([q.small,separate]),small,q.small,"true"];
  const prefix=header+"(assert "+and(required)+")\n";
  const tests=solve(prefix+preferences.map(ask).join(""),bounds).split("\n");
  requireThat(tests.length===preferences.length && tests.every(x=>["sat","unsat","unknown"].includes(x)),
    "Missing correction preferences");
  const index=tests.indexOf("sat");
  if (index<0) return;
  const script=prefix+"(assert "+preferences[index]+")\n(check-sat)\n(get-value ("+
    q.variables.map(v=>v.id).join(" ")+"))\n";
  const answer=solve(script,bounds);
  stats.assignments++;
  requireThat(answer.startsWith("sat\n"),"Missing correction assignment");
  const result=model(q,answer.slice(4));
  return path.map(({h,r},i)=>{
    const fields={};
    for (const k of Object.keys(h.vars)) {
      const v=result[i+":"+k];
      if (v!==undefined) fields[k]=v;
    }
    return {event:h.event,fields,to:r.to};
  });
}

export function* correctionSearch(plan,claim,stats) {
  for (const path of prefixes(plan,claim)) {
    if (stats.paths>=bounds.paths || stats.assignments>=bounds.assignments) return;
    stats.paths++;
    const suggestion=suggest(plan,path,claim,stats);
    if (suggestion) yield suggestion;
  }
}
