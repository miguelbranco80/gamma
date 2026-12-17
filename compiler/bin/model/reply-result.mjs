// Wire layouts are independent of the observation plan. Check an entire
// selected payload even when only one of its fields appears on screen.
import {requireThat,wireKey} from "./load.mjs";

export const wrong=(x,y)=>"(distinct "+x+" "+y+")";
export const once=xs=>xs.length===1?xs[0]:"(= 1 (+ "+xs.map(x=>"(ite "+x+" 1 0)").join(" ")+"))";
export const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

export function typeAt(layout,shape,parts) {
  let budget=80;
  for (;;) {
    requireThat(--budget>0,"Deep or recursive task result");
    if (typeof shape==="string" && Object.hasOwn(layout.types,shape)) shape=layout.types[shape];
    else if (shape?.[0]==="refined") shape=shape[1];
    else if (!parts.length) return shape;
    else {
      const key=wireKey(parts[0]);
      requireThat(shape?.[0]==="record" && Object.hasOwn(shape[1],key),"Missing task field "+key);
      shape=shape[1][key];
      parts=parts.slice(1);
    }
  }
}

// Independently enumerate the selected wire payload. Two truncated
// projections can agree on every leaf they both happened to retain.
export function payload(layout,ty) {
  const leaves=new Map();
  let left=256;
  function visit(t,k) {
    requireThat(--left>=0,"Variant payload too large");
    if (typeof t==="string" && Object.hasOwn(layout.types,t)) return visit(layout.types[t],k);
    if (t?.[0]==="refined") return visit(t[1],k);
    if (t?.[0]==="record") {
      const entries=Object.entries(t[1]);
      requireThat(entries.length,"Empty record in variant payload");
      for (const [name,v] of entries) visit(v,k+"."+name);
      return;
    }
    requireThat(["String","Int","Nat","Bool","Duration","Instant"].includes(t) && !leaves.has(k),
      "Unsupported or ambiguous variant payload");
    leaves.set(k,t);
  }
  if (ty!==null) visit(ty,"");
  return leaves;
}
