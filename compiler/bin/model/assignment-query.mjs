// Compare projected assignments with the expressions in the typed source.
// Never constrain a question by the projected guard, invariant or update.
// Each coordinate is a separate question on the source path where it exists.
import { isolated } from "../core/solver.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {active,and} from "./guard-reference.mjs";
import {relative,safety,shape,steps} from "./assignment-steps.mjs";
import {sourceCases,term} from "./guard-query.mjs";

function check(ok,reason) {
  if (!ok) throw new CoverageError("Assignment translation mismatch · "+reason);
}

const timing={timeout:"timeout",safe_until:"safeUntil"};

// Index by original state and event, including straight-line handlers.
export function assignments(plan,local=false,includeEmpty=false) {
  const {guardSource,assignmentSource:src}=plan;
  check(Array.isArray(guardSource) && Array.isArray(src?.straight) &&
    Array.isArray(src?.schemas?.saved) && Array.isArray(src?.schemas?.sent),"missing source inventory");
  const sources=new Map(),saved=new Map(src.schemas.saved),sent=new Map(src.schemas.sent);
  const key=(s,h)=>JSON.stringify([s,h.event,h.line]);
  for (const row of [...guardSource,...src.straight]) {
    const k=key(row.state,row);
    check(!sources.has(k),"duplicate source at L"+row.line);
    sources.set(k,row);
  }
  const handlers=[];
  let fields=0,unlisted=0;
  for (const h of plan.handlers) {
    const k=key(h.from,h),source=sources.get(k);
    sources.delete(k);
    let count=0;
    for (const r of h.routes) {
      if (local) {
        const answers=r.localAnswers??[];
        check(Array.isArray(answers) && answers.length===r.localReplies.length,
          "missing or repeated local reply at L"+r.line);
        for (const a of answers) {
          check(a && plan.replySchema.operations.some(o=>o.mode==="local" && o.operation===a.operation) &&
            Number.isSafeInteger(a.line) && a.line>0 && Number.isSafeInteger(a.before) &&
            a.before>=0 && a.before<=r.sends.length,"unexpected local reply at L"+r.line);
          const decl=sent.get(a.operation);
          if (!decl) {unlisted++; continue;}
          check(decl.kind==="local" && decl.names.length===1,"unexpected reply operation at L"+r.line);
          if (!decl.reply) {unlisted++; continue;}
          count+=decl.fields.length+decl.reply.length;
        }
        continue;
      }
      const targets=[saved.get(r.to),...r.sends.map(s=>sent.get(s.operation)?.fields)];
      for (const target of targets) {
        if (!target) unlisted++;
        else count+=target.length;
      }
    }
    fields+=count;
    if ((count || includeEmpty) && source && !h.openGuard && !h.routes.some(r=>r.variant))
      handlers.push({h,source,saved,sent,local});
  }
  check(!sources.size,"unpaired assignment handler");
  return {fields,unlisted,handlers};
}

// A positional argument uses the next positional parameter. A named
// argument uses its label. Only an external operation has timing metadata.
function argumentsFor(send,call,decl,at) {
  check(call.emit || send?.operation===call.operation && send.line===call.line,"unexpected send at "+at);
  if (!decl) return;
  const {names,kind}=decl;
  check(kind===(call.emit?"emit":send.kind) && call.args.length===names.length,"operation at "+at);
  const args=new Map();
  let pos=0;
  for (const [label,expr] of call.args) {
    const name=label??names[pos++];
    check(names.includes(name) && !args.has(name),"parameter at "+at);
    args.set(name,expr);
  }
  return args;
}

