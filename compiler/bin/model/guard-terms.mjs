// One occurrence of an executable request or reply check. The caller
// supplies a private namespace and the shared literal numbering.
import { and } from "./induction-logic.mjs";
import { requireThat,wireKey } from "./load.mjs";
import { rename } from "./source-prefix.mjs";
import { atoms } from "./source-product.mjs";

const primitive = t => t==="String" ? "string" : t==="Bool" ? "boolean" :
  ["Int","Nat","Instant","Duration","AttemptId"].includes(t) ? "number" : undefined;

export function cells(role, shape, terms) {
  const result = new Map();
  for (const [field,type] of Object.entries(shape)) {
    if (!terms[field] || field.includes("#")) continue;
    const path = [role,...field.split(".").slice(1).map(wireKey)].join(".");
    requireThat(!result.has(path),"Ambiguous guard field");
    result.set(path,{type,term:terms[field]});
  }
  return result;
}

function connect(query,fields,translate) {
  const tests=[],linked=[];
  for (const v of query.variables) {
    const value=fields.get(v.field);
    if (value && primitive(value.type)===v.type) {
      tests.push("(= "+value.term+" "+translate(v.id,value.type)+")");
      linked.push(v.field);
    }
  }
  return {tests,linked};
}

export function guardTerms(query,fields,strings,limit,local,joined=false) {
  const {translate}=atoms(query.strings,strings,limit,local);
  const bind=extra=>connect(query,extra,translate);
  const {tests,linked}=bind(fields);
  tests.push(local("oldAccepts"));
  // An assertion in a reply query includes admission of its request.
  // Keep it inside this occurrence. A blocked exchange cannot turn an
  // unrelated handler or alternative launch into an impossible case.
  const definitions=[];
  let base;
  for (const line of query.smt.split("\n")) {
    if (!line || line==="(set-option :produce-models true)") continue;
    if (joined && (line==="(declare-fun appendText (Int Int) Int)" ||
        line==="(declare-fun fitsText (Int Int) Bool)")) {
      definitions.push(line);
      continue;
    }
    // Drop the compiler's cancellation axioms. Weakening the comparison
    // leaves a successful real append possible in the length model.
    if (joined && line.startsWith("(assert (=> (and (fitsText ")) continue;
    const assertion=/^\(assert (.+)\)$/.exec(line);
    if (assertion) {
      requireThat(!base,"Multiple exchange domains");
      base=assertion[1];
    } else {
      requireThat(/^\((declare-const x\d+|define-fun (?:t\d+|oldTyped|oldAccepts|newAccepts)) /.test(line),
        "Unsupported exchange declarations");
      definitions.push(line);
    }
  }
  requireThat(base,"Missing exchange domain");
  if (joined) requireThat(base==="true","Expected a direct request domain");
  if (base!=="true") tests.push(local(base));
  if (joined) definitions.push(textLengths(query,translate));
  return {header:local(definitions.join("\n")+"\n"),condition:and(tests),linked,bind};
}

// A successful JavaScript append preserves every UTF-16 code unit.
// Look up the shared length only after translating a private atom to
// the same numbering used to link request fields and context.
// Do not assume an append succeeds, or infer equality from equal lengths.
function textLengths({joins,smt},translate) {
  let text="(define-fun textLength ((atom Int)) Int (jointLength "+translate("atom","String")+"))\n";
  for (const [out,x,y] of joins) {
    requireThat(/^t\d+$/.test(out) && [x,y].every(t=>/^[tx]?\d+$/.test(t)) &&
      smt.includes("(define-fun "+out+" () Int (appendText "+x+" "+y+"))\n"),"Unbound guard append");
    text+="(assert (=> (fitsText "+x+" "+y+") (and "+
      "(<= 0 (textLength "+x+")) (<= 0 (textLength "+y+")) "+
      "(= (textLength "+out+") (+ (textLength "+x+") (textLength "+y+"))))))\n";
  }
  return text;
}

// Each send uses its own guard variables. A typed request and an
// accepted request need exactly the same field and literal bindings.
export function requestTerms(query,send,context,strings,limit,index,joined=false) {
  const local=term=>rename(term,"g"+index)
    .replace(/\b(oldTyped|oldAccepts|newAccepts|appendText|fitsText|textLength)\b/g,name=>name+"_"+index);
  const fields=new Map([...cells("request",send.shape,send.fields),...context]);
  const part=guardTerms(query,fields,strings,limit,local,joined);
  const typed=and([...part.bind(fields).tests,local("oldTyped")]);
  return {...part,typed,joined};
}
