// Optional local reviewer. Run in a private directory linked to the prepared demo.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness } from "./pi/packages/durable/src/index.ts";
import { openNodeSqliteStorage } from "./pi/packages/durable/src/storage/sqlite/node.ts";

export async function review(id) {
  const faux = fauxProvider();
  faux.setResponses([fauxAssistantMessage("Child inspected proposal")]);
  const models = createModels();
  models.setProvider(faux.provider);
  const storage = await openNodeSqliteStorage("reviewer.sqlite");
  const harness = await Harness.open(storage, { models, registry: createRegistry() }, ctx);
  try {
    const child = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
    const request = await child.submit({ type: "input", content: "Inspect proposal", requestId: "child:" + id }, ctx);
    assert.equal((await request.wait(ctx)).status, "done");
    return child.id + "/" + request.id;
  } finally {
    await harness.close(ctx);
    await storage.close(ctx);
  }
}
