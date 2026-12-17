// Offer quantities often survive in a nested minimum, or only in the
// guard when an all-or-nothing decision copies the target. Treat both
// trees as suggestions. The proof knows nothing about these rewrites.
const field=x=>Array.isArray(x) && x[0]==="field" && x[2]==="number" &&
  /^(saved|input|start)(\.\w+)*$/.test(x[1]) && x[1];
const distinct=xs=>[...new Map(xs.map(x=>[JSON.stringify(x),x])).values()];

function cap(x) {
  const key=field(x);
  if (key) return {key};
  if (x?.[0]!=="-") return;
  const a=cap(x[1]), b=field(x[2]);
  if (!a) return;
  if (b && !a.minus) return {...a,minus:b};
  if (Number.isSafeInteger(x[2]) && x[2]>0 && !a.offset) return {...a,offset:x[2]};
}

// Read possible upper bounds from result arms, ignoring tests. For
// instance max(a,b) yields the very same guesses as min(a,b).
function collect(x) {
  if (x===0) return [];
  if (x?.[0]==="ite") {
    const a=collect(x[2]), b=collect(x[3]);
    if (a && b && a.length+b.length<=10) return [...a,...b];
    return;
  }
  const leaf=cap(x);
  return leaf && [leaf];
}

function* thresholds(x) {
  if (x?.[0]!=="ite") return;
  const [,guard,a,b]=x;
  if (guard?.[0]===">" && field(guard[1]) && Number.isSafeInteger(guard[2]) &&
      guard[2]>0 && field(guard[1])===field(a) && b===0)
    yield {key:field(a),above:guard[2]};
  yield* thresholds(a);
  yield* thresholds(b);
}

function hints(x) {
  let factor=1, extra;
  if (x?.[0]==="*") {
    const [d,other]=typeof x[1]==="number"?[x[1],x[2]]:[x[2],x[1]];
    if (!Number.isSafeInteger(d) || d<=1 || other?.[0]!=="/" || other[2]!==d) return;
    x=other[1];
    factor=d;
    if (x?.[0]==="+" && Number.isSafeInteger(x[2]) && x[2]>0 && x[2]<d) {
      extra=x[2];
      x=x[1];
    }
  }
  const terms=collect(x);
  if (!terms) return;
  // Prefer a reserve over a repeated raw amount. Even if the reserve
  // can be negative the candidate must pass the independent proof.
  const upper=distinct(terms).filter(a=>a.minus || a.offset ||
    !terms.some(b=>b.key===a.key && (b.minus || b.offset)));
  if (upper.length<2 || upper.length>6) return;
  const gates=distinct([...thresholds(x)]);
  return {upper,factor,...extra && {extra},...gates.length && {gates}};
}

function* trees(x) {
  if (!Array.isArray(x)) return;
  if (x[0]==="ite" || x[0]==="*") {
    yield x;
    return;
  }
  for (const part of x.slice(1)) yield* trees(part);
}

function equalities(condition) {
  const pairs=[];
  for (const t of condition?.all??[]) if (t.op==="==" && t.right && t.type==="string")
    pairs.push([t.left,t.right]);
  for (const t of condition?.rule??[]) {
    if (!Array.isArray(t)) continue;
    const [op,a,b]=t[0]==="not" && t[1]?.[0]==="distinct"?["=",...t[1].slice(1)]:t;
    if (op==="=" && [a,b].every(x=>x?.[0]==="field" && x[2]==="string")) pairs.push([a[1],b[1]]);
  }
  return pairs;
}

export function* quantityProposals(row) {
  if (row.mode!=="read" || !row.complete || row.claim.peer) return;
  const {state,event,line}=row;
  for (const cell of row.claim.cells) {
    if (cell.terminal || !cell.entered || cell.to===state) continue;
    const filters=equalities(cell.condition);
    const guards=(cell.condition?.rule??[]).flatMap(x=>[...trees(x)]);
    for (const {field:key,type,value} of cell.values) {
      if (!key.startsWith("saved") || key.includes("#") || !["Nat","Int"].includes(type)) continue;
      const roots=[value.formula,...guards].filter(Array.isArray);
      for (const candidate of distinct(roots.map(hints).filter(Boolean))) {
        yield {state,event,line,to:cell.to,field:key,...candidate,filters};
      }
    }
  }
}
