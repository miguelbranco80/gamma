// A number tested before another attempt need not count requests. Check
// what the branch alone requires, what induction proves about the saved
// number, and how many matching handoffs a fresh SQLite run can reach.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inductionPlan } from "./induction.mjs";
import { and,or,numeric } from "./induction-logic.mjs";
import { hash,requireThat,same } from "./load.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { repeatLookup } from "./retry-count-run.mjs";
import { solve } from "./source-prefix.mjs";

const bounds = {questions:6,limit:16,bytes:4<<20};
const test = term=>"(push 1)\n(assert "+term+")\n(check-sat)\n(pop 1)\n";
const eligible = s=>s.loss==="TimedOut" && s.read?.readonly && s.next?.event.timerId &&
  s.follow?.kind===s.write.kind && same(s.follow.payload,s.write.payload) &&
  s.trace.length<=16 && Buffer.byteLength(JSON.stringify(s))<=32768;

function* questions(plan,facts,seeds) {
  const used = dependencies(plan.smt);
  const terminal = new Set(plan.states.filter(s=>s.terminal).map(s=>s.tag));
  for (const seed of seeds) {
    const operation = seed.write.kind, request = facts.requests.find(r=>r.operation===operation);
    const state = seed.afterLoss.state.tag, wait = seed.afterRead.state.tag, event = seed.read.kind+"::"+seed.answer;
    const before = facts.states.find(s=>s.tag===state);
    const [h,other] = plan.handlers.filter(h=>h.from===state && h.event===event);
    if (!h || other || !before || before.excluded || !request || terminal.has(wait)) continue;
    const again = h.routes.filter(r=>r.to===wait).map(r=>r.when);
    const stop = h.routes.filter(r=>terminal.has(r.to)).map(r=>r.when);
    if (!again.length || !stop.length) continue;
    for (const [field,type] of used(h,again)) {
      if (!numeric(type) || !/^saved(\.\w+)*$/.test(field)) continue;
      const maximum = before.facts.find(f=>f.a===field && f.op==="<=" && Number.isSafeInteger(f.b) &&
        Object.keys(f).length===3)?.b;
      if (!(maximum>=0 && maximum<=bounds.limit)) continue;
      const counts = request.counters.some(c=>c.state===state && c.field===field && c.shift===0);
      const row = {operation,state,event,line:h.line,wait,field,maximum,counts,upperBound:request.upperBound};
      yield {seed,row,h,again:or(again),stop:or(stop)};
    }
  }
}

// Omit the inductive invariant here. Otherwise a constant saved value
// would appear to imply every larger cutoff. Both boundary cases are
// local satisfiability checks, never evidence of reachable snapshots.
function boundary(plan,{row,h,again,stop}) {
  const x = h.vars[row.field];
  const forbidden = n=>and([h.domain,again,"(>= "+x+" "+n+")"]);
  const probes = Array.from({length:bounds.limit-1},(_,i)=>test(forbidden(i+2)));
  const answers = solve(plan.smt+probes.join(""),bounds).split("\n");
  requireThat(answers.length===probes.length && answers.every(x=>x==="sat" || x==="unsat"),
    "Incomplete retry guard search");
  const i = answers.indexOf("unsat");
  if (i<0) return;
  const n = i+2;
  if (row.counts ? row.upperBound!==n : row.maximum>=n) return;
  const local = (condition,k)=>and([h.domain,h.valid,condition,"(= "+x+" "+k+")"]);
  const script = plan.smt+"; "+row.state+" on "+row.event+" at L"+row.line+" · "+x+" = "+row.field+"\n"+
    "; Continue to "+row.wait+" just below the threshold.\n"+test(local(again,n-1))+
    "; Can that transition occur at or above the threshold?\n"+test(forbidden(n))+
    "; A terminal alternative at the threshold.\n"+test(local(stop,n));
  const expected = ["sat","unsat","sat"];
  if (!same(solve(script,bounds).split("\n"),expected)) return;
  row.limit = n;
  row.proof = {digest:hash(script),expected};
  return script;
}

export async function retryCounts(compiler,file,facts,p,fresh,seeds,out) {
  if (facts?.status!=="proved" || p.machine.local || !seeds.some(eligible)) return;
  const gaps = new Set(), rows = [];
  let tried = 0;
  try {
    requireThat(facts.digest===p.info.digest,"Different retry proof and program");
    const plan = inductionPlan(compiler,file,facts.digest);
    for (const q of questions(plan,facts,seeds.filter(eligible))) {
      const {row,seed} = q;
      if (rows.some(r=>r.operation===row.operation)) continue;
      if (tried===bounds.questions) { gaps.add("question limit"); break; }
      tried++;
      const script = boundary(plan,q);
      if (!script) continue;
      try {
        row.sample = await repeatLookup(p,fresh,seed,row);
      } catch (error) {
        if (error instanceof RequestMismatch) throw error;
        gaps.add(error.message.slice(0,120));
      }
      if (!row.sample) continue;
      if (out) {
        row.proof.file = "retry-count-"+rows.length+".smt2";
        writeFileSync(join(out,row.proof.file),script,{flag:"wx"});
      }
      rows.push(row);
    }
  } catch (error) {
    if (error instanceof RequestMismatch) throw error;
    gaps.add(error.message.slice(0,120));
  }
  if (rows.length || gaps.size) return {rows,bounds,tried,gaps:[...gaps],induction:facts.proof.digest,
    scope:"Successful fresh decisions and a necessary condition for the named transition. SQLite counts distinct adapter calls with the same payload, timeout and cutoff. Simulated replies and clocks. No intended request limit or recipient commits inferred."};
}

export function retryCountLines(counts,brief) {
  const lines = [];
  for (const row of counts?.rows ?? []) {
    const {operation,state,event,wait,field,limit,sample:{writes,values,terminal}} = row;
    const key = field.replace(/^saved\./,""), reply = event.split("::")[1];
    const elapsed = writes.at(-1).atMs-writes[0].atMs;
    const span = elapsed%1000 ? elapsed+"ms" : elapsed/1000+"s";
    const seen = new Set(values).size===1 ? values[0]+" on all "+values.length+" checks" : "observed "+values.join(", ");
    const fact = row.counts ? "At most "+limit+" queued per fresh run. "+writes.length+
      " write timeouts and "+values.length+" "+reply+" replies led to "+terminal+"." :
      writes.length+" sends in "+span+", same arguments. "+reply+" → "+wait+" (L"+row.line+") requires "+key+" < "+limit+
      " ("+seen+").";
    const line = operation+" · "+fact;
    if (brief) {
      if (line.length<=126) return [line];
      continue;
    }
    lines.push(line,"  In "+state+" on fresh runs, the field "+key+(row.counts ? " equals the number queued." :
      " is at most "+row.maximum+".")+" For "+event+" to reach "+wait+", "+key+" must be below "+limit+".",
      "  SQLite · "+writes.map(w=>"#"+w.attemptId+" at "+w.atMs+"ms").join(", ")+".");
  }
  return lines;
}
