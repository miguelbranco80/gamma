import { test } from "node:test";
import assert from "node:assert/strict";
import { checkedSend, EvidenceError, type SendContext } from "../src/index.ts";

function context(): SendContext {
  return {
    instanceId: "A", attemptId: 2, claimGen: 3, timeoutMs: 100, safeUntilMs: null,
    signal: new AbortController().signal, isShuttingDown: () => false,
  };
}

test("a rejected request never reaches the provider, a rejected reply never reaches the caller", async () => {
  let sent = 0;
  const send = checkedSend(async (request: { id: string }, ctx) => {
    sent++;
    request.id = "B";
    Object.assign(ctx, { instanceId: "B", attemptId: 4 });
    return { tag: "Accepted", value: request.id };
  }, {
    authorize: (request, { instanceId }) => request.id === instanceId,
    verify(request, response, attempt) {
      assert.deepEqual(attempt, { instanceId: "A", attemptId: 2, claimGen: 3 });
      assert.equal(request.id, "A");
      return response.value === request.id;
    },
  });
  await assert.rejects(send({ id: "B" }, context()), { name: "EvidenceError", phase: "request" });
  assert.equal(sent, 0);
  const request = { id: "A" };
  await assert.rejects(send(request, context()), { name: "EvidenceError", phase: "reply" });
  assert.equal(request.id, "A");
  assert.equal(sent, 1);
});

test("checks cannot accidentally replace an input or result, and promises do not count as evidence", async () => {
  const transport = async (input: { id: string }) => ({ tag: "Accepted", value: input.id });
  const checks = {
    authorize(x: { id: string }) { x.id = "B"; return true; },
    verify(_: unknown, reply: { value: string }) { reply.value = "C"; return true; },
  };
  assert.deepEqual(await checkedSend(transport, checks)({ id: "A" }, context()), { tag: "Accepted", value: "A" });
  // @ts-expect-error JavaScript could pass a promise instead of the required immediate decision
  const bad = checkedSend(transport, { ...checks, verify: async () => false });
  await assert.rejects(bad({ id: "A" }, context()), EvidenceError);
});
