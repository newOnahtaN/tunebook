import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { playlists, playedWords, heardAt, kindWords, homeSide, candidates, standing, dealSet, isFrench, fileName, youtubeId, youtubeStart, flagsOf } from '../public/fiddle/mixtape.js';
import { testSite, EDITOR, VIEWER } from './helpers.mjs';

const T = (id, genre, high_interest = 0, name = 'T' + id) => ({ id, genre, high_interest, name });

test('each side holds what one group plays; Old Time Buddies claims its tunes first; the rest of what he wants goes to everything else', () => {
  const S = (id, genre, status, extra = {}) => ({ id, genre, status, high_interest: 0, name: 'T' + id, ...extra });
  const tunes = Array.from({ length: 30 }, (_, i) => S(i + 1, 'Old-time', 2)).concat(
    S(40, 'Old-time', 2, { high_interest: 1 }), S(41, 'Old-time', 2), S(42, 'Old-time', 0), S(43, 'Irish', 3), S(44, 'Scottish', 1), S(45, 'Irish', 0),
    S(50, 'Irish', 2), S(51, 'Irish', 2), S(52, 'Scottish', 2, { high_interest: 1 }), S(53, 'Scottish', 2), S(54, 'Scottish', 2), S(55, 'Métis', 2), S(56, 'Québécois', 2),
    S(60, 'Bluegrass', 2), S(61, 'Old-time', 2), S(62, 'Old-time', 2), S(63, 'Québécois', 2));
  const popularity = { ...Object.fromEntries(tunes.slice(0, 30).map(t => [t.id, { score: 5, local: .9 - t.id / 100, lists: { columbia: 40 - t.id } }])),
    40: { score: 10 }, 41: { score: 10 }, 26: { score: 5, local: .64, wide: .9, lists: { columbia: 14 } }, 30: { score: 5, local: .6, wide: .95, lists: { columbia: 10 } }, 45: { lists: { otb: 1 } }, 50: { score: 9, local: 1, lists: { couth: 28 } }, 51: { score: 5, local: 1, lists: { couth: 37 } },
    52: { score: 7, lists: { nwsf: 1 } }, 53: { score: 9, lists: { nwsf: 1 } }, 54: { score: 7, local: .2, lists: { nwsf: 1, couth: 1 } },
    55: { score: 7, local: .7, lists: { quebecois: 30 } }, 56: { score: 10 },
    60: { score: 9, lists: { otb: 1 } }, 61: { score: 3, lists: {} }, 62: { score: 4, local: 1, lists: { columbia: 50, otb: 1 } }, 63: { score: 10, lists: { quebecois: 9, otb: 1 } } };
  const heard = new Map([[61, { otb: 2 }], [62, { otb: 1 }], [53, { nwsf: 1, vom: 1 }]]);
  const ids = l => Object.fromEntries(Object.entries(l).map(([s, x]) => [s, x.map(t => t.id)]));
  const L = o => playlists(tunes, { popularity, heard, asked: new Set([41]), ...o });
  const run = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const { on, started, bench } = L();
  // 61 and 62 each have two signs of being played with the Buddies. 53 is the only club tune he's heard. The best-known leftovers lead.
  assert.deepEqual(ids(on), { buddies: [62, 61, 63, 60], columbia: run(1, 25), scottish: [53, 52, 54], quebec: [55, 56], irish: [51, 50], other: [40, 41, 30, 26, 27, 28, 29] });
  assert.deepEqual(ids(started), { buddies: [45], columbia: [], scottish: [44], quebec: [], irish: [43], other: [42] });
  assert.deepEqual(ids(bench), { buddies: [], columbia: [], scottish: [], quebec: [], irish: [], other: [] });
  // A kept recording holds a tune's place without moving it up, and taking a tune off lets the next one in.
  assert.deepEqual(ids(L({ picks: [{ tune_id: 30, src: 'r:1', verdict: 'keep' }] }).on).columbia, [...run(1, 24), 30]);
  assert.deepEqual(ids(L({ rows: [{ tune_id: 1, state: 'out', side: '' }] }).on).columbia, run(2, 26));
  assert.ok(ids(L({ rows: [{ tune_id: 40, state: 'in', side: 'columbia' }] }).on).columbia.includes(40));
  // No tune is ever on two sides.
  const every = Object.values(L().on).flat(); assert.equal(new Set(every).size, every.length);
  // The same tune twice: the starred entry wins.
  tunes.find(t => t.id === 1).name = 'T40';
  assert.deepEqual(Object.values(L().on).flat().filter(t => t.name === 'T40').map(t => t.id), [40]);
  assert.equal(playedWords(popularity[54]), 'played 1 time at Couth Buzzard session; on the NW Scottish Fiddlers list');
  assert.equal(playedWords(popularity[62], { otb: 1, vom: 2 }), 'heard at Old Time Buddies; heard 2 times at Valley of the Moon; played 50 times at Columbia City Jam; on the Old Time Buddies list');
});

