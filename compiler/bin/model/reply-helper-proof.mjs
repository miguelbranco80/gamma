// The observation plan can suggest an equation over the inputs to a
// decision. Check it against a separate lexical reading of the view on
// that decision's *destination*, substituting every saved assignment.
import {formulaReader} from "./decision-formula.mjs";
import {expressionTerm,fieldType} from "./decision-rule.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {replyBoundary} from "./reply-fifo.mjs";
import {solve} from "./source-prefix.mjs";

const no=x=>"(not "+x+")";
const once=xs=>xs.length===1 ? xs[0] : "(= 1 (+ "+xs.map(x=>"(ite "+x+" 1 0)").join(" ")+"))";
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const sort=t=>t==="String"?"string":t==="Bool"?"boolean":"number";
const name=f=>[f.view,...f.to].join(".");
const run=script=>solve(script,{bytes:4<<20});

// Resolve each argument in the caller's scope, then start with exactly
// the callee's parameters. An unsupported binding cannot fall through
// to a same-named value in an enclosing frame.
function lexical(plan,state,field) {
  const {arms,functions}=plan.viewExpressions;
  const rows=arms.filter(a=>a.view===field.view && a.state===state.tag), [arm]=rows;
  requireThat(rows.length===1,"Missing lexical view in "+state.tag);
  let fuel=512;
  const helpers=new Map();
  function get(x,k) {
    if (x?.path) return {path:x.path+"."+k};
    requireThat(x instanceof Map && x.has(k),"Missing record field "+k);
    return x.get(k);
  }
  function read(expr,env) {
    requireThat(--fuel>=0,"View expansion limit");
    if (!Array.isArray(expr)) return expr;
    const [op,a,b]=expr;
    const at=x=>read(x,env);
    if (op==="var") {
      requireThat(env.has(a),"Unknown view binding "+a);
      return env.get(a);
    }
    if (op==="get") return get(at(a),b);
    if (op==="record") return new Map(a.map(([k,x])=>[k,at(x)]));
    if (op==="let") {
      const local=new Map(env);
      for (const [k,x] of a) local.set(k,read(x,local));
      return read(b,local);
    }
    if (op==="call") {
      const matches=functions.filter(f=>f.name===a),[f]=matches;
      requireThat(matches.length===1 && f.params.length===b.length && new Set(f.params).size===b.length,
        "Unsupported view helper "+a);
      helpers.set(a,{name:a,line:f.line});
      return read(f.body,new Map(f.params.map((k,i)=>[k,at(b[i])])));
    }
    return [op,...expr.slice(1).map(at)];
  }
  const env=arm.binding ? new Map([[arm.binding,{path:"saved"}]]) : new Map();
  const result=field.to.reduce(get,read(arm.body,env));
  function typed(x) {
    requireThat(--fuel>=0 && !(x instanceof Map),"Unsupported or oversized view field");
    if (x?.path) return ["field",x.path,fieldType(state,x.path)];
    return Array.isArray(x) ? [x[0],...x.slice(1).map(typed)] : x;
  }
  // Text atoms in the scalar plan have no arithmetic meaning. Preserve
  // the ordered sequence of operands and prove each one individually.
  const parts=[];
  function append(x) {
    if (field.type==="String" && Array.isArray(x) && x[0]==="+") {
      append(x[1]); append(x[2]);
    } else parts.push(x);
  }
  append(typed(result));
  return {viewLine:arm.line,helpers:[...helpers.values()],source:parts};
}

function proposal(plan,h,r,field,source) {
  const reader=formulaReader(plan,h);
  function term(raw) {
    requireThat(raw,"Missing projected value for "+name(field));
    const x=reader.term(raw);
    if (field.type==="String" && Number.isSafeInteger(x)) {
      requireThat(typeof plan.strings[x]==="string","Missing projected text literal");
      return plan.strings[x];
    }
    return x;
  }
  if (source.length===1) return [term(r.views?.fields[name(field)])];
  return source.map(x=>{
    if (typeof x==="string") return x;
    requireThat(x[0]==="field" && x[2]==="string","Unsupported text operand");
    return term(r.updates[x[1]]);
  });
}

function guard(h,c,strings,errors) {
  if (!c.condition) return "true";
  const [kind,test]=expressionTerm(h,["and",...c.condition.rule],strings,errors);
  requireThat(kind==="boolean","Invalid view case");
  return test;
}

