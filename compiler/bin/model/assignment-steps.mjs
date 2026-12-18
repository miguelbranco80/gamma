// Follow source statements before evaluating a destination. A declaration
// or a send can hide an earlier name. A borrow's locals end with its arm.
import {and,bind,fields,select,typeOf} from "./guard-reference.mjs";

export const shape=decl=>new Map(decl.map(([k,t])=>[k,typeOf(t)]));
export const relative=(decl,key)=>new Map(fields(decl,key));
export const safety=values=>[...new Set(values.map(([,v])=>v.safe))];

export function steps(block,names,previous,{actual,define,validate}) {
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
