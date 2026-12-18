// One vocabulary for state and branch facts. The independent evaluator
// checks real values and never imports the SMT encoding.
export const and = xs => xs.length ? "(and " + xs.join(" ") + ")" : "true";
export const or = xs => xs.length ? "(or " + xs.join(" ") + ")" : "false";
const number = x => x < 0 ? "(- " + -x + ")" : String(x);

export const numeric = type => ["Nat", "Int"].includes(type);
export const tagSlot = k => /\.#is(?:Some|Ok|_\w+)$/.test(k);
const value = (vars, key) => typeof key === "string" ? vars[key] : number(key);

// All SMT names and terms come from the compiler or a sequence number.
// Field and operation names are labels only. Omission of a field on a
// post-state means we cannot prove any relation using that field.
export function holds(vars, { a, op, b, c, values, shift = 0, plus }) {
  const left = value(vars, a), y = value(vars, b);
  if (left === undefined || y === undefined || (plus && !Object.hasOwn(vars, plus))) return "false";
  const x = plus ? "(+ " + left + " " + vars[plus] + ")" : left;
  if (op === "forbids") {
    if (!vars[c] || values?.length!==3 || values.some(v=>typeof v!=="boolean")) return "false";
    const match=[x,y,vars[c]].map((term,i)=>"(= "+term+" "+values[i]+")");
    return "(not "+and(match)+")";
  }
  if (op === "or") return "(or " + x + " " + y + ")";
  if (op === "orNot") return "(or (not " + x + ") (not " + y + "))";
  if (op === "implies") return "(=> " + x + " " + y + ")";
  const rhs = shift ? "(+ " + y + " " + number(shift) + ")" : y;
  return "(" + (op === "==" ? "=" : op === "!=" ? "distinct" : op) + " " + x + " " + rhs + ")";
}

export function compact(facts) {
  return facts.filter(f => !facts.some(g => {
    if (f === g || g.a !== f.a || g.plus !== f.plus || g.shift !== f.shift) return false;
    if (typeof f.b === "string" && g.b === f.b)
      return (g.op === "==" && ["<=",">="].includes(f.op)) || (g.op === "<" && ["!=","<="].includes(f.op)) ||
        (g.op === ">" && ["!=",">="].includes(f.op));
    return Number.isSafeInteger(f.b) && Number.isSafeInteger(g.b) && f.op === g.op &&
      (f.op === "<=" && f.b > g.b || f.op === ">=" && f.b < g.b);
  }));
}

export function invariant(state, vars) {
  if (!state) return "true"; // before initialization
  if (state.excluded) return "false";
  return and(state.facts.map(f => holds(vars, f)));
}
