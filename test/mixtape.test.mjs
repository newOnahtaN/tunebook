import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { theHundred, candidates, standing, dealSet, sideOf, isFrench, fileName, youtubeId, youtubeStart, flagsOf } from '../public/fiddle/mixtape.js';
import { testSite, EDITOR, VIEWER } from './helpers.mjs';

const T = (id, genre, high_interest = 0, name = 'T' + id) => ({ id, genre, high_interest, name });

test('each side fills to 25: high interest, then popularity; kept tunes never fall off', () => {
  const tunes = Array.from({ length: 40 }, (_, i) => T(i + 1, 'Old-time')).concat(T(50, 'Shetland'), T(51, 'Gaspé'), T(52, 'Irish'), T(53, 'Waltz'));
  const popularity = Object.fromEntries(tunes.map(t => [t.id, { score: t.id === 40 ? 9 : 5 - t.id / 100 }]));
  tunes[38].high_interest = 1;
  const ids = (rows, picks) => theHundred(tunes, { popularity, rows, picks }).on.oldtime.map(t => t.id);
  assert.deepEqual(ids().slice(0, 3), [39, 40, 1]);
  assert.equal(ids().length, 25);
  assert.ok(!ids().includes(30));
  assert.ok(ids([], [{ tune_id: 30, src: 'r:1', verdict: 'keep' }]).includes(30));
  assert.ok(!ids([], [{ tune_id: 30, src: 'r:1', verdict: 'no' }]).includes(30));
  const out = ids([{ tune_id: 39, state: 'out', side: '' }]);
  assert.ok(!out.includes(39)); assert.equal(out.length, 25);
  const { on } = theHundred(tunes, { rows: [{ tune_id: 52, state: '', side: 'quebec' }] });
  assert.deepEqual([on.scottish, on.quebec, on.other].map(l => l.map(t => t.id)), [[50], [51, 52], [53]]);
  assert.equal(sideOf(T(1, 'Cape Breton')), 'scottish');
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
});

test('a set takes turns between the sides and leaves out what is settled or passed over', () => {
  const on = { oldtime: [T(1), T(2), T(3)], scottish: [T(4), T(5)], quebec: [T(6)], other: [T(7)] };
  const ids = (d, o) => dealSet({ on }, new Set(d), o).map(t => t.id);
  assert.deepEqual(ids([]), [1, 4, 6, 7, 2]);
  assert.deepEqual(ids([1], { start: 1 }), [4, 6, 7, 2, 5]);
  assert.deepEqual(ids([1, 4], { skip: new Set([6]), n: 9 }), [2, 5, 7, 3]);
  assert.deepEqual(ids([], { only: 'oldtime' }), [1, 2, 3]);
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
