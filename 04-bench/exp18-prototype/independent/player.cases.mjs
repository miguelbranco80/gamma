import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const { createPlayer, playerViews } = await import(
  process.env.FAULTY === '1' ? './faulty.ts' : './player.ts'
);

function episode(t) {
  const directory = mkdtempSync(join(process.env.TMPDIR, 'episode-'));
  const db = join(directory, 'player.sqlite');
  const open = () => createPlayer({ db, externals: {} });
  let client = open();
  t.after(async () => {
    await client.close();
    rmSync(directory, { recursive: true });
  });
  const id = 'intro';
  client.create(id, { duration: 120 });
  return {
    seek: (second, eventId) => client.seek(id, { second }, { eventId }),
    check: (resumeAt, furthest) => assert.deepEqual(
      playerViews.v1(client.get(id).state), { resumeAt, furthest }
    ),
    reopen: async () => { await client.close(); client = open(); }
  };
}

test('new episode and exact end', t => {
  const p = episode(t);
  p.check(0, 0);
  p.seek(120, 'end');
  p.check(120, 120);
});

test('a rewind changes the resume point and preserves the record', t => {
  const p = episode(t);
  p.seek(80, 'a');
  p.seek(20, 'b');
  p.check(20, 80);
  p.seek(50, 'c');
  p.check(50, 80);
  p.seek(95, 'd');
  p.check(95, 95);
});

test('a seek one second beyond the end has no effect', t => {
  const p = episode(t);
  p.seek(30, 'a');
  p.seek(121, 'b');
  p.check(30, 30);
});

test('redelivering an old event after reopening does not move the playhead', async t => {
  const p = episode(t);
  p.seek(15, 'a');
  p.seek(90, 'b');
  await p.reopen();
  p.check(90, 90);
  assert.equal(p.seek(15, 'a').duplicate, true);
  p.check(90, 90);
});
