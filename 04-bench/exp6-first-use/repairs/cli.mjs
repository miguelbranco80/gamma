import { createRepair, repairViews } from "./generated.ts";

const commands = new Map([
  ["open", ["ID", "CUSTOMER", "BIKE", "PROBLEM"]],
  ["estimate", ["ID", "CENTS"]],
  ["approve", ["ID"]],
  ["decline", ["ID"]],
  ["finish", ["ID", "WORK"]],
  ["status", ["ID"]],
  ["active", []],
]);

function help() {
  console.log("Bike workshop · run node cli.mjs with one of these commands");
  for (const [command, fields] of commands) console.log(" ", command, ...fields);
  console.log("Use whole cents. REPAIRS_DB defaults to ./repairs.sqlite.");
}

class UsageError extends Error {}

function parse(args) {
  const [command, ...values] = args.map(arg => arg.trim());
  const fields = commands.get(command);
  if (!fields) throw new UsageError("Unknown command. Run node cli.mjs --help.");
  if (values.length !== fields.length || values.includes("")) {
    throw new UsageError("Expected " + [command, ...fields].join(" ") + " with nonempty fields.");
  }
  if (command === "estimate" && !/^-?\d+$/.test(values[1])) {
    throw new UsageError("Enter a positive whole number of cents, e.g. 4200.");
  }
  return { command, values };
}

function status(id, state) {
  const { phase, next, job } = repairViews.v1(state);
  const { customer, bike, problem, estimateCents, work } = job;
  return {
    id, phase, next, customer, bike, problem,
    estimateCents: estimateCents.value ?? null,
    work: work.value ?? null,
    openedAt: new Date(job.openedAt).toISOString(),
    changedAt: new Date(job.changedAt).toISOString(),
  };
}

function run(client, { command, values }) {
  if (command === "active") {
    return client.store.listActiveInstanceIds().sort().map(id => status(id, client.get(id).state));
  }
  const [id, argument] = values;
  if (command === "open") {
    const [, customer, bike, problem] = values;
    const result = client.create(id, { customer, bike, problem });
    return status(id, result.state);
  }

  const before = client.get(id);
  if (!before) throw new Error("No repair order " + id + ".");
  if (command === "status") return status(id, before.state);

  const dispatch = {
    estimate: () => client.estimate(id, { cents: Number(argument) }),
    approve: () => client.approve(id),
    decline: () => client.decline(id),
    finish: () => client.finish(id, { work: argument }),
  };
  const result = dispatch[command]();
  const order = status(id, result.state);
  // All successful Repair events change phase. Gamma can durably accept an
  // ignored event, so compare states and roll the entire transaction back.
  if (result.state.tag === before.state.tag) {
    const hint = order.next === "closed" ? "This order is closed." : "Next, " + order.next + ".";
    throw new Error("Cannot " + command + " " + id + " while " + order.phase + ". " + hint);
  }
  return order;
}

async function main(args) {
  if (!args.length || args[0] === "--help") return help();
  const request = parse(args);
  const client = createRepair({ db: process.env.REPAIRS_DB || "repairs.sqlite", externals: {} });
  try {
    const result = client.store.withTransaction(() => run(client, request));
    console.log(JSON.stringify(result));
  } finally {
    await client.close();
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  if (error.name === "RefinementError" && process.argv[2] === "estimate") {
    console.error("Enter a positive whole number of cents within the safe integer range.");
  } else if (error.name === "InstanceAlreadyExistsError") {
    console.error("Repair order already exists. Use status or choose a new ID.");
  } else {
    console.error(error.message);
  }
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
