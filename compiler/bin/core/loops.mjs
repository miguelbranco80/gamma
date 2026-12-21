// One entry and one arbitrary iteration. Locals at the head are fresh
// values, independent of their initializers. Immutable inputs are shared.
import { and } from "../model/induction-logic.mjs";
import { requireThat } from "../model/load.mjs";
import { choose,implies,not } from "./graph.mjs";
import { safe } from "./integers.mjs";
import { inductiveStep } from "./preservation.mjs";
import { every,list,scalar,term } from "./terms.mjs";

const int = term=>({type:"Int",term});
const domain = (x,type)=>type==="Nat" ? "(<= 0 "+x+" 9007199254740991)" : safe(x);

function generate(f,model,qs,fresh) {
  const node = {index:model.graph.nodes.length,h:{from:null}};
  model.graph.nodes.push(node);
  const inputs = new Map(), types = [], groups = new Map();
  const locals = f.initial.map(v=>v.name);
  function declare(type) {
    const id = fresh();
    model.header += "(declare-const "+id+" "+type+")\n";
    return id;
  }
  function bind({type,term}) {
    requireThat(["Int","Bool"].includes(type),"Expected a scalar loop binding");
    const id = fresh();
    model.header += "(define-fun "+id+" () "+type+" "+term+")\n";
    return {type,term:id};
  }
  function check(label,line,at,good) {
    if (!groups.has(label)) groups.set(label,{id:"loop/"+f.name+"/"+label,kind:"loop",
      label,line,quantifier:"every",cases:[],lines:[]});
    const group = groups.get(label);
    group.cases.push({node,at,good});
    if (!group.lines.includes(line)) group.lines.push(line);
  }
  function read(e,env,at,executable=true) {
    return term(e,env,{fresh,executable,check},at);
  }
  function claims(items,env,at) {
    return and(items.map(e=>scalar(read(e,env,at,false),"Bool",e[0])));
  }
  function block(steps,env,at) {
    const next = new Map(env);
    for (const s of steps) {
      if (s.kind==="if") {
        const cond = bind(read(s.condition,next,at)).term;
        const yes = block(s.yes,next,and([at,cond]));
        const no = block(s.no,next,and([at,not(cond)]));
        for (const name of locals) {
          const x = yes.get(name), y = no.get(name);
          if (x!==y) next.set(name,bind(int(choose(cond,x.term,y.term))));
        }
      } else {
        requireThat(s.kind==="let" || s.kind==="assign" && locals.includes(s.name),"Invalid loop statement");
        next.set(s.name,bind(read(s.value,next,at)));
      }
    }
    return next;
  }

  for (const {name,type,element} of f.params) {
    if (type==="List") {
      const xs = declare("(Array Int Int)"), len = declare("Int"), i = fresh();
      inputs.set(name,list(xs,len));
      types.push("(<= 0 "+len+" 4294967295)",every(i,"0",len,domain("(select "+xs+" "+i+")",element)));
    } else {
      const x = declare("Int");
      inputs.set(name,int(x));
      types.push(domain(x,type));
    }
  }
  // Each precondition runs before its own truth is known.
  for (const rule of f.requires) types.push(scalar(read(rule,inputs,and(types)),"Bool",rule[0]));
  const admitted = bind({type:"Bool",term:and(types)}).term;
  const initial = new Map(inputs);
  for (const {name,value} of f.initial) initial.set(name,bind(read(value,initial,admitted)));
  const entry = inductiveStep("true",admitted,claims(f.invariants,initial,admitted));
  check("entry",f.line,entry.at,entry.good);

  const head = new Map(inputs), legal = [admitted];
  for (const name of locals) {
    const x = declare("Int");
    head.set(name,int(x));
    legal.push(safe(x));
  }
  // Definedness of every invariant is owed at entry and on the back
  // edge. At the head use that same conjunction, never an exit claim.
  const validated = {fresh,check(kind,line,guard,good){ legal.push(implies(guard,good)); }};
  const assumes = f.invariants.map(e=>scalar(term(e,head,validated),"Bool",e[0]));
  const before = bind({type:"Bool",term:and([...legal,...assumes])}).term;
  const cond = bind(read(f.condition,head,before)).term;
  const active = and([before,cond]), done = and([before,not(cond)]);
  const after = block(f.steps,head,active);
  const back = inductiveStep(before,cond,claims(f.invariants,after,active));
  check("preserve",f.condition[0],back.at,back.good);
  const rank = env=>scalar(read(f.decreases,env,active,false),"Int",f.decreases[0]);
  const was = rank(head), now = rank(after);
  check("decreases",f.decreases[0],active,and(["(>= "+was+" 0)","(< "+now+" "+was+")"]));

  const value = bind(read(f.result,head,done));
  const exit = new Map(inputs).set("result",value);
  check("result",f.result[0],done,and([domain(value.term,f.resultType),claims(f.ensures,exit,done)]));
  qs.push(...groups.values());
}

export function loops(plan) {
  const graph = {nodes:[],plan};
  const model = {graph,header:"(set-logic ALL)\n(set-option :rlimit 400000)\n",states:new Map(),inputs:new Map()};
  const qs = [];
  let index = 0;
  for (const f of plan.loops) generate(f,model,qs,()=>"v"+index++);
  requireThat(qs.length && qs.length===new Set(qs.map(q=>q.id)).size,"Invalid loop inventory");
  return {model,qs};
}
