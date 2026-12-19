// Speculative invariant discovery. No Horn answer is a proof, a concrete
// trace or a reason to restrict the decision graph. The ordinary edge
// checker must certify every returned predicate on the original model.
import { spawnSync } from "node:child_process";
import { and } from "../model/induction-logic.mjs";
import { requireThat } from "../model/load.mjs";
import { fields, sort } from "./graph.mjs";
import { goal } from "./questions.mjs";

// The plan names shared subterms once. Move just the dependencies of
// each clause inside its universal quantifier. A program's text equations
// may be forgotten here, so equality over a constructed value is weaker.
function closure(header) {
  const variables = new Map(), definitions = new Map();
  for (const line of header.split("\n")) {
    const arg = /^\(declare-const (\w+) (Int|Bool)\)$/.exec(line);
    const def = /^\(define-fun (\w+) \(\) (?:Int|Bool) (.+)\)$/.exec(line);
    if (arg) variables.set(arg[1],arg[2]);
    if (def) definitions.set(def[1],def[2]);
  }
  return term=>{
    const free = new Set(), bindings = new Map();
    function use(expr) {
      for (const name of expr.match(/\b\w+\b/g) ?? []) {
        if (variables.has(name)) free.add(name);
        if (definitions.has(name) && !bindings.has(name)) {
          const rhs = definitions.get(name);
          use(rhs);
          bindings.set(name,rhs);
        }
      }
    }
    use(term);
    const args = [...free].map(x=>`(${x} ${variables.get(x)})`);
    const lets = [...bindings].map(([id,rhs])=>`(let ((${id} ${rhs})) `).join("");
    const body = lets + term + ")".repeat(bindings.size);
    return "(assert " + (args.length ? `(forall (${args.join(" ")}) ${body})` : body) + ")\n";
  };
}

// Compute reachability predicates R_i over one program state at a time.
// Include the observer registers so the same construction can target
// history properties, even when a step both consumes and issues work.
export function clauses(model,questions,{timeout=1500}={}) {
  const { graph,header,steps } = model;
  const close = closure(header);
  // Inlining a relation can turn its definition into an existential
  // over an entire predecessor trace. Ask for state predicates instead.
  let script = `(set-logic HORN)
(set-option :fp.xform.inline_eager false)
(set-option :fp.xform.inline_linear false)
(set-option :fp.xform.slice false)
(set-option :timeout ${timeout})
`;
  const signatures = new Map();
  for (const state of graph.states.values()) {
    const name = "R" + signatures.size;
    const args = Object.entries({...graph.plan.context,...fields(state),...model.registerTypes})
      .map(([key,type])=>({key,type:sort(type)}));
    const types = args.map(a=>a.type).join(" ");
    script += `(declare-fun ${name} (${types}) Bool)\n`;
    signatures.set(state.tag,{name,args});
  }
  function rel(tag,values) {
    if (tag === null) return "true";
    const {name,args} = signatures.get(tag);
    const actual = args.map(({key})=>values[key]);
    requireThat(actual.every(x=>typeof x === "string"),"Missing relation argument for "+tag);
    return actual.length ? `(${name} ${actual.join(" ")})` : name;
  }
  for (const {id,h,r,pre,post,guard} of steps) {
    const body = and([rel(h.from,pre),guard]);
    script += "; "+id+"\n"+close(`(=> ${body} ${rel(r.to,post)})`);
  }
  for (const q of questions) for (const c of q.cases) {
    const from = rel(c.node.h.from,model.inputs.get(c.node));
    const body = and([from,goal(q,c)]);
    script += "; "+q.id+"\n"+close(`(=> ${body} false)`);
  }
  requireThat(script.length <= 4<<20,"Horn input budget exceeded");
  return {signatures,script:script+"(check-sat)\n"};
}

export function suggest(script) {
  const r = spawnSync("z3",["-in","-smt2","-model"],{encoding:"utf8",timeout:3000,maxBuffer:2<<20,input:script});
  if (r.error) throw r.error;
  const text = r.stdout.trim();
  if (!r.status && !r.stderr.trim() && /^(?:unsat|unknown)$/.test(text)) return {answer:text};
  requireThat(!r.status && !r.stderr.trim() && text.startsWith("sat\n"),
    (r.stderr || text || "Horn search failed").slice(0,240));
  return {answer:"sat",interpretation:text.slice(4).trim()};
}
