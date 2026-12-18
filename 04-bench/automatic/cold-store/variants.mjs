import assert from "node:assert/strict";
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {join} from "node:path";

const main=readFileSync(new URL("./main.gamma",import.meta.url),"utf8");
const choose="if wanted <= free { wanted } else { free }";
const collection=`let load = ${choose}
      send Haulier.collect(ticket, load, timeout: 30s)
      enter Booking`;

function edit(match,replacement,text=main) {
  assert.equal(text.split(match).length,2);
  return text.replace(match,replacement);
}

export const variants={
  main,
  a:edit("wanted <= free","requested <= free"),
  b:edit(choose,"quantity(wanted, free)",edit("event {",`fn quantity(order: Crates, slots: Crates) -> Crates {
  if slots < order { slots } else { order }
}

event {`)),
  c:edit(choose,`if wanted == free && wanted > 1 { wanted - 1 } else { ${choose} }`),
  d:edit("stay Checking(e.crates)","stay Checking(requested)"),
  e:edit(choose,"wanted"),
  f:edit(collection,`if free > wanted {
        send Haulier.collect(ticket, wanted, timeout: 30s)
        enter Booking
      } else {
        send Haulier.collect(ticket, free, timeout: 30s)
        enter Booking
      }`),
  g:edit("stay Checking(e.crates)","stay Checking(if e.crates > wanted { e.crates } else { wanted })"),
  h:edit("wanted <= free","wanted >= free")
};

if (import.meta.main) {
  const dir=process.argv[2];
  assert.ok(dir,"Choose a fresh directory for the nine programs");
  mkdirSync(dir);
  for (const [name,source] of Object.entries(variants))
    writeFileSync(join(dir,name+".gamma"),source,{flag:"wx"});
}
