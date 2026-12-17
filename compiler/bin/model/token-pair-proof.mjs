// An immediate write has a record argument and a separate scalar. Ask
// whether equal records force equal scalars, even when the inputs differ.
// Names never suggest a key, a permission, or a business rule.
import { and, or } from "./induction-logic.mjs";
import { requireThat, same, wireKey } from "./load.mjs";
import { model } from "./solver-values.mjs";
import { substitute } from "./source-inputs.mjs";
import { rename } from "./source-prefix.mjs";

const eq = (x,y)=>"(= "+x+" "+y+")";
const test = term=>"(push 1)\n(assert "+term+")\n(check-sat)\n(pop 1)\n";
const path = k=>k.split(".").slice(1).map(wireKey);
const read = (record,k)=>path(k).reduce((v,x)=>v?.[x],record);
const input = k=>k==="input" || k.startsWith("input.");
const kind = t=>t==="Bool" ? "boolean" : t==="String" ? "string" : "number";

export function* questions(plan,rows,key,bounds,gaps) {
  for (const [group,row] of rows.entries()) {
    if (!row.direct || row.later || row.reason) continue;
    const seed = row.example ?? row.pairs?.[0]?.before;
    const handlers = plan.handlers.filter(h=>h.from===row.receivedIn && h.event===row.event);
    if (!seed || handlers.length!==1) continue;
    const [h] = handlers;
    const fields = Object.keys(h.shape).filter(k=>!k.includes("#"));
    if (!fields.some(input) || !fields.some(k=>k.startsWith("start.") && path(k)[0]!==key)) continue;
    const sites = h.routes.flatMap(r=>r.sends.filter(s=>s.operation===row.operation).map(s=>({r,s})));
    const shape = sites[0]?.s.shape;
    if (!shape || sites.some(({s})=>s.kind!=="write" || !same(shape,s.shape))) continue;
    const keys = Object.keys(shape).filter(k=>k.startsWith("sent.") && !k.includes("#"));
    if (!keys.some(k=>path(k).length>1)) continue;
    if (sites.length>bounds.sites || keys.length+fields.length>bounds.fields) { gaps.add("fields or sites"); continue; }
    if (new Set(keys.map(k=>path(k).join("."))).size!==keys.length) { gaps.add("ambiguous fields"); continue; }
    // Omitting an unsupported record projection weakens the antecedent.
    // A solver proof is then stronger. An example always compares the
    // complete payload, including unmodeled strings and optional fields.
    const known = keys.filter(k=>sites.every(({s})=>s.fields[k]!==undefined));
    const records = known.filter(k=>path(k).length>1);
    if (!records.length) { gaps.add("no record projections"); continue; }
    const scalars = known.filter(k=>path(k).length===1);
    // Also try the reverse question on keyed services. Keep a direct
    // copy of the same reply and vary a launch field inside a record.
    const copy = (k,allowed)=>sites.every(({s})=>fields.some(f=>allowed(f) && h.vars[f]===s.fields[k]));
    const reply = key && row.source==="reply" && scalars.find(k=>copy(k,input));
    const nested = reply ? records.filter(k=>copy(k,f=>f.startsWith("start.") && path(f)[0]!==key)) : [];
    for (const field of [...scalars,...nested]) {
      const {event,receivedIn,operation} = row;
      yield {row,h,sites,shape,known,records,field,seed,claim:{group,event,receivedIn,operation,
        field:field.slice(5),records:[...new Set(records.map(k=>k.split(".")[1]))],key,
        ...(nested.includes(field) && {fixedReply:reply.slice(5)})}};
    }
  }
}

