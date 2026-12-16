// Necessary conditions for a fresh start under executable request rules.
// Each candidate launch keeps its own sends and each send its own guard
// inputs. Only immutable context may be carried to a later decision.
import { starts } from "./decision-model.mjs";
import { launch } from "./guard-at-source.mjs";
import { guardCoverage } from "./guard-evidence.mjs";
import { guardPlan } from "./guard-provenance.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { rename } from "./source-prefix.mjs";
import { cells,guardTerms } from "./guard-terms.mjs";
import { program } from "./upgrade-store.mjs";

const equal = (x,y) => "(= "+x+" "+y+")";
const limits = { arguments:24, instances:32, literals:128, bytes:1<<20 };

function instance(query, send, context, strings, index) {
  // The compiler uses a separate numbering of both terms and text
  // literals for each guard. No names are shared with snapshot queries.
  const local = term => rename(term,"g"+index)
    .replace(/\b(oldTyped|oldAccepts|newAccepts)\b/g, name=>name+"_"+index);
  const fields=new Map([...cells("request",send.shape,send.fields),...context]);
  const part=guardTerms(query,fields,strings,limits.literals,local);
  return {...part,condition:"(=> "+send.when+" "+part.condition+")"};
}

export async function initialGuards(compiler,file,plan,p) {
  requireThat(p.info.digest===plan.digest,"Different launch and decision builds");
  if (!p.info.enforcements || p.machine.local) return;
  const handlers = plan.handlers.filter(h=>h.from===null);
  requireThat(handlers.length===1 && handlers[0].routes.length,"Missing startup routes");
  const start = handlers[0];
  const guarded = new Set(p.layout.rules.filter(r=>!r.reply && !r.from).map(r=>r.operation));
  if (!start.routes.some(r=>r.sends.some(s=>guarded.has(s.operation)))) return;
  const raw = guardPlan(compiler,[file,file]);
  requireThat(hash(raw.before)===plan.digest && raw.before===raw.after,"Different launch rule build");
  guardCoverage([p,p],raw.checks);
  // Extend the decision numbering once, across *all* rules. Otherwise
  // two unrelated guard-only literals could receive the same number.
  const strings = [...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...raw.checks.flatMap(c=>c.query?.strings??[])])];
  const context = cells("context",plan.context,start.vars);
  const sites = [], alternatives = [];
  let header = "";
  for (const r of start.routes) {
    const tests = [r.when];
    for (const send of r.sends) {
      if (!guarded.has(send.operation)) continue;
      const {operation,line} = send;
      const target = raw.checks.find(t=>t.operation===operation && t.reply===null);
      const q = target?.query;
      if (!q || q.queue || q.joins?.length) continue;
      requireThat(send.kind===(target.readonly ? "read" : "write"),"Changed startup send");
      requireThat(sites.length<limits.instances,"Too many guarded startup sends");
      const part = instance(q,send,context,strings,sites.length);
      header += "; "+operation+" at line "+line+"\n"+part.header;
      requireThat(header.length<=limits.bytes,"Startup guard budget exhausted");
      tests.push(part.condition);
      sites.push({operation,line,linked:part.linked});
    }
    // Include every route, including a path that issues no command.
    alternatives.push(and(tests));
  }
  if (!sites.length) return;
  // An executable positive control in a second build. An entirely
  // blocked launch must never turn into a useful safety result.
  const fresh = await program(compiler,file,p);
  let sample;
  for (const input of starts([p],limits)) {
    const accepted = launch(p,fresh,input);
    if (!accepted?.operations) continue;
    sample ??= accepted;
    if (accepted.operations.some(op=>sites.some(s=>s.operation===op))) { sample=accepted; break; }
  }
  requireThat(sample,"No confirmed launch with guards enabled");
  const necessary = and([start.domain,start.valid,or(alternatives)]);
  const link = h => and(Object.keys(plan.context).filter(k=>start.vars[k] && h.vars[k])
    .map(k=>equal(start.vars[k],h.vars[k])));
  return { header:header+"(assert "+necessary+")\n", link, strings,
    evidence:{sites,sample,routes:start.routes.length,limits} };
}
