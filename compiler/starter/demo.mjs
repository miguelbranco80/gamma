import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDispatch } from "./generated.ts";
import { createAdapters } from "./adapters.mjs";

const dir = mkdtempSync(join(tmpdir(), "parcel-"));
const db = join(dir, "jobs.sqlite");

async function run(callback) {
  const desk = createAdapters({ db });
  const service = openDispatch({ db, externals: desk.externals });
  try { await callback(service, service.for("shop")); }
  finally { await service.close(); desk.close(); }
}

try {
  await run(async (service, shop) => {
    const ticket = shop.submit("order-7", { parcel: "P42" });
    console.log("1  Submitted       ", ticket.status("v1"));
    await service.step();
    console.log("2  Desk approved   ", ticket.status("v1"));
    await service.step();
    console.log("3  Reply lost      ", ticket.status("v1"));
  });

  console.log("   Closed both databases. Reopening the same ticket.");
  await run(async (service, shop) => {
    const ticket = shop.resume("order-7");
    await service.step();
    console.log("4  Recovered       ", ticket.status("v1"));
    const again = shop.submit("order-7", { parcel: "P42" });
    console.log("5  Same request    ", again.status("v1"));
  });
} finally { rmSync(dir, { recursive: true, force: true }); }
