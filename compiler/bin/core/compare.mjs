// Locate the first mismatch in two plain JSON observations.
export function difference(expected,actual,where="report",depth=0) {
  if (expected === actual) return;
  if (depth > 48 || !expected || !actual || typeof expected !== "object" || typeof actual !== "object" ||
      Array.isArray(expected) !== Array.isArray(actual)) return where;
  if (Array.isArray(expected) && expected.length !== actual.length) return where+".length";
  for (const [key,value] of Object.entries(expected)) {
    const path = where+(Array.isArray(expected) ? "["+key+"]" : "."+key);
    if (!Object.hasOwn(actual,key)) return path;
    const gap = difference(value,actual[key],path,depth+1);
    if (gap) return gap;
  }
  if (Object.keys(expected).length !== Object.keys(actual).length) return where;
}
