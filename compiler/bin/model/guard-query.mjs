// Reconstruct the source condition from lexical names, never from the
// solver's guard or its assumptions. Compare choices on inputs where
// the source tests evaluate. No claim here about reaching the handler,
// committing the selected branch or evaluating a different expression.
import { same } from "./load.mjs";
import { CoverageError } from "./decision-coverage.mjs";

function check(ok,reason) {
  if (!ok) throw new CoverageError("Guard translation mismatch · "+reason);
}

const and = (...xs) => xs.length ? "(and "+xs.join(" ")+")" : "true";
const bound = (id,natural=false) =>
  "(<= "+(natural?"0":"(- 9007199254740991)")+" "+id+" 9007199254740991)";
const ops = new Set(["+","-","*","div","abs","<","<=",">",">=","=","distinct","and","or","not","=>","ite"]);

// An assertion in the projected preamble would let the projection
// choose the inputs on which it gets checked. Permit definitions only.
function term(text) {
  const tokens=text.match(/\(|\)|[^()\s]+/g) ?? [];
  let i=0;
  function read() {
    const t=tokens[i++];
    if (t!=="(") return check(/^(?:true|false|[xt]?\d+)$/.test(t),"expected a scalar");
    check(ops.has(tokens[i++]),"expected a scalar operator");
    do { read(); } while (tokens[i]!==")");
    i++;
  }
  read();
  check(i===tokens.length,"extra solver input");
  return text;
}

export function declarations(plan) {
  const sorts=new Map();
  for (const line of plan.smt.trim().split("\n")) {
    const v=/^\(declare-const (x\d+) (Int|Bool)\)$/.exec(line);
    if (v) {
      check(v[1]==="x"+sorts.size,"out-of-order input");
      sorts.set(v[1],v[2]);
    } else {
      const def=/^\(define-fun t\d+ \(\) (?:Int|Bool) (.+)\)$/.exec(line);
      check(def,"expected a scalar definition");
      term(def[1]);
    }
  }
  return sorts;
}

const integer=n=>n<0?"(- "+(-n)+")":String(n);
const symbol = new Map([["==","="],["!=","distinct"],["&&","and"],["||","or"]]);
const typeOf=t=>t==="Bool"?"Bool":t==="String"?"String":"Int";
const sort=t=>t==="Bool"?"Bool":"Int";
const value=(type,id,safe="true")=>({type,id,safe});

