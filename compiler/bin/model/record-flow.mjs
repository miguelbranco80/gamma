// One run, between two calls. A purchase can be a deterministic
// function of a quote and still describe a different order. Compare
// corresponding scalar fields on a uniquely shared declared record.
// This is a review question. A return journey might reverse both stops.
import { records } from "./crossed-fields.mjs";
import { same, wireKey } from "./load.mjs";

const wire = k => k.split(".").slice(1).map(wireKey);
const read = (command, field) => wire(field).reduce((obj,k) => obj?.[k], command.payload);

export function coordinates(layout, { row, fields, issued, shape }) {
  if (!row.request) return [];
  const after = records(layout,row.operation);
  const beforeShape = Object.assign({}, ...issued.map(x => x.s.shape));
  const questions = [];
  for (const [type,from] of records(layout,row.request)) {
    if (!after.has(type)) continue;
    const to = after.get(type);
    if (!from || !to) {
      (row.ambiguousRecords ??= []).push(type);
      continue;
    }
    // Some fields have no scalar representation (e.g. an optional
    // note). A matching sample cannot prove their equality. A concrete
    // difference between the two complete bodies is still observable.
    (row.sharedRecords ??= []).push({ type, from, to });
    for (const write of fields) {
      const [name, ...path] = wire(write);
      if (name !== to || !path.length) continue;
      const matches = Object.keys(beforeShape).filter(k => !k.includes("#") &&
        beforeShape[k] === shape[write] && same(wire(k), [from,...path]));
      if (matches.length === 1) questions.push({ type, request: matches[0], write });
    }
  }
  return questions;
}

export function recordObservations(g) {
  const { row, records } = g;
  if (!records.length && !row.sharedRecords?.length) return;
  const checks = row.recordChecks = records.map(({ type, request, write }) =>
    ({ type, requestPath: request.slice(5), writePath: write.slice(5), status: "open" }));
  const covered = new Set(records.map(c => wire(c.write).join(".")));
  const changed = new Set();
  return function add(sample) {
    if (!sample?.request) return;
    let trace;
    for (const { type,from,to } of row.sharedRecords ?? []) {
      const earlier = sample.request.payload[from], later = sample.write.payload[to];
      if (!earlier || !later) continue;
      for (const key of Object.keys(earlier)) {
        const path = to + "." + key;
        if (covered.has(path) || changed.has(path) || same(earlier[key],later[key])) continue;
        trace ??= (row.recordTraces ??= []).push(sample) - 1;
        (row.otherRecordDifferences ??= []).push({ type, requestPath: from + "." + key,
          writePath:path, before:earlier[key], after:later[key], trace });
        changed.add(path);
      }
    }
    for (const [i, { request, write }] of records.entries()) {
      const check = checks[i], left = read(sample.request,request), right = read(sample.write,write);
      if (left === undefined || right === undefined) continue;
      const proved = g.kept?.has(write);
      if (same(left,right)) {
        if (proved && check.status === "open") check.status = "equal";
      } else if (!Object.hasOwn(check, "trace")) {
        trace ??= (row.recordTraces ??= []).push(sample) - 1;
        Object.assign(check, { status: proved ? "disagreement" : "differs", before:left, after:right, trace });
      }
    }
  };
}
