// The only substitutions into Lean are natural numbers and fixed syntax.
// The operation and action names stay in the separate graph.json index.
function rankTree(r, lo = 0, hi = r.length) {
  if (r.slice(lo, hi).every(v => v === r[lo])) return String(r[lo]);
  const mid = Math.floor((lo + hi) / 2);
  return "(if s < " + mid + " then " + rankTree(r, lo, mid) + " else " + rankTree(r, mid, hi) + ")";
}

export function render(template, g, checked) {
  const labels = [...new Set(g.edges.map(e => e.label))].sort();
  const names = ops => "[" + ops.map(name => g.operations.indexOf(name)).join(", ") + "]";
  const arc = e => "⟨" + [e.src, e.dst, labels.indexOf(e.label), names(e.sends)].join(", ") + "⟩";
  const defs = [
    "def initial : Nat := " + g.starts[0].at,
    "def initialIssues : List Nat := " + names(g.starts[0].sends),
    "def starts : List (Nat × List Nat) := [" + g.starts.map((s, i) => i === 0 ?
      "(initial, initialIssues)" : "(" + s.at + ", " + names(s.sends) + ")").join(", ") + "]",
    "def edges : List Arc := [\n  " + g.edges.map(arc).join(",\n  ") + "]",
  ];
  const proofs = [];
  const requests = checked.map(({ operation, kind, maxSends, remaining, steps, cycle }) => {
    const op = g.operations.indexOf(operation);
    const name = "request" + op;
    const statement = (step, n) => "Walk " + op + " " + step.at + " " + n;
    const first = g.starts.findIndex(s => s.at === steps[0].at);
    const start = "  have h0 : " + statement(steps[0], steps[0].count) +
      " := .start (s := " + steps[0].at + ") (calls := " + names(g.starts[first].sends) +
      ") (selected (es := starts) " + first + " rfl)";
    const path = (lo, hi, pumping = false) => {
      for (let i = lo + 1; i <= hi; i++) {
        const step = steps[i], member = "(selected " + step.id + " rfl)";
        const count = pumping ? "(n + " + (step.count - steps[lo].count) + ")" : step.count;
        const prev = pumping && i === lo + 1 ? "prev" : "h" + (i - 1);
        proofs.push((pumping ? "    " : "  ") + "have h" + i + " : " + statement(step, count) +
          " := .step (e := " + arc(g.edges[step.id]) + ") " + prev + " " + member);
      }
    };
    const last = steps.length - 1;
    let proved;
    if (maxSends !== null) {
      const rank = name + "Rank";
      proved = [name + "Bound", name + "Tight"];
      const body = rankTree(remaining);
      proofs.push("def " + rank + " (" + (body.includes("s <") ? "s" : "_") + " : Nat) : Nat := " + body,
        "theorem " + proved[0] + " {s n : Nat} (path : Walk " + op + " s n) : n ≤ " + maxSends + " := by",
        "  have base : starts.all (coversStart " + op + " " + rank + " " + maxSends + ") = true := by decide",
        "  have ok : edges.all (covers " + op + " " + rank + ") = true := by decide",
        "  exact Nat.le_trans (Nat.le_add_right n (" + rank + " s)) (budget " + rank + " base ok path)",
        "theorem " + proved[1] + " : ∃ last, Walk " + op + " last " + maxSends + " := by", start);
      path(0, last);
      proofs.push("  exact ⟨_, h" + last + "⟩");
    } else {
      proved = [name + "Unbounded"];
      proofs.push("theorem " + proved[0] + " (cap : Nat) : ∃ last issued, Walk " + op +
        " last issued ∧ cap < issued := by", start);
      path(0, cycle);
      const begin = steps[cycle], gain = steps[last].count - begin.count;
      proofs.push("  have pump : ∀ n, " + statement(begin, "n") + " → " + statement(begin, "(n + " + gain + ")") + " := by",
        "    intro n prev");
      path(cycle, last, true);
      proofs.push("    exact h" + last, "  exact arbitrarilyMany h" + cycle + " pump (by decide) cap");
    }
    proofs.push(...proved.map(name => "#print axioms " + name), "");
    return { operation, kind, maxSends, proved };
  });
  const code = template.replace("/- GRAPH -/", defs.join("\n\n")).replace("/- THEOREMS -/", proofs.join("\n"));
  const { outgoing, ...graph } = g;
  return { graph: { ...graph, labels }, code, requests };
}
