// Run only as a child of rooms.test.mjs. Exit inside the write adapter
// before the caller receives a reply or either database can close.
import { resolve } from "node:path";
import { createAdapters } from "../adapters.mjs";
import { openReserve } from "../generated.ts";

const [, , when, slot] = process.argv;
if (!["before", "after"].includes(when) || !slot) throw new Error("Expected a crash point and slot.");
const db = resolve("tickets.sqlite");
const { externals } = createAdapters({ db });
const claim = externals.Calendar.claim;
externals.Calendar.claim = async args => {
  if (when === "after") await claim(args);
  process.exit(77);
};
const service = openReserve({ db, externals });
service.for("office").submit("crash", { room: "cedar", slot, customer: "Lee" });
await service.step();
await service.step();
throw new Error("The process never reached the write.");