// Split a computed choice to require a history on both sides, except
// when a side is impossible on this exit. The final partition query
// checks every exit again without assuming any pruning result.
function propose(plan,h,field,exits,header) {
  const cells=h.routes.flatMap((r,route)=>{
    const rule=h.routes.length===1 ? [] : formulaReader(plan,h).path(r.when);
    const parts=proposal(plan,h,r,field,exits[route].source), [x]=parts;
    if (parts.length===1 && Array.isArray(x) && x[0]==="ite")
      return [2,3].map(i=>({route,condition:{rule:[...rule,i===2?x[1]:["not",x[1]]]},parts:[x[i]]}));
    return [{route,...(rule.length && {condition:{rule}}),parts}];
  });
  if (cells.length===1) return cells;
  const results=run(header+cells.map(c=>query(guard(h,c,plan.strings,[]))).join("")).split("\n");
  requireThat(results.length===cells.length && results.every(x=>x==="sat" || x==="unsat"),"Incomplete view split");
  const live=cells.filter((_,i)=>results[i]==="sat");
  // If only one side of the helper can occur on this route, try its
  // original handler condition alone. The partition check remains full.
  return live.map(c=>{
    if (cells.filter(x=>x.route===c.route).length===1 || live.filter(x=>x.route===c.route).length!==1) return c;
    const rule=c.condition.rule.slice(0,-1);
    return {route:c.route,parts:c.parts,...(rule.length && {condition:{rule}})};
  });
}

// The same typed expression checker is used with disjoint namespaces.
// Instantiate its destination placeholders simultaneously. In particular
// a field written from the reply can never default to its prior value.
function checkPart(state,r,part,h,expected,type,strings,errors) {
  const keys=Object.keys(state.shape), vars=Object.fromEntries(keys.map((k,i)=>[k,"x"+i]));
  const after=text=>text.replace(/\bx(\d+)\b/g,(_,i)=>{
    const actual=r.updates[keys[i]];
    requireThat(actual,"Missing assignment to "+keys[i]);
    return actual;
  });
  const unsafe=[];
  const [a,x]=expressionTerm({...state,vars},part,strings,unsafe);
  const [b,y]=expressionTerm(h,expected,strings,errors);
  requireThat(a===b && b===sort(type),"Mismatched view operand");
  errors.push(...unsafe.map(after),"(distinct "+after(x)+" "+y+")");
  if (type==="Nat" || type==="Duration") errors.push("(< "+y+" 0)");
}

export function helperRule(plan,p,job,offers) {
  const {state,event,line,field}=job,m=p.machine;
  const handlers=plan.handlers.filter(h=>h.from===state && h.event===event),[h]=handlers;
  requireThat(plan.digest && p.info.digest===plan.digest && !plan.gaps.length && !m.local && !m.keyedReplies?.size &&
    m.inputs.replies.has(event) && handlers.length===1 && m.source.states[state]?.on[event]===line && h.line===line &&
    h.domain && h.valid && h.routes.length && h.routes.length<=8 && h.routes.every(r=>r.when) &&
    ["Bool","String","Int","Nat","Instant","Duration"].includes(field.type),"Unsupported or incomplete reply");
  const fifo=replyBoundary(plan,p,state,[h]);
  const states=h.routes.map(r=>plan.states.find(s=>s.tag===r.to));
  const exits=h.routes.map((r,i)=>{
    const s=states[i];
    requireThat(s && s.terminal===m.terminalTags.has(r.to),"Missing destination "+r.to);
    return {to:r.to,line:r.line,terminal:s.terminal,...lexical(plan,s,field)};
  });
  const strings=[...plan.strings];
  for (const {source} of exits) for (const x of source) if (typeof x==="string" && !strings.includes(x)) strings.push(x);
  const header=plan.smt+"; "+state+" on "+event+" L"+line+" · "+name(field)+"\n; "+
    Object.entries(h.vars).map(([k,v])=>k+"="+v).join(" ")+"\n; Text atoms "+JSON.stringify(strings)+
    "\n(assert "+and([h.domain,h.valid])+")\n";
  const candidates=offers??propose(plan,h,field,exits,header);
  requireThat(candidates.length && candidates.length<=16,"Missing or excessive helper cases");
  const conflicts=[no(once(h.routes.map(r=>r.when)))];
  const tests=candidates.map(c=>guard(h,c,strings,conflicts));
  conflicts.push(no(once(tests)));
  const cells=candidates.map(({route,condition,parts},i)=>{
    const exit=exits[route],r=h.routes[route];
    requireThat(exit && parts.length===exit.source.length,"Missing view operand or exit");
    const errors=[no(r.when)];
    for (const [j,x] of exit.source.entries()) checkPart(states[route],r,x,h,parts[j],field.type,strings,errors);
    conflicts.push(and([tests[i],or(errors)]));
    return {route,...exit,...(condition && {condition}),parts};
  });
  const script=header+cells.map((c,i)=>"; "+JSON.stringify(c)+"\n"+query(tests[i])).join("")+
    "; Missing or overlapping case, different exit, unsafe arithmetic or wrong operand?\n"+query(or(conflicts));
  const expected=[...cells.map(()=>"sat"),"unsat"];
  requireThat(run(script)===expected.join("\n"),"Incomplete or conflicting view equation");
  return {claim:{state,event,line,field,cells,...(fifo && {fifo})},script,expected};
}
