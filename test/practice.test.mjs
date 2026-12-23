import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKeys, keyOptions, keyMatches, keyQuery } from '../public/fiddle/keys.js';
import { buildDeck, restOf, familyOf, laneOf, addDays, ago } from '../public/fiddle/practice.js';
import { testSite, VIEWER } from './helpers.mjs';

test('keys are read from the way they are really written in the book', () => {
  for (const [text, want] of Object.entries({
    'D': ['D maj'], 'A mix': ['A mix'], 'A (AEae)': ['A maj'], 'A (AEAC#)': ['A maj'], 'D (or A, AEae)': ['D maj', 'A maj'],
    'A/G/D': ['A maj', 'G maj', 'D maj'], 'G→D': ['G maj', 'D maj'], 'A dor/mix': ['A dor', 'A mix'], 'A dor / mix': ['A dor', 'A mix'],
    'Am / A dor-mix': ['A min', 'A dor', 'A mix'], 'Em (#1) / Am (#2)': ['E min', 'A min'], 'F#m': ['F# min'], 'Bm / D': ['B min', 'D maj'],
    'A dor (G key signature)': ['A dor'], 'D/F (session settings; C-based original)': ['D maj', 'F maj'], 'Em?': ['E min'],
    "D (sheet); G in Brunet's lesson": ['D maj', 'G maj'], 'E dor / Em, with D-major strain': ['E dor', 'E min'], 'Em (varies)': ['E min'],
    'D (DDad)': ['D maj'], 'A (standard or AEae)': ['A maj'], 'D (PNW setting; also G)': ['D maj', 'G maj'], 'Em (NWSF setting)': ['E min'],
    'A dor (published source); D in session sheet': ['A dor', 'D maj'], '?': ['?'], '': ['?'], 'D (sheet); commonly A mix': ['D maj', 'A mix'],
  })) assert.deepEqual(parseKeys(text), want, text);
});

test('the key filter offers each tonic with its modes, and matches any key a tune is noted in', () => {
  assert.deepEqual(keyOptions([{ key: 'A mix' }, { key: 'D' }, { key: 'Am / A dor' }, { key: '?' }]),
    ['D *', 'D maj', 'A *', 'A mix', 'A dor', 'A min', '?']);
  assert.ok(keyMatches('D (also G)', ['G maj']));
  assert.ok(keyMatches('A dor', ['A *']));
  assert.ok(!keyMatches('A dor', ['A maj', 'D *']));
});

test('typing a key finds tunes in it; ordinary words are left alone', () => {
  assert.deepEqual(keyQuery('D').keys, ['D maj', 'D mix']);
  assert.deepEqual(keyQuery('Em').keys, ['E min', 'E dor']);
  assert.deepEqual(keyQuery('a mix').keys, ['A mix']);
  assert.deepEqual(keyQuery('key of f#m').keys, ['F# min', 'F# dor']);
  assert.deepEqual(keyQuery('Bb').keys, ['Bb maj', 'Bb mix']);
  assert.deepEqual(keyQuery('A modal').keys, ['A mix', 'A dor', 'A min']);
  assert.equal(keyQuery('reel in A minor').rest, 'reel');
  assert.deepEqual(keyQuery('reel in A minor').keys, ['A min', 'A dor']);
  for (const s of ['', 'dan', 'be', 'garry owen', 'old bob', 'ebb', 'drowsy maggie', 'in the', 'whiskey in a jar']) assert.equal(keyQuery(s), null, s);
});

const T = (id, status, genre, high_interest = 0, name = 'T' + id) => ({ id, status, genre, high_interest, name });
const today = '2026-12-23';

test('in each pile, high interest comes first, then popularity, with genres swapping', () => {
  const tunes = [T(1, 2, 'Irish'), T(2, 2, 'Irish'), T(3, 2, 'Old-time'), T(4, 2, 'Scottish', 1), T(5, 2, 'Shetland', 1), T(6, 2, 'Old-time', 1)];
  const popularity = { 1: { score: 9 }, 2: { score: 8 }, 3: { score: 4 }, 4: { score: 10 }, 5: { score: 9 }, 6: { score: 3 } };
  const ids = buildDeck(tunes, { lane: 'new', today, popularity }).cards.map(t => t.id);
  assert.deepEqual(ids, [4, 6, 5, 1, 3, 2]);
});

test('Up next leads the new tunes, in its own order', () => {
  const tunes = [T(1, 2, 'Irish', 1), T(2, 2, 'Old-time'), T(3, 2, 'Scottish')];
  assert.deepEqual(buildDeck(tunes, { lane: 'new', today, popularity: { 1: { score: 10 } }, queue: [3, 2] }).cards.map(t => t.id), [3, 2, 1]);
});

test('the mix interleaves piles and leaves out tunes he has set aside', () => {
  const tunes = [T(1, 1, 'Irish'), T(2, 0, 'Irish'), T(3, 0, 'Old-time'), T(4, 0, 'Scottish'), T(5, 2, 'Irish'), T(6, 3, 'Irish')];
  const { cards } = buildDeck(tunes, { today });
  assert.deepEqual(cards.map(laneOf), ['learning', 'know', 'new', 'know', 'know']);
  for (let i = 1; i < 4; i++) assert.notEqual(familyOf(cards[i]), familyOf(cards[i - 1]));
});

