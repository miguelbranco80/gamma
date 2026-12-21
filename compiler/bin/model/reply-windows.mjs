// A reply and the alarm can both leave the public view unchanged.
// Ask which fact the reply commits while the original alarm is active.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inductionPlan } from "./induction.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";
import { replayWindows } from "./reply-window-inputs.mjs";

const bounds = { ...prefixLimits, paths:96, perGoal:24, assignments:24,
  comparisons:768, offsets:8, decisions:384, runs:100 };
const relations = { before:"<", at:"=", after:">" };
const ordinary = name => name?.includes("::") && !/::(TimedOut|Expired|UncertainCrash)$/.test(name);

function inventory(plan, alignment) {
  const questions = [];
  for (const timer of alignment.timers) {
    const handlers = plan.handlers.filter(h => h.from === timer.state && ordinary(h.event));
    for (const [event,group] of Map.groupBy(handlers,h => h.event)) {
      const routes = group.flatMap(h => h.routes);
      const signals = [];
      // Projected options and booleans admit an explicit starting
      // condition. Avoid inactive tags inside another variant.
      if (routes.every(r => !r.entered && r.to === timer.state)) {
        const first = group[0];
        for (const [key,type] of Object.entries({ ...first.shape,...first.slots })) {
          if (type !== "Bool" || !/^saved(?:\.\w+)*(?:\.#isSome)?$/.test(key)) continue;
          if (!group.every(h => h.vars[key]) ||
              !group.some(h => h.routes.some(r => r.updates[key] && r.updates[key] !== h.vars[key]))) continue;
          const option = key.endsWith(".#isSome");
          signals.push({ key,field:key.replace(/\.#isSome$/,""),kind:option ? "option" : "bool",
            labels:option ? ["empty","filled"] : ["false","true"] });
        }
      }
      const tags = [...new Set(routes.map(r => r.to))];
      if (tags.length === 2) signals.push({ kind:"tag",labels:tags });
      for (const date of timer.fields) {
        if (date.status !== "equal" || !group.every(h => h.vars[date.name] && h.vars.now)) continue;
        for (const signal of signals) questions.push({ group,signal,
          row:{ state:timer.state,timer:timer.event,date:date.name,event,line:group[0].line,
            kind:signal.kind,field:signal.field,labels:signal.labels } });
      }
    }
  }
  return questions;
}

function outcome({ group,signal,row }, offset, op, side) {
  return or(group.map(h => {
    const date = h.vars[row.date];
    const end = offset ? "(" + (offset < 0 ? "-" : "+") + " " + date + " " + Math.abs(offset) + ")" : date;
    const test = "(" + op + " " + h.vars.now + " " + end + ")";
    const prior = signal.key ? "(not " + h.vars[signal.key] + ")" : "true";
    const paths = h.routes.map(r => {
      if (!signal.key) return r.to === row.labels[side] ? r.when : "false";
      const saved = r.updates[signal.key];
      // Unprojected writes permit both outcomes. Ignore guards and
      // refinements to include every successfully committing decision.
      return and([r.when,!saved ? "true" : side ? saved : "(not " + saved + ")"]);
    });
    return and([h.domain,prior,test,or(paths)]);
  }));
}

function prove(plan,alignment,questions,out,gaps) {
  const shifts = plan.constants.filter(n => Number.isSafeInteger(n) && n > 0 && n <= bounds.elapsedMs);
  const offsets = [...new Set([0,...shifts.slice(0,bounds.offsets).flatMap(n => [n,-n])])];
  let script = plan.smt;
  const cases = [];
  outer: for (const offset of offsets) for (const q of questions) {
    if ((cases.length+1)*6 > bounds.comparisons) { gaps.add("clock comparisons"); break outer; }
    const { row } = q;
    let lines = "; " + [row.state,row.event,row.field ?? "tag",row.date,offset].join(" ") + "\n";
    for (const op of Object.values(relations)) for (const side of [0,1]) {
      lines += isolated(outcome(q,offset,op,side));
    }
    if (script.length + lines.length > bounds.bytes) { gaps.add("clock formula size"); break outer; }
    cases.push({ q,offset });
    script += lines;
  }
  if (!cases.length) return;
  const answers = solve(script,bounds).split("\n");
  requireThat(answers.length === cases.length*6 && answers.every(a => ["sat","unsat","unknown"].includes(a)),
    "Incomplete reply window checks");
  if (answers.includes("unknown")) gaps.add("unknown");
  const rows = [];
  for (const [i,{ q:{ row },offset }] of cases.entries()) {
    if (row.zones) continue;
    const zones = {};
    for (const [j,name] of Object.keys(relations).entries()) {
      const index = 6*i + 2*j;
      const sat = answers.slice(index,index+2);
      if (sat.includes("sat") && sat.includes("unsat")) zones[name] = row.labels[sat.indexOf("sat")];
    }
    if (Object.keys(zones).length !== 3 || new Set(Object.values(zones)).size === 1) continue;
    Object.assign(row,{ offset,check:6*i,zones,status:"conditional" });
    rows.push(row);
  }
  if (!rows.length) return;
  const proof = { alignment:alignment.proof.digest,digest:hash(script),expected:answers };
  if (out) {
    proof.file = "reply-windows.smt2";
    writeFileSync(join(out,proof.file),script,{ flag:"wx" });
  }
  return { rows,proof };
}

export async function replyWindows(compiler,file,alignment,out) {
  if (alignment?.status !== "analyzed" || !alignment.timers?.some(t => t.fields.some(f => f.status === "equal"))) return;
  const gaps = new Set();
  const result = { status:"unverified",bounds,explored:{ paths:0,satisfiable:0,assignments:0,decisions:0,runs:0 },
    scope:"Fresh starts and an active aligned timer. If this reply commits, its immediate next tag or the projected field (initially empty or false) obeys the three clock cases. Conditional on successful evaluation. Trusts the scalar projection, timer alignment and Z3.",
    limits:"Only guarded SQLite replays demonstrate a live claim, an alarm order or a subsequent result. Clocks and replies are simulated. No claim about intent, priority, crash recovery or upgrades." };
  try {
    const plan = inductionPlan(compiler,file,alignment.program.digest);
    const facts = prove(plan,alignment,inventory(plan,alignment),out,gaps);
    if (!facts) return;
    Object.assign(result,facts);
    await replayWindows(compiler,file,plan,result,gaps);
    result.status = result.disagreement ? "disagreement" : "analyzed";
  } catch (e) { result.error = e.message.slice(0,240); }
  return { ...result,gaps:[...gaps] };
}
