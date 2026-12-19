// Count occurrences on all paths in the validated decision table.
// Include even rows subsequently ruled out by a scheduler or a veto.
// A projected cycle can therefore be spurious. No cut-off on path length.
import { requireThat,same } from "../model/load.mjs";
import { components,reverse } from "./digraph.mjs";

const nat = n=>Number.isSafeInteger(n) && n >= 0;

function walk(edges,start,end,allow=()=>true) {
  const via = new Map([[start,null]]);
  for (const i of via.keys()) {
    if (end(i)) {
      const rows = [];
      for (let e=via.get(i); e; e=via.get(e.from)) rows.push(e.row);
      return rows.reverse();
    }
    for (const e of edges[i]) if (!via.has(e.to) && allow(e)) via.set(e.to,e);
  }
  throw Error("Missing count witness");
}

// Zero-weight edges can connect an entire region, in either direction.
// One positive edge inside it gives a repeatable walk. Otherwise the
// regions form an acyclic graph on which longest paths are well defined.
function longest(regions,edges,w) {
  const rank = edges.map(()=>null);
  rank[0] = 0;
  let limit = 0;
  for (const region of regions) {
    let height = 0;
    for (const u of region) height = Math.max(height,rank[u] ?? 0);
    for (const u of region) {
      rank[u] = height;
      for (const e of edges[u]) {
        const weight = w[e.row-1];
        if (region.has(e.to)) {
          if (weight) return {status:"cycle",prefix:walk(edges,0,i=>i===u),
            loop:[e.row,...walk(edges,e.to,i=>i===u)]};
        } else rank[e.to] = Math.max(rank[e.to] ?? 0,height+weight);
      }
    }
    limit = Math.max(limit,height);
  }
  const path = walk(edges,0,i=>rank[i] === limit,e=>rank[e.from]+w[e.row-1] === rank[e.to]);
  return {status:"bounded",limit,rank,path};
}

function ports({shape}) {
  const list = shape.operations.map(o=>({operation:o.operation,kind:"send"}));
  if (shape.local) list.push({operation:shape.local.operation,kind:"post"});
  requireThat(new Set(list.map(p=>p.operation)).size === list.length,"Ambiguous operation for counting");
  return list;
}

export function commandBounds(table) {
  const {moves,states} = table;
  const edges = Array.from({length:states.length+1},()=>[]);
  const counts = ports(table);
  const costs = new Map(counts.map(p=>[p.kind+"/"+p.operation,moves.map(()=>0)]));
  for (const [i,{from,to,marks}] of moves.entries()) {
    requireThat(nat(from) && nat(to) && edges[from] && edges[to] && to,"Invalid command transition");
    edges[from].push({from,to,row:i+1});
    for (const k of marks) if (/^(post|send)\//.test(k)) {
      const [kind,site,operation,...rest] = k.split("/");
      const w = costs.get(kind+"/"+operation);
      requireThat(w && /^\d+$/.test(site) && !rest.length,"Invalid command observation");
      w[i]++;
    }
  }
  const reached = new Set([0]);
  for (const i of reached) for (const e of edges[i]) reached.add(e.to);
  const regions = [...components(edges,reverse(edges),i=>reached.has(i))];
  const rows = counts.map(p=>({...p,...longest(regions,edges,costs.get(p.kind+"/"+p.operation))}));
  checkBounds(table,rows);
  return rows;
}

// Read the raw site marks independently. A repeated command counts
// twice even when the two destinations and payloads are identical.
export function charges(table,{operation,kind}) {
  return table.moves.map(({from,to,marks})=>({from,to,weight:marks.filter(k=>
    k.startsWith(kind+"/") && k.endsWith("/"+operation)).length}));
}

// Check either a closed upper bound and an attaining path, or a reachable
// positive loop. Neither case requires trusting the component algorithm.
export function checkBounds(table,rows) {
  requireThat(same(ports(table),rows.map(({operation,kind})=>({operation,kind}))),"Changed count inventory");
  for (const r of rows) {
    const edges = charges(table,r);
    let at = 0;
    function take(ids) {
      let n = 0;
      for (const id of ids) {
        const e = edges[id-1];
        requireThat(nat(id) && e?.from === at,"Disconnected count witness");
        at = e.to;
        n += e.weight;
      }
      return n;
    }
    if (r.status === "cycle") {
      take(r.prefix);
      const entry = at;
      requireThat(take(r.loop) > 0 && at === entry,"Expected a closed positive loop");
      continue;
    }
    const {rank,limit,path} = r;
    requireThat(r.status === "bounded" && nat(limit) && rank.length === table.states.length+1 &&
      rank[0] === 0 && rank.every(x=>x === null || nat(x) && x <= limit),"Invalid count bound");
    for (const {from,to,weight} of edges) if (rank[from] !== null)
      requireThat(nat(rank[to]) && rank[from]+weight <= rank[to],"Uncovered command transition");
    requireThat(take(path) === limit,"Count witness missed the bound");
  }
}

