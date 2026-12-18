// Values for the source-side check have a mathematical meaning and
// a separate condition for completing evaluation. Calls evaluate actuals
// in the caller and enter a fresh scope for the function's parameters.
export const and = (...xs) => xs.length ? "(and "+xs.join(" ")+")" : "true";
const bound = (id,natural=false) =>
  "(<= "+(natural?"0":"(- 9007199254740991)")+" "+id+" 9007199254740991)";
const integer=n=>n<0?"(- "+(-n)+")":String(n);
const symbol = new Map([["==","="],["!=","distinct"],["&&","and"],["||","or"]]);
export const typeOf=t=>t==="Bool"?"Bool":t==="String"?"String":"Int";
export const sort=t=>t==="Bool"?"Bool":"Int";
const value=(type,id,safe="true")=>({type,id,safe});

export const fields=(scope,root)=>[...scope].filter(([k])=>k===root || k.startsWith(root+"."))
    .map(([k,v])=>[k.slice(root.length),v]);
export function bind(env,name,items) {
  for (const k of env.keys()) if (k===name || k.startsWith(name+".")) env.delete(k);
  for (const [path,v] of items) env.set(name+path,v);
}

// An absent value still has solver coordinates. Only read its
// payload, including any nested refinements, under all enclosing tags.
export function select(items,tag) {
  const scope=new Map(items);
  const option=tag==="Some" || tag==="None",result=tag==="Ok" || tag==="Err";
  const name=option?"Some":result?"Ok":"_"+tag;
  const bit=scope.get(".#is"+name);
  if (bit?.type!=="Bool") return;
  const test=tag==="None" || tag==="Err"?"(not "+bit.id+")":bit.id;
  return {test,body:fields(scope,".#"+(option||result?"":"as_")+tag)};
}

function active(scope,key) {
  const tests=[];
  for (const match of key.matchAll(/\.#(Some|Ok|Err|as_[^.]+)(?=\.|$)/g)) {
    const parent=key.slice(0,match.index),arm=match[1];
    const bit=scope.get(parent+".#is"+(arm==="Err"?"Ok":arm.replace(/^as_/,"_")));
    if (!bit) return;
    tests.push(arm==="Err"?"(not "+bit.id+")":bit.id);
  }
  return and(...tests);
}

export function conditions(plan,define) {
  const helpers=plan.guardFunctions;
  let work=0;
  function validate(inputs,env) {
    const tests=[],enums=new Map();
    for (const [k,type,rules] of inputs) {
      const v=env.get(k);
      if (v?.type!==typeOf(type)) return;
      const selected=active(env,k);
      if (!selected) return;
      if (k.includes(".#is_")) {
        const root=k.slice(0,k.lastIndexOf(".#is_"));
        if (!enums.has(root)) enums.set(root,[]);
        enums.get(root).push("(ite "+v.id+" 1 0)");
      }
      // Raw storage for unused numeric slots stays within the
      // primitive range. Alias restrictions only apply if present.
      if (v.type==="Int") tests.push(bound(v.id,!["Int","Instant"].includes(type)));
      for (const rule of rules) {
        // A refined alias can belong to a different module. Leave
        // calls in its predicate open until its owner is represented.
        const test=expression(rule,new Map([["self",v]]),null);
        if (!test) return;
        tests.push("(=> "+selected+" "+and(test.safe,test.id)+")");
      }
    }
    for (const [root,bits] of enums) {
      const selected=active(env,root);
      if (!selected) return;
      tests.push("(=> "+selected+" (= (+ "+bits.join(" ")+") 1))");
    }
    return tests;
  }

  function actual(expr,names,module=helpers.module,depth=0) {
    if (typeof expr==="string") return fields(names,expr);
    if (Array.isArray(expr) && expr[0]==="record") {
      const members=[];
      for (const [key,init] of expr[1]) {
        const part=actual(init,names,module,depth+1);
        if (!part.length) return [];
        for (const [path,v] of part) members.push(["."+key+path,v]);
      }
      return members;
    }
    const v=expression(expr,names,module,depth);
    return v?[["",v]]:[];
  }

  function call(owner,name,args,outer,module,depth) {
    const defs=helpers.definitions.filter(f=>f.module===owner && f.name===name && f.params.length===args.length);
    if (defs.length!==1) return;
    const [f]=defs,local=new Map(),safe=[];
    for (const [i,arg] of args.entries()) {
      const values=actual(arg,outer,module,depth);
      if (!values.length) return;
      safe.push(...values.map(([,v])=>v.safe));
      bind(local,f.params[i],values);
    }
    const params=new Map([...local].map(([k,v])=>["arg."+k,v]));
    if (params.size!==f.inputs.length) return;
    const admitted=validate(f.inputs,params);
    if (!admitted) return;
    const result=expression(f.body,local,owner,depth);
    if (!result) return;
    const returned=validate(f.result,new Map([["return",result]]));
    if (!returned) return;
    return value(result.type,result.id,define("Bool",and(...safe,...admitted,result.safe,...returned)));
  }

  function expression(e,names,module=helpers.module,depth=0) {
    if (++work>8192 || depth>48) return;
    if (Number.isSafeInteger(e)) return value("Int",integer(e));
    if (typeof e==="boolean") return value("Bool",String(e));
    if (typeof e==="string") return names.get(e);
    if (!Array.isArray(e)) return;
    const [op,x,y,z]=e;
    if (op==="call") {
      if (module) return call(x??module,y,z,names,module,depth+1);
      return;
    }
    if (op==="block") {
      const local=new Map(names),safe=[];
      for (const [name,expr] of x) {
        const values=actual(expr,local,module,depth+1);
        if (!values.length) return;
        safe.push(...values.map(([,v])=>v.safe));
        bind(local,name,values);
      }
      const v=expression(y,local,module,depth+1);
      if (v) return value(v.type,v.id,define("Bool",and(...safe,v.safe)));
      return;
    }
    if (op==="literal") {
      const i=plan.strings.indexOf(x);
      if (i>=0) return value("String",String(i));
      return;
    }
    if ((op==="==" || op==="!=") && typeof x==="string" && typeof y==="string") {
      const left=new Map(fields(names,x)),right=new Map(fields(names,y));
      if (!left.size || left.size!==right.size) return;
      const tests=[];
      for (const [name,a] of left) {
        const b=right.get(name);
        if (!b || b.type!==a.type) return;
        const selected=active(left,name);
        if (!selected) return;
        tests.push("(=> "+selected+" (= "+a.id+" "+b.id+"))");
      }
      const all=and(...tests);
      return value("Bool",define("Bool",op==="=="?all:"(not "+all+")"));
    }
    const a=expression(x,names,module,depth+1);
    if (!a) return;
    if (e.length===2 && (op==="!" || op==="-"))
      return value(a.type,define(a.type,"("+(op==="!"?"not":"-")+" "+a.id+")"),a.safe);
    const b=expression(y,names,module,depth+1);
    if (!b) return;
    if (op==="if") {
      const c=expression(z,names,module,depth+1);
      if (c) return value(b.type,define(b.type,"(ite "+a.id+" "+b.id+" "+c.id+")"),
        define("Bool",and(a.safe,"(ite "+a.id+" "+b.safe+" "+c.safe+")")));
      return;
    }
    const relation=symbol.get(op)??op;
    if (!["+","-","*","/","<","<=",">",">=","=","distinct","and","or"].includes(relation)) return;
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
  return {validate,expression,actual};
}
