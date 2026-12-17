// What does one committing reply handler queue or where does it stop?
// Minima propose boundaries. A second, optimization-free check covers
// every source route and the whole displayed table, including both sides
// of each cutoff. No candidate value is a reachability witness.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, holds, numeric, or } from "./induction-logic.mjs";
import { inductionPlan } from "./induction.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { solve } from "./source-prefix.mjs";

const limits = { handlers:4, routes:8, bytes:4<<20, ms:3000 };
const isInput = k => k==="input" || k.startsWith("input.");
const isStart = k => k.startsWith("start.");
const negate = x => "(not "+x+")";
const check = x => "(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const label = x => x.queue ? "queue "+x.queue : "stop at "+x.stop;
const signature = (digest,claim) => hash(JSON.stringify([digest,claim]));

// Restrict the claim to a single unconditional remote request or a
// terminal entry without requests. Never discard an inconvenient exit.
function outcome(plan,r) {
  const state = plan.states.find(s=>s.tag===r.to);
  if (!state || !r.when || r.localReplies.length) return;
  if (state.terminal && r.entered && !r.sends.length) return {stop:r.to};
  const [s,...rest] = r.sends;
  if (!state.terminal && s && !rest.length && s.when==="true" && ["read","write"].includes(s.kind))
    return {queue:s.operation};
}

function* jobs(plan) {
  const used = dependencies(plan.smt);
  for (const h of plan.handlers) {
    if (!h.event?.includes("::") || h.routes.length<2 || h.routes.length>limits.routes) continue;
    const results = h.routes.map(r=>outcome(plan,r));
    if (!results.every(Boolean) || !results.some(r=>r.queue) || !results.some(r=>r.stop)) continue;
    const fields = used(h,h.routes.map(r=>r.when));
    const names = test=>fields.filter(([,t])=>test(t)).map(([k])=>k);
    const numbers=names(numeric), flags=names(t=>t==="Bool"), ids=names(t=>t==="String");
    if (numbers.length>1 || flags.length>1 || ![0,2].includes(ids.length) ||
        fields.length!==numbers.length+flags.length+ids.length ||
        fields.some(([k])=>k.includes("#") || !(isInput(k)||isStart(k))) ||
        !fields.some(([k])=>isInput(k)) || !numbers.every(isInput)) continue;
    const tests = [];
    if (ids.length) {
      const a=ids.find(isInput), b=ids.find(isStart);
      if (!a || !b) continue;
      tests.push({a,op:"==",b});
    }
    if (flags.length) tests.push({a:flags[0],op:"==",b:true});
    const row = {state:h.from,event:h.event,tests,...(numbers.length && {measure:numbers[0]})};
    yield {h,row};
  }
}

function context(h,row,bits) {
  const conditions = [];
  for (const [i,test] of row.tests.entries()) {
    if (bits[i]===null) continue;
    const term = holds(h.vars,test);
    conditions.push(bits[i] ? term : negate(term));
  }
  return and(conditions);
}

// If two adjacent settings have the same answer for every integer,
// remove that test from this case. Certify the reduced table afresh.
function simplify(cases,size) {
  for (let i=size-1;i>=0;i--) {
    const next=[];
    for (const item of cases) {
      const other=next.find(c=>same(c.bands,item.bands) &&
        c.bits.every((b,j)=>j===i ? b!==item.bits[j] : b===item.bits[j]));
      if (other) other.bits[i]=null;
      else next.push(item);
    }
    cases=next;
  }
  return cases;
}

