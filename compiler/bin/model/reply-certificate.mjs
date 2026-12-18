// The report checksum travels with the JSON. Bind the exact terms and
// source checks to the independently archived solver input as well.
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {hash,requireThat,same} from "./load.mjs";

const kinds={
  replyTotals:{file:"reply-totals",label:"Reply total",answers:()=>["sat","sat","unsat"]},
  replyBalances:{file:"reply-balances",label:"Reply balance",
    answers:law=>["sat",...law.changes.map(()=>"sat"),"unsat"]}
};
export const stamp=({evidence,...body})=>hash(JSON.stringify(body));
const basis=(f,requires,rows)=>hash(JSON.stringify([f.digest,requires,rows,
  ...[f.guards,f.assignments].map(x=>[x.rows,x.proof?.digest,x.proof?.expected])]));
const label=(kind,id)=>"; "+kind.label+" basis SHA256 "+id+"\n";

export const complete=x=>Number.isSafeInteger(x.guards?.branches) && x.guards.checked===x.guards.branches &&
  (!x.guards.checked || x.guards.proof?.digest) && x.assignments?.open===0 && x.assignments.unlisted===0 &&
  x.assignments.checked+x.assignments.inactive===x.assignments.fields && !!x.assignments.proof?.digest;

export function certifyReply(key,plan,base,rows,body,bytes,solve,out) {
  const kind=kinds[key],id=basis(plan,base.digest,rows);
  const script=label(kind,id)+body,expected=rows.flatMap(kind.answers);
  requireThat(script.length<=bytes && solve(script).replaceAll("\r","")===expected.join("\n"),
    "Could not certify "+kind.label.toLowerCase()+"s");
  const proof={digest:hash(script),solver:base.solver,expected,requires:base.digest,basis:id,
    guards:plan.guards.proof?.digest,assignments:plan.assignments.proof?.digest};
  if (out) {
    proof.file=kind.file+".smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  return proof;
}

export function checkedReplyRows(key,facts,dir) {
  const kind=kinds[key],r=facts?.[key],p=r?.proof;
  if (facts?.status!=="proved" || r?.status!=="proved" || !complete(facts) ||
      !r.digest || r.digest!==facts.digest || !p?.digest || !p.requires || p.requires!==facts.proof?.digest ||
      p.guards!==facts.guards?.proof?.digest || p.assignments!==facts.assignments?.proof?.digest ||
      !same(facts.proof.expected,["sat","unsat"]) || !Array.isArray(r.rows) || !r.rows.length ||
      r.evidence!==stamp(r) || p.basis!==basis(facts,p.requires,r.rows) ||
      !same(p.expected,r.rows.flatMap(kind.answers))) return [];
  if (dir) {
    try {
      for (const [name,proof] of [["induction",facts.proof],[kind.file,p],
        ["source-guards",facts.guards.proof],["source-assignments",facts.assignments.proof]]) {
        if (!proof) continue;
        if (proof.file!==name+".smt2") return [];
        const bytes=readFileSync(join(dir,proof.file));
        if (hash(bytes)!==proof.digest || (proof===p && !bytes.toString("utf8").startsWith(label(kind,p.basis)))) return [];
      }
    } catch {return [];}
  }
  return r.rows;
}
