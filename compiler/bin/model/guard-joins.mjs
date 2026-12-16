// An abstract append may choose any string. Instantiate a few concrete
// appends to find a replay candidate. Their equations are never in the
// universal comparison, and failure here is inconclusive.
import { model } from "./solver-values.mjs";
import { requireThat } from "./load.mjs";

export function joinedWitness(query, condition, values, solve) {
  const strings = [...query.strings];
  const atoms = new Map(strings.map((s, i) => [String(i), s]));
  const index = s => {
    if (!strings.includes(s)) strings.push(s);
    return strings.indexOf(s);
  };
  for (const { id, field, type } of query.variables) {
    if (type === "string") atoms.set(id, values[field]);
  }
  const equations = new Set();
  for (const [out, x, y] of query.joins) {
    requireThat(/^t\d+$/.test(out) && [x, y].every(t => /^[tx]?\d+$/.test(t)), "Unexpected join terms");
    if (!atoms.has(x) || !atoms.has(y)) continue;
    const a = atoms.get(x), b = atoms.get(y);
    if (a.length + b.length > 8192) return;
    atoms.set(out, a + b);
    equations.add("(= " + x + " " + index(a) + ")");
    equations.add("(= " + y + " " + index(b) + ")");
    equations.add("(= " + out + " " + index(a + b) + ")");
    equations.add("(fitsText " + x + " " + y + ")");
  }
  if (!equations.size || !query.variables.length) return;
  const basis = query.smt + "(assert (and " + condition + " " + [...equations].join(" ") + "))\n(check-sat)\n";
  if (solve(basis) !== "sat") return;
  const ids = query.variables.map(v => v.id).join(" ");
  const answer = solve(basis + "(get-value (" + ids + "))\n");
  requireThat(answer.startsWith("sat\n"), "Inconsistent joined guard witness");
  return model({ ...query, strings }, answer.slice(4));
}
