// The source report retains a compact, independently replayable archive.
// The core owns the questions, solver, trigger and conditional results.
import { assess, evaluations } from "../core/questions.mjs";
import { snapshots } from "../core/graph.mjs";
import { queries, z3 } from "../core/proof.mjs";
import { clock } from "./evaluation-limits.mjs";
import { and } from "./induction-logic.mjs";
import { queueRequirements } from "./evaluation-queues.mjs";
import { hash, requireThat } from "./load.mjs";

function safety(plan, model, out, induction) {
  if (plan.error) throw Error(plan.error);
  const standalone = model === null;
  const subject = standalone ? snapshots(plan) : model;
  const inventory = evaluations(subject,point=>point.source);
  const { header,rows:answers,work,proofs } = assess(subject,inventory);
  const checks = Object.values(proofs).reduce((n,p)=>n+p.expected.length,0);
  const terms = new Map(work.map(item=>[item.question,item]));
  const sites = inventory.map((question,i)=>{
    const { node:{ h,index:handler },index,site } = question.point;
    const { kind,label,line,text } = site;
    const { status,marginMs,text:limit } = answers[i];
    const row = { handler,index,from:h.from,event:h.event,line,kind,label,
      status:!site.safe ? "unsupported" : status==="possible" ? "open" : status };
    if (marginMs) row.marginMs = marginMs;
    if (limit) row.text = limit;
    if (!site.safe && kind === "validator")
      row.reason = "Could not model the destination rule, the selected variant or the value of this field.";
    const { before,target:failure,tooLong } = terms.get(question) ?? {};
    return { row, h, before, failure, text, tooLong };
  });
  if (!standalone) {
    const pre = new Map([...model.inputs].map(([node,input])=>[node.h,input]));
    // Numeric queue bounds cannot exclude a preceding string failure.
    queueRequirements(sites.filter(s=>!s.text),{...model,header},pre,z3);
  }

  // Replay only the reported results. In particular, no other query
  // left an unsatisfiable assertion in scope when this check started.
  const goals = [];
  for (const { row, before, failure, h, earlier, tooLong } of sites) {
    if (row.status === "unsupported" || (row.status === "open" && !earlier)) continue;
    const numeric = earlier ?? (row.status === "excluded" ? before :
      row.marginMs ? and([failure, clock(h.vars.now, row.marginMs)]) : failure);
    const bad = tooLong ? "(or " + numeric + " " + tooLong + ")" : numeric;
    const where = h.from ? h.from + " on " + h.event : "init";
    const note = earlier ? "open, requires at least " + row.requiresQueued.atLeast + " earlier " +
      row.requiresQueued.operation + " requests queued" : row.status;
    goals.push("; " + where + " L" + row.line + " " + row.label + " (" + note + ")\n" + bad);
  }
  const rows = sites.map(s => s.row);
  let proof;
  if (goals.length) {
    const premise = standalone ? "; Declared input domains only. No reachable-state assumptions.\n" :
      "; Uses the retained facts checked in induction.smt2 SHA256 " + induction + "\n";
    const inventory=hash(JSON.stringify(rows));
    const base = premise + "; Listed checks SHA256 " + inventory + "\n" + header;
    const jobs = [{ id:"checks", note:"Could one of these checks fail? Expect unsat.",
      term:"(or\n"+goals.join("\n")+"\n)" }];
    const name = standalone ? "snapshot-evaluations" : "evaluations";
    proof = queries(base,jobs,name,out,answers=>{
      requireThat(answers[0]==="unsat","Failed to certify evaluation results");
    }).proof;
    proof.inventory = inventory;
    if (!standalone) proof.requires = induction;
  }
  const count = status => rows.filter(s => s.status === status).length;
  return { status: "analyzed", proof, sites: rows, checks,
    counts: { total: rows.length, proved: count("proved"), excluded: count("excluded"),
      clockMargin: count("clock-margin"), stringMargin: count("string-margin"), open: count("open"), unsupported: count("unsupported") },
    scope: standalone ?
      "Selected view and migration expressions over the declared primitive inputs, even for unreachable snapshots." :
      "Listed scalar calculations, selected value and destination checks and entry timer arithmetic on fresh paths with validated inputs. Applies before assuming success of the current decision.",
    limits: standalone ? [
      "Each row covers one calculation and its modeled checks. An open row may use an unreachable input. No migration compatibility, final storage validation or view correctness is established.",
      "String limits apply to each input in UTF-16 code units on this Node version with sufficient memory. Concatenated contents remain arbitrary.",
    ] : [
      "A proved row covers only that expression and its modeled checks. Excluded means the overapproximation ruled out reaching the site. An open query can be spurious.",
      "A calculation can fit and still fail a destination check. Each validator row checks one active field. Missing projections and unsupported checks supply no guarantee.",
      "requiresQueued is a necessary lower bound on requests queued in earlier committed decisions of the same fresh instance. It neither establishes reachability nor counts deliveries.",
      "Clock margins require the decision clock to be at least that many milliseconds inside both safe integer limits. They are sufficient, possibly larger than necessary.",
      "A string margin bounds each string entering this expression in UTF-16 code units. It assumes the same or larger Node string limit and sufficient memory. Joined contents are arbitrary. Any reported clock margin is also required.",
      "Incomplete for record updates, variants, strings, helper bodies and unsupported expressions. No whole-program totality, views, migrations, owner rules, recipient behavior or host arithmetic.",
    ] };
}

export function evaluationReport(...args) {
  try { return safety(...args); }
  catch (e) { return { status: "unverified", error: e.message.slice(0, 280) }; }
}
