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
  let left=192;
  function emit(expr,active) {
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
    if (op==="word") {
      const [key]=args;
      valid(/^x\d+$/.test(key) && same(h.words?.get(key),expr));
      return ["string",key];
    }
    if (op==="field") {
      const [key,type]=args;
      valid(args.length===2 && typeof key==="string" && fieldType(h,key)===type && /^x\d+$/.test(h.vars[key]));
      const owner=key.split(".#Some");
      valid(owner.length===1 || active.has(owner[0]+".#isSome"));
      return [type,h.vars[key]];
    }
    if (op==="and" || op==="or") {
      const scope=new Set(active);
      valid(args.length);
      const terms=args.map(x=>{
        const [type,term]=emit(x,scope);
        valid(type==="boolean");
        activate(scope,x,op==="and");
        return term;
      });
      return ["boolean","("+op+" "+terms.join(" ")+")"];
    }
    const [a,b,c]=args;
    const [ta,x]=emit(a,active);
    if (op==="not") {
      valid(args.length===1 && ta==="boolean");
      return ["boolean","(not "+x+")"];
    }
    if (op==="ite") {
      valid(args.length===3 && ta==="boolean");
      const arm=(expr,truth)=>{
        const scope=new Set(active);
        activate(scope,a,truth);
        return emit(expr,scope);
      };
      const [ty,y]=arm(b,true),[tz,z]=arm(c,false);
      valid(ty===tz && ty!=="string");
      return [ty,"(ite "+x+" "+y+" "+z+")"];
    }
    const [tb,y]=emit(b,active);
    valid(args.length===2 && ta===tb);
    if (op==="/") {
      valid(ta==="number" && Number.isSafeInteger(b) && b>0);
      // Bind the numerator once. Inlining it three times would make
      // the query grow exponentially for nested divisions.
      return ["number","(let ((n "+x+")) (ite (< n 0) (- (div (- n) "+y+")) (div n "+y+")))"];
    }
    valid(op==="=" || op==="distinct" || ta==="number" && [...arithmetic,...comparisons].includes(op));
    return [arithmetic.includes(op) ? "number" : "boolean","("+op+" "+x+" "+y+")"];
  }
  return emit(["and",...rule],new Set())[1];
}

// Evaluate the actual values independently, including lazy conditions.
// A missing active input or unsafe intermediate never selects a branch,
// even under negation. A rule says nothing about commits on such inputs.
export function matchesRule(rule,vars) {
  const missing=Symbol();
  const integer=x=>{
    if (!Number.isSafeInteger(Number(x))) throw missing;
    return BigInt(x);
  };
  function run(expr) {
    if (!Array.isArray(expr)) return typeof expr==="number" ? integer(expr) : expr;
    const [op,a,b,c]=expr;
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
    if (op==="/") return integer(x/y);
    if (op==="=" || op==="distinct" || comparisons.includes(op))
      return {"=":x===y,distinct:x!==y,"<":x<y,">":x>y,"<=":x<=y,">=":x>=y}[op];
    throw missing;
  }
  try { return rule.every(run); }
  catch (e) { if (e!==missing) throw e; return false; }
}
