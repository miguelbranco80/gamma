// Rebuild from the caller's program, options and tools. The archive is
// data. It never chooses a path, a command, a solver input or a premise.
import { lstatSync,mkdtempSync,readdirSync,readFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash,requireThat,same } from "../model/load.mjs";
import { review } from "./review.mjs";
import { composition } from "./joint.mjs";
import { schedule } from "./schedule.mjs";
import { interpret } from "./temporal.mjs";
import { properties } from "./tla.mjs";

function compareTree(fresh,archive,flexible,dir="") {
  const files = [];
  const a = join(fresh,dir), b = join(archive,dir);
  requireThat(lstatSync(b).isDirectory(),"Expected evidence directory "+(dir || "."));
  const names = readdirSync(a).sort();
  const actual = new Set(readdirSync(b));
  for (const name of names) {
    const key = join(dir,name);
    requireThat(actual.delete(name),"Missing evidence file "+key);
    const expected = lstatSync(join(a,name));
    if (expected.isDirectory()) {
      files.push(...compareTree(fresh,archive,flexible,key));
      continue;
    }
    const found = lstatSync(join(b,name));
    requireThat(expected.isFile() && found.isFile(),"Expected regular evidence file "+key);
    if (flexible.has(key)) {
      requireThat(found.size <= flexible.get(key),"Oversized evidence file "+key);
    } else {
      requireThat(found.size === expected.size && readFileSync(join(b,name)).equals(readFileSync(join(a,name))),
        "Changed evidence file "+key);
    }
    files.push(key);
  }
  requireThat(!actual.size,"Unexpected evidence in "+(dir || "."));
  return files;
}

// TLC writes timestamps, process IDs and paths. Reinterpret the supplied
// log against the freshly constructed model and the checked graph. Keep
// the raw digest too, so even incidental edits break the original link.
function checkLogs(fresh,archive,dir,pass,options,product) {
  const read = (root,file)=>readFileSync(join(root,dir,file),"utf8");
  const g = product ?? schedule(JSON.parse(read(fresh,"table.json")),{...options,freshOnly:pass.replay?.excluded});
  const dot = read(fresh,pass.graph.file);
  const questions = g.claims ?? properties(g.table,options.fifo);
  requireThat(questions.length === pass.results.length,"Incomplete model inventory");
  for (const [i,question] of questions.entries()) {
    const {output,input,...expected} = pass.results[i];
    const log = read(archive,output.file);
    requireThat(log.match(/^TLC2 Version .+$/m)?.[0] === pass.version,"Different TLC version");
    const status = expected.status === "counterexample" ? 13 : 0;
    let result;
    try { result = interpret(g,question,log,status,dot); }
    catch { throw Error("Cannot reproduce TLC evidence "+join(dir,output.file)); }
    requireThat(same(JSON.parse(JSON.stringify(result)),expected),"Different TLC result "+question.key);
    output.digest = hash(log);
  }
}

function difference(expected,actual,where="report",depth=0) {
  if (expected === actual) return;
  if (depth > 48 || !expected || !actual || typeof expected !== "object" || typeof actual !== "object" ||
      Array.isArray(expected) !== Array.isArray(actual)) return where;
  if (Array.isArray(expected) && expected.length !== actual.length) return where+".length";
  for (const [key,value] of Object.entries(expected)) {
    const path = where+(Array.isArray(expected) ? "["+key+"]" : "."+key);
    if (!Object.hasOwn(actual,key)) return path;
    const gap = difference(value,actual[key],path,depth+1);
    if (gap) return gap;
  }
  if (Object.keys(expected).length !== Object.keys(actual).length) return where;
}

// The first argument is always a private, freshly generated review.
// Compare every byte of the report after binding the original logs.
// Canonical serialization also rejects appended or duplicated fields.
export function compareArchive(fresh,archive) {
  const bytes = readFileSync(join(fresh,"report.json"));
  const expected = JSON.parse(bytes);
  requireThat(expected.completed,"Fresh check did not reach its gate");
  const flexible = new Map([["report.json",bytes.length+(1<<20)]]);
  const rounds = [];
  for (const [i,u] of expected.subjects.entries()) if (u.temporal) {
    for (const pass of [...u.temporal.prior,u.temporal]) {
      const dir = join(i ? "peer" : "","temporal",pass.directory);
      for (const r of pass.results) flexible.set(join(dir,r.output.file),32<<20);
      rounds.push({dir,pass});
    }
  }
  const options = expected.profile.schedule;
  if (expected.joint) {
    const load = role=>{
      const i = expected.subjects.findIndex(u=>u.role === role);
      const pass = expected.subjects[i].temporal;
      const file = join(fresh,i ? "peer" : "","temporal",pass.directory,"table.json");
      return JSON.parse(readFileSync(file,"utf8"));
    };
    const product = composition(load("task"),load("worker"),options);
    for (const r of expected.joint.results) flexible.set(join("joint",r.output.file),32<<20);
    rounds.push({dir:"joint",pass:expected.joint,product});
  }
  const files = compareTree(fresh,archive,flexible);
  for (const {dir,pass,product} of rounds) checkLogs(fresh,archive,dir,pass,options,product);
  const report = readFileSync(join(archive,"report.json"));
  if (!report.equals(Buffer.from(JSON.stringify(expected,null,2)+"\n"))) {
    let actual;
    try { actual = JSON.parse(report); } catch { throw Error("Invalid report.json"); }
    throw Error("Changed evidence at "+(difference(expected,actual) ?? "report.json serialization"));
  }
  return {report:expected,receipt:{status:"reproduced",files:files.length,rounds:rounds.length,digest:hash(report)}};
}

export async function recheck(compiler,file,options) {
  const root = mkdtempSync(join(tmpdir(),"gamma-core-check-"));
  try {
    const out = join(root,"fresh");
    const fresh = await review(compiler,file,{...options,out});
    if (!fresh.completed) return {...fresh,recheck:{status:"incomplete"}};
    try {
      const {report,receipt} = compareArchive(out,options.recheck);
      return {...report,recheck:receipt};
    } catch (e) {
      const reason = e.message.slice(0,300);
      return {...fresh,status:"unverified",recheck:{status:"mismatch",fresh:fresh.status},
        failures:[{id:"recheck",reason},...fresh.failures]};
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
}
