// Compare the dates at a send, including branches entered by a reply.
// Never infer the business meaning of an Instant from its name or a timer.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { enforcedProgram } from "./compare-rules.mjs";
import { inductionPlan } from "./induction.mjs";
import { and, or } from "./induction-logic.mjs";
import { replayIssues } from "./issue-replay.mjs";
import { issueOrigins } from "./issue-origins.mjs";
import { timedCounts } from "./elapsed-counts.mjs";
import { dispatchWindows } from "./dispatch-windows.mjs";
import { hash, requireThat } from "./load.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";

const bounds = { ...prefixLimits,perGoal:24,assignments:32,startMs:"symbolic",preferSmallStart:true,comparisons:96,decisions:512,replays:24 };
const orders = { before:"<",at:"=",after:">" };

function inventory(plan) {
  const questions = [], sends = [];
  const handlers = Map.groupBy(plan.handlers,h => JSON.stringify([h.from,h.event]));
  for (const groupHandlers of handlers.values()) {
    const first = groupHandlers[0];
    const sites = groupHandlers.flatMap(h => h.routes.flatMap(r =>
      r.sends.filter(s => Object.hasOwn(s,"safeUntil")).map(s => ({ h,r,s }))));
    for (const [operation,group] of Map.groupBy(sites,x => x.s.operation)) {
      // A program may queue the same operation twice. Cover every
      // occurrence on every path, including conditionally executed sends.
      const row = { state:first.from,event:first.event,operation,lines:[...new Set(group.map(x => x.s.line))],relations:[] };
      sends.push(row);
      function ask(left,right) {
        requireThat(questions.length < bounds.comparisons,"Too many dispatch date comparisons");
        const field = { left,right,check:3*questions.length,status:"open",examples:{} };
        row.relations.push(field);
        questions.push({ group,row,field });
      }
      ask("now","safe_until");
      for (const [key,type] of Object.entries(first.shape)) {
        if (type !== "Instant" || !(key === "saved" || key.startsWith("saved."))) continue;
        ask("safe_until",key);
        ask("now",key);
      }
    }
  }
  return { questions,sends };
}

function compare(plan,questions,out) {
  let script = plan.smt;
  const targets = [];
  let checks = 0;
  for (const { group,row,field } of questions) {
    const { left,right } = field;
    script += "; " + [row.state,row.event,row.operation,left,"vs",right].join(" ") + "\n";
    for (const [zone,op] of Object.entries(orders)) {
      const cases = [];
      for (const [h,sites] of Map.groupBy(group,x => x.h)) {
        const goal = or(sites.map(({ r,s }) => {
          const term = key => key === "safe_until" ? s.safeUntil : h.vars[key];
          const a = term(left), b = term(right);
          // Unknown dates admit all three orders. Ignore refinements,
          // history and enforcement to cover every successful decision.
          return and([r.when,s.when,a && b ? "(" + op + " " + a + " " + b + ")" : "true"]);
        }));
        cases.push(and([h.domain,goal]));
        targets.push({ h,goal,check:checks,target:{ row,field,zone } });
      }
      const test = or(cases);
      script += isolated(test);
      requireThat(script.length <= bounds.bytes,"Dispatch date checks too large");
      checks++;
    }
  }
  const answers = solve(script,bounds).split("\n");
  requireThat(answers.length === checks && answers.every(s => ["sat","unsat","unknown"].includes(s)),
    "Incomplete dispatch date checks");
  for (const { field } of questions) {
    field.possible = Object.keys(orders).filter((_,i) => answers[field.check+i] !== "unsat");
    if (field.possible.length && field.possible.length < 3) field.status = "conditional";
  }
  const proof = { digest:hash(script),expected:answers };
  if (out) {
    proof.file = "issue-cutoffs.smt2";
    writeFileSync(join(out,proof.file),script,{ flag:"wx" });
  }
  // Look for already expired requests and extended windows first.
  const priority = ({ target:{ field:f,zone:z } }) =>
    f.right === "safe_until" && z !== "before" ? 0 : f.left === "safe_until" && z === "after" ? 1 : 2;
  // One confirmed send supplies all of a row's comparisons. Avoid
  // spending the path budget rediscovering the same forced order.
  const tried = new Set();
  const goals = targets.filter(x => answers[x.check] !== "unsat").sort((a,b) => priority(a)-priority(b))
    .filter(({ h,target:{ row,field } }) => {
      const key = JSON.stringify([row.state,row.event,row.operation,h.vars.now]);
      if (field.possible.length === 1 && tried.has(key)) return false;
      tried.add(key);
      return true;
    });
  return { proof,goals };
}

export async function issueCutoffs(compiler,file,digest,out) {
  const gaps = new Set();
  const result = { status:"unverified",bounds,
    scope:"On successful decisions queuing a dated request, compare the decision clock, dispatch cutoff and projected incoming state dates.",
    limits:"Only unsat excludes an order. Trusts the scalar translation and Z3. SQLite examples use fresh starts and hypothetical replies. Pumps use a test adapter. No policy, actual handoff guarantee or recipient outcome inferred.",
    explored:{ paths:0,satisfiable:0,assignments:0,decisions:0,replays:0,confirmed:0 },traces:[] };
  try {
    const plan = inductionPlan(compiler,file,digest);
    const { sends,questions } = inventory(plan);
    if (!sends.length) return;
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest === plan.digest,"Build changed during dispatch date analysis");
    result.program = p.info;
    result.sends = sends;
    const { proof,goals } = compare(plan,questions,out);
    result.proof = proof;
    if (p.machine.local) gaps.add("local peer needed");
    else if (goals.length) await replayIssues(compiler,file,p,plan,goals,result,gaps);
    if (result.disagreement) result.status = "disagreement";
    else {
      for (const { field } of questions)
        if (field.status === "conditional" && Object.keys(field.examples).length) field.status = "proved";
      result.status = result.traces.length ? "analyzed" : "no-replay";
      if (result.status === "analyzed") {
        result.origins = issueOrigins(plan,result,out);
        if (result.origins?.disagreement) {
          result.status = "disagreement";
          result.disagreement = result.origins.disagreement;
          return { ...result,gaps:[...gaps] };
        }
        result.windows = dispatchWindows(plan,result,out);
        Object.assign(result,timedCounts(plan,p,result));
      }
    }
  } catch (e) { result.error = e.message.slice(0,280); }
  return { ...result,gaps:[...gaps] };
}