function suggest(plan,h,row,run) {
  const x = row.measure && h.vars[row.measure];
  let script=plan.smt;
  const cases = Array.from({length:2**row.tests.length},(_,mask)=>({
    bits:row.tests.map((_,i)=>!!(mask & (1<<i))),bands:[],
  }));
  const probes=[];
  for (const c of cases) for (const r of h.routes) {
    const test = and([h.domain,context(h,row,c.bits),r.when]);
    script+='(echo "probe")\n(push 1)\n(assert '+test+')\n'+
      (x ? "(minimize "+x+")\n(check-sat)\n(get-objectives)\n" : "(check-sat)\n")+"(pop 1)\n";
    probes.push({c,r});
  }
  const answers=run(script).split("probe\n").slice(1);
  requireThat(answers.length===probes.length,"Incomplete boundary search");
  for (const [i,{c,r}] of probes.entries()) {
    const answer=answers[i].trim();
    if (/^unsat\b/.test(answer)) continue;
    const raw=answer.match(/^sat\s+\(objectives\s+\(x\d+ (\d+|\(- \d+\))\s*\)\s*\)$/)?.[1];
    const low=x ? Number(raw?.replace(/^\(- (\d+)\)$/,"-$1")) : 0;
    requireThat(Number.isSafeInteger(low) && (x || answer==="sat"),"No integer boundary");
    c.bands.push({low,result:outcome(plan,r)});
  }
  for (const c of cases) {
    const bands=[];
    for (const {low,result} of c.bands.sort((a,b)=>a.low-b.low)) {
      if (same(bands.at(-1),result)) continue;
      if (bands.length) {
        requireThat(x && Number.isSafeInteger(low-1),"Conflicting answers");
        bands.at(-1).through=low-1;
      }
      bands.push({...result});
    }
    requireThat(bands.length,"Empty scalar context");
    c.bands=bands;
  }
  row.cases=simplify(cases,row.tests.length);
}

// A row is useful only if both kinds of answer survive the search.
// A satisfiable scalar check alone never certifies a case or a route.
function certify(plan,h,row,run) {
  const cells=[];
  let script=plan.smt+"; "+row.event+" in "+row.state+" at L"+h.line+"\n"+
    Object.entries(h.vars).map(([k,v])=>"; "+v+" = "+k+"\n").join("");
  for (const {bits,bands} of row.cases) {
    let after="true";
    for (const {through,...result} of bands) {
      const until=through===undefined ? "true" : holds(h.vars,{a:row.measure,op:"<=",b:through});
      const name="region"+cells.length;
      const test=and([context(h,row,bits),after,until]);
      script+="; "+label(result)+"\n(define-fun "+name+" () Bool "+test+")\n";
      cells.push({name,result});
      after=negate(until);
    }
  }
  requireThat(cells.some(c=>c.result.stop) && cells.some(c=>c.result.queue),"No split into request and stop");
  // Do not narrow the universal query with validators, model samples
  // or inferred state facts. Each occurrence must agree on its own.
  const count="(+ "+cells.map(c=>"(ite "+c.name+" 1 0)").join(" ")+")";
  const wrong=h.routes.map(r=>{
    const correct=cells.filter(c=>same(c.result,outcome(plan,r))).map(c=>c.name);
    return and([r.when,negate(or(correct))]);
  });
  const bad=or(["(distinct "+count+" 1)",negate(or(h.routes.map(r=>r.when))),...wrong]);
  script+="(assert "+h.domain+")\n; Nonempty scalar regions, without assuming reachability\n"+
    cells.map(c=>check(and([h.valid,c.name]))).join("")+
    "; Gap, overlap or conflicting source exit?\n"+check(bad);
  const expected=[...cells.map(()=>"sat"),"unsat"];
  requireThat(run(script)===expected.join("\n"),"Could not certify all reply regions");
  return {script,expected};
}

