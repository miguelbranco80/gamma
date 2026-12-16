// Keep the proof-size budget separate from the limits for sampling.
import * as reader from "../../../compiler/bin/model/control-archive.mjs";

export const sha = reader.sha;
export const limits = { bytesPerFile: 8 * 1024 * 1024, states: 512, edges: 2048,
  operations: 32, edgeChecks: 8192, witnessSteps: 2048 };
export const readArchive = dir => reader.readArchive(dir, limits);
export const graph = input => reader.graph(input, limits);
