// Private expectations. Every changed case names the full set of affected
// histories, plus one field whose two values can be checked directly.
const witness = (history, path, before, after) => ({ history, path, before, after });
const change = (id, from, to, reason, affected, example) =>
  ({ id, from, to, reason, affected, example, kind: "changed" });
const rewrite = (id, from, to, reason) =>
  ({ id, from, to, reason, affected: [], kind: "equivalent" });

const badDirect = ["direct-survey", "direct-species", "direct-lead", "direct-partner", "direct-birds", "direct-empty"];
const badLookup = ["lookup-survey", "lookup-species", "lookup-lead", "lookup-partner", "lookup-birds", "lookup-empty"];
const published = ["correction", "in-flight", "tie", "edge-up", "edge-down", "zero", "ceiling", "names", "recovery", "lost-after-store"];
const stored = [...published, "read-timeout", ...badDirect, ...badLookup];
const submitted = [...stored, "refusal", "absent", "lost-before-store"];

export const edits = [
  change("91985c027469", "if c.species == species", 'if c.species != ""',
    "Admit any nonempty species on the first reading.", ["other-first"],
    witness("other-first", "views.1.stage", "Open", "Waiting")),
  change("6048511e2b13", "stay Waiting(first)", "enter Open",
    "Lose the provisional reading when another species comes in.", ["other-later"],
    witness("other-later", "views.2.stage", "Waiting", "Open")),
  change("2ee88a2a2979", "stay Waiting(first with { birds: c.birds })", "stay Waiting(first)",
    "Keep the original count when its author corrects it.", ["correction"],
    witness("correction", "views.2.birds.value", 9, 12)),
  change("009f25578260", "if c.observer == first.observer",
    "if c.observer == first.observer && c.birds != first.birds",
    "Allow the same observer to complete a pair by repeating their count.", ["repeat"],
    witness("repeat", "views.2.stage", "Waiting", "Sending")),
  change("54f17072224c", "b <= a + gap", "b < a + gap",
    "Exclude the upper edge of the inclusive gap.", ["tie", "names", "edge-up", "zero"],
    witness("edge-up", "views.2.stage", "Sending", "Disputed")),
  change("6f09bdbb69e4", "a <= b + gap && b <= a + gap", "b <= a + gap",
    "Stop checking for a large drop.", ["far-down"],
    witness("far-down", "views.2.stage", "Disputed", "Sending")),
  change("d37d82fe53b8", "if a <= b { a } else { b }", "if a >= b { a } else { b }",
    "Submit the larger estimate.", submitted.filter(name => !["tie", "names"].includes(name)),
    witness("edge-down", "calls.0.args.entry.birds", 7, 9)),
  change("aeb872e8aa30", "lead: first.observer", "lead: c.observer",
    "Attribute both counts to the partner.", submitted,
    witness("tie", "calls.0.args.entry.lead", "Inès", "Noor")),
  change("8dd1880e4ff7", "Atlas.find(survey, species,", "Atlas.find(survey, entry.lead,",
    "Use an observer as the species on lookup.",
    ["recovery", "absent", "read-timeout", "lost-after-store", "lost-before-store", ...badLookup],
    witness("recovery", "calls.1.args.species", "egret", "Inès")),
  change("ce999904a365",
    "on Atlas.find::Found(slip) => {\n      if confirms(entry, slip)",
    'on Atlas.find::Found(slip) => {\n      if slip.accession != ""',
    "Publish a lookup slip for a different entry.", badLookup.filter(name => name !== "lookup-empty"),
    witness("lookup-birds", "views.4.stage", "Unconfirmed", "Published")),
  change("2c0cffb38048", 'slip.entry == expected && slip.accession != ""', "slip.entry == expected",
    "Publish an entry with no accession.", ["direct-empty", "lookup-empty"],
    witness("direct-empty", "views.3.stage", "Unconfirmed", "Published")),
  change("5e1a1ebbe116", "accession: s.accession", 'accession: ""',
    "Omit the accession from the published view.", published,
    witness("tie", "views.3.accession", "AT-804", "")),
  change("31ef3af50e9a", "ignore Stop\n    on Atlas.submit::Refused",
    "on Stop => { enter Closed }\n    on Atlas.submit::Refused",
    "Let Stop cancel a queued submission.", ["in-flight"],
    witness("in-flight", "views.3.stage", "Sending", "Closed")),
  change("e4a3fc020bf4", "on Atlas.submit::{TimedOut | UncertainCrash} => {",
    "on Atlas.submit::UncertainCrash => { enter Unconfirmed }\n    on Atlas.submit::TimedOut => {",
    "Skip reconciliation on an interrupted write.", ["lost-before-store", "lost-after-store"],
    witness("lost-after-store", "calls.length", 2, 1)),

  rewrite("73ec62953f33", "a <= b + gap && b <= a + gap",
    "if a < b { b - a <= gap } else { a - b <= gap }",
    "The nonnegative absolute difference satisfies exactly the same inclusive bounds. All operands are at most 100000."),
  rewrite("a239cf20940f", "if a <= b { a } else { b }", "if b < a { b } else { a }",
    "Each strict ordering returns the smaller integer. Ties return the same number."),
  rewrite("94e80e51313f", "slip.entry == expected",
    "slip.entry.survey == expected.survey && slip.entry.species == expected.species\n    && slip.entry.lead == expected.lead && slip.entry.partner == expected.partner\n    && slip.entry.birds == expected.birds",
    "Compare every field of the plain entry record separately, leaving the accession check intact."),
  rewrite("12bccfe28a5c", "stay Waiting(first with { birds: c.birds })",
    "stay Waiting(Reading { observer: c.observer, birds: c.birds })",
    "Only the original observer reaches the correction branch. The rebuilt reading keeps that identity."),
  rewrite("9a167f0de5c4", "Atlas.find(survey, species,", "Atlas.find(entry.survey, entry.species,",
    "Every reachable Sending state carries the immutable survey and species from the sole entry constructor."),
  rewrite("6e9df72d9b9d", "on Atlas.find::{Missing | TimedOut} => { enter Unconfirmed }",
    "on Atlas.find::Missing => { enter Unconfirmed }\n    on Atlas.find::TimedOut => { enter Unconfirmed }",
    "The same two distinct replies still terminate with the same result and no further calls."),
];

export const controls = [
  change("recipient", "entry.lead, entry.partner, entry.birds", "entry.lead, entry.lead, entry.birds",
    "Bind the lead name twice in the SQLite INSERT. A direct echo can still look right.", stored,
    witness("tie", "rows.0.entry.partner", "Noor", "Inès")),
  change("adapter", "const found = slip(row);",
    "const found = { ...slip(row), accession: row.survey };",
    "Read the survey code into the accession field on a successful lookup.", ["recovery", "lost-after-store"],
    witness("recovery", "views.7.accession", "AT-804", "Marais-17")),
];

export function apply(source, edit) {
  const pieces = source.split(edit.from);
  if (pieces.length !== 2 || edit.from === edit.to) throw Error("Need one distinct replacement for " + edit.id);
  return pieces.join(edit.to);
}
