// Prefer two changing inputs so a stored first correction and the
// latest one differ. The induction uses no preferred numbers or path.
// A feasible solver path by itself is never reported as an execution.
import {bounds} from "./correction-history.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {query as ask} from "./reply-result.mjs";
import {model} from "./solver-values.mjs";
import {query,rename,solve} from "./source-prefix.mjs";

function* prefixes(plan,{choice,rows,operation},quiet=false) {
  const read=rows[0].event.split("::")[0];
  const paths=plan.handlers.flatMap(h=>h.routes.map(r=>({h,r})));
  const middle=paths.filter(({h,r})=>h.event===choice.event && !r.sends.length);
  const last=paths.filter(({h,r})=>h.event===rows[0].event && (quiet?
    r.sends.every(s=>s.when && s.when!=="true"):r.sends.length===1 && r.sends[0].operation===operation));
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

function problem(plan,path,{choice:{start,input,key},rows,sent},quiet=false) {
  const q=query(path,plan,{elapsedMs:0,exampleMagnitude:128});
  const header=path.map((_,i)=>rename(plan.smt,i)).join("\n")+"\n";
  const last=path.length-1;
  const term=(i,k)=>rename(path[i].h.vars[k],i);
  const values=path.slice(0,last).map((_,i)=>term(i,i?input:start));
  const fields=rows[0].fields.map(k=>term(last,k));
  const sends=path[last].r.sends;
  const effect=quiet?and(sends.map(s=>"(not "+rename(s.when,last)+")")):rename(sends[0].when,last);
  const required=[q.test,effect,"(distinct "+values.join(" ")+")"];
  if (key) for (let i=1;i<last;i++) required.push("(= "+term(i,key.id)+" "+term(0,key.start)+")");
  return {q,values,fields,queued:quiet?undefined:rename(sends[0].fields[sent],last),
    prefix:header+"(assert "+and(required)+")\n"};
}

function suggest(path,{q,prefix},preferences,stats) {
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
    const task=problem(plan,path,claim),{q,fields,values}=task;
    const separate=or(fields.map(f=>"(distinct "+[f,...values].join(" ")+")"));
    const small=and([...values.map((v,i)=>"(= "+v+" "+(i+1)+")"),
      ...fields.map(v=>"(<= 1 "+v+" "+(values.length+1)+")")]);
    const suggestion=suggest(path,task,[and([small,separate]),and([q.small,separate]),small,q.small,"true"],stats);
    if (suggestion) yield suggestion;
  }
}

// Try to refute one unproved relation at a time. Prefer a decrease
// and a third quantity because an increasing example can hide both.
// The caller removes goals only after observing the write in SQLite.
export function* comparisonSearch(plan,claim,stats,missing) {
  if (missing.has("quiet")) for (const path of prefixes(plan,claim,true)) {
    if (!missing.has("quiet")) break;
    stats.contrastQueries??=0;
    if (stats.paths>=bounds.paths || stats.assignments>=bounds.assignments ||
        stats.contrastQueries>=bounds.questions) return;
    stats.paths++;
    stats.contrastQueries++;
    const task=problem(plan,path,claim,true);
    const suggestion=suggest(path,task,[task.q.small,"true"],stats);
    if (suggestion) yield suggestion;
  }
  for (const path of prefixes(plan,claim)) {
    if (missing.size===Number(missing.has("quiet")) || stats.paths>=bounds.paths || stats.assignments>=bounds.assignments) return;
    stats.paths++;
    const task=problem(plan,path,claim);
    const {q,values,fields:[b],queued:n}=task,a=values.at(-1);
    const third="(and (distinct "+n+" "+a+") (distinct "+n+" "+b+"))";
    const goals={atMostLatest:"(> "+n+" "+a+")",atMostReply:"(> "+n+" "+b+")",oneOf:third,
      atLeastLatest:"(< "+n+" "+a+")",atLeastReply:"(< "+n+" "+b+")",
      smaller:"(< "+a+" "+b+")",equal:"(= "+a+" "+b+")",larger:"(> "+a+" "+b+")"};
    const compact=and([...values,b].map(v=>"(<= 1 "+v+" 9)"));
    const decrease="(> "+values.at(-2)+" "+a+")";
    for (const goal of missing) {
      if (goal==="quiet") continue;
      stats.contrastQueries??=0;
      if (stats.assignments>=bounds.assignments || stats.contrastQueries>=bounds.questions) return;
      stats.contrastQueries++;
      const preferences=[and([compact,decrease,third]),and([compact,decrease]),compact,q.small,"true"];
      const suggestion=suggest(path,task,preferences.map(p=>and([goals[goal],p])),stats);
      if (suggestion) yield suggestion;
    }
  }
}
