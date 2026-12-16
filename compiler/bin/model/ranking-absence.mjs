// What has to go missing if handlers keep committing? Work backwards.
// Try requiring a named answer to recur whenever a route does, then
// refute the conjunction of these requirements. Its negation is the
// conclusion. We assume nothing about what a provider will send.
import { and, or, invariant, holds } from "./induction-logic.mjs";
import { any } from "./ranking-graph.mjs";

const same = (e, a) => e.from === a.from && e.event === a.event;
const input = k => k === "input" || k.startsWith("input.");
const ordinary = (kind, name) => name !== "Expired" && name !== "TimedOut" &&
  !(kind === "write" && name === "UncertainCrash");

// A prerequisite on some other decision is a useful guess. We never
// assume its converse. Test the guess on *all* paths for that answer.
function candidates(model, steps) {
  const tags = new Map();
  for (const { h } of model.steps) {
    const [operation, name] = h.event?.split("::") ?? [];
    if (!name) continue;
    const op = model.operations.find(o => o.operation === operation);
    if (!op || op.kind === "local" || !ordinary(op.kind, name)) continue;
    if (!steps.some(e => e.from === h.from && e.event.startsWith(operation + "::") &&
        (!e.finite || e.finite === "service"))) continue;
    const key = h.from + ":" + h.event;
    tags.set(key, { from:h.from, operation, event:h.event, when:[] });
  }
  const options = [...tags.values()];
  for (const rule of model.rules) {
    const tag = tags.get(rule.from + ":" + rule.event);
    if (!tag || rule.excluded) continue;
    const when = rule.facts.filter(f => input(f.a) && f.op === "==" && !f.plus && !f.shift &&
      !f.a.includes("#") && (typeof f.b !== "string" || /^(saved|start)(\.|$)/.test(f.b) && !f.b.includes("#")));
    if (when.length && when.length <= 4) options.push({ ...tag, when });
  }
  return options;
}

function matches(pre, when) {
  // A missing term cannot rule a route out.
  return and(when.map(f => !pre[f.a] || typeof f.b === "string" && !pre[f.b] ? "true" : holds(pre, f)));
}

function classify(model, edges, options, check) {
  const probes = [];
  for (const a of options) {
    // Discard evidently impossible suggestions. SAT here is a search
    // hint and never establishes a possible response or execution.
    const entries = model.steps.filter(s => same(s.h, a)).map(({ h, pre, guard }) =>
      and([guard, invariant(model.states.get(h.from), pre), h.valid, matches(pre, a.when)]));
    a.probe = probes.push(or(entries)) - 1;
    a.parts = edges.filter(e => same(e, a)).map(e => {
      const test = and([e.before, matches(e.pre, a.when)]);
      const index = a.when.length ? probes.push(test) - 1 : -1;
      return { id:e.id, test, index };
    });
  }
  const answers = check(model.header, probes);
  return options.filter(a => {
    if (!answers[a.probe]) return false;
    a.include = a.parts.filter(p => p.index < 0 || answers[p.index]);
    a.exclude = a.parts.filter(p => p.index >= 0 && !answers[p.index]);
    return !a.when.length || a.exclude.length;
  });
}

function recurring(edges, { from, operation, answers }) {
  // Infinitely many handled matching answers require one recurring
  // compatible nonterminal route. Terminal decisions occur at most once.
  const replies = edges.filter(e => e.from === from && e.event.startsWith(operation + "::"));
  return "(=> " + any(replies) + " " + any(answers.flatMap(a => a.include)) + ")";
}

