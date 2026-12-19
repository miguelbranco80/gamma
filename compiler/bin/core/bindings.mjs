// Read the runtime representation through the same declared field
// path for a bound launch and a failed decision. An inactive payload
// or missing discriminator leaves its symbolic value unconstrained.
import { wireKey } from "../model/load.mjs";

export function bindings(h,roles) {
  const pairs = [];
  for (const key of Object.keys(h.vars)) {
    const [role,...parts] = key.split(".");
    if (!Object.hasOwn(roles,role)) continue;
    let v = roles[role];
    for (const part of parts) {
      if (part.startsWith("#")) {
        if (typeof v?.tag !== "string") { v = undefined; break; }
        if (part === "#isSome" || part === "#isOk" || part.startsWith("#is_")) {
          v = v.tag === part.slice(part.startsWith("#is_") ? 4 : 3);
          break;
        }
        const tag = part.startsWith("#as_") ? part.slice(4) : part.slice(1);
        if (v.tag !== tag) { v = undefined; break; }
        v = v.value;
      } else v = v?.[wireKey(part)];
    }
    if (v !== undefined) pairs.push([key,v]);
  }
  return Object.fromEntries(pairs);
}
