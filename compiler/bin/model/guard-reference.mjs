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

// Named sums may use the same spelling as a built-in constructor.
// Resolve the selected slot from the declared schema before the tag.
function armKeys(schema,tag) {
  if (schema.has(".#is_"+tag)) {
    return {flag:".#is_"+tag,prefix:".#as_"+tag,positive:true};
  }
  const name=tag==="Some" || tag==="None"?"Some":tag==="Ok" || tag==="Err"?"Ok":undefined;
  if (name) return {flag:".#is"+name,prefix:".#"+tag,positive:name===tag};
}

// An absent value still has solver coordinates. Only read its
// payload, including any nested refinements, under all enclosing tags.
export function select(items,tag) {
  const scope=new Map(items);
  const keys=armKeys(scope,tag);
  if (!keys) return;
  const bit=scope.get(keys.flag);
  if (bit?.type!=="Bool") return;
  const test=keys.positive?bit.id:"(not "+bit.id+")";
  return {test,body:fields(scope,keys.prefix)};
}

export function active(scope,key) {
  const tests=[];
  for (const match of key.matchAll(/\.#(Some|Ok|Err|as_[^.]+)(?=\.|$)/g)) {
    const parent=key.slice(0,match.index),arm=match[1];
    const bit=scope.get(parent+".#is"+(arm==="Err"?"Ok":arm.replace(/^as_/,"_")));
    if (!bit) return;
    tests.push(arm==="Err"?"(not "+bit.id+")":bit.id);
  }
  return and(...tests);
}

export function conditions(plan,define,{freshText=false}={}) {
  // A source-only argument (for example a log label) need not occur
  // in a projected expression. Give it a distinct, unused equality class.
  const literals=freshText?(plan.sourceWords??[...plan.strings]):plan.strings;
  const helpers=plan.guardFunctions,usedWords=new Set();
  let work=0;
  function validate(inputs,env) {
    const tests=[],enums=new Map();
    for (const [k,type,rules,records=[]] of inputs) {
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
      for (const [root,rule] of records) {
        const present=active(env,root);
        if (!present) return;
        const local=new Map();
        bind(local,"self",fields(env,root));
        const test=expression(rule,local,null);
        if (test?.type!=="Bool") return;
        tests.push("(=> "+present+" "+and(test.safe,test.id)+")");
      }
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

  // A value is a list of relative field paths. The empty path is a
  // scalar. Keep evaluation separate from reading a particular field.
  const safety=items=>and(...new Set(items.map(([,v])=>v.safe)));
  function checked(items,...extra) {
    if (!items.length) return [];
    const ok=define("Bool",and(safety(items),...extra));
    return items.map(([path,v])=>[path,{...v,safe:ok}]);
  }
  // An unannotated let can construct one side of an Option or Result
  // before a destination supplies the other side's shape. Only pad slots
  // whose enclosing constructor is known syntactically to be inactive.
  function inactive(items,schema) {
    if (!items.length || !schema) return items;
    const available=new Map(items), result=[...items];
    for (const [key,type] of schema) if (!available.has(key)) {
      for (const m of key.matchAll(/\.#(Some|Ok|Err)(?=\.|$)/g)) {
        const flag=m[1]==="Some"?".#isSome":".#isOk";
        const bit=available.get(key.slice(0,m.index)+flag);
        if (bit?.type==="Bool" && bit.id===String(m[1]==="Err")) {
          result.push([key,value(type,type==="Bool"?"false":"0")]);
          break;
        }
      }
    }
    return result;
  }
  function choose(test,yes,no) {
    if (!test || !yes.length || !no.length) return [];
    const shape=new Map([...yes,...no].map(([key,v])=>[key,v.type]));
    yes=inactive(yes,shape);
    no=inactive(no,shape);
    if (yes.length!==no.length) return [];
    const right=new Map(no),items=[];
    const ite=(l,r)=>"(ite "+test.id+" "+l+" "+r+")";
    const safe=define("Bool",and(test.safe,ite(safety(yes),safety(no))));
    for (const [key,v] of yes) {
      const other=right.get(key);
      if (other?.type!==v.type) return [];
      items.push([key,value(v.type,define(v.type,ite(v.id,other.id)),safe)]);
    }
    return items;
  }

  function variant(tag,payload,schema) {
    // Use the declared return type to fill inactive coordinates. A
    // complete active payload must be present before adding any filler.
    const keys=armKeys(schema??new Map(),tag);
    if (!keys) return [];
    if (!schema) schema=new Map([[keys.flag,"Bool"],...payload.map(([k,v])=>[keys.prefix+k,v.type])]);
    if (!schema.has(keys.flag)) return [];
    const items=[];
    const leaves=new Map(payload);
    const {flag,prefix,positive}=keys;
    for (const [key,type] of schema) {
      if (key===flag) {
        items.push([key,value("Bool",String(positive))]);
      } else if (key===prefix || key.startsWith(prefix+".")) {
        const path=key.slice(prefix.length),v=leaves.get(path);
        if (v?.type!==type) return [];
        items.push([key,v]);
        leaves.delete(path);
      } else items.push([key,value(type,type==="Bool"?"false":"0")]);
    }
    // Constructing a tag first evaluates all of its active payload.
    // Fillers have no evaluation requirement. The selected arm of an
    // enclosing conditional still chooses which constructor must run.
    return leaves.size?[]:checked(items);
  }

  function actual(e,names,module=helpers.module,depth=0,schema) {
    if (++work>8192 || depth>48) return [];
    if (typeof e==="string") return inactive(fields(names,e),schema);
    if (Array.isArray(e)) {
      const [op,x,y,z]=e;
      const nested=(expr,env=names,shape)=>actual(expr,env,module,depth+1,shape);
      const member=key=>schema && new Map(fields(schema,key));
      if (op==="record" || op==="with") {
        const previous=op==="with"?nested(x,names,schema):[];
        if (op==="with" && !previous.length) return [];
        const members=new Map(previous);
        for (const [key,init] of op==="with"?y[1]:x) {
          const part=nested(init,names,member("."+key));
          if (!part.length) return [];
          bind(members,"."+key,part);
        }
        const result=[...members];
        // Record literals evaluate every member, including members
        // a later field selection or a record update discards.
        return checked(result,safety(previous));
      }
      if (op==="variant") {
        const keys=schema && armKeys(schema,x);
        const payload=y===null?[]:nested(y,names,keys && member(keys.prefix));
        if (y!==null && !payload.length) return [];
        return variant(x,payload,schema);
      }
      if (op==="call") return module?call(x??module,y,z,names,module,depth+1):[];
      if (op==="if") return choose(expression(x,names,module,depth+1),
        nested(y,names,schema),nested(z,names,schema));
      if (op==="block") {
        const local=new Map(names),safe=[];
        for (const [name,expr] of x) {
          const values=nested(expr,local);
          if (!values.length) return [];
          safe.push(safety(values));
          bind(local,name,values);
        }
        return checked(nested(y,local,schema),...safe);
      }
      if (op==="match") {
        const subject=nested(x);
        if (!subject.length) return [];
        let result;
        // The source type checker requires an exhaustive, disjoint
        // match. On the last remaining arm its test must hold.
        for (const [tag,name,body] of y.toReversed()) {
          const arm=select(subject,tag),local=new Map(names);
          if (!arm) return [];
          if (name) bind(local,name,arm.body);
          const current=nested(body,local,schema);
          result=result?choose(value("Bool",arm.test),current,result):current;
          if (!result.length) return [];
        }
        return checked(result,safety(subject));
      }
    }
    const v=leaf(e,names,module,depth);
    return v?[["",v]]:[];
  }

  function call(owner,name,args,outer,module,depth) {
    const defs=helpers.definitions.filter(f=>f.module===owner && f.name===name && f.params.length===args.length);
    if (defs.length!==1) return [];
    const [f]=defs,local=new Map(),safe=[];
    const shape=new Map(f.inputs.map(([k,t])=>[k,typeOf(t)]));
    for (const [i,arg] of args.entries()) {
      // A constructor used directly as an argument has the parameter's
      // declared shape. Its lexical bindings still come from the caller.
      const schema=new Map(fields(shape,"arg."+f.params[i]));
      const values=actual(arg,outer,module,depth,schema);
      if (!values.length) return [];
      safe.push(...values.map(([,v])=>v.safe));
      bind(local,f.params[i],values);
    }
    const params=new Map([...local].map(([k,v])=>["arg."+k,v]));
    if (params.size!==f.inputs.length) return [];
    const admitted=validate(f.inputs,params);
    if (!admitted) return [];
    const schema=new Map(f.result.map(([k,t])=>[k.slice("return".length),typeOf(t)]));
    const result=actual(f.body,local,owner,depth,schema);
    if (!result.length || result.length!==schema.size) return [];
    const returned=validate(f.result,new Map(result.map(([k,v])=>["return"+k,v])));
    if (!returned) return [];
    return checked(result,...safe,...admitted,...returned);
  }

  function expression(e,names,module,depth) {
    const items=actual(e,names,module,depth);
    if (items.length===1 && items[0][0]==="") return items[0][1];
  }

  function leaf(e,names,module,depth) {
    if (Number.isSafeInteger(e)) return value("Int",integer(e));
    if (typeof e==="boolean") return value("Bool",String(e));
    if (!Array.isArray(e)) return;
    const [op,x,y,z]=e;
    if (op==="literal") {
      let i=literals.indexOf(x);
      if (freshText && i<0) i=literals.push(x)-1;
      if (i>=0) {
        usedWords.add(i);
        return value("String",String(i));
      }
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
    if (op==="+" && a.type==="String" && b.type==="String") {
      // Equal operands alone do not describe text. For example, an
      // arbitrary function can collapse x+"a" and x+"b". Require each
      // evaluated source append to preserve the corresponding words.
      const id=define("String","(appendText "+a.id+" "+b.id+")");
      const word=x=>"(jointWord "+x+")";
      const inverse=x=>"(= (jointId "+word(x)+") "+x+")";
      const joined="(= "+word(id)+" (seq.++ "+word(a.id)+" "+word(b.id)+"))";
      const length=x=>"(jointLength "+x+")";
      const size="(= "+length(id)+" (+ "+length(a.id)+" "+length(b.id)+"))";
      const safe=and(a.safe,b.safe,inverse(a.id),inverse(b.id),inverse(id),joined,
        "(<= 0 "+length(a.id)+")","(<= 0 "+length(b.id)+")",size);
      return value("String",id,define("Bool",safe));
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
  return {validate,expression,actual,usedWords};
}
