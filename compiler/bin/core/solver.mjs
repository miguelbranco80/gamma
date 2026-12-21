// A child can print the requested answers and still die before it exits.
// Successful exit is necessary for every backend response. The caller
// separately checks the answer grammar and proof obligations.
import { spawnSync } from "node:child_process";
import { requireThat } from "../model/load.mjs";

const bytes = 16 << 20;
export function invoke(command,args,input,timeout=12000,maxBuffer=bytes) {
  const r = spawnSync(command,args,{encoding:"utf8",timeout,maxBuffer,input});
  if (r.error) throw r.error;
  const error = r.stderr.trim();
  requireThat(r.status === 0 && !r.signal && !error,
    (error || (r.signal ? command+" interrupted by "+r.signal :
      command+" failed ("+r.status+") "+r.stdout.trim())).slice(0,500));
  return r.stdout.trim();
}

const smt = ["-in","-smt2","-T:8"];
export function z3(input,args=smt,timeout=12000,limit=bytes,outputLimit=limit) {
  requireThat(!input || input.length<=limit,"Solver input budget exceeded");
  return invoke("z3",args,input,timeout,outputLimit);
}

// A certificate may ask thousands of questions of one prefix. Each
// question sees the prefix alone, regardless of earlier answers.
export function isolated(term) {
  requireThat(typeof term==="string" && term.length>0,"Missing solver proposition");
  return "(push 1)\n(assert "+term+")\n(check-sat)\n(pop 1)\n";
}

// Speculative rounds can drop an undecided guess. A final check must
// account for every question. No missing answer is ever 'unsat'.
export function answers(text,count,{partial=false}={}) {
  const values = text.trim() ? text.trim().split(/\s+/) : [];
  if (partial && values.length<=count && values.at(-1)==="timeout") values.pop();
  else requireThat(values.length===count,"The solver returned an incomplete answer");
  requireThat(values.every(x=>x==="sat" || x==="unsat" || x==="unknown"),
    "The solver returned an incomplete answer (unexpected output)");
  return values;
}
