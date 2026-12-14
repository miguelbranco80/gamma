// Concrete inputs are independent of the compiler and both back ends.
// Object insertion order here is the argument order of the Lean statements.
const edit = { operation: "op", channel: "guide", base: "-", blob: "file" };
const edits = [edit, ...["operation", "channel", "base", "blob"].map(k => ({ ...edit, [k]: "other" }))];

export function* cases(target) {
  if (/^(Checks|Bank)\./.test(target)) {
    for (const [req, amount] of [["x", 100], ["x", 200], ["é🙂", Number.MAX_SAFE_INTEGER]]) {
      const ctx = { req, amount };
      if (target.startsWith("Checks.run_")) {
        for (const owner of [req, "other"]) for (const sent of [amount, amount - 1]) {
          yield { ctx, request: { req: owner, amount: sent } };
        }
      } else if (target.startsWith("Checks.cancel_")) {
        for (const owner of [req, "other"]) for (const checkId of [req, req + ":budget", req + ":compliance"]) {
          yield { ctx, request: { req: owner, checkId } };
        }
      } else {
        for (const key of ["payout:" + req, req]) {
          if (target === "Bank.bank_lookup") yield { ctx, request: { key } };
          else for (const owner of [req, "other"]) for (const sent of [amount, amount - 1]) {
            const token = { req: owner, approver: "a", epoch: 1 };
            yield { ctx, request: { token, amount: sent, key } };
          }
        }
      }
    }
  } else if (target === "Objects.inspect") {
    for (const blob of ["file", "other"]) yield { ctx: edit, request: { blob } };
  } else if (target === "Catalog.publish") {
    for (const request of edits) yield { ctx: edit, request };
  } else {
    const ctx = { batch: "b" };
    for (const head of [edit, { ...edit, base: "old" }]) {
      const queue = { operation: "Catalog.publish", head, tail: { tag: "None" } };
      for (const change of [...edits, { ...edit, base: "old" }]) {
        if (target === "Repository.apply") {
          for (const observed of ["-", "new"]) for (const accept of [true, false]) {
            yield { ctx, request: { edit: change, observed, accept }, queue };
          }
        } else yield { ctx, request: { edit: change }, queue };
      }
    }
  }
}

function term(v) {
  if (typeof v !== "object") return JSON.stringify(v);
  return "⟨" + Object.values(v).map(term).join(", ") + "⟩";
}

export function proposition(target, { ctx, request, queue }) {
  const fields = target === "Catalog.publish" ? [request] : Object.values(request);
  const args = [...Object.values(ctx), ...fields, ...(queue ? [queue.head] : [])];
  return "permits " + args.map(term).join(" ");
}

export function execute(protocol, target) {
  return Array.from(cases(target), input => {
    const { ctx, request, queue } = structuredClone(input);
    try {
      protocol.exchange(target, request, ctx, undefined, queue);
      return { ...input, accepted: true };
    } catch (error) {
      // A shape mismatch, evaluator failure or missing module is a broken
      // experiment. Only the executable predicate can reject the request.
      if (error.name !== "ContractError") throw error;
      return { ...input, accepted: false, message: error.message };
    }
  });
}

export function examples(target, results) {
  return results.map(r => {
    const goal = "(" + proposition(target, r) + ")";
    return "example : " + (r.accepted ? "" : "¬ ") + goal + " := by\n  unfold permits\n  decide\n";
  }).join("\n");
}
