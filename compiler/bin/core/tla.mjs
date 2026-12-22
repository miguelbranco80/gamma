// Readable program tables for the shared runtime. The fields cannot
// depend on user-provided TLA expressions or on a witness trace.
import { readFileSync } from "node:fs";
import { requireThat } from "../model/load.mjs";
import { cell } from "./finite.mjs";

const sequence = items=>items.length ? "<<\n  "+items.join(",\n  ")+"\n>>" : "<<>>";
const set = items=>"{"+items.join(", ")+"}";
const bool = value=>value ? "TRUE" : "FALSE";
const record = fields=>"["+Object.entries(fields).map(([k,v])=>k+" |-> "+v).join(", ")+"]";
const rows = (table,at)=>table.moves.flatMap((m,i)=>m.from === at ? [i+1] : []);
const literal = s=>{
  requireThat(/^[A-Za-z0-9_./:]+$/.test(s),"Unexpected program label");
  return JSON.stringify(s);
};

export function render(table,{ordered=false,fifo=0,freshOnly=[]}={}) {
  const {shape,moves,states} = table;
  const operations = shape.operations.map(o=>o.operation);
  const events = [...new Set(shape.deferred.map(([,event])=>event))];
  const inputs = (list,tag)=>set((list ?? []).filter(([s])=>s === tag).map(([,event])=>events.indexOf(event)+1));
  const opId = op=>{
    const i = operations.indexOf(op)+1;
    requireThat(i,"Unmodeled operation "+op);
    return i;
  };
  const kinds = operations.flatMap((op,i)=>Array(shape.capacities[op]).fill(i+1));
  const counts = ids=>"<<"+operations.map((_,i)=>ids.filter(n=>n === i+1).length).join(", ")+">>";
  const facts = states.map((_,i)=>cell(table,i+1));
  const cells = facts.map((s,i)=>record({
    id:i+1,tag:literal(s.tag),defers:inputs(shape.deferred,s.tag),handles:inputs(shape.handlers,s.tag),
    live:counts(s.calls.map(opId)),armed:bool(s.armed),
    done:bool(s.terminal),waiting:bool(s.waiting),tickets:s.tickets ?? 0,...(s.splits && {splits:set(s.splits)}),
    issued:"<<"+Object.values(s.counts).join(", ")+">>"
  }));
  const steps = moves.map((m,i)=>{
    const timer = shape.timers.some(t=>t.state === m.origin && t.event === m.event);
    const [op,tag] = (m.event ?? "init").split("::");
    const issues = m.marks.filter(k=>k.startsWith("send/")).map(k=>opId(k.split("/")[2]));
    const local = shape.local?.operation === op;
    const denied = shape.vetoes.some(k=>m.marks.includes("bad/"+k));
    return record({id:i+1,src:m.from,event:literal(m.event ?? "init"),line:m.line,dest:m.to,
      caller:events.indexOf(m.event)+1,enter:bool(m.entered),timer:bool(timer),issued:counts(issues),
      posts:bool(m.marks.some(k=>k.startsWith("post/"))),resumes:bool(local && tag),
      reply:tag && !local ? opId(op) : 0,expired:bool(tag === "Expired"),uncertain:bool(tag === "UncertainCrash"),
      answers:m.marks.filter(k=>k.startsWith("answer/")).length,refused:bool(denied)});
  });
  const start = rows(table,0).filter(i=>!shape.vetoes.some(k=>moves[i-1].marks.includes("bad/"+k)));
  requireThat(start.length,"No supported starting decision");
  const program = [
    "Ordered == "+bool(ordered),
    "Capacity == "+fifo,
    "FreshOnly == "+set(freshOnly),
    "Deferred == "+sequence(events.map(literal)),
    "Operations == "+sequence(operations.map(literal)),
    "Kind == <<"+kinds.join(", ")+">>",
    "Reads == "+set(kinds.flatMap((k,i)=>shape.operations[k-1].mode === "read" ? [i+1] : [])),
    "Counters == "+sequence(Object.keys(shape.counts).map(literal)),
    "Worker == "+bool(shape.worker),
    ...(shape.local ? ["LocalPort == "+literal(shape.local.operation)] : []),
    ...(shape.splits ?? []).map(({tag,test},i)=>
      "\\* Split "+(i+1)+" in "+tag+"  "+JSON.stringify(test).replace(/[^\x20-\x7E]/g,"?")),
    "Cells == "+sequence(cells),
    "Rows == "+sequence(steps),
    "Starts == "+set(start),
    "Choices == "+sequence(states.map((_,i)=>set(rows(table,i+1))))
  ].join("\n");
  const claims = shape.temporal.map(({id,label},i)=>{
    const region = key=>set(facts.flatMap((s,i)=>s[key].includes(id) ? [i+1] : []));
    const formula = `(pc \\in ${region("triggers")}) ~> (pc \\in ${region("responses")})`;
    const name = `Live${i+1}_${label}`;
    const internal = `\\* ${id}\n${name} == StableHost => (${formula})`;
    if (!fifo || !events.length) return internal;
    const committed = key=>`(Committed /\\ pc \\in ${region(key)})`;
    return internal+`\nCommitted${name} == StableHost => (${committed("triggers")} ~> ${committed("responses")})`;
  });
  if (shape.worker) claims.push("Drain == StableHost => ((Now.tickets > 0) ~> (Now.tickets = 0))");
  if (shape.local) claims.push("Drain == StableHost => (Now.waiting ~> ~Now.waiting)");
  const fair = shape.local?.fair ? ["WF_vars(Answer)"] : [];
  for (const {state,event,operation} of shape.fairReplies ?? []) {
    const indices = moves.flatMap((m,i)=>m.origin === state && m.event === event &&
      !shape.vetoes.some(k=>m.marks.includes("bad/"+k)) ? [i+1] : []);
    const sources = new Set(indices.map(i=>moves[i-1].from));
    const enabled = facts.flatMap((s,i)=>sources.has(i+1) && s.calls.includes(operation) ? [i+1] : []);
    fair.push("ReplyFair("+set(enabled)+", "+set(indices)+") \\* "+state+" "+event);
  }
  const template = readFileSync(new URL("./Core.tla.in",import.meta.url),"utf8");
  return template.replace("@PROGRAM@",program).replace("@FAIR@",fair.map(x=>"\n  /\\ "+x).join(""))
    .replace("@CLAIMS@",claims.join("\n"));
}

export function properties({shape},fifo=0) {
  const base = [
    ...shape.temporal.map(({id,label},i)=>({id,name:`Live${i+1}_${label}`,key:"Live_"+label})),
    {id:"termination",name:"Terminates",key:"termination"}
  ];
  if (fifo && shape.deferred.length) base.push(...base.filter(q=>q.id !== "termination").map(q=>
    ({...q,committed:true,name:"Committed"+q.name,key:"committed/"+q.key})));
  if (shape.worker || shape.local) base.push({id:"drain",name:"Drain",key:"drain"});
  if (!shape.local?.fair && !shape.fairReplies?.length) return base;
  return [...base,...base.map(q=>({...q,...shape.local?.fair && {assumeAnswer:shape.local.operation},
    ...shape.fairReplies?.length && {assumeReplies:shape.fairReplies},key:"fair/"+q.key}))];
}

export const config = (property,assumeAnswer,service)=>"SPECIFICATION "+(service ? "WithService" : assumeAnswer ? "WithAnswers" : "Spec")+
  "\nINVARIANT Aligned\n"+(property ? "PROPERTY "+property+"\n" : "");