test('everything else stops at 25, and what is left over stays on its own side to be added by hand', () => {
  const tunes = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, genre: 'Irish', status: 2, high_interest: i === 59 ? 1 : 0, name: 'T' + (i + 1) }));
  const popularity = Object.fromEntries(tunes.map(t => [t.id, { score: 5, lists: { couth: 61 - t.id } }]));
  const { on, bench } = playlists(tunes, { popularity });
  assert.equal(on.irish.length, 25); assert.equal(on.other.length, 25); assert.equal(on.other[0].id, 60);
  assert.equal(bench.irish.length, 10); assert.equal(bench.other.length, 0);
});

test('every tune heard at Old Time Buddies is on the list, even past 25; tunes only on its list stop at 25', () => {
  const tunes = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, genre: 'Old-time', status: 2, high_interest: 0, name: 'T' + (i + 1) }));
  const popularity = Object.fromEntries(tunes.map(t => [t.id, { score: 5, lists: { otb: 1 } }]));
  const met = n => new Map(tunes.slice(0, n).map(t => [t.id, { otb: 1 }]));
  assert.equal(playlists(tunes, { popularity, heard: met(30) }).on.buddies.length, 30);
  assert.equal(playlists(tunes, { popularity, heard: met(10) }).on.buddies.length, 25);
});

test('a link to a sound file plays on the page; any other link opens its site', () => {
  const r = (id, url) => ({ id, tune_id: 1, kind: 'recording', title: 'T' + id, performer: '', category: 'style', url, origin: 'mine' });
  const all = candidates({ id: 1 }, { refs: [r(1, 'https://example.org/a.m4a'), r(2, 'https://example.org/page')] });
  assert.deepEqual(all.map(c => [c.src, c.kind]), [['r:1', 'audio'], ['r:2', 'link']]);
});

test('hearings are counted by event', () => {
  const data = { occasions: [{ id: 1, key: 'ritz-2026-06-18' }, { id: 2, key: 'otb-2027-01-01' }, { id: 3, key: 'camp-2026' }, { id: 4, key: 'vom-2026' }],
    hearings: [{ occasion_id: 1, tune_id: 9 }, { occasion_id: 1, tune_id: 9 }, { occasion_id: 2, tune_id: 9 }, { occasion_id: 3, tune_id: 9 }, { occasion_id: 3, tune_id: 8 }, { occasion_id: 4, tune_id: 9 }, { occasion_id: 2, tune_id: null }] };
  assert.deepEqual([...heardAt(data)], [[9, { otb: 2, vom: 1 }]]);
});

test('what kind of tune it is, in words', () => {
  assert.equal(kindWords('Contra', 'Contra, Irish', 'jig'), 'contra jig');
  assert.equal(kindWords('Old-time', 'Old-time', 'breakdown'), 'old-time breakdown');
  assert.equal(kindWords('Old-time', '', 'reel'), 'old-time breakdown');
  assert.equal(kindWords('Bluegrass', '', 'breakdown'), 'bluegrass breakdown');
  assert.equal(kindWords('Waltz', 'Waltz, Swedish, Contra', 'waltz'), 'Swedish waltz');
  assert.equal(kindWords('Camp composition', 'Scottish', ''), 'Scottish tune');
  assert.equal(homeSide({ genre: 'Waltz' }, { lists: { nwsf: 1, couth: 9 } }), 'scottish');
});

