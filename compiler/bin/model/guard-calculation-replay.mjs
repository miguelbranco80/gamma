// Ask the solver to choose both a failing exchange and the workflow
// inputs that can produce it. A separately chosen protocol example may
// use a request we never issue, even when another one can actually fail.
import {replayGoals} from "./expression-replay.mjs";
import {cells,guardTerms} from "./guard-terms.mjs";
import {and,or} from "./induction-logic.mjs";
import {rename} from "./source-prefix.mjs";

const request=send=>cells("request",send.shape,send.fields);
function result(h) {
  const fields=Object.entries(h.shape).filter(([k])=>k==="input" || k.startsWith("input."));
  return cells("reply.value",Object.fromEntries(fields),h.vars);
}

// Match a command from one earlier decision, keeping its fields
// together. The run itself must find a live claim for this reply.
function issued(path) {
  const {operation,bind}=path.at(-1);
  if (!bind) return "true";
  const choices=[];
  for (const [i,{r}] of path.slice(0,-1).entries()) {
    for (const send of r.sends) if (send.operation===operation)
      choices.push(rename(and([send.when,...bind(request(send)).tests]),i));
  }
  return or(choices);
}

export async function replayRules(compiler,file,plan,tests) {
  const targets=[],headers=[];
  const strings=[...new Set([...plan.strings,...tests.flatMap(t=>t.check.query.strings)])];
  for (const [index,{check,test}] of tests.entries()) {
    const {operation,reply,query:q}=check;
    if (q.queue || q.joins.length) continue;
    // The path renames decision variables independently at each step.
    // Keep one shared copy of the rule's variables across this path.
    const local=t=>t.replace(/\b([tx]\d+|oldTyped|oldAccepts|newAccepts)\b/g,"rule"+index+"_$1");
    const part=guardTerms(q,new Map(),strings,1024,local,false,test.bad);
    headers.push(part.header);
    const target={kind:"rule",operation,reply,label:test.row.name,line:test.row.line};
    for (const h of plan.handlers) {
      const terms=[part.condition,...part.bind(cells("context",plan.context,h.vars)).tests];
      if (reply) {
        if (h.event===operation+"::"+reply) targets.push({h,operation,bind:part.bind,target,
          goal:and([...terms,...part.bind(result(h)).tests])});
      } else for (const r of h.routes) for (const send of r.sends) {
        if (send.operation===operation) targets.push({h,target,
          goal:and([...terms,r.when,send.when,...part.bind(request(send)).tests])});
      }
    }
  }
  if (!targets.length) return;
  return replayGoals(compiler,file,{...plan,strings,startConditions:headers.join("")},targets,issued);
}
