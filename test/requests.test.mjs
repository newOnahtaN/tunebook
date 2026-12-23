import test from 'node:test';
import assert from 'node:assert/strict';
import { testSite, VIEWER } from './helpers.mjs';

let copy = 0;
async function site() {
  const { default: worker } = await import(`../src/worker.js?requests-${++copy}`);
  const s = await testSite(worker);
  const ids = [];
  for (const [name, status] of [['First', 2], ['Second', 1], ['Known', 0]]) {
    ids.push((await s.call('POST', 'tunes', { fields: { name, genre: 'Scottish', status } })).body.id);
  }
  return { ...s, ids };
}

test('a request makes the tune a starred 10 at the top of Up next', async () => {
  const { call, ids: [first, second] } = await site();
  await call('POST', 'popularity/import', { evidence: [{ tune_id: first, source: 'hearsay', value: 4 }] });
  await call('PUT', 'queue', { order: [second, first] });
  const r = await call('POST', 'requests', { tune_id: first, person: ' Manda ', url: 'https://example.test/tune' });
  assert.equal(r.status, 201);
  assert.equal(r.body.tune.high_interest, 1);
  assert.deepEqual(r.body.order, [first, second]);
  assert.equal(r.body.popularity.score, 10);
  assert.equal(r.body.popularity.basis, 'requested');
  assert.equal(r.body.requests[0].person, 'Manda');
  const data = (await call('GET', 'data')).body;
  assert.equal(data.popularity[first].score, 10);
  assert.equal(data.requests.length, 1);
  assert.equal((await call('GET', 'export.json')).body.requests.length, 1);
  // A full rescore keeps it, and an import can't fake or wipe it.
  await call('POST', 'popularity/recompute', {});
  const imp = await call('POST', 'popularity/import', { replace_sources: ['request'], evidence: [{ tune_id: second, source: 'request', value: 1 }] });
  assert.equal(imp.body.problems.length, 1);
  const after = (await call('GET', 'data')).body.popularity;
  assert.equal(after[first].score, 10);
  assert.notEqual(after[second]?.basis, 'requested');
});

test('several people can ask; the 10 lasts until the last request goes, and the star stays', async () => {
  const { call, ids: [first] } = await site();
  await call('POST', 'popularity/import', { evidence: [{ tune_id: first, source: 'hearsay', value: 4 }] });
  await call('POST', 'requests', { tune_id: first, person: 'Manda' });
  await call('POST', 'requests', { tune_id: first, person: 'Manda', note: 'asked again' });
  const two = (await call('POST', 'requests', { tune_id: first, person: 'Heidi' })).body.requests;
  assert.deepEqual(two.map(r => r.person), ['Manda', 'Heidi']);
  assert.equal(two[0].note, 'asked again');
  assert.equal((await call('DELETE', `requests/${two[0].id}`)).body.popularity.score, 10);
  const last = (await call('DELETE', `requests/${two[1].id}`)).body;
  assert.equal(last.popularity.score, 4);
  assert.equal(last.tune.high_interest, 1);
  assert.deepEqual(last.order, [first]);
  assert.equal((await call('DELETE', `requests/${two[1].id}`)).status, 404);
});

test('a tune he already knows is starred and scored but not queued', async () => {
  const { call, ids: [, , known] } = await site();
  const r = (await call('POST', 'requests', { tune_id: known, person: 'Emma' })).body;
  assert.equal(r.popularity.score, 10);
  assert.deepEqual(r.order, []);
});

test('only the owner can add or remove requests, and visitors never see who asked', async () => {
  const { call, ids: [first] } = await site();
  const { body } = await call('POST', 'requests', { tune_id: first, person: 'Private Person' });
  for (const [who, status] of [[null, 401], [VIEWER, 403]]) {
    assert.equal((await call('POST', 'requests', { tune_id: first, person: 'X' }, who)).status, status);
    assert.equal((await call('DELETE', `requests/${body.requests[0].id}`, undefined, who)).status, status);
  }
  for (const path of ['data', 'popularity', `tunes/${first}/detail`]) {
    const text = JSON.stringify((await call('GET', path, undefined, null)).body);
    assert.ok(!text.includes('Private Person'), path);
  }
  assert.equal((await call('GET', 'data', undefined, null)).body.popularity[first].score, 10);
  assert.equal((await call('GET', 'data', undefined, VIEWER)).body.requests.length, 1);
});

test('bad requests are refused', async () => {
  const { call, ids: [first] } = await site();
  assert.equal((await call('POST', 'requests', { tune_id: first, person: ' ' })).status, 400);
  assert.equal((await call('POST', 'requests', { tune_id: first, person: 'X', url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await call('POST', 'requests', { tune_id: 999, person: 'X' })).status, 404);
});