// Try counting these answers directly. Give each tag that can still
// reach this handler one credit, and optionally a second if a particular
// saved flag is set. An absent projection gets its worst value. Check every
// source step afresh, including initialization, stays and terminal entries.
// Summing the inequalities bounds the answers on any successful prefix.
function budgets(model, byId, measures, conditions, cases, check, obligations) {
  const probes = [];
  for (const c of cases) {
    const reply = h => h.event?.startsWith(c.operation + "::");
    const sends = r => r.sends.filter(s => s.operation === c.operation).length;
    const balance = conditions.some(a => a.kind === "reply" && a.operation === c.operation);
    const bits = measures.filter(m => m.bit && m.strict.some(({ id }) =>
      c.answers.some(a => a.include.some(p => p.id === id)))).slice(0,4);
    // A separate proof may use the protocol's nonnegative difference
    // between queued requests and handled replies. Retrying a lost reply
    // adds and spends one unit in the same step.
    const options = [{ upper:1 }, ...bits.map(m => ({ m, upper:2 }))];
    if (balance) options.push({ upper:1, replyCredit:true }, { upper:2, replyCredit:true });
    c.budgets = options.map(({ m, upper, replyCredit }) => {
      const active = new Set(replyCredit ? model.steps
        .filter(({ h, r }) => h.from !== null && !reply(h) && sends(r)).map(({ h }) => h.from) : [c.from]);
      for (const to of active) for (const { h, r } of model.steps) {
        if (r.to === to && h.from !== null) active.add(h.from);
      }
      const doubles = m && [...active].filter(tag =>
        m.covered.some(id => byId.get(id).from === tag || byId.get(id).to === tag));
      const capacity = (tag, vars, before) => {
        if (tag === null) return String(upper);
        if (!active.has(tag)) return "0";
        if (!m || !doubles.includes(tag)) return String(upper);
        if (!vars[m.field]) return before ? "1" : "2";
        const flag = m.direction === "decreasing" ? vars[m.field] : "(not " + vars[m.field] + ")";
        return "(ite " + flag + " 2 1)";
      };
      const bad = or(model.steps.map(({ h, r, pre, post, guard }) => {
        const counted = h.from === c.from && c.answers.find(a => a.event === h.event);
        const cost = counted ? "(ite " + matches(pre,counted.when) + " 1 0)" : "0";
        const issued = replyCredit ? sends(r) : 0, consumed = replyCredit && reply(h) ? 1 : 0;
        const left = "(+ " + capacity(r.to,post,false) + " " + cost + " " + issued + ")";
        const right = "(+ " + capacity(h.from,pre,true) + " " + consumed + ")";
        return and([guard, invariant(model.states.get(h.from),pre), "(> " + left + " " + right + ")"]);
      }));
      return { test:probes.push(bad) - 1, upper, active:[...active], ...(replyCredit && { replyCredit }),
        ...(m && { variable:doubles, field:m.field, extraWhen:m.direction === "decreasing" }) };
    });
  }
  const result = check(model.header, probes);
  for (const c of cases) {
    const chosen = c.budgets.find(b => !result[b.test]);
    if (!chosen) continue;
    const { test, ...budget } = chosen;
    c.budget = budget;
    obligations.push("; at most " + budget.upper + " counted answers for " + c.from + " " + c.operation +
      "\n" + probes[test]);
  }
}

export function absence(model, edges, steps, measures, conditions, graph, check, obligations) {
  const options = candidates(model, steps);
  if (!options.length) return;
  if (options.length > 32 || options.length * model.steps.length > 2048) {
    throw new Error("Too many paths and reply variants for the missing-answer search");
  }
  const variants = classify(model, edges, options, check);
  let cases = variants.map(a => ({ from:a.from, operation:a.operation, answers:[a] }));
  const test = (rows, level = "callers") => and([level, ...rows.map(c => recurring(edges,c))]);
  let remaining = 80;
  const rulesOut = rows => remaining-- > 0 && !check(graph, [test(rows)])[0];
  if (!cases.length || !rulesOut(cases)) return;

  // Prefer a whole tag to a data-specific answer. Drop unnecessary
  // requirements, then weaken each remaining one as far as we can by
  // accepting other variants too. No claim of a unique minimum.
  for (const c of cases.toReversed()) {
    const fewer = cases.filter(r => r !== c);
    if (rulesOut(fewer)) cases = fewer;
  }
  if (!cases.length) return;
  for (const c of cases) {
    for (const a of variants) {
      if (a.from !== c.from || a.operation !== c.operation || c.answers.some(x => x.event === a.event)) continue;
      c.answers.push(a);
      if (!rulesOut(cases)) c.answers.pop();
    }
  }
  const levels = ["control","rank","sequence","protocol","callers"];
  const possible = check(graph, levels.map(level => test(cases, level)));
  const level = levels.find((_, i) => !possible[i]);
  if (!level) return;
  for (const { answers } of cases) for (const a of answers) {
    if (!a.exclude.length) continue;
    obligations.push("; excluded matches for " + a.from + " " + a.event + "\n" + or(a.exclude.map(p => p.test)));
  }
  obligations.push("; recurring replies without a missing answer\n" + test(cases, level));
  budgets(model, new Map(edges.map(e => [e.id,e])), measures, conditions, cases, check, obligations);
  return { level, cases:cases.map(({ from, operation, answers, budget }) => ({ from, operation, ...(budget && { budget }),
    answers:answers.map(({ event, when, include }) => ({ event, when, compatible:include.map(x => x.id) })) })),
    scope:"If infinitely many handlers commit under this level, at least one case must hold. In that state the operation is handled infinitely often but the listed answers collectively only finitely often.",
    bounds:"Each upper bound applies on every successful prefix from initialization. A replyCredit bound also requires a separate queued request for each handled reply on that operation.",
    limit:"Only handled replies count. No service assumption, feasible schedule, successful decision, or eventual delivery is inferred." };
}
