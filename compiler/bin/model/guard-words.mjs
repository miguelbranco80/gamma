// Relate successful appends to the same words in another request or
// the caller decision. Use UTF-16 code units, including lone surrogates.
// Any real string assignment has an injective numbering. The reverse
// map only constrains atoms actually mentioned here. No quantifiers.
import {requireThat} from "./load.mjs";

function literal(s) {
  if (!s.length) return "(as seq.empty (Seq Int))";
  const units=Array.from({length:s.length},(_,i)=>"(seq.unit "+s.charCodeAt(i)+")");
  return units.length===1 ? units[0] : "(seq.++ "+units.join(" ")+")";
}

const inverse=id=>"(= (jointId (jointWord "+id+")) "+id+")";

export function wordTable(strings) {
  let text="(declare-fun jointLength (Int) Int)\n(declare-fun jointWord (Int) (Seq Int))\n"+
    "(declare-fun jointId ((Seq Int)) Int)\n";
  // Cap expansion of constants only. A longer literal still has a known
  // length and a distinct identity. Incoming strings have no such limit.
  let units=512;
  for (const [i,s] of strings.entries()) {
    text+="(assert (= (jointLength "+i+") "+s.length+"))\n";
    if (s.length>units) continue;
    units-=s.length;
    text+="(assert (and "+inverse(i)+" (= (jointWord "+i+") "+literal(s)+")))\n";
  }
  return text;
}

export function guardWords({joins,smt},translate) {
  let text="(define-fun wordAtom ((atom Int)) Int "+translate("atom","String")+")\n"+
    "(define-fun textLength ((atom Int)) Int (jointLength (wordAtom atom)))\n"+
    "(define-fun textWord ((atom Int)) (Seq Int) (jointWord (wordAtom atom)))\n";
  for (const [out,x,y] of joins) {
    requireThat(/^t\d+$/.test(out) && [x,y].every(t=>/^[tx]?\d+$/.test(t)) &&
      smt.includes("(define-fun "+out+" () Int (appendText "+x+" "+y+"))\n"),"Unbound guard append");
    const identities=[out,x,y].map(t=>inverse("(wordAtom "+t+")")).join(" ");
    text+="(assert (=> (fitsText "+x+" "+y+") (and "+identities+" "+
      "(<= 0 (textLength "+x+")) (<= 0 (textLength "+y+")) "+
      "(= (textLength "+out+") (+ (textLength "+x+") (textLength "+y+"))) "+
      "(= (textWord "+out+") (seq.++ (textWord "+x+") (textWord "+y+"))))))\n";
  }
  return text;
}