export function assignmentQuery(plan,sorts,item,saveCase) {
  const {h,source,saved,sent,local}=item;
  const result=sourceCases(plan,sorts,h,source,steps);
  if (!result) return;
  const {at,definitions,domain,cases,actual,define,validate}=result;
  const groups=new Map(),terms=[];
  for (const [index,{node,route,env,path,calls}] of cases.entries()) {
    const where={exit:index+1,line:node.line,to:node.to};
    const needs=[],slots=[],enabled=[];
    let known=true,ordinal=0,replies=0;
    // Check the entire source computation before giving credit even to
    // one field. A failing sibling can prevent the whole commit.
    function output(args,names,decl,projected,when,call,remote=false,rename=k=>k) {
      if (!decl) {known=false;return;}
      if (!decl.length) return;
      const types=shape(decl),values=new Map();
      for (const [root,expr] of args) {
        const schema=relative(types,root);
        for (const [suffix,v] of actual(expr,names,undefined,0,schema)) values.set(root+suffix,v);
      }
      const admitted=validate(decl,values);
      if (!admitted || values.size!==types.size) {known=false;return;}
      // Remote commands validate the source timeout before any write.
      // An expired cutoff still allows a commit and is handled at pump.
      if (remote) {
        const timeout=values.get("sent.timeout");
        if (timeout?.type!=="Int") {known=false;return;}
        admitted.push("(<= 1 "+timeout.id+" 2147483647)");
      }
      needs.push("(=> "+when+" "+and(...safety([...values]),...admitted)+")");
      if (!projected) return;
      for (const [field,type] of types) {
        const value=values.get(field);
        check(value?.type===type,"wrong source type for "+field+" at "+at);
        const selected=active(values,field);
        if (!selected) {known=false;return;}
        const key=rename(field),target=projected(key);
        check(target==null || typeof target==="string","invalid term for "+key+" at "+at);
        const slot={...where,...call,field:key,represented:target!=null};
        slots.push({slot,when,selected,value,target});
      }
    }
    output([["saved",node.saved]],env,saved.get(route.to),!local && (k=>route.updates[k]),"true");
    for (const {required,call,reply,env:before,when} of calls) {
      if (reply) {
        // Check both halves on the same path. Use the original schema
        // for validation and only rename the projected coordinates.
        const issued=route.localAnswers?.[replies],guard=route.localReplies[replies++];
        const id={reply:replies,operation:reply.reply,replyLine:reply.line};
        if (local) {
          check(issued?.operation===reply.reply && issued.line===reply.line && issued.before===ordinal,
            "local reply order or operation at "+at);
          enabled.push({slot:{...where,...id,field:"presence"},when,other:term(guard)});
        }
        const decl=sent.get(reply.reply);
        if (decl?.kind!=="local" || decl.names.length!==1 || !decl.reply) {known=false;continue;}
        const [subject,answer]=reply.evaluate,root="sent."+decl.names[0];
        for (const [part,prefix,expr,schema] of [
          ["subject",root,subject,decl.fields],["answer","reply",answer,decl.reply],
        ]) {
          const rename=k=>part+k.slice(prefix.length);
          const values=local && issued[part];
          if (local) {
            const keys=new Set(schema.map(([k])=>rename(k)));
            check(values && typeof values==="object" && !Array.isArray(values) &&
              Object.keys(values).every(k=>keys.has(k)),"unexpected "+part+" field at "+at);
          }
          output([[prefix,expr]],before,schema,local && (k=>values[k]),when,id,false,rename);
        }
        continue;
      }
      if (!call) {
        if (!required) known=false;
        else needs.push(required);
        continue;
      }
      const send=call.emit?null:route.sends[ordinal++];
      const decl=sent.get(call.operation);
      const args=argumentsFor(send,call,decl,at);
      if (!args) {known=false;continue;}
      const select=k=>{
        const name=k.slice("sent.".length);
        return decl.kind!=="local" && Object.hasOwn(timing,name)?send[timing[name]]:send.fields[k];
      };
      const id={send:ordinal,operation:call.operation};
      output([...args].map(([key,e])=>["sent."+key,e]),before,decl.fields,!local && send && select,when,id,
        decl.kind==="read" || decl.kind==="write");
      if (!local && send) enabled.push({slot:{...where,...id,field:"presence"},when,other:term(send.when)});
    }
    if (local) check(replies===route.localReplies.length,"number of local replies at "+at);
    if (!known) continue;
    check(ordinal===route.sends.length,"number of sends at "+at);
    const live=define("Bool",and(path,...needs));
    // A successful assignment is normally the premise of the comparison.
    // Another analysis asks if that premise is even possible. Keep the
    // source path and the requirements for success separately.
    if (saveCase) saveCase({route,definitions,domain,path,live,
      saved:Object.fromEntries(slots.filter(s=>!s.slot.operation).map(s=>[s.slot.field,s.value.id]))});
    for (const {slot,when,other} of enabled)
      terms.push({slot,bad:define("Bool",and(live,"(xor "+when+" "+other+")"))});
    for (const {slot,when,selected,value,target} of slots) {
      const scope=and(live,when,selected);
      if (!groups.has(scope)) groups.set(scope,[]);
      groups.get(scope).push(slot);
      if (slot.represented)
        terms.push({slot,bad:define("Bool",and(scope,"(distinct "+value.id+" "+term(target)+")"))});
    }
  }
  if (!groups.size) return;
  const header=[...definitions,"(assert "+and(...domain)+")"].join("\n")+"\n";
  const tests=[...groups.keys()].map(isolated);
  const difference=terms.length?"(or "+terms.map(t=>t.bad).join(" ")+")":"false";
  const query="(assert "+difference+")\n(check-sat)\n";
  const text=definitions.some(d=>d.includes("(appendText "));
  return {at,vars:h.vars,text,header,usedWords:result.usedWords,groups:[...groups.values()],terms,tests:tests.join(""),query};
}
