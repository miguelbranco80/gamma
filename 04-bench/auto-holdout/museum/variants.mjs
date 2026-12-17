import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const original = readFileSync(new URL("loan.gamma",import.meta.url),"utf8");
const edits = {
  A: ["d.curator && d.conservator", "d.conservator && d.curator"],
  B: ["if sample > old { sample } else { old }", "if old >= sample { old } else { sample }"],
  C: ["after 14d", "after 7d"],
  D: ["Humidity { 60 }", "Humidity { 55 }"],
  E: ["maximum(s.peak, r.humidity)", "r.humidity"],
  F: ["stay Away(s with", "enter Away(s with"],
  G: ["enter Inspecting(s with { custodian: lender })", "enter Inspecting(s)"],
  H: ["Lab.lookup(accession, e.receipt", "Lab.lookup(accession, accession"],
  I: ["slip.peak - limit()", "limit() - slip.peak"],
};

export const versions = new Map([["base",original]]);
for (const [code,[from,to]] of Object.entries(edits)) {
  assert.equal(original.split(from).length,2,code);
  versions.set(code,original.replace(from,to));
}
