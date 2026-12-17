// Shorten a guard only inside its ordered chain. All comparisons, fields
// and other atoms can independently be true, false or unavailable. That
// last case matters for a read of an absent payload or an unsafe sum.
// A skipped test never turns an unavailable earlier result into "else".
const maxAtoms=10;
const logical=new Set(["not","and","or","ite"]);

function table(tests) {
  const atoms=new Map();
  function scan(x) {
    if (typeof x==="boolean") return;
    if (logical.has(x[0])) x.slice(1).forEach(scan);
    else atoms.set(JSON.stringify(x),undefined);
  }
  tests.forEach(scan);
  if (atoms.size>maxAtoms) return;

  // One bit per assignment. Each ternary digit gives an atom's outcome.
  // Digit two sets neither the true nor the false bit.
  const ones=n=>(1n<<n)-1n;
  const all=ones(3n**BigInt(atoms.size));
  let width=1n;
  for (const key of atoms.keys()) {
    const yes=ones(width)*(all/ones(3n*width));
    atoms.set(key,[yes,yes<<width]);
    width*=3n;
  }
  const cache=new Map([[true,[all,0n]],[false,[0n,all]]]);
  function outcome(x) {
    if (!cache.has(x)) cache.set(x,compute(x));
    return cache.get(x);
  }
  function compute(x) {
    const [op,a,b,c]=x;
    if (!logical.has(op)) return atoms.get(JSON.stringify(x));
    const [yes,no]=outcome(a);
    if (op==="not") return [no,yes];
    if (op==="ite") {
      const [ty,tn]=outcome(b),[fy,fn]=outcome(c);
      return [(yes&ty)|(no&fy),(yes&tn)|(no&fn)];
    }
    // "and" continues on true and "or" continues on false.
    return x.slice(2).reduce(([y,n],arg)=>{
      const [u,v]=outcome(arg);
      return op==="and" ? [y&u,n|(y&v)] : [y|(n&u),n&v];
    },[yes,no]);
  }
  return {all,outcome};
}

export function shorterGuards(tests) {
  const t=table(tests);
  if (!t) return;
  const {all,outcome}=t;
  function shorten(x,live) {
    const [yes,no]=outcome(x);
    if (!live) return x;
    if ((live&yes)===live) return true;
    if ((live&no)===live) return false;
    const [op,a,b,c]=x;
    if (op==="not") return ["not",shorten(a,live)];
    if (op==="ite") {
      const [on,off]=outcome(a), test=shorten(a,live);
      if (test===true) return shorten(b,live);
      if (test===false) return shorten(c,live);
      return ["ite",test,shorten(b,live&on),shorten(c,live&off)];
    }
    if (op!=="and" && op!=="or") return x;
    const and=op==="and", terms=[];
    for (const part of x.slice(1)) {
      const term=shorten(part,live);
      // A contradiction after a partial read cannot erase that read.
      // Keep its actual comparison visible instead of "and false".
      if (term!==and) terms.push(term===!and ? part : term);
      live&=outcome(part)[and?0:1];
    }
    return terms.length===1 ? terms[0] : [op,...terms];
  }

  let live=all;
  const labels=[];
  for (const test of tests) {
    const [yes,no]=outcome(test);
    if (!yes || (yes&live)!==yes) return; // Overlap or an earlier failed read.
    const label=shorten(test,live), [accept,reject]=outcome(label);
    // Check every displayed row against its independent original guard,
    // including where the guard must stop without a result.
    if ((live&accept)!==yes || (live&reject)!==(live&no)) return;
    labels.push(label);
    live&=reject;
  }
  return labels;
}
