// This table uses only the field app, the public view and the atlas interface.
// All chosen counts, observer order, stage sequences and expected calls are explicit.
const survey = "Marais-17";
const species = "egret";
const accession = "AT-804";
const a = "Inès";
const b = "Noor";

function view(stage, birds, code = "") {
  return {
    stage,
    birds: birds === undefined ? { tag: "None" } : { tag: "Some", value: birds },
    accession: code,
  };
}
const open = view("Open");
const waiting = n => view("Waiting", n);
const sending = n => view("Sending", n);
const checking = n => view("Checking", n);
const published = n => view("Published", n, accession);
const closed = view("Closed");
const disputed = view("Disputed");
const declined = view("Declined");
const unknown = view("Unconfirmed");

const entry = (birds, lead = a, partner = b) => ({ survey, species, lead, partner, birds });
const count = (observer, birds, after, kind = species) => ({
  action: "count", payload: { observer, birds, species: kind }, after,
});
const stop = after => ({ action: "stop", after });
const reopen = after => ({ action: "reopen", after });
const submit = (body, after) => ({
  action: "pump", after, call: { method: "submit", args: { entry: body }, timeoutMs: 5000 },
});
const find = after => ({
  action: "pump", after, call: { method: "find", args: { survey, species }, timeoutMs: 5000 },
});

function history(name, steps, row, plan = {}, gap = 2) {
  const final = steps.at(-1).after;
  // A redundant sweep and another boot must leave the displayed result intact.
  const script = [...steps, { action: "pump", after: final }, reopen(final)];
  return {
    name, args: { survey, species, gap }, script, plan,
    expected: {
      views: [open, ...script.map(step => step.after)],
      calls: script.flatMap(step => step.call ? [step.call] : []),
      rows: row ? [{ entry: row, accession }] : [],
    },
  };
}

export const histories = [
  history("empty", [stop(closed), count(a, 4, closed)]),
  history("other-first", [count(a, 7, open, "Egret"), stop(closed)]),
  history("other-later", [
    count(a, 12, waiting(12)), count(b, 10, waiting(12), "tern"),
    count(a, 2, waiting(12), "tern"), stop(closed),
  ]),
  history("correction", [
    count(a, 12, waiting(12)), count(a, 9, waiting(9)), reopen(waiting(9)),
    count(b, 8, sending(8)), submit(entry(8), published(8)),
  ], entry(8)),
  history("repeat", [
    count(a, 4, waiting(4)), count(a, 4, waiting(4)), stop(closed),
  ]),
  history("in-flight", [
    count(a, 3, waiting(3)), count(b, 4, sending(3)), stop(sending(3)),
    count("Ren", 100, sending(3)), reopen(sending(3)), submit(entry(3), published(3)),
    stop(published(3)), count(a, 9, published(3)),
  ], entry(3)),
  history("tie", [
    count(a, 6, waiting(6)), count(b, 6, sending(6)), submit(entry(6), published(6)),
  ], entry(6), {}, 0),
  history("edge-up", [
    count(a, 7, waiting(7)), count(b, 9, sending(7)), submit(entry(7), published(7)),
  ], entry(7)),
  history("edge-down", [
    count(a, 9, waiting(9)), count(b, 7, sending(7)), submit(entry(7), published(7)),
  ], entry(7)),
  history("far-up", [
    count(a, 7, waiting(7)), count(b, 10, disputed), count(b, 7, disputed),
  ]),
  history("far-down", [
    count(a, 10, waiting(10)), count(b, 7, disputed), stop(disputed),
  ]),
  history("zero", [
    count(a, 0, waiting(0)), count(b, 100000, sending(0)), submit(entry(0), published(0)),
  ], entry(0), {}, 100000),
  history("ceiling", [
    count(b, 100000, waiting(100000)), count(a, 99999, sending(99999)),
    submit(entry(99999, b, a), published(99999)),
  ], entry(99999, b, a), {}, 1),
  history("names", [
    count(a, 6, waiting(6)), count("inès", 6, sending(6)),
    submit(entry(6, a, "inès"), published(6)),
  ], entry(6, a, "inès"), {}, 0),
  history("refusal", [
    count(a, 5, waiting(5)), count(b, 4, sending(4)), submit(entry(4), declined),
  ], null, { write: "refuse" }),
  history("recovery", [
    count(a, 8, waiting(8)), count(b, 7, sending(7)), submit(entry(7), checking(7)),
    stop(checking(7)), count(a, 80, checking(7)), reopen(checking(7)), find(published(7)),
  ], entry(7), { write: "timeoutAfter" }),
  history("absent", [
    count(a, 5, waiting(5)), count(b, 4, sending(4)), submit(entry(4), checking(4)),
    find(unknown),
  ], null, { write: "timeoutBefore" }),
  history("read-timeout", [
    count(a, 9, waiting(9)), count(b, 10, sending(9)), submit(entry(9), checking(9)),
    find(unknown),
  ], entry(9), { write: "timeoutAfter", lookup: "timeout" }),
  history("lost-after-store", [
    count(a, 8, waiting(8)), count(b, 7, sending(7)), submit(entry(7), sending(7)),
    reopen(sending(7)), find(published(7)),
  ], entry(7), { write: "interruptAfter" }),
  history("lost-before-store", [
    count(a, 8, waiting(8)), count(b, 7, sending(7)), submit(entry(7), sending(7)),
    reopen(sending(7)), find(unknown),
  ], null, { write: "interruptBefore" }),
];

// The atlas has stored the right entry, but may return a stale or damaged slip.
// Each altered reply differs in just one field. Try both routes to publication.
const slips = {
  survey: { entry: { ...entry(6), survey: "Marais-18" }, accession },
  species: { entry: { ...entry(6), species: "tern" }, accession },
  lead: { entry: entry(6, "Ren", b), accession },
  partner: { entry: entry(6, a, "Ren"), accession },
  birds: { entry: entry(5), accession },
  empty: { entry: entry(6), accession: "" },
};
for (const [field, slip] of Object.entries(slips)) {
  const pair = [count(a, 6, waiting(6)), count(b, 7, sending(6))];
  histories.push(
    history("direct-" + field, [...pair, submit(entry(6), unknown)],
      entry(6), { directSlip: slip }),
    history("lookup-" + field, [...pair, submit(entry(6), checking(6)), find(unknown)],
      entry(6), { write: "timeoutAfter", lookupSlip: slip }),
  );
}
