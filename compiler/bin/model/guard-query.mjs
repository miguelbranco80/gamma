// Reconstruct the source condition from lexical names, never from the
// solver's guard or its assumptions. Compare choices on inputs where
// the source tests evaluate. No claim here about reaching the handler,
// committing the selected branch or evaluating a different expression.
import { same } from "./load.mjs";
import {wordTable} from "./guard-words.mjs";
import { CoverageError } from "./decision-coverage.mjs";
import {conditions, and, bind, fields, select, sort, typeOf} from "./guard-reference.mjs";

function check(ok,reason) {
  if (!ok) throw new CoverageError("Guard translation mismatch · "+reason);
}

const ops = new Set(["+","-","*","div","abs","<","<=",">",">=","=","distinct","and","or","not","=>","ite"]);

// An assertion in the projected preamble would let the projection
// choose the inputs on which it gets checked. Permit definitions only.
export function term(text) {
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

// The scalar projection overapproximates concatenation with fresh
// results. Compare choices on the consistent interpretation of those
// results. Replace only fresh declarations with definitions. No condition
// on a program input and no assumption about what the function returns.
export function comparisonHeader(plan,rows) {
  if (!rows.some(r=>r.text)) return plan.smt+"\n";
  const inputs=new Set(plan.handlers.flatMap(h=>Object.values(h.vars)));
  const joins=new Map();
  for (const [out,left,right] of plan.joins) {
    check(/^x\d+$/.test(out) && !inputs.has(out) && !joins.has(out),"expected a fresh text result");
    check([left,right].every(x=>/^[xt]?\d+$/.test(x)),"expected plain concatenation operands");
    joins.set(out,"(appendText "+left+" "+right+")");
  }
  // Keep the projection's complete dictionary. Source-only strings
  // (e.g. an unrelated log label) need equations only in rows using
  // concatenation. Unrelated rows use the same distinct integer IDs.
  const words=new Map(plan.strings.entries());
  if (plan.sourceWords) for (const row of rows) if (row.text)
    for (const i of row.usedWords) words.set(i,plan.sourceWords[i]);
  const lines=["(declare-fun appendText (Int Int) Int)",wordTable(words)];
  const known=new Set();
  for (const line of plan.smt.trim().split("\n")) {
    const name=/^\((?:declare-const|define-fun) ([xt]\d+) /.exec(line)?.[1];
    if (joins.has(name)) {
      check(line==="(declare-const "+name+" Int)" &&
        (joins.get(name).match(/\b[xt]\d+\b/g)??[]).every(x=>known.has(x)),
        "expected an acyclic text definition");
      lines.push("(define-fun "+name+" () Int "+joins.get(name)+")");
      joins.delete(name);
    } else lines.push(line);
    known.add(name);
  }
  check(!joins.size,"missing text output");
  return lines.join("\n")+"\n";
}

// For assignments, preserve the environment at each send before
// subsequent declarations can reuse the same name.
export function sourceCases(plan,sorts,h,source,visit) {
  const {inputs,bindings,tree}=source;
  const at=(h.from?h.from+" on "+h.event:"init")+" L"+h.line;
  const shape=Object.fromEntries(inputs.map(([key,type])=>[key,type]));
  check(inputs.length===Object.keys(shape).length && same({...h.shape,...h.slots},shape) &&
    Object.keys(h.vars).length===inputs.length,"input schema at "+at);
  // Auxiliary variables can occur between handlers. Within one
  // handler all inputs form one consecutive, sorted block.
  const keys=Object.keys(shape).sort();
  const first=Number(h.vars[keys[0]]?.slice(1));
  check(h.from!==null || first===0,"initial offset at "+at);
  const vars=new Map();
  for (const [i,k] of keys.entries()) {
    const id="x"+(first+i);
    check(h.vars[k]===id && sorts.get(id)===sort(shape[k]),"input "+k+" at "+at);
    vars.set(k,{type:typeOf(shape[k]),id,safe:"true"});
  }

  const definitions=[],domain=[],errors=[];
  const define=(type,body)=>{
    const name="g"+definitions.length;
    definitions.push("(define-fun "+name+" () "+sort(type)+" "+body+")");
    return name;
  };
  const {validate,expression,actual,usedWords}=conditions(plan,define,{freshText:!!visit});
  const admitted=validate(inputs,vars);
  if (!admitted) return;
  domain.push(...admitted);
  const names=new Map();
  for (const [name,root] of bindings) bind(names,name,fields(vars,root));
  const cases=[];
  let index=0;
  function walk(node,outer,path,prior=[]) {
    const last=Object.hasOwn(node,"to");
    const env=new Map(outer);
    let calls=prior;
    if (visit) {
      calls=visit(node.steps,env,prior,{actual,define,validate});
    } else if (!last) {
      for (const step of node.steps) {
        if (step.let) {
          const values=actual(step.value,env);
          for (const [,v] of values) domain.push("(=> "+path+" "+v.safe+")");
          bind(env,step.let,values);
        } else if (step.operation && step.bind) {
          // The new attempt masks a possible previous declaration.
          bind(env,step.bind,[]);
        }
      }
    }
    if (last) {
      const route=h.routes[index++];
      check(route && same([node.line,node.to,node.entered],[route.line,route.to,route.entered]),"exit at "+at);
      errors.push("(xor "+path+" "+term(route.when)+")");
      if (visit) cases.push({node,route,env,path,calls});
      return true;
    }
    if (node.arms) {
      const subject=actual(node.subject,env);
      if (!subject.length) return false;
      for (const [,v] of subject) domain.push("(=> "+path+" "+v.safe+")");
      for (const [tag,name,arm] of node.arms) {
        const choice=select(subject,tag);
        if (!choice) return false;
        const local=new Map(env);
        if (name) bind(local,name,choice.body);
        if (!walk(arm,local,define("Bool",and(path,choice.test)),calls)) return false;
      }
      return true;
    }
    const test=expression(node.guard,env);
    if (!test) return false;
    domain.push("(=> "+path+" "+test.safe+")");
    return walk(node.yes,env,define("Bool",and(path,test.id)),calls) &&
      walk(node.no,env,define("Bool",and(path,"(not "+test.id+")")),calls);
  }
  if (!walk(tree,names,"true")) return;
  check(index===h.routes.length,"extra exit at "+at);
  return {at,definitions,domain,errors,cases,actual,define,validate,usedWords};
}

export function guardQuery(plan,sorts,h,source) {
  const result=sourceCases(plan,sorts,h,source);
  if (!result) return;
  const {at,definitions,domain,errors}=result;
  errors.push("(not "+term(h.domain)+")","(not "+term(h.valid)+")");
  const text=definitions.some(d=>d.includes("(appendText "));
  return {at,vars:h.vars,text,query:[...definitions,"(assert "+and(...domain)+")","(check-sat)",
    "(assert (or "+errors.join(" ")+"))","(check-sat)"].join("\n")+"\n"};
}
