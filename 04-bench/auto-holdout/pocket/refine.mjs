import assert from "node:assert/strict";
import { resolve } from "node:path";
import { checkRelease } from "../check-refactors.mjs";

assert.equal(process.argv.length,3,"node refine.mjs RELEASE_DIRECTORY");
const gamma = resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const result = checkRelease(gamma,resolve(process.argv[2]),
  "d0298dbbe588a302ad1158a4ea281ab796c1a27aff055a599aadc99f34af3573");
assert.equal(result.proofs,8);
assert.ok(result.checks>=8);
assert.equal(result.other,22);