export function guardQuery(plan,sorts,h,source) {
  const {inputs,bindings,tree}=source;
  const at=(h.from?h.from+" on "+h.event:"init")+" L"+h.line;
  const shape=Object.fromEntries(inputs.map(([key,type])=>[key,type]));
  check(inputs.length===Object.keys(shape).length && same(h.shape,shape) &&
    !Object.keys(h.slots).length && Object.keys(h.vars).length===inputs.length,"input schema at "+at);
  // Auxiliary variables can occur between handlers. Within one
  // handler all inputs form one consecutive, sorted block.
  const keys=Object.keys(shape).sort();
  const first=Number(h.vars[keys[0]]?.slice(1));
  check(h.from!==null || first===0,"initial offset at "+at);
  const vars=new Map();
  for (const [i,k] of keys.entries()) {
    const id="x"+(first+i);
    check(h.vars[k]===id && sorts.get(id)===sort(shape[k]),"input "+k+" at "+at);
    vars.set(k,value(typeOf(shape[k]),id));
  }

  const definitions=[],domain=[],errors=[];
  const define=(type,body)=>{
    const name="g"+definitions.length;
    definitions.push("(define-fun "+name+" () "+sort(type)+" "+body+")");
    return name;
  };
  function expression(e,names) {
    if (Number.isSafeInteger(e)) return value("Int",integer(e));
    if (typeof e==="boolean") return value("Bool",String(e));
    if (typeof e==="string") return names.get(e);
    if (!Array.isArray(e)) return;
    const [op,x,y,z]=e;
    if (op==="literal") {
      const i=plan.strings.indexOf(x);
      if (i>=0) return value("String",String(i));
      return;
    }
    if ((op==="==" || op==="!=") && typeof x==="string" && typeof y==="string") {
      const left=fields(names,x),right=new Map(fields(names,y));
      if (!left.length || left.length!==right.size) return;
      const tests=[];
      for (const [name,a] of left) {
        const b=right.get(name);
        if (!b || b.type!==a.type) return;
        tests.push("(= "+a.id+" "+b.id+")");
      }
      const all=and(...tests);
      return value("Bool",define("Bool",op==="=="?all:"(not "+all+")"));
    }
    const a=expression(x,names);
    if (!a) return;
    if (e.length===2 && (op==="!" || op==="-"))
      return value(a.type,define(a.type,"("+(op==="!"?"not":"-")+" "+a.id+")"),a.safe);
    const b=expression(y,names);
    if (!b) return;
    if (op==="if") {
      const c=expression(z,names);
      if (c) return value(b.type,define(b.type,"(ite "+a.id+" "+b.id+" "+c.id+")"),
        define("Bool",and(a.safe,"(ite "+a.id+" "+b.safe+" "+c.safe+")")));
      return;
    }
    const relation=symbol.get(op)??op;
    if (!ops.has(relation) && op!=="/") return;
    let rhs="("+relation+" "+a.id+" "+b.id+")";
    const needs=[a.safe,b.safe];
    if (op==="&&" || op==="||") needs[1]="(=> "+(op==="&&"?a.id:"(not "+a.id+")")+" "+b.safe+")";
    const math=["+","-","*","/"].includes(op);
    if (math && a.type!=="Int") return;
    if (op==="/") {
      // Gamma integer division truncates toward zero.
      needs.push("(distinct "+b.id+" 0)");
      const q=define("Int","(div (abs "+a.id+") (abs "+b.id+"))");
      rhs="(ite (xor (< "+a.id+" 0) (< "+b.id+" 0)) (- "+q+") "+q+")";
    }
    const type=math?"Int":"Bool";
    const id=define(type,rhs);
    if (math) needs.push(bound(id));
    return value(type,id,define("Bool",and(...needs)));
  }
  const fields=(scope,root)=>[...scope].filter(([k])=>k===root || k.startsWith(root+"."))
    .map(([k,v])=>[k.slice(root.length),v]);
  for (const [k,type,rules] of inputs) {
    const v=vars.get(k);
    if (v.type==="Int") domain.push(bound(v.id,!["Int","Instant"].includes(type)));
    for (const rule of rules) {
      const test=expression(rule,new Map([["self",v]]));
      if (!test) return;
      domain.push(test.safe,test.id);
    }
  }
  const names=new Map();
  function bind(env,name,items) {
    for (const k of env.keys()) if (k===name || k.startsWith(name+".")) env.delete(k);
    for (const [path,v] of items) env.set(name+path,v);
  }
  for (const [name,root] of bindings) bind(names,name,fields(vars,root));
  let index=0;
  function walk(node,outer,path) {
    if (!Object.hasOwn(node,"guard")) {
      const route=h.routes[index++];
      check(route && same([node.line,node.to,node.entered],[route.line,route.to,route.entered]),"exit at "+at);
      errors.push("(xor "+path+" "+term(route.when)+")");
      return true;
    }
    const env=new Map(outer);
    for (const [name,expr] of node.lets) {
      const v=expression(expr,env);
      if (v) domain.push("(=> "+path+" "+v.safe+")");
      // Unrepresented bindings still shadow earlier names.
      bind(env,name,v?[["",v]]:typeof expr==="string"?fields(env,expr):[]);
    }
    const test=expression(node.guard,env);
    if (!test) return false;
    domain.push("(=> "+path+" "+test.safe+")");
    return walk(node.yes,env,define("Bool",and(path,test.id))) &&
      walk(node.no,env,define("Bool",and(path,"(not "+test.id+")")));
  }
  if (!walk(tree,names,"true")) return;
  check(index===h.routes.length,"extra exit at "+at);
  errors.push("(not "+term(h.domain)+")","(not "+term(h.valid)+")");
  return {at,vars:h.vars,query:[...definitions,"(assert "+and(...domain)+")","(check-sat)",
    "(assert (or "+errors.join(" ")+"))","(check-sat)"].join("\n")+"\n"};
}
