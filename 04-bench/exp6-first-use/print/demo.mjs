import { openPrintJob } from "./generated.ts";
import { createAdapters } from "./adapters.mjs";

const args = process.argv.slice(2);
if (args.length !== 0 && args.length !== 2) {
  console.error("Usage: npm start -- ORDER_ID 'document text'");
  process.exitCode = 2;
} else {
  const [id = "sample", content = "Two copies of the spring catalogue"] = args;
  const db = "orders.sqlite";
  const { externals } = createAdapters({ db });
  const service = openPrintJob({ db, externals });
  try {
    const ticket = service.for("shop").submit(id, { content });
    console.log(id, ticket.status("v1"));
    // Bound demo time even if a receipt never arrives. Subsequent runs
    // reopen the same order and drive any outstanding lookup.
    for (let i = 0; i < 3; i++) {
      if (!await service.step()) break;
      console.log(id, ticket.status("v1"));
    }
    console.log("Spool directory", db + ".spool");
  } finally {
    await service.close();
  }
}
