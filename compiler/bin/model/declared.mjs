// Compare explicit owner claims independently of executable behavior.
const subject = item => item.kind + " " + item.name;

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
