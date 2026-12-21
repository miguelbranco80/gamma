import { and, or } from "../model/induction-logic.mjs";
import { checkText, clock } from "../model/evaluation-limits.mjs";
import { requireThat } from "../model/load.mjs";
import { not } from "./graph.mjs";
import { premise, queries } from "./proof.mjs";

// A case names its cut point and its own premise. Evaluation uses the
// prefix. An observation of a committed command uses the successful edge.
// Search asks for the very same trigger and polarity as the proof.
export function questions(model, extra = []) {
  const { graph, steps } = model;
  const [launch] = graph.nodes;
  const rows = [
    { id: "launch", kind: "admission", label: "legal launch", quantifier: "some",
      cases: [{ node: launch, at: launch.domain, good: "true" }] },
    { id: "start", kind: "commit", label: "initial commit", quantifier: "some",
      cases: steps.filter(s => s.node === launch).map(s => committed(s, "true")) }
  ];
  rows.push(...evaluations(model));
  for (const { tag, terminal } of graph.states.values()) if (!terminal) {
    const leave = steps.filter(s => s.h.from === tag && s.r.to !== tag);
    rows.push({ id: "exit/" + tag, kind: "exit", from: tag, label: "can leave " + tag, quantifier: "some",
      cases: leave.map(s => committed(s,"true")) });
  }
  rows.push(...extra);
  requireThat(new Set(rows.map(r => r.id)).size === rows.length, "Duplicate question");
  return rows;
}

export function evaluations(model,prefix=point=>point.at) {
  const rows = [];
  for (const point of model.graph.sites) {
    const { node, site, id } = point;
    const { from,event } = node.h;
    const { kind,label,line,safe } = site;
    rows.push({ id, kind: "evaluation", expression: kind, from, event, label, line,
      quantifier: "every", point, cases: [{ node, at:and([model.enabled.get(node),prefix(point)]), good: safe }] });
  }
  return rows;
}

export function committed(step, good, when = "true") {
  return { node: step.node, step, at: and([step.guard,when]), good };
}

export function goal(question, c) {
  return and([c.at, question.quantifier === "every" ? not(c.good) : c.good]);
}

export function describe({ cases, point, ...data }) {
  return { ...data, coverage: cases.map(c => c.step?.id ?? "handler" + c.node.index) };
}

function interpret(row, trigger, answer) {
  if (trigger === "unsat") return "excluded";
  if (answer === "unsat") return row.quantifier === "every" ? "proved" : "excluded";
  return answer === "sat" ? "possible" : "open";
}

// One trigger, one polarity and one margin search for every consumer.
// Keep the exact terms so a review can recheck a smaller certificate.
export function assess(model, inventory, out, prefix = "") {
  let header = model.header;
  for (const n of model.graph.nodes)
    header += `(define-fun pre${n.index} () Bool ${premise(model,n)})\n`;
  const jobs = [], rows = [], work = [];
  for (const question of inventory) {
    const row = { ...describe(question), status: "open" };
    rows.push(row);
    if (question.cases.some(c => c.good === null) || question.unsupported) {
      row.reason = question.unsupported ?? "The scalar projection could not express this check";
      continue;
    }
    const before = or(question.cases.map(c => and(["pre" + c.node.index, c.at])));
    const target = or(question.cases.map(c => and(["pre" + c.node.index, goal(question,c)])));
    work.push({ row, question, before, target, offset: jobs.length });
    jobs.push({ id: row.id + "/trigger", term: before }, { id: row.id + "/goal", term: target });
  }
  const { proof, answers } = queries(header, jobs, prefix+"obligations", out);
  const ms = [...new Set((model.graph.plan.constants ?? []).filter(x => Number.isSafeInteger(x) &&
    x > 0 && x < Number.MAX_SAFE_INTEGER))].sort((a,b) => a - b).slice(0,32);
  const margins = [];
  for (const item of work) {
    const { row, offset, question, before, target } = item;
    row.trigger = answers[offset];
    row.status = interpret(row, row.trigger, answers[offset+1]);
    if (row.status === "open") row.reason = "Solver returned unknown";
    if (row.status !== "possible" || !question.point) continue;
    // A sufficient clock condition must leave a satisfiable trigger.
    item.margin = margins.length;
    for (const delay of ms) {
      const limit = clock(question.point.node.h.vars.now, delay);
      margins.push({ id: row.id + "/clock/" + delay + "/trigger", term: and([before,limit]) },
        { id: row.id + "/clock/" + delay + "/goal", term: and([target,limit]) });
    }
  }
  const proofs = { obligations: proof };
  const clocks = queries(header,margins,prefix+"clock", margins.length ? out : undefined);
  if (margins.length) proofs.clock = clocks.proof;
  for (const item of work) {
    const { row, margin, question } = item;
    if (margin !== undefined) {
      const delay = ms.find((_,i) => clocks.answers[margin+2*i] === "sat" &&
        clocks.answers[margin+2*i+1] === "unsat");
      if (delay) Object.assign(row,{ status: "clock-margin", marginMs: delay });
    }
    if (question.point?.site.text) {
      item.text = question.point.site.text;
      checkText(item);
    }
  }
  return { rows, proofs, header, work };
}

export function solve(model, inventory, out, prefix = "") {
  const { rows,proofs } = assess(model,inventory,out,prefix);
  for (const row of rows) {
    if (["clock-margin","string-margin"].includes(row.status)) row.status = "conditional";
    if (row.status === "unsupported") Object.assign(row,{ status: "open", reason: "String limit unavailable" });
  }
  return { rows, proofs };
}