const media = (id, name, extra = {}) => ({ id, name, kind: 'audio', size: id.length, ignored: 0, ...extra });
const ref = (id, title, performer, category, url = `https://youtu.be/${String(id).padStart(11, 'x')}`, origin = 'research') => ({ id, tune_id: 1, kind: 'recording', title, performer, category, url, origin });

test('his own recordings come first, then the players he named, then their circle; lessons and medleys sink', () => {
  const data = {
    media: [media('slowone', 'Tune (slow).m4a'), media('a', 'Tune.m4a'), media('vid', 'Class.MOV', { kind: 'video', audio_id: 'vidaudio' }), media('vidaudio', 'Class (audio).m4a'),
      media('dupe1', 'Same.mp3'), { ...media('dupe2', 'Same.mp3') }, media('sheet', 'Tune.pdf', { kind: 'pdf' }), media('noaudio', 'Raw.MOV', { kind: 'video', audio_id: 'none' })],
    links: [['slowone', 1], ['a', 1], ['vid', 1], ['vidaudio', 1], ['dupe1', 1], ['dupe2', 1], ['sheet', 1], ['noaudio', 1], ['a', 2]],
    refs: [ref(1, 'Tune', 'Some Band', 'band'), ref(2, 'Tune / Other Reel', 'Alasdair Fraser & Natalie Haas', 'style'), ref(3, 'Tune', 'Hanneke Cassel', 'style'),
      ref(4, 'Tune', "M\u2019Gilvry Allen", 'other'), ref(5, 'Tune (fiddle lesson)', 'Teacher', 'teaching'), ref(6, 'Tune', 'Old Source', 'source', 'https://www.slippery-hill.com/x'),
      { ...ref(7, 'x', 'x', 'style'), kind: 'story' }],
  };
  const got = candidates({ id: 1 }, data);
  assert.deepEqual(got.map(c => c.src).slice(0, 5), ['m:a', 'm:dupe1', 'm:vidaudio', 'r:4', 'r:3']);
  assert.equal(got.find(c => c.src === 'r:2').medley, true);
  assert.ok(got.findIndex(c => c.src === 'r:5') > got.findIndex(c => c.src === 'r:1'));
  assert.equal(got.find(c => c.src === 'm:slowone').lesson, true);
  assert.equal(got.length, 10);
  const s = standing({ id: 1 }, data, [{ tune_id: 1, src: 'm:a', verdict: 'no', ord: 0 }, { tune_id: 1, src: 'r:3', verdict: 'keep', ord: 2 }, { tune_id: 1, src: 'r:4', verdict: 'keep', ord: 1 }, { tune_id: 9, src: 'm:dupe1', verdict: 'no', ord: 0 }]);
  assert.deepEqual(s.keeps.map(k => k.src), ['r:4', 'r:3']);
  assert.equal(s.next.src, 'm:dupe1'); assert.equal(s.left, 7);
  // Marking where the tune starts doesn't count as having heard it.
  assert.equal(standing({ id: 1 }, data, [{ tune_id: 1, src: 'm:a', verdict: '', t0: 4, ord: 0 }]).next.src, 'm:a');
});

test('a set takes turns between the sides and leaves out what is settled or passed over', () => {
  const on = { buddies: [T(1), T(2), T(3)], columbia: [], scottish: [T(4), T(5)], quebec: [T(6)], irish: [], other: [T(7)] };
  const ids = (d, o) => dealSet(on, new Set(d), o).map(t => t.id);
  assert.deepEqual(ids([]), [1, 4, 6, 7, 2, 5]);
  assert.deepEqual(ids([1], { start: 1 }), [4, 6, 7, 2, 5, 3]);
  assert.deepEqual(ids([1, 4], { skip: new Set([6]), n: 9 }), [2, 5, 7, 3]);
  assert.deepEqual(ids([], { only: 'buddies' }), [1, 2, 3]);
});

