// Sample each source copy on the state committed after all automatic
// replays. These checks compare actual values outside the finite TLC model.
import { requireThat, same, wireKey } from "./load.mjs";
import { optionAudit } from "./option-expressions.mjs";

function read(value, path) {
  for (const part of path) {
    const key = wireKey(part);
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return;
    value = value[key];
  }
  return value;
}

export function publicCopies({ views, viewCopies: rows, viewConstants: literals, viewOptionExpressions }) {
  const name = s => typeof s === "string" && /^[a-zA-Z_]\w*$/.test(s);
  const path = p => Array.isArray(p) && p.every(name);
  const versions = new Set(Object.keys(views).map(p => p.split(".")[0]));
  requireThat(Array.isArray(rows) && rows.every(r => versions.has(r.view) && name(r.state) &&
    (r.variant === null || name(r.variant)) && path(r.from) && path(r.to) &&
    Number.isSafeInteger(r.line) && r.line > 0), "Malformed public copy table");
  requireThat(Array.isArray(literals) && literals.every(r => versions.has(r.view) && name(r.state) &&
    path(r.to) && Number.isSafeInteger(r.line) && r.line > 0 &&
    (typeof r.value === "boolean" || typeof r.value === "string" || Number.isSafeInteger(r.value))),
    "Malformed public literal table");
  const options = optionAudit(views, viewOptionExpressions);
  return ({ frame: { state }, observation }, stats) => {
    const miss = options?.(state, observation.views, stats);
    if (miss) return miss;
    if (literals.length) {
      const checked = stats.viewConstants ??= { comparisons: 0, byRow: Array(literals.length).fill(0) };
      for (const [i, row] of literals.entries()) {
        if (row.state !== state.tag) continue;
        const actual = read(observation.views[row.view], row.to);
        if (row.value !== actual) return {
          check: "view-literal", reason: "Public answer differs from the literal in source",
          state: state.tag, line: row.line, field: ["views", row.view, ...row.to].join("."),
          expected: row.value, actual: actual === undefined ? { absent: true } : actual,
        };
        checked.comparisons++;
        checked.byRow[i]++;
      }
    }
    if (!rows.length) return;
    const checked = stats.viewCopies ??= { comparisons: 0, byRow: Array(rows.length).fill(0) };
    for (const [i, row] of rows.entries()) {
      if (row.state !== state.tag) continue;
      const matched = row.variant !== null;
      if (matched && row.variant !== state.value?.tag) continue;
      const expected = read(matched ? state.value.value : state.value, row.from);
      const actual = read(observation.views[row.view], row.to);
      if (expected === undefined || !same(actual, expected)) {
        return {
          check: "view-copy", reason: "Public answer differs from the saved value copied in source",
          state: state.tag, variant: row.variant, line: row.line,
          field: ["views", row.view, ...row.to].join("."),
          source: ["saved", ...(matched ? [row.variant] : []), ...row.from].join("."),
          expected: expected === undefined ? { absent: true } : expected,
          actual: actual === undefined ? { absent: true } : actual,
        };
      }
      checked.comparisons++;
      checked.byRow[i]++;
    }
  };
}
