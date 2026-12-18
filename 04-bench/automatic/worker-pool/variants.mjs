import assert from "node:assert/strict";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";

const base=readFileSync(new URL("./main.gamma",import.meta.url),"utf8");
const decide="if wanted < occupied { occupied } else { wanted }";
const accept="if actual == pending { enter Recorded } else { enter Check }";
const issue=`let target = ${decide}
      send Controller.resize(pool, target, timeout: 15s)
      enter Applying(target)`;

function edit(from,to,input=base) {
  assert.equal(input.split(from).length,2);
  return input.replace(from,to);
}

const helper=edit("event {",`fn targetFor(order: Workers, busy: Workers) -> Workers {
  if order >= busy { order } else { busy }
}

event {`);
export const programs={
  base,
  b1:edit(issue,`if wanted == occupied {
        enter Recorded
      } else {
        let target = ${decide}
        send Controller.resize(pool, target, timeout: 15s)
        enter Applying(target)
      }`),
  b2:edit("actual == pending","actual >= pending"),
  b3:edit(accept,"if actual != pending { enter Check } else { enter Recorded }",
    edit(decide,"targetFor(wanted, occupied)",helper)),
  b4:edit("stay Counting(e.workers)",
    "stay Counting(if e.workers == 0 { wanted } else { e.workers })"),
  b5:edit("enter Applying(target)","enter Applying(wanted)"),
  b6:edit(decide,"wanted")
};

if (import.meta.main) {
  const dir=process.argv[2];
  assert.ok(dir,"Supply a fresh directory");
  mkdirSync(dir);
  for (const [name,source] of Object.entries(programs))
    writeFileSync(join(dir,name+".gamma"),source,{flag:"wx"});
}