export function replyRegions(compiler,file,digest,out) {
  const report={status:"analyzed",limits,rows:[],
    scope:"If the named reply handler commits, these cases determine its sole new request or terminal tag.",
    assumptions:"Trusts the checked scalar projection and Z3. No claim of admission, reachability, delivery, subsequent replay, request payloads or intended behavior."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    report.digest=plan.digest;
    const end=performance.now()+limits.ms;
    const run=script=>{
      const left=Math.floor(end-performance.now());
      requireThat(left>0,"Reply region time limit");
      return solve(script,limits,left);
    };
    for (const {h,row} of jobs(plan)) {
      if (report.rows.length===limits.handlers) { report.truncated=true; break; }
      try {
        requireThat(!plan.gaps.length && h.domain && h.valid &&
          plan.handlers.filter(k=>k.from===h.from && k.event===h.event).length===1,"Incomplete reply projection");
        const claim={...row};
        suggest(plan,h,claim,run);
        const {script,expected}=certify(plan,h,claim,run);
        const proof={digest:hash(script),expected,claimDigest:signature(plan.digest,claim)};
        if (out) {
          proof.file="reply-regions-"+report.rows.length+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        report.rows.push({status:"proved",line:h.line,claim,proof});
      } catch (e) {report.rows.push({status:"open",line:h.line,...row,reason:e.message.slice(0,180)});}
    }
    if (!report.rows.length) return;
  } catch (e) {report.status="unverified"; report.error=e.message.slice(0,180);}
  return report;
}

const field = k=>k.replace(/^input\b/,"reply");
function describe(row,{bits,bands},twin) {
  const settings=[], extra=[];
  for (const [i,{a,b}] of row.tests.entries()) {
    if (twin && b===true) continue;
    if (bits[i]===null) {
      if (b!==true) extra.push("even if "+field(a)+" ≠ "+field(b));
    } else if (b===true) settings.push(field(a)+"="+bits[i]);
    else settings.push(field(a)+(bits[i] ? " = " : " ≠ ")+field(b));
  }
  const prefix=[settings.join(" and "),...extra].filter(Boolean).join(", ");
  if (bands.length===1) return (prefix ? prefix+" → " : "")+label(bands[0])+".";
  if (twin) {
    const [lo,hi]=bands, flag=row.tests.find(t=>t.b===true);
    const limit="("+lo.through+" if "+field(flag.a)+"=true, "+twin.bands[0].through+" otherwise)";
    return (prefix ? prefix+" · " : "")+field(row.measure)+" ≤ "+limit+" → "+label(lo)+". Higher → "+label(hi)+".";
  }
  const detail=bands.map((r,i)=>{
    const range=i===0 ? field(row.measure)+" ≤ "+r.through :
      i===bands.length-1 ? "Above "+bands[i-1].through : (bands[i-1].through+1)+" to "+r.through;
    return range+" → "+label(r)+".";
  });
  return (prefix ? prefix+" · " : "")+detail.join(" ");
}

// Combine two cutoffs only when the other conditions and both outcomes
// coincide. Keep the original two cases for long names or the full text.
function summarize(row,short) {
  const i=row.tests.findIndex(t=>t.b===true);
  const pending=row.cases.toSorted((a,b)=>a.bands.length-b.bands.length), lines=[];
  while (pending.length) {
    const c=pending.shift();
    if (short && i>=0 && c.bits[i]!==null && c.bands.length===2) {
      const j=pending.findIndex(p=>same(p.bits,c.bits.with(i,!c.bits[i])) &&
        same(p.bands.map(label),c.bands.map(label)));
      if (j>=0) {
        const line=c.bits[i] ? describe(row,c,pending[j]) : describe(row,pending[j],c);
        if (line.length<=126) {
          lines.push(line);
          pending.splice(j,1);
          continue;
        }
      }
    }
    lines.push(describe(row,c));
  }
  return lines;
}

// Keep each table together. A blank or shortened last case could turn
// a conditional claim into a misleading rule about all replies.
export function replyRegionLines(report,digest,room=Infinity) {
  if (!digest || report?.digest!==digest || report.status!=="analyzed") return [];
  const lines=[];
  for (const {status,claim,proof} of report.rows) {
    if (status!=="proved" || !proof?.digest || !claim?.cases?.length ||
        proof.claimDigest!==signature(digest,claim) ||
        !same(proof.expected,[...claim.cases.flatMap(c=>c.bands.map(()=>"sat")),"unsat"])) continue;
    const title=(room===Infinity ? "" : "Proved · ")+"If "+claim.event+" commits in "+claim.state;
    const group=summarize(claim,room!==Infinity);
    if (title.length+group[0].length+2<=126) group[0]=title+", "+group[0];
    else group.unshift(title);
    if (room!==Infinity) {
      if (group.length<=room && group.every(s=>s.length<=126)) return group;
    } else lines.push(...group);
  }
  return lines;
}
