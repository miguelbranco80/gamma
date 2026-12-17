// Test-only --runtime-import. The generated dispatch receives the same
// claim and context. Keep the evidence across an abrupt child exit.
// Use only in a disposable directory. The log includes private payloads.
export * from "../../runtime/src/index.ts";
import { createManagedMachine as managed } from "../../runtime/src/index.ts";
import { constants, writeFileSync } from "node:fs";

export function createManagedMachine(machine, options, handlers) {
  const {db} = options;
  if (typeof db!=="string" || db===":memory:") throw Error("Use one fresh worker file");
  // Append only to a log already created by delivery(). An accidental
  // invocation elsewhere must never start recording a user's requests.
  const log = value=>writeFileSync(db+".calls",JSON.stringify(value)+"\n",{
    flag:constants.O_WRONLY | constants.O_APPEND,
  });
  log("open");
  return managed(machine,options,{
    ...handlers,
    execSend(claim,ctx) {
      if (!claim.readonly) log({claim});
      return handlers.execSend(claim,ctx);
    },
  });
}
