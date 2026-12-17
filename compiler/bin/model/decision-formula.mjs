// A fallback for forks that a small conjunction cannot separate. Recover
// typed proposals from the checked route tests. Neither this parser nor
// any of its simplifications can replace the independent final query.
import {requireThat,same} from "./load.mjs";
import {fieldType} from "./decision-rule.mjs";

function parse(text) {
  const words=text.match(/[()]|[^()\s]+/g) ?? [];
  let i=0;
  function next(depth) {
    const word=words[i++];
    requireThat(depth<48 && word && word!==")","Malformed decision term");
    if (word!=="(") return word;
    const parts=[];
    while (words[i]!==")") parts.push(next(depth+1));
    i++;
    return parts;
  }
  const term=next(0);
  requireThat(i===words.length,"Trailing decision term");
  return term;
}

function choice(test,yes,no) {
  if (yes===true && no===false) return test;
  if (yes===false && no===true) return ["not",test];
  if (no===false) return ["and",test,yes];
  if (yes===true) return ["or",test,no];
  return ["ite",test,yes,no];
}

// Recognize exactly the integer quotient emitted by the scalar projection.
// SMT div alone would round negative values the wrong way.
function quotient(test,yes,no,body,variableDivisors) {
  const q=body(yes);
  if (q?.[0]!=="div" || q[1]?.[0]!=="abs" || q[2]?.[0]!=="abs") return;
  const a=q[1][1],b=q[2][1];
  if ((/^[1-9]\d*$/.test(b) || variableDivisors && /^[tx]\d+$/.test(b)) &&
      same(q,["div",["abs",a],["abs",b]]) &&
      same(test,["=",["<",a,"0"],["<",b,"0"]]) && same(no,["-",yes])) return [a,b];
}

export function formulaReader(plan,h,{variableDivisors=false,bind}={}) {
  const names=new Map(Object.entries(h.vars).map(([key,x])=>[x,key]));
  const defs=new Map(), parsed=new Map();
  for (const line of plan.smt.split("\n")) {
    const m=/^\(define-fun (t\d+) \(\) (?:Bool|Int) (.+)\)$/.exec(line);
    if (m) defs.set(m[1],m[2]);
  }
  function body(x) {
    if (!defs.has(x)) return x;
    if (!parsed.has(x)) parsed.set(x,parse(defs.get(x)));
    return parsed.get(x);
  }
  const literal=n=>{
    requireThat(typeof plan.strings[n]==="string","Unknown text literal");
    return plan.strings[n];
  };
  let fuel=4096;
  function read(x,facts=new Map(),depth=0) {
    requireThat(--fuel>0 && depth<64,"Decision formula too large");
    if (facts.has(x)) return facts.get(x);
    // Shared definitions cannot depend on facts from the first arm
    // to read them. The final equation check covers every use.
    if (defs.has(x)) return bind ? bind(x,()=>read(body(x),new Map(),depth+1)) :
      read(body(x),facts,depth+1);
    if (h.words?.has(x)) return h.words.get(x);
    if (names.has(x)) {
      const key=names.get(x);
      return ["field",key,fieldType(h,key)];
    }
    if (x==="true" || x==="false") return x==="true";
    if (typeof x==="string" && /^\d+$/.test(x)) return Number(x);
    requireThat(Array.isArray(x),"Unknown decision input");
    const [op,...args]=x;
    const at=y=>read(y,facts,depth+1);
    if (op==="ite" && args.length===3) {
      const [test,yes,no]=args, division=quotient(test,yes,no,body,variableDivisors);
      if (division) return ["/",...division.map(at)];
      // A choice can consult the same presence flag several times.
      const branch=(x,b)=>read(x,new Map(facts).set(test,b),depth+1);
      const a=branch(yes,true),b=branch(no,false);
      return same(a,b) ? a : choice(at(test),a,b);
    }
    const parts=args.map(at);
    if (op==="-" && parts.length===1 && typeof parts[0]==="number") return -parts[0];
    if ((op==="=" || op==="distinct") && parts.length===2) {
      for (const i of [0,1]) if ((parts[i]?.[0]==="word" ||
        parts[i]?.[0]==="field" && parts[i][2]==="string") && typeof parts[1-i]==="number") parts[1-i]=literal(parts[1-i]);
    }
    return [op,...parts];
  }
  return {term:raw=>read(parse(raw)),path:when=>{
    const term=parse(when);
    return (term[0]==="and" ? term.slice(1) : [term]).map(t=>read(t));
  }};
}

export function decisionFormulas(plan,h,check) {
  const reader=formulaReader(plan,h);
  const live=check(h.routes.map(r=>r.when));
  return h.routes.flatMap(({to,when},i)=>{
    if (!live[i]) return [];
    return [{to,condition:{rule:reader.path(when)}}];
  });
}
