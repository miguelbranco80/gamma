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
  const variables = new Map(), definitions = new Map(), functions = new Map();
  for (const line of header.split("\n")) {
    const arg = /^\(declare-const (\w+) (Int|Bool)\)$/.exec(line);
    const def = /^\(define-fun (\w+) \(\) (?:Int|Bool) (.+)\)$/.exec(line);
    const fn = /^\(declare-fun (\w+) \([^)]*\) (Int|Bool)\)$/.exec(line) ??
      /^\(define-fun (\w+) \(\(.+\)\) (Int|Bool) /.exec(line);
    if (fn) functions.set(fn[1],fn[2]);
    if (arg) variables.set(arg[1],arg[2]);
    if (def) definitions.set(def[1],def[2]);
  }
  return term=>{
    const free = new Set(), bindings = new Map(), unknowns = new Map();
    // The Horn fragment has no uninterpreted data functions. Quantify
    // their results locally, sharing identical applications in a clause.
    // This forgets congruence across distinct calls. The independent
    // implication checks retain the complete original definitions.
    function abstract(text) {
      let out = "", start = 0;
      const names = /\((\w+)\s/g;
      for (let m; (m = names.exec(text));) {
        if (!functions.has(m[1])) continue;
        let end = names.lastIndex, depth = 1;
        while (end < text.length && depth) {
          if (text[end] === "(") depth++;
          if (text[end] === ")") depth--;
          end++;
        }
        requireThat(!depth,"Incomplete function application");
        const term = text.slice(m.index,end);
        if (!unknowns.has(term)) {
          const id = "opaque"+unknowns.size;
          unknowns.set(term,id);
          variables.set(id,functions.get(m[1]));
        }
        out += text.slice(start,m.index)+unknowns.get(term);
        start = names.lastIndex = end;
      }
      return out+text.slice(start);
    }
    function use(expr) {
      for (const name of expr.match(/\b\w+\b/g) ?? []) {
        if (variables.has(name)) free.add(name);
        if (definitions.has(name) && !bindings.has(name)) {
          const rhs = abstract(definitions.get(name));
          use(rhs);
          bindings.set(name,rhs);
        }
      }
    }
    term = abstract(term);
    use(term);
    const args = [...free].map(x=>`(${x} ${variables.get(x)})`);
    const lets = [...bindings].map(([id,rhs])=>`(let ((${id} ${rhs})) `).join("");
    const body = lets + term + ")".repeat(bindings.size);
    return "(assert " + (args.length ? `(forall (${args.join(" ")}) ${body})` : body) + ")\n";
  };
}

// A relation sees precisely the durable fields and observer registers
// available at that program point. Inputs to this event stay local.
function problem(model,states,{timeout=1500}={}) {
  const { graph,header } = model;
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
  for (const [key,state] of states) {
    const name = "R" + signatures.size;
    const args = Object.entries({...graph.plan.context,...fields(state),...model.registerTypes})
      .map(([key,type])=>({key,type:sort(type)}));
    const types = args.map(a=>a.type).join(" ");
    script += `(declare-fun ${name} (${types}) Bool)\n`;
    signatures.set(key,{name,args});
  }
  function rel(tag,values) {
    if (tag === null) return "true";
    const {name,args} = signatures.get(tag);
    const actual = args.map(({key})=>values[key]);
    requireThat(actual.every(x=>typeof x === "string"),"Missing relation argument for "+tag);
    return actual.length ? `(${name} ${actual.join(" ")})` : name;
  }
  function clause(id,body,head) {
    script += "; "+id+"\n"+close(`(=> ${body} ${head})`);
  }
  function finish() {
    requireThat(script.length <= 4<<20,"Horn input budget exceeded");
    return {signatures,script:script+"(check-sat)\n"};
  }
  return {rel,clause,finish};
}

// One recursive relation per state. Infer invariants on arbitrary paths.
export function clauses(model,questions,options) {
  const {rel,clause,finish} = problem(model,model.graph.states,options);
  for (const {id,h,r,pre,post,guard} of model.steps) {
    const body = and([rel(h.from,pre),guard]);
    clause(id,body,rel(r.to,post));
  }
  for (const q of questions) for (const c of q.cases) {
    const from = rel(c.node.h.from,model.inputs.get(c.node));
    const body = and([from,goal(q,c)]);
    clause(q.id,body,"false");
  }
  return finish();
}

// One relation per cut. A solution separates the reachable prefixes
// from the suffixes that could complete this particular sequence.
export function pathClauses(model,path,options) {
  const cuts = path.slice(0,-1).map(({step},i)=>[i,model.graph.states.get(step.r.to)]);
  const {rel,clause,finish} = problem(model,cuts,options);
  for (const [i,{step,condition}] of path.entries()) {
    const before = i === 0 ? "true" : rel(i-1,step.pre);
    const after = i === path.length-1 ? "false" : rel(i,step.post);
    clause(step.id,and([before,condition]),after);
  }
  return finish();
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
