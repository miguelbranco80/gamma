// Render the two existing brief reports. The core prints its own summary.
import {readFileSync,writeFileSync,mkdtempSync} from "node:fs";
import {resolve,join} from "node:path";
import {execFileSync} from "node:child_process";
import {brief} from "../../compiler/bin/model/brief.mjs";

const dir = resolve(process.argv[2]);
const read = file => JSON.parse(readFileSync(join(dir,file),"utf8"));
const cases = read("oracle.json");
const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const out = mkdtempSync(join(dir,"reading-"));
console.log(out);
// Same order in all three packets. No variant names, answers or case counts by kind.
const order = [4,6,1,5,0,3,7,2];
const formats = ["review","comparison"];
if (!process.argv.includes("--brief-only")) formats.unshift("temporal");
for (const profile of formats) {
  const packet = [];
  for (const [index,i] of order.entries()) {
    const {id} = cases[i];
    const {args,report} = read(id+"/"+profile+".json");
    const display = profile==="temporal"
      ? execFileSync(gamma,args,{cwd:join(dir,id),encoding:"utf8",timeout:120000,env:{...process.env,TMPDIR:out}})
      : brief(report);
    if (cases.some(({id})=>id!=="original" && display.includes(id))) throw Error("Leaked label");
    packet.push("Case "+String.fromCharCode(65+index)+"\n"+display.trim());
  }
  writeFileSync(join(out,profile+".txt"),packet.join("\n\n")+"\n");
}
