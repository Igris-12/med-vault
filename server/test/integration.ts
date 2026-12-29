import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { MongoClient } from 'mongodb';
import { appFor } from '../src/labs/api.js';
import { LabStore } from '../src/labs/store.js';

test('private upload, lease recovery, publication, review replay and legacy isolation', async (t) => {
  const client = await MongoClient.connect('mongodb://127.0.0.1:27017', {
    serverSelectionTimeoutMS: 3000,
  });
  const db = client.db('lab_test_' + randomUUID());
  const store = new LabStore(db);
  let calls = 0;
  const server = appFor(
    store,
    async (token) => {
      if (token === 'a' || token === 'b') return token;
      throw Error();
    },
    {
      async map() {
        calls++;
        return null;
      },
    },
  ).listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    await db.dropDatabase();
    await client.close();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const host = 'http://127.0.0.1:' + address.port;
  const request = (path = '', owner = 'a', init: RequestInit = {}) =>
    fetch(host + '/api/labs' + path, {
      ...init,
      headers: { authorization: 'Bearer ' + owner, ...init.headers },
    });
  await store.init();
  assert.equal((await request('', 'invalid')).status, 401);
  for (const path of ['/api/chat', '/api/diet', '/api/records/anomalies', '/uploads/file.pdf'])
    assert.equal((await fetch(host + path)).status, 404);
  const upload = async (month: string) => {
    const data = new FormData();
    data.set('file', new Blob([readFileSync('test/fixtures/' + month + '.pdf')]), month + '.pdf');
    return request('', 'a', { method: 'POST', body: data });
  };
  const res = await upload('apr');
  assert.equal(res.status, 202);
  const { digest } = (await res.json()) as { digest: string };
  assert.equal((await upload('apr')).status, 200);
  assert.equal(await store.jobs.countDocuments(), 1);
  const stale = await store.claim(new Date(0));
  assert.ok(stale);
  const restarted = new LabStore(db);
  await restarted.runOne();
  assert.equal(await store.jobs.countDocuments({ lease: stale.lease }), 0);
  assert.equal(await restarted.runOne(), false);
  for (const month of ['mar', 'jan', 'feb']) {
    await upload(month);
    await restarted.runOne();
  }
  const before = await store.view('a');
  assert.equal(before.points.length, 3);
  assert.equal(before.review.length, 1);
  const row = before.review[0].row;
  const ask = (owner: string, consent: boolean) =>
    request('/' + digest + '/suggest/0', owner, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ consent }),
    });
  assert.equal((await ask('a', false)).status, 403);
  assert.equal((await ask('b', true)).status, 404);
  assert.equal(calls, 0);
  assert.equal((await ask('a', true)).status, 200);
  assert.equal(calls, 1);
  assert.deepEqual((await store.view('a')).review, before.review);
  assert.equal((await request('/' + digest + '/file', 'b')).status, 404);
  assert.equal((await request('/' + digest + '/crop/0', 'b')).status, 404);
  assert.equal((await request('/' + digest + '/crop/0')).headers.get('content-type'), 'image/png');
  assert.deepEqual(
    Buffer.from(await (await request('/' + digest + '/file')).arrayBuffer()),
    readFileSync('test/fixtures/apr.pdf'),
  );
  assert.deepEqual(
    ((await (await request('/export', 'b')).json()) as { reports: unknown[] }).reports,
    [],
  );
  const edit = (owner: string, action: string, revision: number, unit = 'g/L') =>
    request('/' + digest + '/review', owner, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceRowId: row.sourceRowId,
        action,
        revision,
        changes: { unit },
        reason: 'Synthetic source verified',
      }),
    });
  assert.equal((await edit('b', 'correct', 0)).status, 404);
  assert.equal((await edit('a', 'accept', 0)).status, 422);
  assert.equal((await edit('a', 'correct', 0, 'mg')).status, 422);
  assert.equal((await edit('a', 'correct', 0)).status, 204);
  assert.equal((await edit('a', 'correct', 0)).status, 409);
  const corrected = await store.view('a');
  assert.equal(corrected.points[3].delta, '-0.1');
  assert.equal(corrected.reports.find((r) => r.digest === digest)?.records[0].original.unit, '');
  await store.jobs.updateOne({ digest }, { $set: { state: 'queued' } });
  await new LabStore(db).runOne();
  assert.deepEqual((await store.view('a')).points, corrected.points);
  assert.equal((await edit('a', 'reject', 1)).status, 204);
  assert.equal((await store.view('a')).points.length, 3);
  assert.equal((await edit('a', 'accept', 2)).status, 204);
  assert.equal((await store.get('a', digest)).history.length, 3);
  await db
    .collection('documents')
    .insertOne({ userId: 'a', filename: 'old', labValues: [{ value: '14' }], filePath: 'private' });
  const legacy = await store.view('a');
  assert.equal(legacy.legacy.length, 1);
  assert.equal(legacy.legacy[0].filePath, undefined);
  assert.deepEqual(legacy.points, corrected.points);
  assert.equal((await store.view('b')).legacy.length, 0);
});

