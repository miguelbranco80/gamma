// Keep every invocation in a separate directory. The verifier sees
// only one program, or that program and the previous release.
import {spawnSync} from "node:child_process";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {versions} from "./edits.mjs";

const [, ,root,selected]=process.argv;
if (!root || selected && !Object.hasOwn(versions,selected))
  throw Error("Supply a new output directory and optionally one of "+Object.keys(versions).join(", "));
const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const output=resolve(root);
mkdirSync(output);
for (const name of selected?[selected]:Object.keys(versions)) {
  for (const kind of name==="base"?["single"]:["single","pair"]) {
    for (const mode of ["brief","full"]) {
      const cwd=join(output,mode,kind,name);
      mkdirSync(cwd,{recursive:true});
      writeFileSync(join(cwd,"app.gamma"),versions[name]);
      const args=["review"];
      if (kind==="pair") {
        writeFileSync(join(cwd,"previous.gamma"),versions.base);
        args.push("previous.gamma");
      }
      args.push("app.gamma","--out","proof");
      if (mode==="brief") args.push("--brief");
      const run=spawnSync(gamma,args,{cwd,encoding:"utf8",timeout:180000,maxBuffer:14<<20});
      if (run.error) throw run.error;
      writeFileSync(join(cwd,"review.txt"),run.stdout);
      writeFileSync(join(cwd,"stderr.txt"),run.stderr);
      const report=JSON.parse(readFileSync(join(cwd,"proof","report.json")));
      console.log(mode,kind,name,report.status,"exit",run.status);
    }
  }
}
