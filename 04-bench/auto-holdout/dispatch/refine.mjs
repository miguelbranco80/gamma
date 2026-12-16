import assert from "node:assert/strict";
import { resolve } from "node:path";
import { checkRelease } from "../check-refactors.mjs";

assert.equal(process.argv.length,3,"node refine.mjs RELEASE_DIRECTORY");
const gamma = resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const result = checkRelease(gamma,resolve(process.argv[2]),
  "a8def0fb18cffad8a60fd3a48e5da8739ac5ed77702de6753b0c68ce5bafc399");
assert.equal(result.proofs,12);
assert.ok(result.checks>=10);
assert.equal(result.other,32);
