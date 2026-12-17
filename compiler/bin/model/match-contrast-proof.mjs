// Rule fields are hints only. Ask the source projection whether a
// match pattern can take the action and whether it can avoid it. The
// answers must be opposite for every pattern, including no matches.
import {checkEffects} from "./decision-coverage.mjs";
import {and,holds,or} from "./induction-logic.mjs";
import {bounds} from "./interval-contrast-proof.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

export const limits={...bounds,fields:4,values:8};
export const agrees=(mask,i)=>!!(mask & (1<<i));
const inverse={"<":">=","<=":">",">":"<=",">=":"<"};
const reversed={"<":">","<=":">=",">":"<",">=":"<="};
const reference=k=>/^(start|saved)(\.\w+)*$/.test(k);
const primitive=type=>["String","Bool","Nat","Int"].includes(type);

export function validFields(fields,gate) {
  return fields.length>0 && fields.length<=limits.fields &&
    new Set(fields.map(x=>x.input)).size===fields.length &&
    fields.every(({input,ref,type})=>/^input(\.\w+)+$/.test(input) && reference(ref) && primitive(type)) &&
    (!gate || reference(gate.ref) && Object.hasOwn(inverse,gate.op));
}

export function matchQuestion(plan,rule) {
  const {state,event,line}=rule;
  if (!plan.callers.includes(event)) return;
  const h=plan.handlers.find(h=>h.from===state && h.event===event && h.line===line);
  if (!h || h.routes.length<2 || h.routes.some(r=>r.sends.length>1 || r.localReplies.length)) return;
  const sends=h.routes.flatMap(r=>r.sends), operation=sends[0]?.operation;
  if (!sends.every(s=>s.kind==="write" && s.operation===operation && s.when==="true")) return;
  const others=new Set(h.routes.map(r=>r.to).filter(to=>to!==state));
  if (!operation && others.size!==1) return;
  const action=operation ? {operation} : {to:[...others][0]};
  const pairs=new Map(),gates=new Map();
  function pair(x,op,y) {
    if (!reference(y)) return;
    if (x==="now" && h.shape[y]==="Instant" && Object.hasOwn(inverse,op)) {
      for (const test of [op,inverse[op]]) gates.set(test+y,{op:test,ref:y});
    } else if (/^input\./.test(x) && ["==","!=","=","distinct"].includes(op) &&
        primitive(h.shape[x]) && h.shape[x]===h.shape[y]) {
      pairs.set(x+"="+y,{input:x,ref:y,type:h.shape[x]});
    }
  }
  function compare(x,op,y) {
    pair(x,op,y);
    pair(y,reversed[op]??op,x);
  }
  function visit(term) {
    if (!Array.isArray(term)) return;
    const [op,a,b]=term;
    if (a?.[0]==="field" && b?.[0]==="field") compare(a[1],op,b[1]);
    term.slice(1).forEach(visit);
  }
  for (const {condition:c} of rule.claim.cells) {
    for (const {left,op,right} of c?.all??[]) compare(left,op,right);
    c?.rule?.forEach(visit);
  }
  // Stable bit positions even if a helper reverses its comparisons.
  const fields=[...pairs.values()].sort((a,b)=>a.input<b.input?-1:a.input>b.input?1:0);
  if (validFields(fields) && gates.size<=2)
    return {h,gates:[undefined,...gates.values()],claim:{state,event,line,fields,...action}};
}

const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const no=x=>"(not "+x+")";
export function expectedMatches({fields,gate,accepted}) {
  const n=2**fields.length;
  // One exceptional pattern describes a conjunction or a disjunction
  // of independent matches or mismatches. Distinguish exactly one of
  // two from either or both. Never report a constant or unused test.
  const paired=n===4 && (same(accepted,[1,2]) || same(accepted,[0,3]));
  if ((!paired && ![1,n-1].includes(accepted.length)) || !same(accepted,[...new Set(accepted)].sort((a,b)=>a-b)) ||
      !accepted.every(i=>Number.isInteger(i) && i>=0 && i<n)) return;
  const expected=["unsat",...(gate?["sat","unsat"]:[])];
  for (let i=0;i<n;i++) expected.push(...(accepted.includes(i)?["sat","unsat"]:["unsat","sat"]));
  return expected;
}

export const subject=(digest,script,{state,event,line,fields,gate,operation,to,accepted})=>
  hash(JSON.stringify([digest,script,state,event,line,fields,gate,operation,to,accepted]));

export function proveMatches(plan,{h,gates,claim}) {
  checkEffects(plan);
  requireThat(plan.handlers.includes(h),"Different match handler");
  const {fields,operation,to}=claim;
  const active=or(h.routes.flatMap(r=>operation ?
    r.sends.filter(s=>s.kind==="write" && s.operation===operation).map(s=>and([r.when,s.when])) :
    r.to===to ? [r.when] : []));
  const count="(+ "+h.routes.map(r=>"(ite "+r.when+" 1 0)").join(" ")+")";
  requireThat(!plan.gaps.length && h.domain && h.valid && plan.handlers.includes(h) &&
    h.from===claim.state && h.event===claim.event && h.line===claim.line &&
    validFields(fields) && fields.every(({input,ref,type})=>h.vars[input] && h.vars[ref] &&
      h.shape[input]===type && h.shape[ref]===type),"Incomplete caller projection");
  for (const gate of gates) {
    requireThat(!gate || validFields(fields,gate) && h.shape[gate.ref]==="Instant" &&
      h.vars.now && h.vars[gate.ref],"Incomplete clock projection");
    const test=gate ? holds(h.vars,{a:"now",op:gate.op,b:gate.ref}) : "true";
    const row={...claim,...gate && {gate}};
    let script="; Caller match patterns for "+plan.digest+"\n; "+JSON.stringify(row)+"\n"+
      "; "+JSON.stringify(h.vars)+"\n"+plan.smt+"(assert "+and([h.domain,h.valid])+")\n"+
      "; Can a typed decision have a missing or overlapping exit?\n"+query("(distinct 1 "+count+")");
    if (gate) script+="; Can the clock guard fail? Can the action still occur?\n"+
      query(no(test))+query(and([no(test),active]));
    script+="(assert "+test+")\n";
    for (let i=0;i<2**fields.length;i++) {
      const pattern=and(fields.map(({input,ref},j)=>
        holds(h.vars,{a:input,op:agrees(i,j)?"==":"!=",b:ref})));
      script+="; Mask "+i+" (bit j matches field j). Action? No action?\n"+
        query(and([pattern,active]))+query(and([pattern,no(active)]));
    }
    const expected=solve(script,limits).split("\n");
    requireThat(expected.length===1+2*Number(!!gate)+2*2**fields.length &&
      expected.every(x=>x==="sat" || x==="unsat"),"Incomplete caller match answers");
    const answers=expected.slice(gate?3:1);
    row.accepted=answers.flatMap((x,i)=>i%2===0 && x==="sat"?[i/2]:[]);
    if (same(expected,expectedMatches(row))) {
      const digest=hash(script);
      return {row,script,proof:{digest,subject:subject(plan.digest,digest,row),expected}};
    }
  }
}
