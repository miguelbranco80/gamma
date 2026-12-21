import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

export const source = readFileSync(new URL("./pure.gamma",import.meta.url),"utf8");
const changes = [
  ["square","mid <= n / mid","mid < n / mid"],
  ["duplicate","atIndex(xs, mid) < key","atIndex(xs, mid) <= key"],
  ["erase","if x <= c.item", "if x == c.item { xs } else if x < c.item"],
  ["refund","free: b.free + c.item","free: b.free"],
  ["stuck","narrow(n, mid, hi)","narrow(n, lo, hi)"],
  ["overshoot","b.free - units","(b.free + 1) - 1 - units"]
];
export const edits = Object.fromEntries(changes.map(([name,before,after])=>{
  assert.equal(source.split(before).length,2);
  return [name,source.replace(before,after)];
}));
