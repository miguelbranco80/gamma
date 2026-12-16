// Compare the same named record on a request and a write using its reply.
// Matching field types, spellings or sampled values alone cannot connect them.
import { same } from "./load.mjs";

export function records({ operations, types }, operation) {
  const found = new Map();
  for (const [name, type] of Object.entries(operations[operation].payload[1])) {
    if (typeof type !== "string") continue;
    let record = type;
    for (let i = 0; i < 12 && typeof types[record] === "string"; i++) record = types[record];
    if (types[record]?.[0] !== "record") continue;
    // Two parameters with the same type provide no unique correspondence.
    found.set(record, found.has(record) ? null : name);
  }
  return found;
}

function projection(term, field, fallback) {
  if (term?.[0] === "arg") return [...term, field];
  // A partially dynamic record can still have a field fixed at every
  // issuing site, a stronger requirement than agreement for this handler.
  const child = term?.[0] === "record" ? term[1][field] : fallback;
  if (child?.[0] === "arg") return child;
}

const value = (arg, path) => path.slice(1).reduce((v, k) => v?.[k], arg);

export function crossedFields(sources, layout, row, init, sample) {
  const { exchange: { request, event, receivedIn }, command } = sample;
  if (!request || !row.source) return;
  const issuer = sources.replyRequests.find(site =>
    site.operation === request.kind && site.receivedIn === receivedIn);
  if (!issuer?.lines.length) return;
  const target = records(layout, command.kind);
  const fields = new Map(sources.fields.map(f => [f.name, f]));
  const subjects = [];
  for (const [type, earlier] of records(layout, request.kind)) {
    const later = target.get(type);
    if (!earlier || !later) continue;
    const term = issuer.fields.find(f => f.name === earlier)?.term;
    const shape = layout.types[type][1];
    const original = new Map(), paths = new Map();
    for (const field of Object.keys(shape)) {
      const common = fields.get(request.kind + "." + earlier + "." + field);
      const path = projection(term, field, common?.term);
      if (!path) continue;
      paths.set(field, path);
      const key = JSON.stringify(path);
      original.set(key, original.has(key) ? null : field);
    }
    const changes = [];
    for (const [field, was] of paths) {
      const now = fields.get(command.kind + "." + later + "." + field)?.term;
      if (now?.[0] !== "arg" || same(was, now) || !same(was.slice(0, -1), now.slice(0, -1))) continue;
      const from = original.get(JSON.stringify(now));
      if (!from || !same(shape[field], shape[from])) continue;
      const before = request.payload[earlier][field], after = command.payload[later][field];
      if (typeof before === "object" || typeof before !== typeof after || before === after) continue;
      if (before !== value(init, was) || after !== value(init, now) || after !== request.payload[earlier][from]) continue;
      changes.push({ field, from, was, now, before, after });
    }
    if (changes.length) subjects.push({ type, earlier, later, changes });
  }
  if (!subjects.length) return;
  return {
    subjects, event: event.kind, receivedIn, later: row.source.later, copies: row.copies.map(c => c.name),
    requestLines: [...new Set(issuer.lines)], writeLines: [...new Set(fields.get(row.copies[0].name).lines)],
    request, write: command, trace: [{ ...row.seed.trace[0], init }, ...row.seed.trace.slice(1)],
  };
}
