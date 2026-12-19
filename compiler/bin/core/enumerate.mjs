// All satisfying assignments to selected Boolean observations. This is
// discovery only. A separate non-interactive query checks complete coverage
// of the actual table, including every edge with no surviving row.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { and } from "../model/induction-logic.mjs";
import { requireThat } from "../model/load.mjs";
import { not } from "./graph.mjs";

export const cube = (terms,values)=>and(terms.map((t,i)=>values[i] ? t : not(t)));

export async function enumerate(header,groups,{limit=2048,ms=30000}={}) {
  const z = spawn("z3",["-in","-smt2"],{timeout:ms});
  let error,stderr = "";
  z.on("error",e=>{error = e});
  z.stdin.on("error",e=>{error = e});
  z.stderr.on("data",s=>{if (stderr.length < 500) stderr += s});
  const lines = createInterface({input:z.stdout,crlfDelay:Infinity});
  const iterator = lines[Symbol.asyncIterator]();
  const closed = new Promise(resolve=>z.on("close",(code,signal)=>resolve({code,signal})));
  const send = command=>z.stdin.write(command+"\n");
  async function ask(command) {
    send(command+'\n(echo "end")');
    const reply = [];
    for (;;) {
      const {value,done} = await iterator.next();
      requireThat(!done && reply.length < 2048,error?.message ?? (stderr || "Incomplete finite enumeration"));
      if (value === "end") return reply.join(" ").trim();
      reply.push(value);
    }
  }
  let size = 0;
  const results = [];
  try {
    send("(set-option :timeout 2000)\n"+header);
    for (const {premise,terms} of groups) {
      requireThat(terms.length > 0 && terms.length <= 256,"Finite projection width exceeded");
      const rows = [], ids = terms.map((_,i)=>"p"+i);
      results.push(rows);
      send("(push)\n(assert "+premise+")");
      for (const [i,t] of terms.entries()) send(`(define-fun ${ids[i]} () Bool ${t})`);
      for (;;) {
        const answer = await ask("(check-sat)");
        if (answer === "unsat") break;
        requireThat(answer === "sat","Finite projection returned "+answer.slice(0,250));
        requireThat(++size <= limit,"Finite projection row budget exceeded");
        const value = await ask("(get-value ("+ids.join(" ")+"))");
        const pairs = [...value.matchAll(/\((p\d+)\s+(true|false)\)/g)];
        requireThat(value.replace(/\s/g,"") === "("+pairs.map(m=>"("+m[1]+m[2]+")").join("")+")" &&
          pairs.length === ids.length && pairs.every((p,i)=>p[1] === ids[i]),"Malformed Boolean valuation");
        const bits = pairs.map(p=>p[2] === "true");
        rows.push(bits);
        send("(assert "+not(cube(ids,bits))+")");
      }
      send("(pop)");
    }
    z.stdin.end("(exit)\n");
    const {code} = await closed;
    requireThat(code === 0 && !stderr && !error,error?.message ?? (stderr || "Finite solver failed"));
    return results;
  } finally {
    lines.close();
    if (z.exitCode === null) z.kill();
    await closed;
  }
}
