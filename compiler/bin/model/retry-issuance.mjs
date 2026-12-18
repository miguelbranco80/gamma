// A retry may copy an earlier choice. An arbitrary saved value could
// enable the adverse issue, so prove the whole issue condition impossible
// on entry and preserved on every subsequent update in the issuing state.
import { and,or } from "./induction-logic.mjs";
import { rename,solve } from "./source-prefix.mjs";

const caps={ incoming:32,bytes:4<<20,ms:2000 };
const equal=(x,y)=>"(= "+x+" "+y+")";
const step=x=>rename(x,"change");

function question(plan,c) {
  const {active,site,source}=c;
  const {reply,requests,header,adverse}=source;
  const issuers=requests.filter(s=>s.from!==null);
  if (!issuers.length || issuers.some(s=>s.from!==active.state || !s.prior)) return;
  const current=x=>rename(x,"origin"+site.handler);
  const again=x=>rename(x,"retry"+site.handler);
  if (current(adverse)!==c.base) return;
  // Only the selected issuing alternative runs. Other handlers can
  // read the same pre-state without restricting that alternative.
  const saved=new Map();
  for (const {prior} of issuers) for (const field of active.fields) {
    const id=prior[field];
    if (!id || saved.has(id) && field!==saved.get(id)) return;
    saved.set(id,field);
  }
  // Keep the eventual answer, clocks, context and the hypothetical
  // issuer inputs fixed. Only the issuer's pre-state changes.
  const names=new Set([...header.matchAll(/^\(declare-const (x\d+) /gm)].map(m=>m[1]));
  if ([...saved.keys()].some(id=>!names.has(id))) return;
  const fixed=and([...names].filter(id=>!saved.has(id)).map(id=>equal(current(id),again(id))));
  const incoming=[],cases=[];
  let bytes=header.length;
  for (const h of plan.handlers) for (const [j,r] of h.routes.entries()) {
    if (r.to!==active.state) continue;
    if (incoming.length>=caps.incoming || active.fields.some(f=>!r.updates[f])) return;
    const own=h.from===active.state;
    const terms=[step(h.domain),step(r.when)];
    for (const [key,id] of Object.entries(reply.vars)) if (key.startsWith("start.")) {
      if (!h.vars[key]) return;
      terms.push(equal(current(id),step(h.vars[key])));
    }
    for (const [id,field] of saved) {
      if (own && !h.vars[field]) return;
      if (own) terms.push(equal(current(id),step(h.vars[field])));
      terms.push(equal((own?again:current)(id),step(r.updates[field])));
    }
    // Same-tag enter cancels older attempts, but the state it writes
    // can still supply the next caller or retry.
    if (own) terms.push(fixed,"(not "+c.base+")",again(adverse));
    else terms.push(c.base);
    incoming.push({from:h.from,event:h.event,exit:j+1,line:r.line,entered:r.entered});
    const test=and(terms);
    if ((bytes+=test.length)>caps.bytes) return;
    cases.push(test);
  }
  if (!incoming.some(k=>k.from!==active.state)) return;
  return {incoming,cases,copy:again(header)};
}

export function retryIssuance(plan,header,candidates) {
  const headers=new Map(),trials=[];
  let bytes=header.length;
  for (const c of candidates) {
    const q=question(plan,c);
    if (!q) continue;
    const query="(push 1)\n(assert "+or(q.cases)+")\n(check-sat)\n(pop 1)\n";
    const i=c.site.handler;
    if ((bytes+=query.length+(headers.has(i)?0:q.copy.length))>caps.bytes) break;
    headers.set(i,q.copy);
    trials.push({c,query,cases:q.cases,incoming:q.incoming});
  }
  if (!trials.length) return;
  let answers;
  try { answers=solve(header+[...headers.values()].join("")+trials.map(t=>t.query).join(""),caps,caps.ms).split("\n"); }
  catch { return; }
  if (answers.length!==trials.length || answers.some(s=>!["sat","unsat","unknown"].includes(s))) return;
  const selected=[],used=new Set();
  for (const [j,{c,cases,incoming}] of trials.entries()) if (answers[j]==="unsat") {
    used.add(c.site.handler);
    selected.push({...c,priorChecks:cases,goal:{...c.goal,priorIssues:{incoming,caps}}});
  }
  if (selected.length) return {header:[...used].map(i=>headers.get(i)).join(""),selected};
}
