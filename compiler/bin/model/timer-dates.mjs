// Propose one time per still-unseen handler target. A free payload slot
// can give a spurious time. Only the ordinary SQLite runs count.
import { wireKey } from "./load.mjs";
import { and, or } from "./induction-logic.mjs";
import { solve } from "./source-prefix.mjs";
import { model } from "./solver-values.mjs";

const number = n => n < 0 ? "(- " + -n + ")" : String(n);

// Bind scalar state, context and caller input to this execution. Preserve
// equality classes between strings outside the program's literal pool.
function bind(plan,h,actual) {
  const strings = [...plan.strings], parts = [];
  for (const [key,type] of Object.entries(h.shape)) {
    if (key === "now") continue;
    const value = key.split(".").reduce((v,k) => v?.[wireKey(k)],actual);
    let literal;
    if (type === "Bool" && typeof value === "boolean") literal = String(value);
    else if (type === "String" && typeof value === "string") {
      if (!strings.includes(value)) strings.push(value);
      literal = String(strings.indexOf(value));
    } else if (Number.isSafeInteger(value)) literal = number(value);
    if (literal !== undefined) parts.push("(= " + h.vars[key] + " " + literal + ")");
  }
  return and(parts);
}

export function* extraDates(plan,group,row,samples,actual,from,until,result,gaps) {
  const { explored:x,bounds } = result;
  for (const [name,op] of [["after",">"],["before","<"]]) {
    const zone = row.zones[name];
    for (const tag of zone.possible) {
      if (samples.times.some(t => t.saved === name && t.to === tag)) continue;
      for (const h of group) {
        if (x.queries >= bounds.queries) { gaps.add("time search budget"); return; }
        const now = h.vars.now;
        const guard = or(h.routes.filter(r => r.to === tag).map(r => r.when));
        const test = and([h.domain,h.valid,guard,bind(plan,h,actual),
          "(<= " + from + " " + now + " " + until + ")",
          "(" + op + " " + now + " " + number(samples.instantMs) + ")"]);
        x.queries++;
        const script = plan.smt + "(set-option :timeout 250)\n(assert " + test + ")\n(check-sat)\n";
        const status = solve(script,bounds);
        if (status === "unknown") gaps.add("time search unknown");
        if (status !== "sat") continue;
        const answer = solve(script + "(get-value (" + now + "))\n",bounds);
        if (!answer.startsWith("sat\n")) continue;
        const query = { variables:[{ id:now,type:"number",field:"now" }] };
        const t = model(query,answer.slice(4)).now;
        if (!samples.times.some(s => s.atMs === t)) yield t;
      }
    }
  }
}
