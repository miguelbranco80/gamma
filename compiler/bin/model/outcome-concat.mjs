// A text promise relates one particular input to a particular send field.
// It cannot be established just by recognizing the language of all outputs.
import { requireThat, same } from "./load.mjs";
import { repeated } from "./outcome-static.mjs";

function source(part, before) {
  if (part.startsWith("$$")) return ["lit", part.slice(1)];
  if (!part.startsWith("$")) return ["lit", part];
  const [kind, name, ...fields] = part.split(".");
  if (kind === "$args") return ["arg", name, ...fields];
  const ref = "$values." + name;
  const matches = before.filter(s => s.op ? s.reply.value === ref : s.event && s.payload === ref);
  requireThat(matches.length === 1, "Need one setup event or reply supplying " + ref);
  const step = matches[0];
  const key = step.op ? step.op + "::" + step.reply.tag : step.event;
  requireThat(!key.startsWith("$"), "Need a literal source event for " + ref);
  return ["input", key, ...fields];
}

// Literals retain every code unit, including delimiters and control characters.
// Inputs are distinct symbols, even when two examples give them identical text.
export function normal(term) {
  const out = [];
  function visit(node) {
    requireThat(Array.isArray(node) && node.length >= 2, "Missing expression");
    if (node[0] === "+" && node.length === 3) {
      visit(node[1]);
      visit(node[2]);
    } else if (node[0] === "lit" && node.length === 2 && typeof node[1] === "string") {
      if (node[1] === "") return;
      if (out.at(-1)?.[0] === "lit") out.at(-1)[1] += node[1];
      else out.push([...node]);
    } else {
      requireThat((node[0] === "arg" || node[0] === "input") && node.every(s => typeof s === "string"),
        "Unsupported string source");
      out.push(node);
    }
  }
  visit(term);
  return out;
}

export function expressions(spec, origins, routes) {
  const checks = [];
  for (const [name, parts] of Object.entries(spec.concat ?? {})) {
    requireThat(parts.length <= 128, "Too many parts in concat." + name);
    const symbols = parts.map(part => source(part, spec.before ?? []));
    const inputs = [...new Set(symbols.filter(s => s[0] === "input").map(s => s[1]))];
    for (const event of inputs) {
      const path = repeated(routes, edge => Number(edge.events.includes(event)));
      requireThat(!path, "Cannot rule out a second " + event + " for concat." + name +
        ". A name alone does not identify a particular input. " +
        (path ?? []).map(edge => edge.to + " (L" + edge.line + ")").join(" -> "));
    }
    const expected = symbols.reduceRight((right, left) => ["+", left, right]);
    const wanted = normal(expected);
    for (const { op, request } of [spec.write, spec.lookup]) {
      for (const [field, target] of Object.entries(request)) {
        if (target !== "$values." + name) continue;
        const sites = origins.filter(s => s.op === op).map(site => {
          const term = Object.hasOwn(site.terms, field) ? site.terms[field] : null;
          return { line: site.line, term, matches: term !== null && same(normal(term), wanted) };
        });
        // A lookup-body rule is conditional on sending it. Presence and
        // successful recovery need a separate witness (e.g. Reach_recovered).
        checks.push({ name, inputs, expected, op, field, sites });
      }
    }
  }
  return checks;
}

export function requireExpressions(checks) {
  for (const { name, op, field, sites } of checks) {
    for (const site of sites) requireThat(site.matches, "Cannot establish concat." + name + " for " +
      op + "." + field + " at line " + site.line + ". " +
      (site.term ? "The sequence of inputs or literal text differs." :
        "The expression is unknown or differs between branches.") +
      " The examples alone are insufficient.");
  }
}