test('dealing again after each card keeps the mix and the swapping going', () => {
  const genres = ['Irish', 'Old-time', 'Scottish'];
  const tunes = Array.from({ length: 30 }, (_, i) => T(i, i % 3, genres[(i >> 1) % 3]));
  const skip = new Set(), seen = []; let recent = [];
  for (let turn = 0; turn < 16; turn++) {
    const [card] = buildDeck(tunes, { today, skip, recent, turn }).cards;
    seen.push(card); skip.add(card.id); recent = [...recent, familyOf(card)].slice(-2);
  }
  assert.deepEqual(seen.map(laneOf), Array.from({ length: 16 }, (_, i) => ['learning', 'know', 'new', 'know'][i % 4]));
  for (let i = 1; i < 16; i++) assert.notEqual(familyOf(seen[i]), familyOf(seen[i - 1]), String(i));
});

test('playing a tune rests it, longer each time; plays from when he was learning it do not count', () => {
  const t = T(1, 0, 'Irish');
  const know = day => ({ tune_id: 1, day, lane: 'know' });
  assert.equal(restOf(t, []).due, null);
  assert.equal(restOf(t, [know(today)]).due, addDays(today, 7));
  assert.equal(restOf(t, [know('2026-12-01'), know(today)]).due, addDays(today, 14));
  assert.equal(restOf(t, Array.from({ length: 9 }, (_, i) => know(addDays(today, -i)))).due, addDays(today, 90));
  assert.equal(restOf(t, Array.from({ length: 9 }, (_, i) => ({ tune_id: 1, day: addDays(today, -i), lane: 'learning' }))).due, addDays(today, 7));
  const deck = d => buildDeck([t], { today: d, log: [know(today)] }).cards.length;
  assert.equal(deck(today), 0); assert.equal(deck(addDays(today, 6)), 0); assert.equal(deck(addDays(today, 7)), 1);
  assert.equal(buildDeck([T(1, 1, 'Irish')], { today: addDays(today, 1), log: [{ tune_id: 1, day: today, lane: 'learning' }] }).cards.length, 1);
});

test('skipping only hides a card from the current deck', () => {
  const tunes = [T(1, 0, 'Irish'), T(2, 0, 'Irish')];
  assert.deepEqual(buildDeck(tunes, { today, skip: new Set([1]) }).cards.map(t => t.id), [2]);
  assert.equal(buildDeck(tunes, { today }).cards.length, 2);
});

test('days are described in words', () => {
  assert.equal(ago(today, today), 'today'); assert.equal(ago('2026-12-22', today), 'yesterday');
  assert.equal(ago('2026-12-02', today), '3 weeks ago'); assert.equal(ago('2026-08-01', today), '5 months ago');
});

test('the practice log: one entry per tune per day, owner only, kept in his backup', async () => {
  const { default: worker } = await import('../src/worker.js?practice');
  const { call } = await testSite(worker);
  const id = (await call('POST', 'tunes', { fields: { name: 'Private Tune', status: 0 } })).body.id;
  const first = await call('POST', 'practice', { tune_id: id, day: today });
  assert.equal(first.status, 201);
  assert.equal(first.body.lane, 'know');
  const again = await call('POST', 'practice', { tune_id: id, day: today, note: 'B part is shaky' });
  assert.equal(again.body.id, first.body.id);
  assert.equal((await call('POST', 'practice', { tune_id: id, day: today })).body.note, 'B part is shaky');
  assert.equal((await call('POST', 'practice', { tune_id: id, day: today, note: '' })).body.note, '');
  await call('POST', 'practice', { tune_id: id, day: today, note: 'B part is shaky' });
  const { log } = (await call('GET', 'practice')).body;
  assert.equal(log.length, 1);
  assert.equal((await call('GET', 'export.json')).body.practice[0].note, 'B part is shaky');
  assert.equal((await call('GET', 'export.json', undefined, VIEWER)).body.practice, undefined);
  for (const [who, status] of [[null, 401], [VIEWER, 403]]) {
    assert.equal((await call('GET', 'practice', undefined, who)).status, status);
    assert.equal((await call('POST', 'practice', { tune_id: id, day: today }, who)).status, status);
    assert.equal((await call('DELETE', `practice/${first.body.id}`, undefined, who)).status, status);
  }
  for (const who of [null, VIEWER]) assert.ok(!JSON.stringify((await call('GET', 'data', undefined, who)).body).includes('shaky'));
  for (const day of ['', '2026-13-40', '23 Dec', '2999-01-01']) assert.equal((await call('POST', 'practice', { tune_id: id, day })).status, 400, day);
  assert.equal((await call('POST', 'practice', { tune_id: 999, day: today })).status, 404);
  assert.equal((await call('DELETE', `practice/${first.body.id}`)).status, 200);
  assert.equal((await call('GET', 'practice')).body.log.length, 0);
});
