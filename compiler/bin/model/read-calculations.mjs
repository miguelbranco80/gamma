// Each calculation has its own precondition. A later successful check
// cannot justify an earlier argument, let, branch test or discarded value.
import {constants} from "node:buffer";
import {expressionTerm} from "./decision-rule.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";

const limit=Number.MAX_SAFE_INTEGER;
const unsigned=t=>["Nat","Duration","AttemptId"].includes(t);
export const kind=t=>t==="String"?"string":t==="Bool"?"boolean":
  unsigned(t) || t==="Int" || t==="Instant" ? "number":undefined;

// A current SQLite write stringifies {tag,value} as a single JS string.
// JSON quotes and escapes never shorten any string leaf (UTF-16 units).
// Disjoint leaves occur once each in this string. Drop all overhead
// *inside* value for a conservative bound, including the leaves' quotes.
export function joined(state,a,b) {
  const paths=[...a.paths,...b.paths],fixed=a.fixed+b.fixed;
  const overhead=JSON.stringify({tag:state,value:0}).length-1;
  const max=constants.MAX_STRING_LENGTH;
  requireThat(Number.isSafeInteger(max) && new Set(paths).size===paths.length &&
    fixed<=(paths.length ? overhead : max),"No committed JSON length bound for this text join");
  return {paths,fixed,overhead,limit:max};
}

export function calculations(state) {
  const h={shape:{},slots:{},vars:{}},strings=[],names=new Map();
  const declarations=[],failures=[],paths=new Map();
  let count=0,bytes=0;
  function input(path,type) {
    const id=JSON.stringify([path,type]),sort=kind(type);
    requireThat(sort && path,"Unknown scalar input");
    if (!names.has(id)) {
      const n=names.size, key="saved.f"+n, x="x"+n;
      names.set(id,key);
      paths.set(key,path);
      h.vars[key]=x;
      h.shape[key]=type==="AttemptId"?"Nat":type;
      declarations.push("; "+x+" = "+path+" ("+type+")",
        "(declare-const "+x+" "+(sort==="boolean"?"Bool":"Int")+")");
      if (sort==="number")
        declarations.push("(assert (<= "+(unsigned(type)?0:"(- "+limit+")")+" "+x+" "+limit+"))");
    }
    return ["field",names.get(id),sort];
  }
  // A String is an abstract atom. Only equality of unjoined strings is
  // supported here. A join's size is checked separately above.
  function term(value) {
    if (typeof value==="string" && !strings.includes(value)) strings.push(value);
    return value;
  }
  function check(expr,active,target) {
    const errors=[];
    // Either branch of a text choice is an existing atom in this same
    // table or a validated input. Selecting one cannot grow the string.
    // Keep the string sort so only equality can inspect the result.
    const [sort,text]=expressionTerm(h,expr,strings,errors,{textChoice:true});
    requireThat(!target || kind(target)===sort,"Invalid type at a read boundary");
    if (unsigned(target)) errors.push("(< "+text+" 0)");
    if (errors.length) {
      const failure=and([...active,or(errors)]);
      bytes+=failure.length;
      requireThat(bytes<(2<<20),"Read proof too large");
      failures.push(failure);
    }
    count++;
    return {expr,sort,text};
  }
  function finish() {
    const obligations={calculations:count,failureTests:failures.length};
    if (!failures.length) return {obligations};
    const script=["; Read on validated "+state+" payload. Text atoms "+JSON.stringify(strings),
      ...declarations,"; Is the input domain inhabited?", "(check-sat)",
      "; Any active unsafe expression or invalid result?",
      "(assert "+or(failures)+")","(check-sat)",""].join("\n");
    return {obligations,script};
  }
  return {input,term,check,finish,paths};
}
