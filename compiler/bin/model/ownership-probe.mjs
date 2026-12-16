// Both the generated step and the argument/result validators of a pure
// helper defensively copy inputs. Preserve those exact edges in a private
// observer. Equal fields alone cannot join two ownership paths.
import { defineValues as values, snapshotValue as snapshot } from "../../../runtime/src/index.ts";
import { requireThat } from "./load.mjs";
export * from "../../../runtime/src/index.ts";

let copies;
function copied(value, result) {
  if (!copies || !result || typeof result !== "object") return result;
  const pending = [[value, result]];
  for (const [origin, clone] of pending) {
    requireThat(pending.length <= 4096 && origin && typeof origin === "object", "Unexpected snapshot shape");
    const source = copies.get(origin) ?? origin;
    if (copies.has(clone)) {
      requireThat(copies.get(clone) === source, "Ambiguous snapshot");
      continue;
    }
    copies.set(clone, source);
    for (const [key, field] of Object.entries(clone)) if (field && typeof field === "object") {
      const descriptor = Object.getOwnPropertyDescriptor(origin, key);
      requireThat(descriptor && Object.hasOwn(descriptor, "value"), "Expected plain input data");
      pending.push([descriptor.value, field]);
    }
  }
  return result;
}

export function snapshotValue(value) {
  return copied(value, snapshot(value));
}

export function defineValues(types) {
  const original = values(types);
  return { ...original, value(type, value, path) {
    return copied(value, original.value(type, value, path));
  } };
}

export function observe({ observed, closes }, records) {
  return { ...observed,
    init(...args) {
      const step = observed.init(...args);
      records.push({ step, closes: closes.splice(0) });
      return step;
    },
    step(before, event, ...args) {
      const outer = copies;
      copies = new WeakMap();
      try {
        const step = observed.step(before, event, ...args);
        records.push({ before, event, copies, step, closes: closes.splice(0) });
        return step;
      } finally { copies = outer; }
    },
  };
}