test('small things: links, flags, French titles and file names', () => {
  assert.equal(youtubeId('https://www.youtube.com/watch?list=x&v=bBAfxIzrJes&t=1m5s'), 'bBAfxIzrJes');
  assert.equal(youtubeStart('https://youtu.be/bBAfxIzrJes?t=95'), 95);
  assert.equal(youtubeStart('https://www.youtube.com/watch?v=bBAfxIzrJes&t=1m5s'), 65);
  assert.equal(youtubeStart('https://youtu.be/bBAfxIzrJes'), 0);
  assert.equal(flagsOf('Tam Lin / Glasgow Reel', 'style').medley, true);
  assert.deepEqual(flagsOf('Soldier\u2019s Joy', 'style'), { lesson: false, medley: false });
  const q = name => isFrench({ name, genre: 'Québécois' });
  assert.deepEqual(['La Bastringue', 'Reel Béatrice', 'Reel du pendu', "St. Anne's Reel"].map(q), [true, true, true, false]);
  assert.equal(isFrench({ name: 'La Marseillaise', genre: 'Irish' }), false);
  assert.equal(fileName('Needlecase? A/B  Reel', 2), 'Needlecase- A-B Reel (2).m4a');
});

// ------------------------------------------------ the API and the job, against a pretend Drive