// Allow every direct issuing site on either side. No observed prefix,
// key, invariant, saved value, clock or matching input narrows the proof.
export function relation(plan,{h,sites,shape,known,records,field,seed,claim}) {
  const strings = [...plan.strings];
  function literal(v,t) {
    requireThat(typeof v===kind(t),"Missing scalar in the SQLite example");
    if (typeof v==="string") {
      if (!strings.includes(v)) strings.push(v);
      return strings.indexOf(v);
    }
    if (typeof v==="boolean") return v;
    requireThat(Number.isSafeInteger(v),"Invalid scalar in the SQLite example");
    return v<0 ? "(- "+(-v)+")" : v;
  }
  const output = (k,i)=>"y"+i+"_"+known.indexOf(k);
  function side(i) {
    const names = known.map(k=>"; "+output(k,i)+" = "+k+"\n(declare-const "+output(k,i)+" "+
      (shape[k]==="Bool" ? "Bool" : "Int")+")\n").join("");
    const choices = sites.map(({r,s})=>and([r.when,s.when,...known.map(k=>eq(output(k,i),s.fields[k]))]));
    return rename(plan.smt,i)+names+"(assert "+rename(and([h.domain,or(choices)]),i)+")\n";
  }
  const left = side(0);
  const match = (write,k,i)=>eq(output(k,i),literal(read(write.payload,k),shape[k]));

  // Change one launch field and at most one field on the actual
  // triggering input. Never edit a key, earlier answer or clock. Saved
  // state in this local query may be unreachable, so replay from init.
  function propose(ask,hold,changeStart=true) {
    const start = [], answer = [], variables = [];
    const terms = [rename(h.valid,0),eq(rename(h.vars.now,0),seed.write.atMs)];
    for (const [k,t] of Object.entries(h.shape)) {
      if (k.includes("#") || (!input(k) && !k.startsWith("start."))) continue;
      const id = rename(h.vars[k],0), value = read(input(k) ? seed.answer.payload : seed.inputs[0].init,k);
      const fixed = eq(id,literal(value,t));
      if (!input(k) && path(k)[0]===claim.key) terms.push(fixed);
      else (input(k) ? answer : start).push("(ite "+fixed+" 0 1)");
      variables.push({id,field:k,type:kind(t)});
    }
    terms.push(eq("(+ "+start.join(" ")+")",Number(changeStart)),eq("(+ "+answer.join(" ")+")",claim.fixedReply ? 0 : 1));
    for (const k of known) {
      const fixed = match(seed.write,k,0);
      if (k===field) terms.push("(not "+fixed+")");
      else if (hold || !records.includes(k)) terms.push(fixed);
    }
    const prefix = left+"(assert "+and(terms)+")\n";
    // Prefer a new string to reusing a ticket ID or an unrelated literal.
    const fresh = (claim.fixedReply || !changeStart) && shape[field]==="String" && "(>= "+output(field,0)+" "+strings.length+")";
    const useFresh = fresh && ask(prefix+test(fresh))==="sat";
    const script = prefix+(useFresh ? "(assert "+fresh+")\n" : "")+"(check-sat)\n";
    if (!useFresh && ask(script)!=="sat") return;
    const result = ask(script+"(get-value ("+variables.map(v=>v.id).join(" ")+"))\n");
    requireThat(result.startsWith("sat\n"),"Could not reproduce a proposed change");
    const values = model({variables,strings},result.slice(4));
    const inputs = structuredClone(seed.inputs);
    inputs[0].init = substitute(inputs[0].init,values,["start"]);
    inputs.at(-1).event.payload = substitute(seed.answer.payload,values,["input"]);
    return inputs;
  }
  // To compare one component of a record, hold only the other
  // projected components equal. Neither the containing record, the
  // scalar permit, nor a common launch is a premise in this proof.
  const header = "; Build "+plan.digest+"\n; "+h.from+" on "+h.event+" -> "+claim.operation+
    " L"+sites.map(x=>x.s.line).join(",")+"\n"+left+side(1);
  const others=records.filter(k=>k!==field);
  const different=held=>and([...held.map(k=>eq(output(k,0),output(k,1))),
    "(distinct "+output(field,0)+" "+output(field,1)+")"]);
  function support(ask) {
    if (!claim.fixedReply || others.length<2 || others.length>16) return others;
    // Try dropping each premise separately. Removing all the redundant
    // ones together may be invalid, e.g. two identical copies of an ID.
    const attempts=others.map(k=>test(different(others.filter(v=>v!==k))));
    const answers=ask(header+attempts.join("")).split("\n");
    requireThat(answers.length===others.length,"Missing comparison answers");
    const subset=others.filter((_,i)=>answers[i]!=="unsat");
    return subset.length>0 && subset.length<others.length &&
      ask(header+test(different(subset)))==="unsat" ? subset : others;
  }
  function certify(ask,a,b,held) {
    requireThat(held.length && held.every(k=>others.includes(k)) && !held.includes(field),
      "The comparison must leave its target free");
    // Require both observed output tuples to fit, with distinct target
    // values, then remove them entirely before checking the implication.
    const examples = and([a,b].flatMap((run,i)=>known.map(k=>match(run.write,k,i))));
    const script = header+"; Observed outputs\n"+test(examples)+
      (claim.fixedReply ? "; Same "+held.join(", ")+", different " : "; Same records, different ")+field+"?\n"+test(different(held));
    const expected = ["sat","unsat"];
    requireThat(ask(script)===expected.join("\n"),"Could not certify the record implication");
    return {script,expected};
  }
  return {query:header+test(different(others)),propose,support,certify};
}
