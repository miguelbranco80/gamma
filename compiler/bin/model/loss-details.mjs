// One field alone can be any text. In the same terminal read, does a
// particular public label force the value of another public field?
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {CoverageError} from "./decision-coverage.mjs";
import {and,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {solve} from "./source-prefix.mjs";

const artifact="loss-details.smt2";
const cap=32;
const ask=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const chosen=(rows,op,selector)=>rows.find(r=>r.operation===op && !r.excluded && same(r.selector,selector));

// Only suggest distinctions the program itself makes. Look for a
// terminal label and a stored string that takes at least two different
// literal assignments in that arm. Any other assignments are still
// part of the proof, including assignments to other terminal states.
function* suggestions(plan,answers) {
  const incoming=Map.groupBy(plan.handlers.flatMap(h=>h.routes),r=>r.to);
  for (const label of answers) {
    const a=label.selector;
    if (typeof a.literal!=="string" || !label.values || new Set(label.values.values()).size<2) continue;
    const fixed=[...label.values].filter(([,v])=>v===a.literal).map(([s])=>s);
    if (!fixed.length) continue;
    for (const detail of answers) {
      const b=detail.selector;
      if (a.view!==b.view || typeof b.literal!=="string" || !detail.copies?.size || same(a.path,b.path)) continue;
      const index=plan.strings.indexOf(b.literal);
      if (index<0) continue;
      for (const state of fixed) {
        const key=detail.copies.get(state);
        if (!key) continue;
        const terms=new Set((incoming.get(state)??[]).map(r=>r.updates[key]).filter(x=>/^\d+$/.test(x)));
        if (terms.size>1 && terms.has(String(index))) {
          yield {label,detail,index};
          break;
        }
      }
    }
  }
}

export function lossDetails(plan,answers,endings,base,script,bounds,out) {
  const rows=[];
  try {
    for (const {label,detail,index} of suggestions(plan,answers)) {
      const when=label.selector,then=detail.selector;
      for (const [operation,entries] of endings) {
        const trigger=chosen(base.rows,operation,when);
        if (!trigger || !chosen(base.rows,operation,then)) continue;
        // Suggest only a direct terminal assignment in the marked copy.
        // Prove it against every potential alias, including unknown arms.
        if (!entries.some(({item,tag})=>label.values.get(tag)===when.literal &&
            detail.copies.has(tag) && item.post[detail.copies.get(tag)]===String(index))) continue;
        requireThat(rows.length<cap,"Too many conditional terminal questions");
        const positive=[],negative=[],ends=new Map();
        for (const {item,tag,event} of entries) {
          // A dynamic label can always alias this word. An unprojected
          // detail can always violate the proposed implication.
          if (label.values.has(tag) && label.values.get(tag)!==when.literal) continue;
          if (!ends.has(event)) ends.set(event,[]);
          ends.get(event).push(item.id);
          const term=detail.copies.has(tag) && item.post[detail.copies.get(tag)];
          const matches=detail.values.has(tag)?String(detail.values.get(tag)===then.literal):
            term?"(= "+term+" "+index+")":"false";
          if (label.values.has(tag)) positive.push(and([item.id,matches]));
          negative.push(and([item.id,"(not "+matches+")"]));
        }
        const row={operation,losses:trigger.losses,when,then,events:[]};
        script+="; Terminal implication "+JSON.stringify(row)+"\n"+
          ask(or(positive))+ask(or(negative));
        // The same label can hide a different reason for finishing.
        // Keep every final input the invariant cannot rule out.
        for (const [event,terms] of ends) {
          row.events.push({event});
          script+="; Can "+event+" be the final input?\n"+ask(or(terms));
        }
        rows.push(row);
      }
    }
    if (!rows.length) return;
    const n=base.proof.expected.length;
    const expected=solve(script,bounds).split("\n");
    requireThat(expected.length>=n && expected.every(x=>x==="sat"||x==="unsat"),
      "Unconfirmed conditional terminal certificate");
    if (!same(expected.slice(0,n),base.proof.expected))
      throw new CoverageError("Terminal answers changed while rechecking their induction");
    let i=n;
    for (const r of rows) {
      r.proved=expected[i]==="sat" && expected[i+1]==="unsat";
      i+=2;
      for (const e of r.events) e.excluded=expected[i++]==="unsat";
    }
    requireThat(i===expected.length,"Incomplete terminal implication answers");
    const proof={solver:base.proof.solver,digest:hash(script),expected};
    if (out) {
      writeFileSync(join(out,artifact),script,{flag:"wx"});
      proof.file=artifact;
    }
    if (rows.some(r=>r.proved && r.events.every(e=>e.excluded)))
      throw new CoverageError("A terminal detail has no possible final input");
    return {status:"analyzed",rows,proof,
      scope:"After a listed loss, when a terminal view shows the selected label, it must show the specified detail. The finishing step must handle one of the remaining inputs. No existence or recipient guarantee."};
  } catch (err) {
    if (err instanceof CoverageError) throw err;
    return {status:"unverified",error:err.message.slice(0,180)};
  }
}

export function confirmedDetails(report,rows,out) {
  try {
    if (!rows.length || report.details?.status!=="analyzed") return [];
    const {proof,rows:claims}=report.details, n=report.proof.expected.length;
    if (!claims.length || claims.length>cap || !/^[0-9a-f]{64}$/.test(proof.digest) ||
        proof.solver!==report.proof.solver ||
        !same(proof.expected.slice(0,n),report.proof.expected) ||
        !proof.expected.every(x=>x==="sat"||x==="unsat")) return [];
    if (out) {
      const script=readFileSync(join(out,artifact),"utf8");
      if (proof.file!==artifact || hash(script)!==proof.digest ||
          !script.startsWith(readFileSync(join(out,report.proof.file),"utf8"))) return [];
    }
    let i=n;
    for (const {operation,losses,when,then,proved,events} of claims) {
      if (when.view!==then.view || same(when.path,then.path) ||
          !same(chosen(rows,operation,when)?.losses,losses) || !chosen(rows,operation,then) ||
          proved!==(proof.expected[i]==="sat" && proof.expected[i+1]==="unsat")) return [];
      i+=2;
      if (!events.length || new Set(events.map(e=>e.event)).size!==events.length ||
          proved && events.every(e=>e.excluded)) return [];
      for (const {event,excluded} of events)
        if (!event || excluded!==(proof.expected[i++]==="unsat")) return [];
    }
    return i===proof.expected.length?claims:[];
  } catch {return [];}
}
