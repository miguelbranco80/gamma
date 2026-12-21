// When a Writer checks that an answer echoes a request, can we show
// that the request belonged to the queued caller? No "from" rule is a
// premise here. Propose subject copies from the checked initializer,
// then prove them on all sends, retries and advances.
import { isolated } from "../core/solver.mjs";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {queueCertificate} from "./guard-queue.mjs";
import {and} from "./induction-logic.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

const type=t=>t==="String"?"string":t==="Bool"?"boolean":
  ["Int","Nat","Duration","Instant","AttemptId"].includes(t)?"number":undefined;
const field=k=>["queue",...k.split(".").slice(1).map(wireKey)].join(".");

export function deriveAssignment(plan,target,queue,out,label,bounds) {
  const q=target.query;
  requireThat(!q.queue && !q.joins.length && !plan.gaps.length,"Unsupported assigned reply query");
  const [init,extra]=plan.handlers.filter(h=>h.from===null);
  requireThat(init && !extra,"Ambiguous Writer initialization");
  const slots=Object.keys(init.vars).filter(k=>k.startsWith("init.")).map((k,i)=>({
    field:field(k),id:"x"+(q.variables.length+i),type:type(init.shape[k]??init.slots[k]),
  }));
  const head=slots.filter(v=>/^queue\.head(?:\.|$)/.test(v.field));
  requireThat(head.length && slots.every(v=>v.type) && new Set(slots.map(v=>v.field)).size===slots.length &&
    q.variables.every((v,i)=>v.id==="x"+i && !v.field.startsWith("queue.")),"Ambiguous queue projections");
  const variables=[...q.variables,...slots];
  const smt=q.smt+slots.map(v=>"(declare-const "+v.id+" "+(v.type==="boolean"?"Bool":"Int")+")\n").join("");
  const query={...q,smt,variables,queue};
  const roots=new Set(q.variables.filter(v=>v.field.startsWith("request.")).map(v=>v.field.split(".")[1]));
  const goals=[];
  for (const root of roots) {
    const bindings=head.map(v=>q.variables.find(x=>
      x.field==="request."+root+v.field.slice("queue.head".length) && v.type===x.type));
    if (bindings.every(Boolean))
      goals.push({root,term:and(bindings.map((v,i)=>"(= "+v.id+" "+head[i].id+")"))});
  }
  if (!goals.length) return;
  const {header,assertions,assigned,lines}=queueCertificate(plan,{...target,query});
  const sends=plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends)).filter(s=>s.operation===target.operation);
  requireThat(assigned.sends===sends.length &&
    same(lines,[...new Set(sends.map(s=>s.line))].sort((a,b)=>a-b)),"Incomplete assigned request projection");
  const script=header+smt+assertions.map(t=>"(assert "+t+")\n").join("")+
    "; An admitted request with a typed reply, then a counterexample to each proposed copy\n"+
    "(assert oldTyped)\n(check-sat)\n"+goals.map(g=>"; "+g.root+"\n"+
    isolated("(not "+g.term+")")).join("");
  const answers=solve(script,bounds,2500).split("\n");
  requireThat(answers.length===3+goals.length && answers.every(x=>x==="sat"||x==="unsat"),
    "Incomplete assigned request proof");
  const evidence={assigned,lines,digest:hash(script),answers,proposed:goals.map(g=>g.root)};
  if (out) {
    evidence.file="prior-assignment-"+label+".smt2";
    writeFileSync(join(out,evidence.file),script,{flag:"wx"});
  }
  const proved=goals.filter((_,i)=>same(answers.slice(0,3),["sat","unsat","sat"]) && answers[3+i]==="unsat");
  evidence.proved=proved.map(g=>g.root);
  return {evidence,...proved.length && {query,term:and(proved.map(g=>g.term))}};
}
