// Suggest readable scalar assignments from the names and terms of one
// handler. They are candidates only. The event proof rebuilds each term
// independently and checks all exits. An unknown assignment stays unknown.
import { evaluate } from "./decision-rule.mjs";
import { numeric } from "./induction-logic.mjs";
import { observed } from "./invariant-samples.mjs";
import { requireThat, same } from "./load.mjs";

const family=t=>numeric(t) ? "number" : t;
const direct=/^(?:now|(?:input|saved|start)(?:\.[a-zA-Z_]\w*)*)$/;
const number=x=>x<0 ? "(- "+(-x)+")" : String(x);

export function suggestValues(plan,h) {
  const definitions=new Map();
  for (const s of plan.smt.split("\n")) {
    const m=/^\(define-fun (t\d+) \(\) (?:Int|Bool) (.+)\)$/.exec(s);
    if (m) definitions.set(m[1],m[2]);
  }
  const names=new Map(Object.entries(h.vars).filter(([k])=>direct.test(k)).map(([k,x])=>[x,k]));
  function read(term,type,depth=0) {
    if (!term || depth>5 || !["String","Bool","number","Instant","Duration"].includes(family(type))) return;
    if (type==="String" && h.words?.has(term)) return {word:h.words.get(term)};
    const key=names.get(term);
    if (key && family(h.shape[key])===family(type)) return {key};
    const value=definitions.get(term) ?? term;
    // An unchanged field of a conditional record can still receive a
    // fresh name. Follow only exact aliases, retaining the original sort.
    if (value!==term && /^[tx]\d+$/.test(value)) return read(value,type,depth+1);
    if (value==="true" || value==="false") return type==="Bool" ? {literal:value==="true"} : undefined;
    if (/^(\d+|\(- \d+\))$/.test(value)) {
      const n=Number(value.replace(/^\(- (\d+)\)$/,"-$1"));
      if (!Number.isSafeInteger(n) || type==="Bool") return;
      if (type==="String") return typeof plan.strings[n]==="string" ? {literal:plan.strings[n]} : undefined;
      return {literal:n};
    }
    const conditional=/^\(ite (\w+) (\w+) (\w+)\)$/.exec(value);
    if (conditional) {
      const [,test,yes,no]=conditional;
      const decision=definitions.get(test) ?? test;
      const negated=/^\(not (x\d+)\)$/.exec(decision);
      const flag=names.get(negated?.[1] ?? test);
      if (!flag || h.shape[flag]!=="Bool") return;
      const a=read(negated?no:yes,type,depth+1), b=read(negated?yes:no,type,depth+1);
      if (a && b) return {flag,yes:a,no:b};
    }
    const binary=/^\(([+-]) (\w+) (\d+)\)$/.exec(value);
    if (binary && (numeric(type) || type==="Instant")) {
      const [,op,a,b]=binary;
      const key=names.get(a), delta=Number(b)*(op==="+"?1:-1);
      if (!Number.isSafeInteger(delta)) return;
      if (key && family(h.shape[key])===family(type)) return {key,delta};
      if (/^\d+$/.test(a) && numeric(type) && Number.isSafeInteger(Number(a)) &&
          Number.isSafeInteger(Number(a)+delta)) return {literal:Number(a)+delta};
    }
  }
  return read;
}

// Translate the candidate back into its logical meaning, including the
// original sort of text atoms. The script never evaluates field names.
export function valueTerm(x,t,h,strings) {
  if (x.word) {
    const [op,id]=x.word;
    requireThat(Object.keys(x).length===1 && t==="String" && op==="word" && /^x\d+$/.test(id) &&
      same(h.words?.get(id),x.word),"Unregistered appended value");
    return id;
  }
  if (x.flag) {
    requireThat(h.shape[x.flag]==="Bool" && h.vars[x.flag],"Undeclared flag");
    return "(ite "+h.vars[x.flag]+" "+valueTerm(x.yes,t,h,strings)+" "+valueTerm(x.no,t,h,strings)+")";
  }
  if (x.key) {
    const v=h.vars[x.key];
    requireThat(direct.test(x.key) && v && family(h.shape[x.key])===family(t),"Mismatched field");
    if (x.delta===undefined) return v;
    requireThat(Number.isSafeInteger(x.delta) && (numeric(t) || t==="Instant"),"Invalid offset");
    return "(+ "+v+" "+number(x.delta)+")";
  }
  const v=x.literal;
  if (t==="String") {
    requireThat(typeof v==="string" && strings.includes(v),"Missing text");
    return String(strings.indexOf(v));
  }
  if (t==="Bool") {
    requireThat(typeof v==="boolean","Invalid Boolean");
    return String(v);
  }
  requireThat(Number.isSafeInteger(v) && (numeric(t) || ["Instant","Duration"].includes(t)),"Invalid number");
  return number(v);
}

export function valueAt(x,vars) {
  if (x.date) {
    const dates=x.fields.map(k=>observed(vars,k));
    if (!dates.every(Number.isSafeInteger)) return;
    return x.date==="minimum" ? Math.min(...dates) : x.date==="maximum" ? Math.max(...dates) : dates[x.fields.indexOf(x.date)];
  }
  if (x.formula) return evaluate(x.formula,vars);
  if (x.word) {
    const parts=x.word[2].map(v=>typeof v==="string"?v:observed(vars,v[1]));
    return parts.every(v=>typeof v==="string") ? parts.join("") : undefined;
  }
  if (x.flag) {
    const b=observed(vars,x.flag);
    return typeof b==="boolean" ? valueAt(b?x.yes:x.no,vars) : undefined;
  }
  if (!x.key) return x.literal;
  const v=observed(vars,x.key);
  return x.delta===undefined ? v : typeof v==="number" ? v+x.delta : undefined;
}
