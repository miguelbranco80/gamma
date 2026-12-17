import { createMixDesk, mixDeskViews } from "./generated.ts";

const [db, id, command, ...args] = process.argv.slice(2);
const counts = new Map([
  ["new", 1], ["opener", 4], ["feature", 4], ["closer", 4], ["publish", 3], ["show", 0],
]);
if (!db || !id || args.length !== counts.get(command) ||
    args.some(v => !/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)))) {
  console.error(`Usage: node desk.mjs DATABASE ID COMMAND
  new SLOT
  opener|feature|closer REVISION SECONDS INTRO OUTRO
  publish OPENER_REVISION FEATURE_REVISION CLOSER_REVISION
  show`);
  process.exitCode = 1;
} else {
  const desk = createMixDesk({ db, externals: {} });
  try {
    const values = args.map(Number);
    if (command !== "new" && !desk.get(id)) throw new Error(`Unknown slot ${id}`);
    if (command === "new") {
      desk.create(id, { slot: values[0] });
    } else if (command === "publish") {
      const [opener, feature, closer] = values;
      desk.publish(id, { opener, feature, closer });
    } else if (command !== "show") {
      const [revision, seconds, intro, outro] = values;
      const method = { opener: "setOpener", feature: "setFeature", closer: "setCloser" }[command];
      desk[method](id, { sheet: { revision, seconds, intro, outro } });
    }
    console.log(JSON.stringify(mixDeskViews.v1(desk.get(id).state)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await desk.close();
  }
}
