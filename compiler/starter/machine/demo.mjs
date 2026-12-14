import { createPickup, pickupViews } from "./generated.ts";

const client = createPickup({ db: ":memory:", externals: {} });
const id = "P42";
function show(label) {
  const { state } = client.get(id);
  console.log(label, "→", pickupViews.v1(state));
}

try {
  client.create(id, {});
  show("Expected");
  client.collect(id);
  show("Too early");
  client.arrive(id, { shelf: "B12" });
  show("Ready for pickup");
  client.collect(id);
  show("Handed over");
} finally {
  await client.close();
}
