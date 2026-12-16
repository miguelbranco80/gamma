// An open comparison can suggest a receipt or two delivery times. This
// query holds one executed prefix fixed. Only the replays count as evidence.
import { sameValue } from "../../../runtime/src/index.ts";
import { inductionPlan } from "./induction.mjs";
import { and } from "./induction-logic.mjs";
import { answer, change, replayReceipts } from "./receipt-run.mjs";
import { substitute } from "./source-inputs.mjs";
import { terminal } from "./write-observer.mjs";
import { requireThat, wireKey } from "./load.mjs";
import { input, saved, start } from "./order-formula.mjs";
import { receiptBounds, receiptEquation } from "./receipt-equation.mjs";
import { model } from "./solver-values.mjs";
import { solve } from "./source-prefix.mjs";

const eq = (x,y)=>"(= "+x+" "+y+")";
const kind = t=>t==="Bool" ? "boolean" : t==="String" ? "string" : "number";
const fresh = (strings,v)=>{
  if (typeof v==="string") {
    if (!strings.includes(v)) strings.push(v);
    return strings.indexOf(v);
  }
  if (typeof v==="boolean") return v;
  if (Number.isSafeInteger(v)) return v<0 ? "(- "+-v+")" : v;
};

function field(root,key) {
  let value = root;
  for (const k of key.split(".").slice(1)) {
    if (value===undefined) return;
    if (k==="#isSome" || k==="#isOk") return value?.tag===k.slice(3);
    if (k.startsWith("#is_")) return value?.tag===k.slice(4);
    if (k.startsWith("#as_")) {
      value = value?.tag===k.slice(4) ? value.value : undefined;
      continue;
    }
    value = k.startsWith("#") ? value?.tag===k.slice(1) ? value.value : undefined : value?.[wireKey(k)];
  }
  return value;
}

export function proposeReceipt(p,plan,q,test) {
  const {a,b,c,header,possible,different} = receiptEquation(p,plan,q);
  const {frame,write,lost,read} = test;
  const original = test.direct.input.event.payload;
  const variables = [], terms = [possible,different], same = [], strings = [...plan.strings];
  for (const [side,image] of [[a,frame],[b,frame],[c,lost.frame]]) {
    for (const [key,id] of Object.entries(side.vars)) {
      if (saved(key) || start(key)) {
        const base = saved(key) ? image.state.value : image.context;
        const v = fresh(strings,field(base,key));
        if (v!==undefined) terms.push(eq(id,v));
      }
      if (side===a && input(key)) {
        const type = kind(a.h.shape[key] ?? a.h.slots[key]);
        variables.push({id,field:key,type});
        const v = fresh(strings,field(original,key));
        if (v!==undefined) same.push(eq(id,v));
      }
    }
  }
  requireThat(variables.length<=64,"Too many receipt fields");
  const direct = a.vars.now, recovered = c.vars.now;
  variables.push({id:direct,field:"direct",type:"number"},{id:recovered,field:"recovered",type:"number"});
  terms.push(eq(b.vars.now,lost.frame.now));
  for (const [id,at,ms] of [[direct,frame.now,write.timeoutMs],[recovered,lost.frame.now,read.timeoutMs]]) {
    terms.push("(<= "+at+" "+id+")","(< "+id+" (+ "+at+" "+ms+"))");
  }
  const instant = and([eq(direct,frame.now),eq(recovered,lost.frame.now)]);
  const one = same.length ? eq("(+ "+same.map(x=>"(ite "+x+" 0 1)").join(" ")+")",1) : "false";
  // Prefer a one-field contrast, then a new receipt at the old clocks,
  // then the same receipt at different clocks. Keep arbitrary values last.
  const tests = [and([instant,one]),instant,and(same),"true"];
  const prefix = header+"\n(assert "+and(terms)+")\n";
  const answers = solve(prefix+tests.map(goal=>
    "(push 1)\n(assert "+goal+")\n(check-sat)\n(pop 1)\n").join(""),receiptBounds).split("\n");
  if (answers.length!==tests.length || !answers.includes("sat")) return;
  const chosen = tests[answers.indexOf("sat")];
  const result = solve(prefix+"(assert "+chosen+")\n(check-sat)\n(get-value ("+
    variables.map(v=>v.id).join(" ")+"))\n",receiptBounds);
  requireThat(result.startsWith("sat\n"),"No receipt proposal");
  return model({variables,strings},result.slice(4));
}

export async function searchReceipts(compiler,file,p,ordinary,tests,report,gaps,retry) {
  const rows = report.agreement.rows.filter(r=>r.status==="open" && !report.samples[r.sample].difference);
  if (!rows.length) return;
  const stats = report.search = { queries:0,proposals:0,replays:0,confirmed:0 };
  let plan;
  for (const row of rows) {
    const i = row.sample, original = tests[i], prior = report.samples[i];
    let fields;
    stats.queries++;
    try {
      plan ??= inductionPlan(compiler,file,p.info.digest,{receipts:true});
      fields = proposeReceipt(p,plan,row,original);
    } catch (e) { gaps.add(e.message.slice(0,140)); continue; }
    if (!fields) continue;
    stats.proposals++;
    const old = original.direct.input.event.payload;
    const value = substitute(old,fields,["input"]);
    const test = retry(original,value,fields.direct,fields.recovered);
    if (!test) { gaps.add("Receipt proposal did not finish both paths"); continue; }
    const ending = step=>answer(terminal(p,step.frame.state));
    const left = ending(test.direct), right = ending(test.recovered);
    if (sameValue(left,right) && (!prior.sameTerminal || sameValue(test.direct.frame.state,test.recovered.frame.state))) continue;
    const clocks = fields.direct===original.direct.input.atMs && fields.recovered===original.recovered.input.atMs;
    if (clocks && change(old,value,true) &&
        sameValue(left,ending(original.direct))!==sameValue(right,ending(original.recovered))) test.control = original;
    const sample = await replayReceipts(ordinary,test,stats);
    requireThat(!sample.sameTerminal,"Different result while replaying the proposed receipt");
    stats.confirmed++;
    const edit = clocks && change(old,value,true);
    sample.suggested = { ...(edit && {field:edit}),changedClock:!clocks };
    // Keep the first observation available alongside the new witness.
    row.initial = prior;
    report.samples[i] = sample;
  }
}
