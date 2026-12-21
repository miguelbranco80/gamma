// Compare embedded requirements separately from executable decisions.
// The model from --automatic deliberately ignores these declarations.
// Keep multiplicity, including repeated names on prose assumptions.
import { requireThat, same } from "./load.mjs";

const prefix = new Map([["invariant", "Inv_"], ["liveness", "Live_"], ["witness", "Reach_"]]);
const subject = item => item.kind + " " + item.name;

export function declared(check, name, file, automatic) {
  if (automatic?.omittedContractItems === 0) return;
  const previous = name === "previous";
  const args = previous ? [file, "--inventory"] : [file];
  const r = check(name + "Contract", "__review-declared", args);
  if (["invalid", "unverified"].includes(r.status)) return r;
  requireThat(previous ? r.status === "inventory" : ["bounded", "counterexample", "no-claims"].includes(r.status),
    "Unexpected declaration check status");
  requireThat(r.policy === null && r.outcomes === null && r.items.every(row =>
    (prefix.has(row.kind) || row.kind === "fair" || row.kind === "assumes") &&
    typeof row.name === "string" && typeof row.body === "string" && Number.isInteger(row.line)),
    "Unexpected declaration inventory");
  if (automatic) requireThat(automatic.omittedContractItems === r.items.length + r.runtimeChecks.length &&
    automatic.omittedRuntimeRules === r.runtimeChecks.length, "Declaration counts changed during review");

  const expected = r.items.filter(i => prefix.has(i.kind)).map(i => prefix.get(i.kind) + i.name);
  const checked = [...r.claims, ...r.witnesses].map(c => c.name);
  requireThat(same(expected.sort(), checked.sort()) && r.assumptions.length + checked.length === r.items.length,
    "Incomplete declaration report");
  if (!previous) {
    requireThat((r.status === "no-claims") === !expected.length, "Missing declaration check");
    if (r.status === "bounded") requireThat(r.claims.every(c => c.status === "bounded") &&
      r.witnesses.every(w => w.status === "reached"), "Incomplete bounded check");
  }
  return r;
}

export function declarationChanges(previous, current) {
  const changes = [];
  const old = Map.groupBy(previous?.items ?? [], subject);
  const now = Map.groupBy(current?.items ?? [], subject);
  for (const key of new Set([...old.keys(), ...now.keys()])) {
    const candidates = Map.groupBy(now.get(key) ?? [], i => i.body);
    const lost = (old.get(key) ?? []).filter(i => !candidates.get(i.body)?.pop());
    const added = [...candidates.values()].flat();
    for (let n = 0; n < Math.max(lost.length, added.length); n++) {
      const before = lost[n], after = added[n];
      const change = !before ? "added" : !after ? "removed" : "changed";
      const label = before ?? after;
      const what = label.kind === "fair" || label.kind === "assumes" ? "Assumption" : "Requirement";
      changes.push({ kind: "declaration-" + change, basis: "declaration", subject: key,
        text: what + " " + change + (before ? " (previous L" + before.line + ")" : ""),
        lines: after ? [after.line] : [], before, after });
    }
  }
  return changes;
}

// Compare the actual scope and expression. Moving a declaration down
// the file does not change what the programmer asked to prove.
export function commitDeclarations(report) {
  const clean = x=>Array.isArray(x) ? x.slice(Number.isInteger(x[0]) ? 1 : 0).map(clean) : x;
  return { items:(report.commitChecks ?? []).map(({name,line,from,event,to,expr})=>({
    kind:"check",name,line,body:JSON.stringify([from,event,to,clean(expr)])
  })) };
}
