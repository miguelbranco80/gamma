// Instantiate an existing checked exchange in a decision. A closed
// predicate is a question. It never changes the decision's guard.
import { and } from "../model/induction-logic.mjs";
import { requireThat, wireKey } from "../model/load.mjs";
import { present } from "./text.mjs";
import { collect } from "./observe.mjs";

export function project(values,source,target) {
  const named = {};
  for (const [key,value] of Object.entries(values)) {
    if (key !== source && !key.startsWith(source+".")) continue;
    const field = [target,...key.split(".").slice(source.split(".").length)
      .map(k=>k.startsWith("#") ? k : wireKey(k))].join(".");
    requireThat(!Object.hasOwn(named,field),"Ambiguous wire field " + field);
    named[field] = value;
  }
  return named;
}

const scalar = type => ({string:"String",boolean:"Bool",number:"Int"})[type];

// The outer simultaneous let ensures that an operand named x3 in the
// worker can safely initialize x0 in the other program's predicate.
// Absent or inactive scalar fields are arbitrary, never filled with 0.
export function apply(p,values,strings,fresh) {
  const args = p.inputs.map(({id,field,type}) =>
    "(" + id + " " + (values[field] ?? fresh(scalar(type))) + ")");
  const dictionary = new Set([...strings,...p.strings]);
  const words = [...dictionary];
  for (const [i,literal] of p.strings.entries())
    args.push("(lit" + i + " " + words.indexOf(literal) + ")");
  let prefix = args.length ? "(let ("+args.join(" ")+") " : "";
  for (const [name,expr] of p.bindings) prefix += "(let (("+name+" "+expr+")) ";
  const suffix = ")".repeat(p.bindings.length + (args.length ? 1 : 0));
  return term=>prefix+term+suffix;
}

export function declaration(plan,operation,reply=null) {
  const entries = plan.exchanges.entries.filter(e=>e.operation === operation && e.reply === reply);
  requireThat(entries.length === 1,"Expected one exchange for " + operation);
  const [e] = entries;
  if (e.predicate) requireThat(JSON.stringify(e.names) === JSON.stringify(e.predicate.rules.map(r=>r.name)),
    "Changed rule inventory for " + operation);
  return e;
}

// Rule n runs only if earlier rules in the same phase accepted. The
// expression's definedness and its business decision are both required.
export function guards(entry,scope="send") {
  const { operation,reply,names,predicate:p,reason } = entry;
  // A service controls its reply. Gamma controls whether its own rule
  // can evaluate on an admitted request and a well-typed reply.
  const defined = scope === "receive";
  const descriptions = names.map((name,i)=>({
    id:scope+"/"+operation+"/"+name, kind:defined ? "replyCalculation" : "enforce",
    quantifier:"every", label:defined ? "can evaluate "+name : name,
    operation, reply, line:p?.rules[i].line, unsupported:reason
  }));
  function check(when,values,strings,fresh,available="true") {
    if (!p) return descriptions.map(d=>({id:d.id,when,good:null}));
    const bind = apply(p,values,strings,fresh);
    const prior = reply ? [present(p),p.request] : [present(p)];
    if (defined) {
      // Quantify over every compatible queue snapshot as well. Fields
      // absent from this send use the fresh operands in apply().
      requireThat(reply && p.typed,"Missing typed reply domain for "+operation);
      prior.push(p.typed);
    }
    return p.rules.map(({safe,accepts},i)=>{
      const condition = and([when,bind(and(prior))]);
      const success = and([safe,accepts]);
      prior.push(success);
      if (defined) return {id:descriptions[i].id,when:condition,good:bind(safe)};
      // A missing prerequisite can make every individual implication
      // vacuous. A search for publication also needs the prerequisites.
      const permit = i === p.rules.length-1 ? "(=> "+when+" "+and([available,bind(and(prior))])+")" : undefined;
      return { id:descriptions[i].id,when:condition,good:and([available,bind(success)]),permit };
    });
  }
  return { descriptions,check };
}

// Queue-sourced rules are evaluated at the post-transfer prefix by the
// batch observer. Other request rules need only this step's operands.
export function requests(graph) {
  const { plan } = graph;
  const entries = new Map();
  const remote = new Set(plan.replySchema.operations.filter(o=>o.mode!=="local").map(o=>o.operation));
  for (const {r} of graph.edges) for (const s of r.sends) {
    if (s.kind === "emit" || entries.has(s.operation)) continue;
    const e = declaration(plan,s.operation);
    const checks = !e.predicate?.queue && e.names.length ? [guards(e)] : [];
    if (remote.has(s.operation)) for (const row of plan.exchanges.entries) {
      if (row.operation!==s.operation || !row.reply || !row.names.length) continue;
      checks.push(guards(declaration(plan,s.operation,row.reply),"receive"));
    }
    entries.set(s.operation,checks);
  }
  const descriptions = [...entries.values()].flat().flatMap(g=>g.descriptions);
  return {
    registers:{},facts:()=>[],questions:model=>collect(model,descriptions),
    move({r},pre,fresh) {
      const observations = [];
      for (const s of r.sends) {
        const checks = entries.get(s.operation);
        if (!checks?.length) continue;
        const args = { ...project(pre,"start","context"),...project(s.fields,"sent","request") };
        for (const g of checks) observations.push(...g.check(s.when,args,plan.strings,fresh));
      }
      return { updates:{},observations };
    }
  };
}
