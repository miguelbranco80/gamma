// Child of the directory race test. Only the route exists at this point.
// A process crash here must not let a retry choose a different store.
import { TicketDirectory } from "./ticket-directory.mjs";

const [file, family, scope, id, proposed] = process.argv.slice(2);
const directory = new TicketDirectory(file);
process.on("message", action => {
  if (action !== "reserve") throw new Error("Expected a reservation");
  const owner = directory.reserve(family, scope, id, proposed);
  process.send(owner); // the parent stops both processes after confirming the race
});
process.send("ready");
