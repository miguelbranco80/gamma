// Follow source statements before evaluating a destination. A declaration
// or a send can hide an earlier name. A borrow's locals end with its arm.
import {and,bind,fields,select,typeOf} from "./guard-reference.mjs";

export const shape=decl=>new Map(decl.map(([k,t])=>[k,typeOf(t)]));
export const relative=(decl,key)=>new Map(fields(decl,key));
export const safety=values=>[...new Set(values.map(([,v])=>v.safe))];

export function steps(block,names,previous,{actual,define,validate},admission=true) {
  const result=[...previous];
  // Unsupported computations cannot witness a nonempty source case.
  const need=(when,tests)=>result.push({required:tests?.length?define("Bool","(=> "+when+" "+and(...tests)+")"):null});
  function visit(statements,env,when) {
    for (const stmt of statements) {
      if (stmt.let) {
        const schema=stmt.type?relative(shape(stmt.type),"local"):undefined;
        const items=actual(stmt.value,env,undefined,0,schema);
        const checked=stmt.type===undefined?[]:stmt.type && validate(stmt.type,
          new Map(items.map(([k,v])=>["local"+k,v])));
        need(when,items.length && checked?[...safety(items),...checked]:null);
        bind(env,stmt.let,items);
      } else if (stmt.borrow) {
        const subject=actual(stmt.subject,env);
        const arm=select(subject,stmt.borrow);
        if (!arm) {need(when,null);continue;}
        need(when,safety(subject));
        const local=new Map(env);
        if (stmt.bind) bind(local,stmt.bind,arm.body);
        visit(stmt.yes,local,define("Bool",and(when,arm.test)));
        visit(stmt.no,new Map(env),define("Bool",and(when,"(not "+arm.test+")")));
      } else if (stmt.reply && admission) {
        result.push({reply:stmt,env:new Map(env),when});
      } else if (stmt.operation) {
        result.push({call:stmt,env:new Map(env),when});
        if (stmt.bind) bind(env,stmt.bind,[]);
      } else {
        for (const e of stmt.evaluate) need(when,safety(actual(e,env)));
      }
    }
  }
  visit(block,names,"true");
  return result;
}

// Only computations preceding a source guard can stop that guard from
// running. Include argument evaluation and the checks generated inline.
// Protocol validation of the whole decision happens after exit selection.
export function beforeGuard(plan,block,env,tools) {
  const prior=steps(block,env,[],tools,false);
  const needs=[];
  for (const {call,env:names,when,required} of prior) {
    if (!call) {
      if (!required) return;
      needs.push(required);
      continue;
    }
    const decl=plan.assignmentSource?.schemas?.sent?.find(([key])=>key===call.operation)?.[1];
    if (!decl?.immediate || decl.names.length!==call.args.length) return;
    const types=shape(decl.fields),seen=new Set();
    let position=0;
    for (const [label,expr] of call.args) {
      const name=label??decl.names[position++];
      if (!decl.names.includes(name) || seen.has(name)) return;
      seen.add(name);
      const root="sent."+name;
      const values=tools.actual(expr,names,undefined,0,relative(types,root));
      if (!values.length) return;
      const tests=safety(values);
      if (decl.immediate.includes(name)) {
        const fields=decl.fields.filter(([k])=>k===root || k.startsWith(root+"."));
        const valid=tools.validate(fields,new Map(values.map(([k,v])=>[root+k,v])));
        if (!valid || fields.length!==values.length) return;
        tests.push(...valid);
      }
      needs.push("(=> "+when+" "+and(...tests)+")");
    }
  }
  return and(...needs);
}
