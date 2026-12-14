import { setTimeout as delay } from "node:timers/promises";
import { withVisits } from "./scenario.mjs";

await withVisits(async cli => {
  function show(action, id) {
    const visit = cli(action, id);
    console.log(
      new Date().toISOString(), action.padEnd(9), id.padEnd(7),
      visit.status.padEnd(11), "deadline", new Date(visit.deadline).toISOString()
    );
    return visit;
  }
  show("open", "on-time");
  show("check-in", "on-time");
  show("open", "absent");
  const late = show("open", "late");
  console.log("All appointment processes have exited. Waiting past the last deadline.");
  await delay(Math.max(0, late.deadline - Date.now() + 100));
  show("status", "absent");
  show("check-in", "late");
  show("status", "on-time");
});
