// Turn a proposed formula back into typed terms using only this handler's
// variables. A number is never an ordinal for a String outside this pass.
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";

const integer=n=>n<0 ? "(- "+(-n)+")" : String(n);
const arithmetic=["+","-","*","/"];
const comparisons=["<",">","<=",">="];
const valid=ok=>requireThat(ok,"Invalid or unsupported decision formula");

export function fieldType(h,key) {
  valid(/^(?:now|(?:input|saved|start)(?:\.\w+)*(?:\.#(?:isSome|Some(?:\.\w+)*))?)$/.test(key));
  const name=h.shape[key] ?? h.slots[key];
  if (name==="String") return "string";
  if (name==="Bool") return "boolean";
  valid(["Int","Nat","Duration","Instant"].includes(name));
  return "number";
}

function activate(active,test,truth) {
  if (test[0]==="field" && truth && test[1].endsWith(".#isSome")) active.add(test[1]);
  if (test[0]==="not") activate(active,test[1],!truth);
  if (test[0]===(truth ? "and" : "or")) for (const t of test.slice(1)) activate(active,t,truth);
}

export function ruleTerm(h,rule,strings) {
  return expressionTerm(h,["and",...rule],strings)[1];
}

// A computed output needs extra checks. Collect any missing payload or
// unsafe intermediate on the paths where the expression would use it.
// A condition still requires a syntactically guarded optional read.
export function expressionTerm(h,expression,strings,errors,{textChoice=false,bindings}={}) {
  let left=192;
  function emit(expr,active,path) {
    function ensure(test) {
      const bad="(not "+test+")";
      errors.push(path.length ? "(and "+path.join(" ")+" "+bad+")" : bad);
    }
    function number(term) {
      if (errors) ensure("(<= (- 9007199254740991) "+term+" 9007199254740991)");
      return ["number",term];
    }
    valid(--left>=0);
    if (typeof expr==="boolean") return ["boolean",String(expr)];
    if (typeof expr==="string") {
      const i=strings.indexOf(expr);
      valid(i>=0);
      return ["string",String(i)];
    }
    if (Number.isSafeInteger(expr)) return ["number",integer(expr)];
    valid(Array.isArray(expr));
    const [op,...args]=expr;
    if (op==="ref") {
      valid(args.length===1 && bindings?.has(args[0]));
      return bindings.get(args[0]);
    }
    if (op==="word") {
      const [key]=args;
      valid(/^x\d+$/.test(key) && same(h.words?.get(key),expr));
      return ["string",key];
    }
    if (op==="field") {
      const [key,type]=args;
      valid(args.length===2 && typeof key==="string" && fieldType(h,key)===type && /^x\d+$/.test(h.vars[key]));
      const owner=key.split(".#Some");
      if (owner.length>1) {
        const marker=owner[0]+".#isSome";
        valid(h.slots[marker]==="Bool" && /^x\d+$/.test(h.vars[marker]));
        if (errors) ensure(h.vars[marker]);
        else valid(active.has(marker));
      }
      return [type,h.vars[key]];
    }
    if (op==="and" || op==="or") {
      const scope=new Set(active);
      valid(args.length);
      const terms=[], prior=[...path];
      for (const x of args) {
        const [type,term]=emit(x,scope,prior);
        valid(type==="boolean");
        activate(scope,x,op==="and");
        terms.push(term);
        if (errors) prior.push(op==="and" ? term : "(not "+term+")");
      }
      return ["boolean","("+op+" "+terms.join(" ")+")"];
    }
    const [a,b,c]=args;
    const [ta,x]=emit(a,active,path);
    if (op==="not") {
      valid(args.length===1 && ta==="boolean");
      return ["boolean","(not "+x+")"];
    }
    if (op==="ite") {
      valid(args.length===3 && ta==="boolean");
      const arm=(expr,truth)=>{
        const scope=new Set(active);
        activate(scope,a,truth);
        return emit(expr,scope,errors ? [...path,truth ? x : "(not "+x+")"] : path);
      };
      const [ty,y]=arm(b,true),[tz,z]=arm(c,false);
      valid(ty===tz && (ty!=="string" || textChoice));
      return [ty,"(ite "+x+" "+y+" "+z+")"];
    }
    const [tb,y]=emit(b,active,path);
    valid(args.length===2 && ta===tb);
    if (op==="/") {
      // A remote output equation can divide by a computed value only
      // with a nonzero proof on each path where it is evaluated.
      if (errors && h.event?.includes("::") && Array.isArray(b)) {
        valid(ta==="number");
        ensure("(distinct "+y+" 0)");
        return number("(let ((n "+x+") (d "+y+")) (let ((q (div (abs n) (abs d)))) "+
          "(ite (= (< n 0) (< d 0)) q (- q))))");
      }
      valid(ta==="number" && Number.isSafeInteger(b) && b>0);
      // Bind the numerator once. Inlining it three times would make
      // the query grow exponentially for nested divisions.
      return number("(let ((n "+x+")) (ite (< n 0) (- (div (- n) "+y+")) (div n "+y+")))");
    }
    valid(op==="=" || op==="distinct" || ta==="number" && [...arithmetic,...comparisons].includes(op));
    const term="("+op+" "+x+" "+y+")";
    return arithmetic.includes(op) ? number(term) : ["boolean",term];
  }
  return emit(expression,new Set(),[]);
}

// Evaluate the actual values independently, including lazy conditions.
// A missing active input or unsafe intermediate never selects a branch,
// even under negation. A rule says nothing about commits on such inputs.
export function matchesRule(rule,vars) {
  return evaluate(["and",...rule],vars)===true;
}

export function evaluate(expression,vars,bindings) {
  const missing=Symbol();
  const integer=x=>{
    if (!Number.isSafeInteger(Number(x))) throw missing;
    return BigInt(x);
  };
  function run(expr) {
    if (!Array.isArray(expr)) return typeof expr==="number" ? integer(expr) : expr;
    const [op,a,b,c]=expr;
    if (op==="ref") {
      if (!bindings?.has(a)) throw missing;
      const v=bindings.get(a);
      return typeof v==="number" ? integer(v) : v;
    }
    if (op==="field") {
      const value=observed(vars,a);
      if (typeof value!==b) throw missing;
      return b==="number" ? integer(value) : value;
    }
    if (op==="word") return b.map(run).join("");
    if (op==="and") return expr.slice(1).every(run);
    if (op==="or") return expr.slice(1).some(run);
    if (op==="not") return !run(a);
    if (op==="ite") return run(a) ? run(b) : run(c);
    const x=run(a),y=run(b);
    if (op==="+") return integer(x+y);
    if (op==="-") return integer(x-y);
    if (op==="*") return integer(x*y);
    if (op==="/") {
      if (y===0n) throw missing;
      return integer(x/y);
    }
    if (op==="=" || op==="distinct" || comparisons.includes(op))
      return {"=":x===y,distinct:x!==y,"<":x<y,">":x>y,"<=":x<=y,">=":x>=y}[op];
    throw missing;
  }
  try {
    const result=run(expression);
    return typeof result==="bigint" ? Number(result) : result;
  } catch (e) { if (e!==missing) throw e; }
}