test('picking, cutting and making files, end to end', async t => {
  const { default: worker } = await import('../src/worker.js?mixtape');
  const { env, call, cookie } = await testSite(worker);
  const id = (await call('POST', 'tunes', { fields: { name: 'La Bastringue', genre: 'Québécois', key: 'D', status: 2 } })).body.id;
  const other = (await call('POST', 'tunes', { fields: { name: 'Other', status: 2 } })).body.id;
  await call('POST', 'research/import', { tunes: [], refs: [{ tune_id: id, url: 'https://youtu.be/bBAfxIzrJes', title: 'La Bastringue', performer: 'X', category: 'style' }] });
  const file = 'DriveFile_0001';
  env.DB.raw.exec(`INSERT INTO media (id,name,mime,kind,size,modified,first_seen) VALUES ('${file}','Class.m4a','audio/mp4','audio',5,'2026-01-01','2026-01-01');
    INSERT INTO media_links (media_id,tune_id,state,source,created_at) VALUES ('${file}',${id},1,'auto','')`);
  const yt = `r:${env.DB.raw.prepare('SELECT id FROM refs').get().id}`, mine = 'm:' + file;

  const put = (body, as) => call('PUT', 'mixtape/pick', { tune_id: id, ...body }, as);
  assert.equal((await put({ src: yt, verdict: 'keep', t0: 12.5 })).body.ord, 1);
  assert.equal((await put({ src: mine, verdict: 'keep' })).body.ord, 2);
  const again = (await put({ src: yt, t1: 90, ok: true })).body;
  assert.deepEqual([again.t0, again.t1, again.ok, again.ord, again.verdict], [12.5, 90, 1, 1, 'keep']);
  for (const [body, status] of [[{ src: yt, t1: 13 }, 400], [{ src: yt, t0: 'x' }, 400], [{ src: 'r:999', verdict: 'keep' }, 404], [{ src: "m:x' OR 1", verdict: 'keep' }, 400],
    [{ src: yt, verdict: 'maybe' }, 400], [{ tune_id: other, src: yt, verdict: 'keep' }, 404], [{ tune_id: 99, src: yt, verdict: 'keep' }, 404]]) assert.equal((await put(body)).status, status, JSON.stringify(body));
  for (const [who, status] of [[null, 401], [VIEWER, 403]]) {
    assert.equal((await call('GET', 'mixtape', undefined, who)).status, status);
    assert.equal((await put({ src: yt, verdict: 'no' }, who)).status, status);
    assert.equal((await call('PUT', 'mixtape/tune', { tune_id: id, state: 'out' }, who)).status, status);
  }
  const dig = (await call('PUT', 'mixtape/tune', { tune_id: id, dig: 'solo fiddle, slower' })).body;
  assert.equal(dig.dig, 'solo fiddle, slower'); assert.ok(dig.dig_at);
  assert.equal((await call('PUT', 'mixtape/tune', { tune_id: id, say: 'la bas-trang' })).body.dig, 'solo fiddle, slower');
  assert.equal((await call('PUT', 'mixtape/tune', { tune_id: id, side: 'polka' })).status, 400);
  // Marks outlive the decision: passing on a recording, going back to it and keeping it all leave them alone.
  const v = (await put({ src: mine, verdict: null })).body; assert.equal(v.verdict, null);
  const only = (await put({ src: mine, t0: 3.5 })).body;
  assert.deepEqual([only.verdict, only.t0, only.t1], ['', 3.5, null]);
  for (const verdict of ['no', '', 'keep']) { const r = (await put({ src: mine, verdict })).body; assert.deepEqual([r.verdict, r.t0], [verdict, 3.5]); }
  assert.equal((await put({ src: mine, t0: null })).body.t0, null);
  assert.equal((await call('GET', 'export.json')).body.mixtape.picks.length, 2);
  for (const who of [null, VIEWER]) assert.ok(!JSON.stringify((await call('GET', 'data', undefined, who)).body).includes('solo fiddle, slower'));
  assert.equal((await call('GET', 'export.json', undefined, VIEWER)).body.mixtape, undefined);

  // A pretend GitHub and Google.
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000), unsigned = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ iss: 'https://gh.test', aud: 'tunebook-video-audio', repository: 'me/tunebook', ref: 'refs/heads/main', iat: now, nbf: now, exp: now + 300 })}`;
  const bearer = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(privateKey, 'base64url')}`;
  const drive = new Map(), log = []; let n = 0;
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u, init = {}) => {
    const url = new URL(u), method = init.method || 'GET', p = url.pathname, J = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (url.host === 'keys.test') return J({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] });
    if (url.host === 'token.test') return J({ access_token: 'tok', expires_in: 3600 });
    assert.equal(url.host, 'drive.test', String(u));
    log.push(method + ' ' + p);
    if (method === 'GET' && p === '/drive/v3/files') return J({ files: [] });
    if (method === 'POST') { const f = { id: `made_file_${++n}`, name: 'x', webViewLink: 'https://drive.test/' + n }; drive.set(f.id, f); return J(f); }
    const f = drive.get(p.split('/').pop());
    if (!f) return J({ error: { message: 'not found' } }, 404);
    if (method === 'PATCH' && !p.startsWith('/upload')) Object.assign(f, JSON.parse(init.body));
    return J(f);
  };
  Object.assign(env, { GITHUB_JWKS_URL: 'https://keys.test/', GITHUB_OIDC_ISSUER: 'https://gh.test', GITHUB_REPO: 'me/tunebook', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: 'https://token.test/', DRIVE_API_BASE: 'https://drive.test', DRIVE_FOLDER_ID: 'root' });
  env.DB.raw.exec(`INSERT INTO meta VALUES ('drive_writer','{"refresh_token":"r"}')`);
  const job = async (method, path, body, headers = {}) => {
    const res = await worker.fetch(new Request('https://nategrimwood.com/fiddle/api/job/' + path, { method, body, headers: { authorization: 'Bearer ' + bearer, ...headers } }), env, { waitUntil() {} });
    return { status: res.status, body: await res.json() };
  };
  const plan = async () => { const r = await job('GET', 'mixtape'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const send = (i, hash = i.hash) => job('POST', `mixtape/file/${i.tune_id}/${i.src}/${i.version}`, new Uint8Array(2000), { 'x-mix-hash': Buffer.from(hash).toString('base64url'), 'x-mix-seconds': '61.5' });

  let p = await plan();
  // Every tune's name is spoken once, and again when the wording changes.
  const name = p.names.find(n => n.tune_id === id), names = p.names.length;
  assert.deepEqual([name.title, name.say, name.french], ['La Bastringue', 'la bas-trang', true]);
  const sendName = hash => job('POST', `mixtape/name/${id}`, new Uint8Array(900).fill(7), { 'x-mix-hash': Buffer.from(hash).toString('base64url') });
  assert.equal((await sendName('old')).body.ok, false);
  assert.equal((await sendName(name.hash)).body.ok, true);
  assert.equal((await plan()).names.length, names - 1);
  const hear = as => worker.fetch(new Request(`https://nategrimwood.com/fiddle/api/mixtape/name/${id}`, { headers: { cookie: as ? cookie(as) : '' } }), env, { waitUntil() {} });
  const clip = await hear(EDITOR);
  assert.deepEqual([clip.status, clip.headers.get('content-type'), new Uint8Array(await clip.arrayBuffer()).length], [200, 'audio/mp4', 900]);
  assert.equal((await hear(VIEWER)).status, 403); assert.equal((await hear(null)).status, 401);
  assert.deepEqual(p.listen.map(f => f.id), [file]);
  // Only the recording that exists as a file is made: the YouTube pick needs a file first.
  assert.deepEqual(p.make.map(i => [i.src, i.version, i.name]), [[mine, 'plain', 'La Bastringue.m4a'], [mine, 'named', 'La Bastringue.m4a']]);
  assert.equal(p.make[1].french, true); assert.equal(p.make[1].say, 'la bas-trang');
  await job('POST', 'mixtape/trim', JSON.stringify({ media_id: file, t0: 2.1, t1: 60, dur: 70 }), { 'content-type': 'application/json' });
  const late = p.make[0];
  p = await plan();
  assert.equal(p.listen.length, 0); assert.equal(p.make[0].t0, 2.1);
  assert.deepEqual((await send(late)).body, { ok: false, changed: true });        // made from the old cut
  for (const i of p.make) assert.deepEqual((await send(i)).body, { ok: true });
  assert.equal((await plan()).make.length, 0);

  // A new cut replaces the contents of the same Drive file.
  await put({ src: mine, t0: 5 });
  p = await plan(); assert.equal(p.make.length, 2);
  const before = drive.size;
  for (const i of p.make) assert.deepEqual((await send(i)).body, { ok: true });
  assert.equal(drive.size, before);
  // Saying the name differently only remakes the spoken version.
  await call('PUT', 'mixtape/tune', { tune_id: id, say: '' });
  assert.deepEqual((await plan()).make.map(i => i.version), ['named']);
  // Taking it off trashes both files, and nothing else.
  await put({ src: mine, verdict: 'no' });
  p = await plan(); assert.equal(p.stale, 2); assert.equal(p.make.length, 0);
  assert.deepEqual((await job('POST', 'mixtape/tidy')).body, { ok: true, trashed: 2, left: 0 });
  assert.equal([...drive.values()].filter(f => f.trashed).length, 2);
  assert.equal((await call('GET', 'mixtape')).body.files.length, 0);
  // A bought file stands in for the YouTube pick.
  const up = (name, as = EDITOR, bytes = 2000) => worker.fetch(new Request(`https://nategrimwood.com/fiddle/api/mixtape/upload?tune_id=${id}&src=${yt}&name=${encodeURIComponent(name)}`,
    { method: 'POST', body: new Uint8Array(bytes), headers: { origin: 'https://nategrimwood.com', cookie: as ? cookie(as) : '' } }), env, { waitUntil() {} });
  assert.equal((await up('a.mp3', VIEWER)).status, 403); assert.equal((await up('notes.txt')).status, 400); assert.equal((await up('a.mp3', EDITOR, 3)).status, 400);
  const bought = await (await up('La Bastringue.mp3')).json();
  assert.match(bought.src, /^m:made_file_/);
  assert.deepEqual((await call('GET', 'mixtape')).body.picks.filter(x => x.verdict === 'keep').map(x => x.src), [bought.src]);
  assert.deepEqual((await plan()).make.map(i => i.version), ['plain', 'named']);
  assert.equal((await job('GET', 'mixtape', undefined, { authorization: 'Bearer nope' })).status, 401);
});
