// Evidence for the queue projection in Protocol.lean. A ticket comes
// from a second reader. Proposal, evidence and delivery have separate
// sources. Infer who advanced from caller versions, never from a reply.
import { requireThat,same } from "../model/load.mjs";

const waiting = t=>!Object.hasOwn(t,"answer");
const assigned = t=>waiting(t) && t.batch !== null;

export function reaction(s) {
  const {before,after,published,rolledBack} = s;
  if (!published) return {phase:rolledBack ? "rollback" : "step",tickets:after.tickets};
  const advanced = after.owners.filter(o=>o.machine === before.binding.task &&
    before.owners.some(p=>p.id === o.id && o.version === p.version+1));
  const previous = before.tickets.filter(t=>waiting(t) && t.route[0] === advanced[0]?.id);
  requireThat(advanced.length === 1 && previous.length === 1,"Ambiguous resumed caller");
  const [transfer] = s.decisions.flatMap(d=>d.result.transfers ?? []);
  const proposed = {subject:transfer.subject,value:transfer.value};
  const resumed = {route:previous[0].route,delivered:s.nested[0].event.payload};
  return {phase:"publish",tickets:after.tickets,route:published.route,proposed,accepted:s.evidence[0],resumed};
}

// Intern by structural equality. No application identifier, payload,
// route text, or code from an archive is interpolated as Lean source.
function symbols() {
  const seen = [];
  return value=>{
    requireThat(value !== undefined,"Missing queue value");
    const id = seen.findIndex(v=>same(v,value));
    return id < 0 ? seen.push(value)-1 : id;
  };
}

export function queueInstance(index,cuts) {
  requireThat(Number.isSafeInteger(index) && index >= 0,"Invalid queue proof index");
  requireThat(cuts.at(0)?.phase === "open" && cuts.at(-1).phase === "reopen","Incomplete queue history");
  const route = symbols(),subject = symbols(),value = symbols();
  const ticket = t=>`⟨${route(t.route)}, ${subject(t.subject)}⟩`;
  const list = rows=>"["+rows.map(ticket).join(", ")+"]";
  const reply = (t,receipt,resume)=>`⟨${ticket(t)}, ${value(receipt)}, ${route(resume.route)}, ${value(resume.delivered)}⟩`;
  const states = [],proof = [],checks = [],resumes = [];
  for (const [i,cut] of cuts.entries()) {
    const {phase,tickets} = cut,prev = cuts[i-1]?.tickets;
    let steps = `(.empty s${i-1})`;
    const add = step=>{ steps = `(.push ${steps} (${step}))`; };
    if (phase === "publish") {
      const {proposed,accepted,resumed} = cut;
      requireThat(typeof accepted.ok === "boolean","Missing evidence decision");
      checks.push(`(${route(cut.route)}, ${subject(accepted.subject)}, ${value(accepted.answer)}, ${accepted.ok})`);
      resumes.push(resumed);
      const p = reply({route:cut.route,subject:proposed.subject},proposed.value,resumed);
      const tail = list(prev.filter(assigned).slice(1));
      add(`.publish _ ${p} ${tail} rfl (by decide) rfl rfl`);
    } else if (phase === "flush") {
      add(`.flush _ ${tickets.filter(assigned).length} rfl (by decide)`);
    } else {
      requireThat(["admit","step","rollback","reopen"].includes(phase) || i === 0,"Unknown queue action");
    }
    // A resumed caller may enqueue again in the very same transaction.
    if (phase === "admit" || phase === "publish") for (const t of tickets.slice(prev.length))
      add(`.enqueue _ ${ticket(t)} (by decide)`);
    const stored = tickets.filter(t=>!waiting(t));
    requireThat(stored.length === resumes.length,"Missing answer or resume observation");
    const answers = stored.map((t,j)=>reply(t,t.answer,resumes[j]));
    states.push(`def s${i} : Q := ⟨${list(tickets)}, ${list(tickets.filter(waiting))}, ${list(tickets.filter(assigned))}, [${answers.join(", ")}]⟩`);
    const txn = phase === "rollback" ? `.rollback s${i-1}` : `.commit ${steps}`;
    const proofStep = i ? `.push h${i-1} (${txn})` : ".empty initial";
    proof.push(`  have h${i} : Path (Atomic R) initial s${i} := ${proofStep}`);
  }
  const ns = "Local"+index, last = cuts.length-1;
  const names = ["observed","conserved","separate"].map(name=>ns+"."+name);
  const source = `
namespace ${ns}
open Gamma Gamma.Queue
abbrev Q := Store Nat Nat Nat
abbrev allowed : Rule Nat Nat Nat := fun t r =>
  (t.route, t.subject, r, true) ∈ ([${checks.join(", ")}] : List (Nat × Nat × Nat × Bool))
abbrev R := Step 2 allowed
${states.join("\n")}

theorem observed : Path (Atomic R) initial s${last} := by
${proof.join("\n")}
  exact h${last}
theorem conserved : Sound 2 allowed s${last} := history observed
theorem separate : (s${last}.published.map Answer.resumed ++ s${last}.waiting.map Ticket.route).Nodup :=
  once observed
end ${ns}
${names.map(n=>"#print axioms "+n).join("\n")}
`;
  return {names,source};
}