// The fixed theorem handles induction and atomic groups. This instance
// checks the base and all weighted edges by kernel reduction. Every
// interpolated term is a number or a fixed token.
export function countInstance(index,table,row) {
  requireThat(nat(index) && row.status === "bounded" && nat(row.limit),"Invalid Lean bound");
  const edges = charges(table,row).map(({from,to,weight})=>{
    requireThat(nat(from) && nat(to),"Invalid Lean transition");
    return `⟨${from}, ${to}, ${weight}⟩`;
  });
  // Generate a balanced lookup over runs of equal ranks. A linear
  // literal match can use most of the kernel budget just on lookup.
  const bands = [];
  for (const [i,n] of row.rank.entries()) {
    requireThat(n === null || nat(n),"Invalid Lean rank");
    if (n !== bands.at(-1)?.n) bands.push({start:i,n});
  }
  requireThat(bands.length,"Empty count certificate");
  function branch(a,b,indent) {
    if (a === b) return bands[a].n === null ? "none" : "some "+bands[a].n;
    const m = Math.ceil((a+b)/2);
    const left = branch(a,m-1,indent+"  "), right = branch(m,b,indent+"  ");
    return `(if i < ${bands[m].start} then ${left}\n${indent}else ${right})`;
  }
  const ns = "Cost"+index;
  const source = `
namespace ${ns}
open Gamma Gamma.Count
set_option maxRecDepth 32768
set_option maxHeartbeats 8000000
def edges : List Edge := [
  ${edges.join(",\n  ")}]
def rank (i : Nat) : Option Nat :=
  if i < ${row.rank.length} then
    ${branch(0,bands.length-1,"    ")}
  else none
theorem maximum {s : Cut} (run : Path (Atomic (Step edges)) ⟨0,0⟩ s) :
    s.issued ≤ ${row.limit} :=
  Gamma.Count.bound (rank := rank) rfl (by decide +kernel) run
end ${ns}
#print axioms ${ns}.maximum
`;
  return {names:[ns+".maximum"],source};
}

// Repeat a charged region only to look for a contradiction or to
// propose a concrete sample. Finitely many turns cannot prove a loop.
export function samplePath(r,length) {
  if (r.status === "bounded") return {rows:r.path,count:1};
  const count = Math.min(12,Math.max(0,Math.floor((length-r.prefix.length)/r.loop.length)));
  return {rows:r.prefix.concat(Array(count).fill(r.loop).flat()),count};
}

// A claim is a separate transaction. Link the two projections by the
// exact number of committed commands on this route. Read recovery can
// create another handoff, but it cannot retire a second answer.
export function deliveryInstance(index,limit,mode) {
  requireThat(nat(index) && nat(limit) && ["read","write"].includes(mode),"Invalid worker bound");
  const ns = "Cost"+index;
  const names = [ns+".settlements"];
  if (mode === "write") names.push(ns+".calls");
  const source = `
namespace ${ns}
open Gamma Gamma.Count
variable {s : Cut} {pending dispatched uncalled accepted callsMade : Nat}
  (program : Path (Atomic (Step edges)) ⟨0,0⟩ s)
  (worker : Worker.Run ${mode === "read"} s.issued pending dispatched uncalled accepted callsMade)

include program worker

theorem settlements : accepted ≤ ${limit} :=
  Nat.le_trans (Nat.le_add_right accepted dispatched)
    (Nat.le_trans (Nat.le_add_right _ pending)
      (Nat.le_trans (Worker.retirements worker) (maximum program)))
${mode === "write" ? `
theorem calls : callsMade ≤ ${limit} :=
  Worker.direct worker (maximum program)
` : ""}end ${ns}
${names.map(n=>"#print axioms "+n).join("\n")}
`;
  return {source,names};
}
