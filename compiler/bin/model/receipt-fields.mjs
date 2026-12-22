import { sameValue } from "../../../runtime/src/index.ts";
import { same } from "./load.mjs";
import { examples } from "./sample-values.mjs";

function fields(p,type) {
  const shape = typeof type==="string" && Object.hasOwn(p.layout.types,type) ? p.layout.types[type] : type;
  if (shape?.[0]==="record") return shape[1];
}

// Start with the record sent to the service. Then ask what would happen
// if a single field of the returned receipt differed. Never change the
// write or the lookup. A failed guard cannot supply a terminal example.
export function echoVariants(p,type,args,limit) {
  const matching = args.filter(a=>same(type,a.type));
  if (matching.length!==1 || !fields(p,type)) return [];
  const seed = matching[0].value, values = [seed];
  let visited = 0;
  function vary(t,v,copy,depth) {
    if (++visited>64 || depth>4 || values.length>=limit) return;
    const record = fields(p,t);
    if (record) {
      for (const [k,child] of Object.entries(record)) {
        if (visited>=64 || values.length>=limit) break;
        vary(child,v[k],x=>copy({ ...v,[k]:x }),depth+1);
      }
    } else if (["boolean","string","number"].includes(typeof v)) {
      const other = examples(p,t,4).find(x=>typeof v===typeof x && !sameValue(v,x));
      if (other!==undefined) values.push(copy(other));
    }
  }
  vary(type,seed,x=>x,0);
  return values;
}