test('real worker process exit after claim, duplicate race, restart and replay', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const client = await MongoClient.connect('mongodb://127.0.0.1:27017', {
    serverSelectionTimeoutMS: 3000,
  });
  const db = client.db('lab_process_' + randomUUID());
  t.after(async () => {
    await db.dropDatabase();
    await client.close();
  });
  const store = new LabStore(db);
  await store.init();
  const upload = () => store.upload('owner', 'mar.pdf', readFileSync('test/fixtures/mar.pdf'));
  const copies = await Promise.all(Array.from({ length: 6 }, upload));
  assert.equal(copies.filter((c) => !c.duplicate).length, 1);
  const worker = (code: string) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `
 import {MongoClient} from 'mongodb';
 import {LabStore} from './src/labs/store.ts';
 const client=await MongoClient.connect('mongodb://127.0.0.1:27017');
 const store=new LabStore(client.db('${db.databaseName}'));
 ${code}
 await client.close();
 `,
      ],
      { timeout: 10000 },
    ).status;
  assert.equal(worker('if(await store.claim())process.exit(17)'), 17);
  assert.equal(await store.runOne(), false);
  assert.deepEqual((await store.view('owner')).points, []);
  await store.jobs.updateOne({ state: 'running' }, { $set: { expires: new Date(0) } });
  assert.equal(worker('await store.runOne()'), 0);
  const first = await store.view('owner');
  assert.equal(first.points.length, 1);
  await upload();
  assert.equal(worker('await store.runOne()'), 0);
  assert.deepEqual(await store.view('owner'), first);
});

test('legacy original is imported into a new version without modifying the old record', async (t) => {
  const { mkdir, writeFile, unlink } = await import('node:fs/promises');
  const path = 'uploads/' + randomUUID() + '.pdf';
  await mkdir('uploads', { recursive: true });
  await writeFile(path, readFileSync('test/fixtures/jan.pdf'), { flag: 'wx' });
  t.after(() => unlink(path));
  const client = await MongoClient.connect('mongodb://127.0.0.1:27017', {
    serverSelectionTimeoutMS: 3000,
  });
  const db = client.db('lab_legacy_' + randomUUID());
  t.after(async () => {
    await db.dropDatabase();
    await client.close();
  });
  const store = new LabStore(db);
  await store.init();
  const legacy = db.collection('documents');
  const { insertedId } = await legacy.insertOne({
    userId: 'a',
    filePath: path,
    filename: 'example.pdf',
    labValues: [{ value: '20' }],
  });
  const original = await legacy.findOne({ _id: insertedId });
  await assert.rejects(store.reprocess('b', String(insertedId)), /unavailable/);
  await store.reprocess('a', String(insertedId));
  await store.runOne();
  assert.equal((await store.view('a')).points[0].value, '13.2');
  assert.deepEqual(await legacy.findOne({ _id: insertedId }), original);
  await legacy.updateOne({ _id: insertedId }, { $set: { filePath: 'https://example.org/file.pdf' } });
  await assert.rejects(store.reprocess('a', String(insertedId)), /unavailable/);
});
