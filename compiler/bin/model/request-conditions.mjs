// A repeated value in SQLite does not establish a constant. Check the
// compiler's joined terms against *all* occurrences in the same source
// projection, including retries outside the selected exchange and sends in
// other branches. Only plain integer literals and direct start copies.
import { numeric } from "./induction-logic.mjs";
import { methodOf, same, wireKey } from "./load.mjs";

const wire = key => key.split(".").slice(1).map(wireKey).join(".");

function numbers(operation,sites,terms,starts) {
  const result = new Map();
  // The current source table describes unlaned operations. Do not combine
  // fields across lanes or silently skip another lane of the same method.
  if (!sites?.length || sites.some(({s})=>s.operation!==operation || !["read","write"].includes(s.kind))) return result;
  const fields = Object.keys(sites[0].s.shape).filter(k=>!k.includes("#"));
  for (const [field,keys] of Map.groupBy(fields,wire)) {
    const [key] = keys;
    const matches = terms.get(operation+"."+field);
    if (keys.length!==1 || matches?.length!==1 || matches[0].joined!==false) continue;
    const [{term,lines}] = matches;
    if (!Array.isArray(term)) continue;
    const constant = term[0]==="int" && term.length===2 && Number.isSafeInteger(term[1]);
    const inputs = term[0]==="arg" && starts.get(term.slice(1).join("."));
    const start = inputs?.length===1 ? inputs[0] : undefined;
    if (!constant && !start) continue;
    const atom = h => start ? h.vars[start] : term[1]<0 ? "(- "+(-term[1])+")" : String(term[1]);
    if (sites.every(({h,s})=>lines.includes(s.line) && numeric(s.shape[key]) &&
        s.fields[key] && s.fields[key]===atom(h)))
      result.set(field,{ operation,field,lines,term,start });
  }
  return result;
}

// Pair selection is only for presentation. Each equality below holds
// independently of whether these operations can occur together.
export function requestConditions(plan,rows) {
  if (!plan.digest || !plan.exchangeTerms?.all) return;
  const pairs = rows.filter(r=>r.source==="reply" && r.request && r.operation!==r.request &&
    (r.example || r.pairs?.length));
  if (!pairs.length) return;
  const all = plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends.map(s=>({h,s}))));
  const sites = Map.groupBy(all,({s})=>methodOf(s.operation));
  const terms = Map.groupBy(plan.exchangeTerms.all,f=>f.name);
  const starts = Map.groupBy(Object.keys(plan.context).filter(k=>k.startsWith("start.") &&
    !k.includes("#") && numeric(plan.context[k])),wire);
  const methods = new Map();
  function fields(op) {
    if (!methods.has(op)) methods.set(op,numbers(op,sites.get(op),terms,starts));
    return methods.get(op);
  }
  const found = new Map();
  for (const row of pairs) {
    for (const [field,request] of fields(row.request)) {
      const write = fields(row.operation).get(field);
      if (!write || !!request.start===!!write.start) continue;
      const [variable,fixed] = request.start ? [request,write] : [write,request];
      const key = JSON.stringify([row.request,row.operation,field]);
      found.set(key,{ request,write,whenDifferent:{ a:variable.start,op:"!=",b:fixed.term[1] } });
    }
  }
  if (found.size) return { digest:plan.digest,rows:[...found.values()],
    scope:"Every pair of these fields queued successfully in one fresh instance. " +
      "The condition is necessary and sufficient for unequal values. No guarantee that both queue or ought to agree." };
}

export function conditionLine(conditions,sources,request,write,fixed,field,from,n) {
  function agrees(f) {
    const fields = sources.filter(s=>s.name===f.operation+"."+field);
    if (f.field!==field || fields.length!==1 || !fields[0].stable ||
        !same(fields[0].term,f.term) || !same(fields[0].lines,f.lines)) return false;
    return f.operation===fixed.kind ? same(f.term,["int",n]) :
      f.start===from && same(f.term,["arg",...wire(from).split(".")]);
  }
  const match = conditions?.rows?.some(r=>r.request.operation===request.kind && r.write.operation===write.kind &&
    same(r.whenDifferent,{a:from,op:"!=",b:n}) && agrees(r.request) && agrees(r.write));
  if (match) return "Source check · For every pair queued in one fresh run, "+field+" differs exactly when "+from+" != "+n+".";
}
