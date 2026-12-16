// This is a reader for a concrete, validated value. The compiler supplies
// only type names whose linear annotation was erased in the generated code.
// Never consult the TLA+ obligation bits or assume any saved field is present.
import { requireThat } from "./load.mjs";

export function handles({machine,layout,linear}, state) {
  machine.protocol.state(machine.version,state);
  const shape = layout.states[machine.version][state.tag];
  const named = new Set(linear);
  requireThat(linear.every(name=>Object.hasOwn(layout.types,name)), "Missing declared linear type");
  let budget = 4096;
  function live(t,v) {
    requireThat(--budget >= 0, "Saved value is too large to inspect");
    if (t === null) return false;
    if (typeof t === "string") {
      if (named.has(t)) return true;
      return Object.hasOwn(layout.types,t) && live(layout.types[t],v);
    }
    const [kind,a,b] = t;
    switch (kind) {
      case "refined": return live(a,v);
      case "record": return Object.entries(a).some(([k,field])=>live(field,v[k]));
      case "variants": return live(a[v.tag],v.value);
      case "Option": return v.tag === "Some" && live(a,v.value);
      case "Result": return live(v.tag === "Ok" ? a : b,v.value);
      case "Set":
      case "List": return v.some(item=>live(a,item));
      case "Map": return v.some(([key,value])=>live(a,key) || live(b,value));
      default: throw Error("Cannot inspect saved type " + kind);
    }
  }
  const fields = shape?.[0] === "record" ? Object.entries(shape[1]) : [];
  const slots = Object.fromEntries(fields.filter(([,t])=>t[0]==="Option" && named.has(t[1]))
    .map(([key])=>[key,state.value[key].tag==="Some"]));
  return { live:live(shape,state.value), slots };
}
