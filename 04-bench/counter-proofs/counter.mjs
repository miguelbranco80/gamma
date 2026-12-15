import assert from "node:assert/strict";

// Only these assignment and guard forms are supported. Extract the actual
// TLA numerals. A changed threshold must change the Lean term or fail here.
function unique(lines, pattern, count) {
  assert.equal(lines.length, count);
  assert.equal(new Set(lines).size, 1, "different expressions at equivalent sites");
  const captures = pattern.exec(lines[0]);
  assert.ok(captures, "unsupported expression " + lines[0]);
  return captures.slice(1);
}

export function decode(template, tla) {
  const lines = tla.split(/\r?\n/).map(l => l.trim().replace(/^\/\\ /, ""));
  const [unknown] = unique(lines.filter(l => l.startsWith("Unknown_attempts ==")),
    /^Unknown_attempts == (\d+)$/, 1);
  const [cut, top, add] = unique(lines.filter(l => l.startsWith("num_attempts' = IF ")),
    /^num_attempts' = IF num_attempts = Unknown_attempts THEN Unknown_attempts ELSE IF num_attempts >= (\d+) THEN (\d+) ELSE num_attempts \+ (\d+)$/, 1);
  const [bound, bump] = unique(lines.filter(l => l.startsWith("sent_4_Bank_bank_payout' =")),
    /^sent_4_Bank_bank_payout' = IF sent_4_Bank_bank_payout < (\d+) THEN sent_4_Bank_bank_payout \+ (\d+) ELSE sent_4_Bank_bank_payout$/, 3);
  const guards = lines.filter(l => l.includes("IF num_attempts") && !l.includes("num_attempts'"));
  assert.equal(guards.length, 6);
  const [review] = unique(guards.filter(l => l.startsWith("(IF ") && l.includes("ELSE (")),
    /^\(IF num_attempts = Unknown_attempts THEN TRUE ELSE \(num_attempts >= (\d+)\)\)$/, 1);
  const [reject] = unique(guards.filter(l => l.startsWith("(IF ") && l.includes("ELSE ~")),
    /^\(IF num_attempts = Unknown_attempts THEN TRUE ELSE ~\(num_attempts >= (\d+)\)\)$/, 1);
  const [stop] = unique(guards.filter(l => l.startsWith("(~past_safe_until") && l.includes("ELSE (")),
    /^\(~past_safe_until \/\\ \(IF num_attempts = Unknown_attempts THEN TRUE ELSE \(num_attempts >= (\d+)\)\)\)$/, 2);
  const [retry] = unique(guards.filter(l => l.startsWith("(~past_safe_until") && l.includes("ELSE ~")),
    /^\(~past_safe_until \/\\ \(IF num_attempts = Unknown_attempts THEN TRUE ELSE ~\(num_attempts >= (\d+)\)\)\)$/, 2);
  return template.replace("/- EXPORTED -/", [
    `def updateAttempts (x : Nat) := if x = ${unknown} then ${unknown} else if x ≥ ${cut} then ${top} else x + ${add}`,
    `def updateSent (x : Nat) := if x < ${bound} then x + ${bump} else x`,
    `def review (x : Nat) := x = ${unknown} ∨ x ≥ ${review}`,
    `def reject (x : Nat) := x = ${unknown} ∨ ¬ (x ≥ ${reject})`,
    `def stop (x : Nat) := x = ${unknown} ∨ x ≥ ${stop}`,
    `def retry (x : Nat) := x = ${unknown} ∨ ¬ (x ≥ ${retry})`,
  ].join("\n"));
}
