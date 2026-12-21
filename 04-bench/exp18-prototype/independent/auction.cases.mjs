import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import test from "node:test";

const { createAuction, auctionViews } = await import(
  process.env.LATE_WINS === "1" ? "./late-wins.ts" : "./generated.ts"
);
const lot = "ceramic-bowl";

function desk(t, db = ":memory:") {
  const client = createAuction({ db, externals: {} });
  t.after(() => client.close());
  return client;
}

function offer(client, paddle, cents) {
  client.bid(lot, { paddle, cents });
}

function expectLot(client, phase, paddle, cents) {
  const { state } = client.get(lot);
  assert.equal(auctionViews.v2(state), phase);
  assert.deepEqual(auctionViews.v1(state), { paddle, cents });
}

test("closing without bids leaves the lot unsold", t => {
  const client = desk(t);
  client.create(lot, {});
  expectLot(client, "Bidding", 0, 0);
  client.hammer(lot);
  expectLot(client, "Finished", 0, 0);
});

test("only a new high changes the leader", t => {
  const client = desk(t);
  client.create(lot, {});
  offer(client, 41, 3000);
  offer(client, 7, 2900);
  expectLot(client, "Bidding", 41, 3000);
  offer(client, 18, 3001);
  client.hammer(lot);
  expectLot(client, "Finished", 18, 3001);
});

test("paddle zero and zero bids are rejected without replacing a valid bid", t => {
  const client = desk(t);
  client.create(lot, {});
  offer(client, 3, 100);
  assert.throws(() => offer(client, 0, 900), { name: "RefinementError" });
  assert.throws(() => offer(client, 5, 0), { name: "RefinementError" });
  expectLot(client, "Bidding", 3, 100);
});

test("a tied bid after reopening leaves the first bidder ahead", async t => {
  const db = "./tmp/" + randomUUID() + ".sqlite";
  const original = createAuction({ db, externals: {} });
  try {
    original.create(lot, {});
    offer(original, 12, 4500);
  } finally {
    await original.close();
  }
  const reopened = createAuction({ db, externals: {} });
  try {
    expectLot(reopened, "Bidding", 12, 4500);
    offer(reopened, 27, 4500);
    reopened.hammer(lot);
    expectLot(reopened, "Finished", 12, 4500);
  } finally {
    await reopened.close();
    unlinkSync(db);
  }
});
