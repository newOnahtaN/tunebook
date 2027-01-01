// Tune book: static page + small JSON API backed by D1.
// Visitors read. The editor signs in with Google (accounts listed in EDITOR_EMAILS) or with a passkey
// they added after a Google sign-in. Sessions are signed with a random key kept in the database.
import seed from './seed.json' with { type: 'json' };
import { AuthError, b64u, unb64u, enc, verifyGoogleIdToken, verifyRegistration, verifyAssertion, verifyRs256Jwt, SUPPORTED_ALGS } from './auth.js';
import { kindOf, serveType, buildIndex, matchFile } from './media.js';
import { serviceAccount, listTree, fetchMedia, oauthConfig, exchangeCode, writerToken, whoAmI, ensureFolder, uploadFile, replaceFile, trashFile, WRITE_SCOPE } from './drive.js';
import { countsAsHeard } from '../public/fiddle/hearings.js';
import { isFrench, fileName, kindWords, SIDES, MAX_KEEPS } from '../public/fiddle/mixtape.js';
import { ensurePopTables, importPopularity, popScores, popularityPayload, recomputeAll, setRequestEvidence } from './popularity.js';

const APEX = 'nategrimwood.com';
const HOME = '/fiddle';
const API = '/fiddle/api/';
const PLANNING = '/planning';                // Nate's household planning page: owner only (see planning())
const PLANNING_MAX_BYTES = 1_000_000;
const COOKIE = 'tb_session';
// Site-wide, so the session also reaches /planning. Sessions issued before Oct 28 2026 were scoped to /fiddle;
// /data moves them over on the next visit (see sessionCookies()).
const SESSION_PATH = '/';
const CHALLENGE_COOKIE = 'tb_challenge';
const SESSION_DAYS = 400;            // browsers cap cookie lifetime at 400 days
const RENEW_BELOW_DAYS = 300;
const CHALLENGE_MINUTES = 5;
const SCHEMA_VERSION = '9';
const AUDIO_FOLDER = 'Audio from videos';          // inside the Fiddle folder; audio-only copies of videos
const MIX_FOLDER = 'Mixtape';                       // inside the Fiddle folder; the finished mixtape. Never scanned as recordings.
const MIX_VERSIONS = { plain: 'Just the tunes', named: 'With spoken names' };
const MIX_SOURCES = 'Mixtape sources';              // inside the Fiddle folder; files he bought or was given for it
const MIX_RENDER = 1;                               // raise it to make the job rebuild every mixtape file
const JOB_AUDIENCE = 'tunebook-video-audio';        // GitHub Actions OIDC audience for the nightly job
const MEDIA_TOKEN_HOURS = 24;
// Alternate spellings used in Drive file names, added once when the "aka" column arrives (editable on the page).
const SEED_AKA = {
  'Angeline the Baker': 'Angelina Baker', 'Fly Around My Pretty Little Miss': 'Fly Away My Pretty Little Miss',
  'Me and My Fiddle': 'Me an My Fiddle', 'Reel St-Antoine': 'Saint Antoine', 'La Bastringue': 'La Bastrangue',
  "Mrs. Oliver Morris' Reel": "Miss Oliver Morris' Reel", "Earl of Dalhousie's Happy Return": 'Earl of Dilhousen Happy Return',
  "Sleep Soond Ida Mornin'": 'Sleep Soon Ida Mornin', "Roland White's": 'Roland White',
};

const TUNE_FIELDS = { name: 'text', key: 'text', genre: 'text', common: 'int0_10', form: 'text',
                      origin: 'text', status: 'int0_3', source: 'text', notes: 'text', aka: 'text', genres2: 'text',
                      top_media: 'text', high_interest: 'int0_1' };
const OPEN_FIELDS = { title: 'text', source: 'text', notes: 'text' };
const TABLES = { tunes: TUNE_FIELDS, open: OPEN_FIELDS };
const TABLE_NAME = { tunes: 'tunes', open: 'open_titles' };
// The stored numbers never change, so older rows and backups stay valid: 3 (played, not maintaining) was added later
// and sits between 1 and 2 in the page's display order.
const KNOW = ['Memorized', 'Played, still learning', 'Not played yet', 'Played, not maintaining'];
const GENRE_ORDER = ['Old-time', 'Contra', 'English', 'Irish', 'Québécois', 'Gaspé', 'Scottish', 'Shetland',
                     'Cape Breton', 'Waltz', 'Castilian', 'Camp composition'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ours = url.hostname === APEX || url.hostname === 'www.' + APEX;
    // http -> https, and www -> apex, keeping the path
    if (ours && (url.protocol === 'http:' || url.hostname !== APEX)) {
      url.protocol = 'https:';
      url.hostname = APEX;
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === '/' || url.pathname === '') {
      return Response.redirect(url.origin + HOME, 301);
    }
    if (url.pathname.startsWith(API)) {
      try {
        return secure(await api(request, env, url));
      } catch (e) {
        if (e instanceof HttpError) return secure(json({ error: e.message }, e.status));
        if (e instanceof AuthError) return secure(json({ error: e.message }, 401));
        console.error(e);
        return secure(json({ error: 'Something went wrong on the server.' }, 500));
      }
    }
    if (url.pathname === PLANNING || url.pathname.startsWith(PLANNING + '/')) {
      try {
        return secure(await planning(request, env, url));
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 500;
        if (status === 500) console.error(e);
        return secure(new Response(status === 500 ? 'Something went wrong on the server.' : e.message,
          { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }));
      }
    }
    return secure(await withHub(request, env, url));
  },

  // Daily Drive rescan (see "triggers" in wrangler.jsonc), so new recordings show up without pressing anything.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(ensureDb(env).then(() => serviceAccount(env) ? scanDrive(env) : null).catch(e => console.error('scan', e)));
  },
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function json(data, status = 200, { headers = {}, cookies = [] } = {}) {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(JSON.stringify(data), { status, headers: h });
}

function secure(res) {
  const r = new Response(res.body, res);
  r.headers.set('strict-transport-security', 'max-age=31536000');
  r.headers.set('x-content-type-options', 'nosniff');
  r.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  return r;
}

// ---------------------------------------------------------------- database

let ready = null;
function ensureDb(env) {
  if (!ready) ready = initDb(env).catch(e => { ready = null; throw e; });
  return ready;
}

let popError = '';
async function initDb(env) {
  const db = env.DB;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS tunes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL DEFAULT '', key TEXT NOT NULL DEFAULT '',
      genre TEXT NOT NULL DEFAULT '', common INTEGER NOT NULL DEFAULT 0, form TEXT NOT NULL DEFAULT '',
      origin TEXT NOT NULL DEFAULT '', status INTEGER NOT NULL DEFAULT 2, source TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`),
    db.prepare(`CREATE TABLE IF NOT EXISTS open_titles (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`),
    db.prepare(`CREATE TABLE IF NOT EXISTS edits (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, action TEXT NOT NULL, tbl TEXT NOT NULL,
      row_id INTEGER, label TEXT NOT NULL DEFAULT '', field TEXT, old TEXT, new TEXT, undone INTEGER NOT NULL DEFAULT 0)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS passkeys (
      id TEXT PRIMARY KEY, email TEXT NOT NULL, user_handle TEXT NOT NULL, public_key TEXT NOT NULL,
      alg INTEGER NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0, transports TEXT NOT NULL DEFAULT '[]',
      label TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, last_used_at TEXT)`),
    db.prepare(`DROP TABLE IF EXISTS login_attempts`),   // left over from passphrase sign-in
    db.prepare(`CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0,
      folder TEXT NOT NULL DEFAULT '', path TEXT NOT NULL DEFAULT '', modified TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
      ignored INTEGER NOT NULL DEFAULT 0, gone INTEGER NOT NULL DEFAULT 0, first_seen TEXT NOT NULL DEFAULT '')`),
    // state 1 = linked, 0 = unlinked by hand (remembered so a rescan doesn't link it again)
    db.prepare(`CREATE TABLE IF NOT EXISTS media_links (
      media_id TEXT NOT NULL, tune_id INTEGER NOT NULL, state INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'auto',
      created_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (media_id, tune_id))`),
    // Each time a tune was heard. An occasion is one lesson, class term, jam night, session or camp;
    // precision says how exact its dates are: day, month, season (a class term) or event (a camp week).
    // name is public; detail (a host's house, a teacher's name) and hearing notes are editor-only.
    db.prepare(`CREATE TABLE IF NOT EXISTS occasions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '',
      series TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '', start TEXT NOT NULL DEFAULT '', end TEXT NOT NULL DEFAULT '',
      precision TEXT NOT NULL DEFAULT 'day', created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`),
    // What enrichment runs (Claude researching the tune) found out, kept apart from what Nate added himself.
    db.prepare(`CREATE TABLE IF NOT EXISTS research (
      tune_id INTEGER PRIMARY KEY, type TEXT NOT NULL DEFAULT '', genres TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '', history TEXT NOT NULL DEFAULT '', sources TEXT NOT NULL DEFAULT '[]',
      confidence TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`),
    // Recordings, sheet music and references outside Drive (YouTube, archives...). origin: 'research' or 'mine'.
    db.prepare(`CREATE TABLE IF NOT EXISTS refs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, tune_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'recording', url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '', performer TEXT NOT NULL DEFAULT '', year TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL DEFAULT 'research',
      created_at TEXT NOT NULL DEFAULT '', UNIQUE (tune_id, url))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS hearings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, occasion_id INTEGER NOT NULL, tune_id INTEGER, open_id INTEGER,
      note TEXT NOT NULL DEFAULT '')`),
    // A tune's appearance on a community session's own tune list (Columbia City Jam, Couth Buzzard, etc.) --
    // a third provenance, distinct from Nate's own data and from research. "rank" is position within that
    // sheet's top list (1 = most played, or just list order for sheets with no play-count signal); "stat" is
    // a short human-readable readout of why it's there ("73 plays", "core repertoire"). Replaced wholesale
    // per sheet_key on each import so stale ranks don't linger.
    db.prepare(`CREATE TABLE IF NOT EXISTS session_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT, tune_id INTEGER NOT NULL, sheet_key TEXT NOT NULL,
      sheet_name TEXT NOT NULL DEFAULT '', rank INTEGER, stat TEXT NOT NULL DEFAULT '',
      synced_at TEXT NOT NULL DEFAULT '', UNIQUE (tune_id, sheet_key))`),
    // Someone asked Nate to learn a tune. Who asked is for signed-in people only; the public sees the score of 10.
    db.prepare(`CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, tune_id INTEGER NOT NULL, person TEXT NOT NULL, url TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', UNIQUE (tune_id, person))`),
    // Each day Nate played a tune (the practice page). lane is what the tune was to him that day: know, learning or new.
    db.prepare(`CREATE TABLE IF NOT EXISTS practice (
      id INTEGER PRIMARY KEY AUTOINCREMENT, tune_id INTEGER NOT NULL, day TEXT NOT NULL, lane TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', UNIQUE (tune_id, day))`),
    // The mixtape (/fiddle/mixtape). mix_tunes: what Nate changed about the list of 100 (state out/in, side), how to
    // say a name, and what he asked Claude to look for. mix_picks: recordings he kept or passed on. src is m:<media id>
    // or r:<ref id>; t0/t1 are where the tune starts and ends in it (null: not set), ok = he has checked the cut.
    db.prepare(`CREATE TABLE IF NOT EXISTS mix_tunes (
      tune_id INTEGER PRIMARY KEY, state TEXT NOT NULL DEFAULT '', side TEXT NOT NULL DEFAULT '', say TEXT NOT NULL DEFAULT '',
      dig TEXT NOT NULL DEFAULT '', dig_at TEXT NOT NULL DEFAULT '')`),
    db.prepare(`CREATE TABLE IF NOT EXISTS mix_picks (
      tune_id INTEGER NOT NULL, src TEXT NOT NULL, verdict TEXT NOT NULL, t0 REAL, t1 REAL, ok INTEGER NOT NULL DEFAULT 0,
      ord INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (tune_id, src))`),
    // Where the job thinks the playing starts and stops in a Drive recording (null: it couldn't tell).
    db.prepare(`CREATE TABLE IF NOT EXISTS mix_trims (
      media_id TEXT PRIMARY KEY, t0 REAL, t1 REAL, dur REAL, at TEXT NOT NULL DEFAULT '')`),
    // The finished files in Drive. hash says what went into one, so the job only remakes what changed.
    db.prepare(`CREATE TABLE IF NOT EXISTS mix_files (
      tune_id INTEGER NOT NULL, src TEXT NOT NULL, version TEXT NOT NULL, drive_id TEXT NOT NULL, name TEXT NOT NULL,
      hash TEXT NOT NULL, dur REAL, url TEXT NOT NULL DEFAULT '', made_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (tune_id, src, version))`),
    // A tune's name and key, spoken, for the playlists on the mixtape page (audio as base64, a few seconds each).
    db.prepare(`CREATE TABLE IF NOT EXISTS mix_names (
      tune_id INTEGER PRIMARY KEY, hash TEXT NOT NULL, audio TEXT NOT NULL, at TEXT NOT NULL DEFAULT '')`),
    // The /planning page: one row holding the whole uploaded HTML file. Owner-only; never in exports.
    db.prepare(`CREATE TABLE IF NOT EXISTS planning_page (
      id INTEGER PRIMARY KEY CHECK (id = 1), html TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    // Saved settings on the /planning page (which cuts are on, slider values, layoff assumptions). Owner-only.
    db.prepare(`CREATE TABLE IF NOT EXISTS planning_scenarios (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL)`),
  ]);
  const seeded = await db.prepare(`SELECT v FROM meta WHERE k = 'seeded'`).first('v');
  if (!seeded) {
    const now = new Date().toISOString();
    const stmts = [];
    for (const t of seed.tunes) {
      stmts.push(db.prepare(`INSERT INTO tunes (name,key,genre,common,form,origin,status,source,notes,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(t.name, t.key, t.genre, t.common, t.form, t.origin, t.status,
        t.source, t.notes || '', now, now));
    }
    for (const o of seed.open) {
      stmts.push(db.prepare(`INSERT INTO open_titles (title,source,notes,created_at,updated_at) VALUES (?,?,?,?,?)`)
        .bind(o.title, o.source, o.notes || '', now, now));
    }
    stmts.push(db.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('working_notes', ?)`).bind(seed.working_notes || ''));
    stmts.push(db.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('seeded', ?)`).bind(now));
    await db.batch(stmts);  // one transaction: all or nothing
  }
  // Migrations run after seeding so they also apply to freshly loaded tunes.
  const version = Number(await db.prepare(`SELECT v FROM meta WHERE k = 'schema_version'`).first('v') || 0);
  if (version < 3) {
    const cols = (await db.prepare(`PRAGMA table_info(tunes)`).all()).results.map(c => c.name);
    if (!cols.includes('aka')) await db.prepare(`ALTER TABLE tunes ADD COLUMN aka TEXT NOT NULL DEFAULT ''`).run();
    await db.batch(Object.entries(SEED_AKA).map(([name, aka]) =>
      db.prepare(`UPDATE tunes SET aka = ? WHERE name = ? AND aka = ''`).bind(aka, name)));
  }
  if (version < 4) {
    const cols = (await db.prepare(`PRAGMA table_info(media)`).all()).results.map(c => c.name);
    // audio_id on a video row: the Drive id of its audio-only copy, or 'none' when it has no audio track
    if (!cols.includes('audio_id')) await db.prepare(`ALTER TABLE media ADD COLUMN audio_id TEXT`).run();
  }
  if (version < 5) {
    const cols = (await db.prepare(`PRAGMA table_info(tunes)`).all()).results.map(c => c.name);
    // genres2: comma-separated secondary genres, alongside the required primary "genre" column.
    if (!cols.includes('genres2')) await db.prepare(`ALTER TABLE tunes ADD COLUMN genres2 TEXT NOT NULL DEFAULT ''`).run();
  }
  if (version < 6) {
    const cols = (await db.prepare(`PRAGMA table_info(tunes)`).all()).results.map(c => c.name);
    // top_media: the Drive media id to play from the compact card's play button, when manually chosen
    // (unset means "auto-pick" on the frontend: prefer a recording, then a video's audio-only copy, then the video).
    if (!cols.includes('top_media')) await db.prepare(`ALTER TABLE tunes ADD COLUMN top_media TEXT NOT NULL DEFAULT ''`).run();
  }
  if (version < 8) {
    const cols = (await db.prepare(`PRAGMA table_info(research)`).all()).results.map(c => c.name);
    // tags: research-derived style tags (crooked, pipe tune, session standard...), comma-separated
    if (!cols.includes('tags')) await db.prepare(`ALTER TABLE research ADD COLUMN tags TEXT NOT NULL DEFAULT ''`).run();
  }
  if (version < 9) {
    const cols = (await db.prepare(`PRAGMA table_info(tunes)`).all()).results.map(c => c.name);
    if (!cols.includes('high_interest')) await db.prepare(`ALTER TABLE tunes ADD COLUMN high_interest INTEGER NOT NULL DEFAULT 0 CHECK (high_interest IN (0, 1))`).run();
  }
  // Popularity evidence, scores and history (src/popularity.js). A failure here must not take the tune book down.
  try { await ensurePopTables(db); popError = ''; } catch (e) { popError = String(e?.message || e); console.error('popularity tables', e); }
  await db.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('schema_version', ?)`).bind(SCHEMA_VERSION).run();
}

// ---------------------------------------------------------------- auth

const editorEmails = env => String(env.EDITOR_EMAILS || '').split(/[\s,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
const isEditor = (env, email) => !!email && editorEmails(env).includes(String(email).toLowerCase());
// Viewers are invited readers: they see everything the owner sees (private notes, personal links, hearing details,
// Drive recordings) but can't change anything. Only editors may write; see the gate in api().
const viewerEmails = env => String(env.VIEWER_EMAILS || '').split(/[\s,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
const isViewer = (env, email) => !!email && viewerEmails(env).includes(String(email).toLowerCase());
const roleOf = (env, email) => isEditor(env, email) ? 'editor' : isViewer(env, email) ? 'viewer' : null;
// The only routes a viewer may call past the read-only data endpoint. Everything else is owner-only (default deny).
const VIEWER_GET = new Set(['history', 'export.json', 'export.md']);
const randomId = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));

// Get (or create once) a random value stored in meta.
async function metaSecret(env, k, bytes = 32) {
  let v = await env.DB.prepare(`SELECT v FROM meta WHERE k = ?`).bind(k).first('v');
  if (!v) {
    await env.DB.prepare(`INSERT OR IGNORE INTO meta (k,v) VALUES (?,?)`).bind(k, randomId(bytes)).run();
    v = await env.DB.prepare(`SELECT v FROM meta WHERE k = ?`).bind(k).first('v');
  }
  return v;
}

// One HMAC key per request (read from D1 only when a request actually needs it).
function hmacKey(ctx) {
  ctx.key ??= metaSecret(ctx.env, 'session_key').then(v =>
    crypto.subtle.importKey('raw', unb64u(v), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
  return ctx.key;
}

async function signToken(ctx, kind, obj) {
  const payload = b64u(enc.encode(JSON.stringify(obj)));
  const sig = b64u(await crypto.subtle.sign('HMAC', await hmacKey(ctx), enc.encode(kind + '.' + payload)));
  return payload + '.' + sig;
}

async function readToken(ctx, kind, token) {
  const [payload, sig, extra] = String(token || '').split('.');
  if (!payload || !sig || extra !== undefined) return null;
  try {
    if (!(await crypto.subtle.verify('HMAC', await hmacKey(ctx), unb64u(sig), enc.encode(kind + '.' + payload)))) return null;
    const obj = JSON.parse(new TextDecoder().decode(unb64u(payload)));
    return obj && obj.exp > Date.now() ? obj : null;
  } catch { return null; }
}

function getCookie(request, name) {
  return getCookies(request, name)[0] ?? null;
}

// Every value sent under a name: a browser holds one cookie per path, so it can send an old /fiddle session too.
function getCookies(request, name) {
  return [...(request.headers.get('cookie') || '').matchAll(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`, 'g'))].map(m => m[1]);
}

function setCookie(name, value, maxAgeSec, { path = HOME, sameSite = 'Lax' } = {}) {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=${sameSite}`;
}

async function readSession(ctx) {
  // Visitors send no session cookie, so they never touch the database for auth.
  for (const raw of getCookies(ctx.request, COOKIE)) {
    const s = await readToken(ctx, 'session', raw);
    // The role is looked up on every request, so removing an email from EDITOR_EMAILS or VIEWER_EMAILS ends its sessions.
    const role = s && roleOf(ctx.env, s.email);
    if (role) return { ...s, role };
  }
  return null;
}

// A fresh site-wide session, plus removal of any old one scoped to /fiddle. The token records its path (p) so /data
// can tell an old session that still needs moving.
async function sessionCookies(ctx, email) {
  const exp = Date.now() + SESSION_DAYS * 864e5;
  return [setCookie(COOKIE, await signToken(ctx, 'session', { exp, email, p: SESSION_PATH }), SESSION_DAYS * 86400, { path: SESSION_PATH }),
          clearCookie(COOKIE, HOME)];
}

const clearCookie = (name, path = HOME) => setCookie(name, '', 0, { path });

// Passkey challenges live in a short-lived signed cookie, so starting a sign-in never writes to the database.
async function issueChallenge(ctx, purpose) {
  const challenge = randomId(32);
  const token = await signToken(ctx, 'challenge', { exp: Date.now() + CHALLENGE_MINUTES * 60000, c: challenge, p: purpose });
  return { challenge, cookie: setCookie(CHALLENGE_COOKIE, token, CHALLENGE_MINUTES * 60, { path: API + 'auth/', sameSite: 'Strict' }) };
}

async function takeChallenge(ctx, purpose) {
  const t = await readToken(ctx, 'challenge', getCookie(ctx.request, CHALLENGE_COOKIE));
  if (!t || t.p !== purpose) throw new HttpError(400, 'That took too long or was started in another tab. Try again.');
  return t.c;
}

async function signedIn(ctx, email) {
  return json({ ok: true, email }, 200, { cookies: [...await sessionCookies(ctx, email), clearCookie(CHALLENGE_COOKIE, API + 'auth/')] });
}

function deviceLabel(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /CrOS/.test(ua) ? 'Chromebook' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows'
    : /Linux/.test(ua) ? 'Linux' : 'this device';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${br} on ${os}`;
}

const publicPasskey = p => ({ id: p.id, label: p.label, created_at: p.created_at, last_used_at: p.last_used_at });

async function listPasskeys(env, email) {
  const r = await env.DB.prepare(`SELECT * FROM passkeys WHERE email = ? ORDER BY created_at`).bind(email).all();
  return r.results;
}

// Routes under /fiddle/api/auth/.
async function authRoute(ctx, path, method, session) {
  const { env, request, url } = ctx;
  if (method !== 'GET') checkSameOrigin(request, url);
  const rp = { origin: url.origin, rpId: url.hostname };

  if (path === 'auth/google' && method === 'POST') {
    const body = await readJson(request);
    const who = await verifyGoogleIdToken(body.credential, { clientId: env.GOOGLE_CLIENT_ID, certsUrl: env.GOOGLE_CERTS_URL || undefined });
    if (!roleOf(env, who.email)) throw new HttpError(403, `${who.email} isn't on this tune book's sign-in list.`);
    return signedIn(ctx, who.email);
  }

  if (path === 'auth/passkey/options' && method === 'POST') {
    const { challenge, cookie } = await issueChallenge(ctx, 'login');
    return json({ challenge, rpId: rp.rpId, timeout: CHALLENGE_MINUTES * 60000, userVerification: 'required' }, 200, { cookies: [cookie] });
  }

  if (path === 'auth/passkey/login' && method === 'POST') {
    const body = await readJson(request);
    const challenge = await takeChallenge(ctx, 'login');
    const id = b64u(unb64u(body.rawId));
    const row = await env.DB.prepare(`SELECT * FROM passkeys WHERE id = ?`).bind(id).first();
    if (!row) throw new HttpError(404, "That passkey isn't registered here (it may have been removed). Sign in with Google instead.");
    if (!isEditor(env, row.email)) throw new HttpError(403, `${row.email} isn't allowed to edit this tune book any more.`);
    if (body.userHandle && body.userHandle !== row.user_handle) throw new HttpError(401, "That passkey doesn't match its account.");
    const r = await verifyAssertion(body, { publicKey: row.public_key, alg: row.alg, signCount: row.sign_count },
      { challenge, origin: rp.origin, rpId: rp.rpId });
    await env.DB.prepare(`UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?`)
      .bind(r.signCount, new Date().toISOString(), row.id).run();
    return signedIn(ctx, row.email);
  }

  // Everything below needs a signed-in editor (passkeys and signing out other devices belong to the owner).
  if (!session) throw new HttpError(401, 'Sign in first.');
  if (session.role !== 'editor') throw new HttpError(403, "Only the tune book's owner can manage passkeys and sessions.");
  const email = session.email;

  if (path === 'auth/passkey/register/options' && method === 'POST') {
    const handle = await metaSecret(env, 'user_handle:' + email, 16);
    const existing = await listPasskeys(env, email);
    const { challenge, cookie } = await issueChallenge(ctx, 'register');
    return json({
      challenge,
      rp: { id: rp.rpId, name: 'Tune book' },
      user: { id: handle, name: email, displayName: email },
      pubKeyCredParams: SUPPORTED_ALGS.map(alg => ({ type: 'public-key', alg })),
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      timeout: CHALLENGE_MINUTES * 60000,
      excludeCredentials: existing.map(p => ({ type: 'public-key', id: p.id, transports: JSON.parse(p.transports || '[]') })),
    }, 200, { cookies: [cookie] });
  }

  if (path === 'auth/passkey/register' && method === 'POST') {
    const body = await readJson(request);
    const challenge = await takeChallenge(ctx, 'register');
    const v = await verifyRegistration(body, { challenge, origin: rp.origin, rpId: rp.rpId });
    const handle = await metaSecret(env, 'user_handle:' + email, 16);
    const count = (await listPasskeys(env, email)).length;
    if (count >= 20) throw new HttpError(400, 'That is a lot of passkeys. Remove some old ones first.');
    const label = deviceLabel(request.headers.get('user-agent') || '') + (v.synced ? ' (synced)' : '');
    const now = new Date().toISOString();
    const res = await env.DB.prepare(`INSERT OR IGNORE INTO passkeys (id,email,user_handle,public_key,alg,sign_count,transports,label,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(v.id, email, handle, v.publicKey, v.alg, v.signCount, JSON.stringify(v.transports), label, now).run();
    if (!res.meta.changes) throw new HttpError(409, 'That passkey is already registered.');
    return json({ ok: true, passkey: publicPasskey({ id: v.id, label, created_at: now, last_used_at: null }) }, 201,
      { cookies: [clearCookie(CHALLENGE_COOKIE, API + 'auth/')] });
  }

  if (path === 'auth/passkeys' && method === 'GET') {
    const list = await listPasskeys(env, email);
    const handle = await metaSecret(env, 'user_handle:' + email, 16);
    return json({ email, userHandle: handle, rpId: rp.rpId, passkeys: list.map(publicPasskey) });
  }

  let m;
  if ((m = path.match(/^auth\/passkeys\/([A-Za-z0-9_-]{1,1400})$/)) && method === 'DELETE') {
    const res = await env.DB.prepare(`DELETE FROM passkeys WHERE id = ? AND email = ?`).bind(m[1], email).run();
    if (!res.meta.changes) throw new HttpError(404, 'That passkey was already removed.');
    return json({ ok: true });
  }

  // Invalidate every session by rotating the signing key, then sign this device back in.
  if (path === 'auth/signout-others' && method === 'POST') {
    await env.DB.prepare(`UPDATE meta SET v = ? WHERE k = 'session_key'`).bind(randomId(32)).run();
    ctx.key = null;
    return json({ ok: true }, 200, { cookies: await sessionCookies(ctx, email) });
  }

  throw new HttpError(404, 'No such API route.');
}

// ---------------------------------------------------------------- helpers

async function readJson(request) {
  const ct = request.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new HttpError(415, 'Expected JSON.');
  try { return await request.json(); } catch { throw new HttpError(400, 'Bad JSON.'); }
}

function clean(type, value) {
  if (type === 'text') {
    const s = String(value ?? '').replace(/\r\n?/g, '\n').trim();
    if (s.length > 4000) throw new HttpError(400, 'That text is too long.');
    return s;
  }
  const n = Number(value);
  const max = type === 'int0_10' ? 10 : type === 'int0_1' ? 1 : type === 'int0_3' ? 3 : 2;
  if (!Number.isInteger(n) || n < 0 || n > max) throw new HttpError(400, `Must be a whole number from 0 to ${max}.`);
  return n;
}

function checkSameOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) throw new HttpError(403, 'Cross-site request refused.');
}

async function logEdit(env, e) {
  return env.DB.prepare(`INSERT INTO edits (at, action, tbl, row_id, label, field, old, new) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(new Date().toISOString(), e.action, e.tbl, e.row_id ?? null, e.label || '', e.field ?? null,
          e.old == null ? null : String(e.old), e.new == null ? null : String(e.new));
}

const labelOf = (tbl, row) => (tbl === 'tunes' ? row.name : row.title) || '(untitled)';

async function getRow(env, tbl, id) {
  const row = await env.DB.prepare(`SELECT * FROM ${TABLE_NAME[tbl]} WHERE id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, 'Not found. It may have been deleted.');
  return row;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function occasionLabel(o) {
  const [y, mo, d] = String(o.start || '').split('-').map(Number);
  if (!y) return o.name;
  if (o.precision === 'event') return `${o.name} ${y}`;
  const season = ['Winter', 'Winter', 'Spring', 'Spring', 'Spring', 'Summer', 'Summer', 'Summer', 'Fall', 'Fall', 'Fall', 'Winter'][mo - 1];
  const when = o.precision === 'day' ? `${MONTHS[mo - 1]} ${d}, ${y}` : o.precision === 'month' ? `${MONTHS[mo - 1]} ${y}` : `${season} ${y}`;
  return `${o.name}, ${when}`;
}
const OCCASION_KINDS = ['lesson', 'class', 'jam', 'session', 'camp', 'other'];
const PRECISIONS = ['day', 'month', 'season', 'event'];
const isoDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';

// "From" (tunes.source) is the first logged encounter, including lessons and classes.
async function refreshSources(env) {
  const rows = (await env.DB.prepare(`SELECT h.tune_id, o.* FROM hearings h JOIN occasions o ON o.id = h.occasion_id
    WHERE h.tune_id IS NOT NULL ORDER BY o.start, o.id`).all()).results;
  const first = new Map();
  for (const r of rows) if (!first.has(r.tune_id)) first.set(r.tune_id, occasionLabel(r));
  const openRows = (await env.DB.prepare(`SELECT h.open_id, o.* FROM hearings h JOIN occasions o ON o.id = h.occasion_id
    WHERE h.open_id IS NOT NULL ORDER BY o.start, o.id`).all()).results;
  const firstOpen = new Map();
  for (const r of openRows) if (!firstOpen.has(r.open_id)) firstOpen.set(r.open_id, occasionLabel(r));
  const stmts = [...first].map(([id, label]) => env.DB.prepare(`UPDATE tunes SET source = ? WHERE id = ? AND source != ?`).bind(label, id, label))
    .concat([...firstOpen].map(([id, label]) => env.DB.prepare(`UPDATE open_titles SET source = ? WHERE id = ? AND source != ?`).bind(label, id, label)));
  if (stmts.length) await env.DB.batch(stmts);
}

// Upsert occasions by key and replace each one's hearings. Tunes are matched by id, exact name or an
// "also known as" name; unidentified titles by id or exact title. Returns anything it couldn't match.
async function importHearings(env, occasions) {
  if (!Array.isArray(occasions) || !occasions.length) throw new HttpError(400, 'Send { occasions: [...] }.');
  const tunes = (await env.DB.prepare(`SELECT id, name, aka FROM tunes`).all()).results;
  const opens = (await env.DB.prepare(`SELECT id, title FROM open_titles`).all()).results;
  const norm = s => String(s || '').trim().toLowerCase();
  const byName = new Map();
  for (const t of tunes) for (const n of [t.name, ...String(t.aka || '').split(/[,;]/)]) if (norm(n) && !byName.has(norm(n))) byName.set(norm(n), t.id);
  const openByTitle = new Map(opens.map(o => [norm(o.title), o.id]));
  const tuneIds = new Set(tunes.map(t => t.id)), openIds = new Set(opens.map(o => o.id));
  const unmatched = [], now = new Date().toISOString();
  let count = 0;
  for (const o of occasions) {
    const key = clean('text', o.key);
    if (!key) throw new HttpError(400, 'Every occasion needs a key.');
    const kind = OCCASION_KINDS.includes(o.kind) ? o.kind : 'other';
    const precision = PRECISIONS.includes(o.precision) ? o.precision : 'day';
    const start = isoDate(o.start), end = isoDate(o.end) || start;
    if (!start) throw new HttpError(400, `Occasion ${key} needs a start date (YYYY-MM-DD).`);
    const occ = await env.DB.prepare(`INSERT INTO occasions (key,name,detail,series,kind,start,end,precision,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT (key) DO UPDATE SET name = excluded.name, detail = excluded.detail,
      series = excluded.series, kind = excluded.kind, start = excluded.start, end = excluded.end,
      precision = excluded.precision, updated_at = excluded.updated_at RETURNING id`)
      .bind(key, clean('text', o.name), clean('text', o.detail), clean('text', o.series), kind, start, end, precision, now, now).first();
    const stmts = [env.DB.prepare(`DELETE FROM hearings WHERE occasion_id = ?`).bind(occ.id)];
    for (const h of o.hearings || []) {
      let tuneId = null, openId = null;
      if (h.tune_id != null) tuneId = tuneIds.has(Number(h.tune_id)) ? Number(h.tune_id) : null;
      else if (h.open_id != null) openId = openIds.has(Number(h.open_id)) ? Number(h.open_id) : null;
      else if (h.tune) tuneId = byName.get(norm(h.tune)) ?? null;
      else if (h.open) openId = openByTitle.get(norm(h.open)) ?? null;
      if (tuneId == null && openId == null) { unmatched.push({ occasion: key, ...h }); continue; }
      stmts.push(env.DB.prepare(`INSERT INTO hearings (occasion_id, tune_id, open_id, note) VALUES (?,?,?,?)`)
        .bind(occ.id, tuneId, openId, clean('text', h.note)));
      count++;
    }
    await env.DB.batch(stmts);
  }
  await refreshSources(env);
  return { ok: true, occasions: occasions.length, hearings: count, unmatched };
}

const REF_KINDS = ['recording', 'sheet', 'reference'];
const REF_CATEGORIES = ['style', 'source', 'band', 'teaching', 'other', ''];

// POST /research/import  body: { tunes: [{ tune | tune_id, type, genres: [], tags: [], region, summary, history, sources: [], confidence }],
//                                refs: [{ tune | tune_id, kind, url, title, performer, year, category, note, origin }] }
// Research rows are replaced field by field (omitted fields stay); refs upsert by (tune, url).
async function importResearch(env, body) {
  const tunes = (await env.DB.prepare(`SELECT id, name, aka FROM tunes`).all()).results;
  const norm = s => String(s || '').trim().toLowerCase();
  const byName = new Map();
  for (const t of tunes) for (const n of [t.name, ...String(t.aka || '').split(/[,;]/)]) if (norm(n) && !byName.has(norm(n))) byName.set(norm(n), t.id);
  const ids = new Set(tunes.map(t => t.id));
  const find = x => x.tune_id != null ? (ids.has(Number(x.tune_id)) ? Number(x.tune_id) : null) : (byName.get(norm(x.tune)) ?? null);
  const now = new Date().toISOString(), unmatched = [], stmts = [];
  const list = v => Array.isArray(v) ? v.map(x => clean('text', x)).filter(Boolean) : String(v || '').split(/[,;]/).map(x => x.trim()).filter(Boolean);
  for (const r of body.tunes || []) {
    const id = find(r);
    if (id == null) { unmatched.push(r.tune ?? r.tune_id); continue; }
    const cur = await env.DB.prepare(`SELECT * FROM research WHERE tune_id = ?`).bind(id).first() || {};
    const v = {
      type: 'type' in r ? clean('text', r.type) : cur.type || '',
      genres: 'genres' in r ? list(r.genres).join(', ') : cur.genres || '',
      region: 'region' in r ? clean('text', r.region) : cur.region || '',
      summary: 'summary' in r ? clean('text', r.summary) : cur.summary || '',
      history: 'history' in r ? String(r.history || '').slice(0, 20000) : cur.history || '',
      sources: 'sources' in r ? JSON.stringify(list(r.sources).filter(u => /^https?:\/\//.test(u))) : cur.sources || '[]',
      confidence: 'confidence' in r ? clean('text', r.confidence) : cur.confidence || '',
      tags: 'tags' in r ? list(r.tags).join(', ') : cur.tags || '',
    };
    stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO research (tune_id,type,genres,region,summary,history,sources,confidence,tags,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(id, v.type, v.genres, v.region, v.summary, v.history, v.sources, v.confidence, v.tags, now));
  }
  for (const f of body.refs || []) {
    const id = find(f), url = String(f.url || '');
    if (id == null || !/^https?:\/\//.test(url)) { unmatched.push({ ref: f.url, tune: f.tune ?? f.tune_id }); continue; }
    const kind = REF_KINDS.includes(f.kind) ? f.kind : 'recording';
    const category = REF_CATEGORIES.includes(f.category) ? f.category : 'other';
    const origin = f.origin === 'mine' ? 'mine' : 'research';
    stmts.push(env.DB.prepare(`INSERT INTO refs (tune_id,kind,url,title,performer,year,category,note,origin,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT (tune_id, url) DO UPDATE SET kind = excluded.kind, title = excluded.title,
      performer = excluded.performer, year = excluded.year, category = excluded.category, note = excluded.note, origin = excluded.origin`)
      .bind(id, kind, url, clean('text', f.title), clean('text', f.performer), clean('text', String(f.year ?? '')), category,
            clean('text', f.note), origin, now));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return { ok: true, research: (body.tunes || []).length, refs: (body.refs || []).length, unmatched };
}

// POST /session-sources/import  body: { sheets: [{ key, name, entries: [{ tune | tune_id, rank, stat }] }] }
// Each sheet's rows are replaced wholesale (old rows for that key deleted first) so stale ranks from an earlier
// pull never linger; a candidate not yet matched to a tune record (most of them, before enrichment) is reported
// in `unmatched` and simply isn't stored -- it stays tracked in data/session-tunes/candidates_pass1.json instead.
async function importSessionSources(env, body) {
  const tunes = (await env.DB.prepare(`SELECT id, name, aka FROM tunes`).all()).results;
  const norm = s => String(s || '').trim().toLowerCase();
  const byName = new Map();
  for (const t of tunes) for (const n of [t.name, ...String(t.aka || '').split(/[,;]/)]) if (norm(n) && !byName.has(norm(n))) byName.set(norm(n), t.id);
  const ids = new Set(tunes.map(t => t.id));
  const find = x => x.tune_id != null ? (ids.has(Number(x.tune_id)) ? Number(x.tune_id) : null) : (byName.get(norm(x.tune)) ?? null);
  const now = new Date().toISOString(), unmatched = [];
  let matched = 0;
  for (const sheet of body.sheets || []) {
    const key = clean('text', sheet.key);
    if (!key) continue;
    const stmts = [env.DB.prepare(`DELETE FROM session_sources WHERE sheet_key = ?`).bind(key)];
    (sheet.entries || []).forEach((e, i) => {
      const id = find(e);
      if (id == null) { unmatched.push({ sheet: key, tune: e.tune ?? e.tune_id }); return; }
      matched++;
      stmts.push(env.DB.prepare(`INSERT INTO session_sources (tune_id,sheet_key,sheet_name,rank,stat,synced_at)
        VALUES (?,?,?,?,?,?) ON CONFLICT (tune_id, sheet_key) DO UPDATE SET sheet_name = excluded.sheet_name,
        rank = excluded.rank, stat = excluded.stat, synced_at = excluded.synced_at`)
        .bind(id, key, clean('text', sheet.name), Number.isFinite(+e.rank) ? +e.rank : i + 1, clean('text', e.stat), now));
    });
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  }
  return { ok: true, matched, unmatched };
}

// The page's /data feed leaves out the long text (research histories, source links, recording notes) and sends
// lengths instead; a card fetches the text from /tunes/:id/detail when it opens, and search from /search-index.
// Exports and backups (full = true) keep everything.
async function researchData(env, editor = false, full = true) {
  const [research, refs] = await Promise.all([
    env.DB.prepare(full ? `SELECT * FROM research ORDER BY tune_id`
      : `SELECT tune_id, type, genres, region, summary, confidence, tags, updated_at, length(history) AS history_len,
         CASE WHEN json_valid(sources) THEN json_array_length(sources) ELSE 0 END AS sources_n FROM research ORDER BY tune_id`).all(),
    env.DB.prepare(full ? `SELECT * FROM refs ORDER BY tune_id, id`
      : `SELECT id, tune_id, kind, url, title, performer, year, category, origin, length(note) AS note_len FROM refs ORDER BY tune_id, id`).all(),
  ]);
  return { research: full ? research.results.map(r => ({ ...r, sources: JSON.parse(r.sources || '[]') })) : research.results,
    refs: editor ? refs.results : refs.results.filter(r => r.origin === 'research') };
}

async function sessionSourceData(env) {
  const rows = await env.DB.prepare(`SELECT tune_id, sheet_key, sheet_name, rank, stat FROM session_sources ORDER BY tune_id, rank`).all();
  return { session_sources: rows.results };
}

async function hearingData(env, editor) {
  const [occ, hear] = await Promise.all([
    env.DB.prepare(`SELECT id, key, name, detail, series, kind, start, end, precision FROM occasions ORDER BY start, id`).all(),
    env.DB.prepare(`SELECT id, occasion_id, tune_id, open_id, note FROM hearings ORDER BY id`).all(),
  ]);
  return editor ? { occasions: occ.results, hearings: hear.results }
    : { occasions: occ.results.map(({ detail, key, series, ...o }) => o), hearings: hear.results.map(({ note, ...h }) => h) };
}

function publicTune(t) {
  const { notes, created_at, updated_at, aka, top_media, ...rest } = t;
  return rest;
}

// ---------------------------------------------------------------- site hub and /planning

// The site navigation, added to the top of every page, for the owner only: visitors and viewers get the pages
// exactly as they are in public/. Static (not sticky), so it never covers a page's own sticky bars.
const HUB_LINKS = [['Fiddle', HOME], ['Planning', PLANNING]];
const HUB_CSS = `#site-hub{position:relative;z-index:20;display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin:0;
padding:6px 12px;font:500 13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f1f0ec;border-bottom:1px solid rgba(0,0,0,.1)}
#site-hub a{color:#3b3a37;text-decoration:none;padding:3px 10px;border-radius:999px}
#site-hub a:hover{background:rgba(0,0,0,.06)}
#site-hub a[aria-current]{background:#2b2a27;color:#fff}
@media (prefers-color-scheme:dark){#site-hub{background:#1c1c1b;border-bottom-color:rgba(255,255,255,.1)}
#site-hub a{color:#d6d4ce}#site-hub a:hover{background:rgba(255,255,255,.08)}#site-hub a[aria-current]{background:#e9e7e1;color:#111}}`;

function addHub(html, path) {
  const here = href => path === href || path.startsWith(href + '/');
  const links = HUB_LINKS.map(([label, href]) => `<a href="${href}"${here(href) ? ' aria-current="page"' : ''}>${label}</a>`).join('');
  const nav = `<style>${HUB_CSS}</style><nav id="site-hub" aria-label="Site">${links}</nav>`;
  return /<body[^>]*>/i.test(html) ? html.replace(/<body[^>]*>/i, m => m + nav) : nav + html;
}

// An HTML response just for this person: never cached or revalidated against a copy someone else got.
function privatePage(html, status = 200, base = undefined) {
  const h = new Headers(base);
  for (const k of ['etag', 'last-modified', 'content-length']) h.delete(k);
  h.set('content-type', 'text/html; charset=utf-8');
  h.set('cache-control', 'private, no-store');
  return new Response(html, { status, headers: h });
}

// Files from public/. Only a signed-in owner opening a page costs anything extra (one session check).
async function withHub(request, env, url) {
  if (!/text\/html/.test(request.headers.get('accept') || '') || !getCookie(request, COOKIE)) return env.ASSETS.fetch(request);
  let session = null;
  try { session = await readSession({ env, request, url, key: null }); }
  catch (e) { console.error('hub session', e); }
  if (session?.role !== 'editor') return env.ASSETS.fetch(request);
  // Without validators, so the browser can't keep the copy it cached while signed out (which has no hub).
  const fresh = new Request(request);
  fresh.headers.delete('if-none-match');
  fresh.headers.delete('if-modified-since');
  const res = await env.ASSETS.fetch(fresh);
  if (!res.ok || !/^text\/html/.test(res.headers.get('content-type') || '')) return res;
  return privatePage(addHub(await res.text(), url.pathname), res.status, res.headers);
}

// /planning: Nate's household planning page (spending, cut options, layoff safe-zone map). Owner only: everyone
// else, signed in as a viewer or not, is sent to the tune book. The page, numbers and all, is one HTML file kept in
// D1, so none of it is in the repo or in public/. Nate's PC publishes it (POST /planning/publish, signed); the
// /planning/upload form is a manual fallback.
async function planning(request, env, url) {
  const method = request.method;
  const read = method === 'GET' || method === 'HEAD';
  if (url.pathname === PLANNING + '/publish' && method === 'POST') return publishPlanning(request, env);
  const session = await readSession({ env, request, url, key: null });
  if (session?.role !== 'editor') {
    if (read) return new Response(null, { status: 302, headers: { location: url.origin + HOME, 'cache-control': 'no-store' } });
    throw new HttpError(403, 'Only the owner can do that.');
  }
  await ensureDb(env);
  const path = url.pathname.replace(/\/+$/, '');
  if (path === PLANNING && read) {
    const row = await env.DB.prepare(`SELECT html, updated_at FROM planning_page WHERE id = 1`).first();
    return planningPage(row ? row.html : uploadForm('No planning page has been published yet.'), url.pathname);
  }
  if (path === PLANNING + '/upload' && read) return planningPage(uploadForm(), url.pathname);
  if (path === PLANNING + '/api/scenarios' || path.startsWith(PLANNING + '/api/scenarios/')) {
    return scenarioRoute(request, env, url, path.slice((PLANNING + '/api/scenarios').length));
  }
  if (path === PLANNING + '/upload' && method === 'POST') {
    checkSameOrigin(request, url);
    const html = await uploadedPage(request);
    await env.DB.prepare(`INSERT OR REPLACE INTO planning_page (id, html, updated_at) VALUES (1, ?, ?)`)
      .bind(html, new Date().toISOString()).run();
    return new Response(null, { status: 303, headers: { location: url.origin + PLANNING, 'cache-control': 'no-store' } });
  }
  throw new HttpError(404, 'No such page.');
}

// Saved scenarios, so they follow Nate between devices. The caller is already a signed-in editor (see planning()).
//   GET    /planning/api/scenarios       -> { scenarios: [{ id, name, data, updated_at }] }
//   PUT    /planning/api/scenarios/:id   body { name, data }  (create or overwrite)
//   DELETE /planning/api/scenarios/:id
async function scenarioRoute(request, env, url, rest) {
  const method = request.method;
  if (rest === '' && method === 'GET') {
    const rows = (await env.DB.prepare(`SELECT id, name, data, updated_at FROM planning_scenarios ORDER BY name COLLATE NOCASE`).all()).results;
    return json({ scenarios: rows.map(r => ({ ...r, data: JSON.parse(r.data) })) });
  }
  const m = rest.match(/^\/([A-Za-z0-9_-]{6,40})$/);
  if (!m) throw new HttpError(404, 'No such scenario route.');
  checkSameOrigin(request, url);
  if (method === 'PUT') {
    const body = await readJson(request);
    const name = String(body?.name ?? '').trim();
    if (!name || name.length > 80) throw new HttpError(400, 'A scenario needs a name of up to 80 characters.');
    if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) throw new HttpError(400, 'Missing scenario settings.');
    const data = JSON.stringify(body.data);
    if (data.length > 20000) throw new HttpError(413, 'Those settings are too big.');
    const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM planning_scenarios WHERE id != ?`).bind(m[1]).first('n');
    if (count >= 200) throw new HttpError(400, 'That is a lot of scenarios. Delete some first.');
    const updated_at = new Date().toISOString();
    await env.DB.prepare(`INSERT OR REPLACE INTO planning_scenarios (id, name, data, updated_at) VALUES (?, ?, ?, ?)`)
      .bind(m[1], name, data, updated_at).run();
    return json({ id: m[1], name, data: body.data, updated_at });
  }
  if (method === 'DELETE') {
    await env.DB.prepare(`DELETE FROM planning_scenarios WHERE id = ?`).bind(m[1]).run();
    return json({ ok: true });
  }
  throw new HttpError(405, 'Not allowed.');
}

// The planning page is self-contained (inline scripts and styles); its only requests are to its own scenarios API.
function planningPage(html, path) {
  const res = privatePage(addHub(html, path));
  res.headers.set('content-security-policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
    "img-src data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.headers.set('x-robots-tag', 'noindex');
  return res;
}

async function uploadedPage(request) {
  if (Number(request.headers.get('content-length') || 0) > 2 * PLANNING_MAX_BYTES) throw new HttpError(413, 'That file is too big.');
  const ct = request.headers.get('content-type') || '';
  let html;
  if (ct.includes('multipart/form-data')) {
    const file = (await request.formData()).get('page');
    if (!file || typeof file === 'string') throw new HttpError(400, 'Choose the page file first.');
    html = await file.text();
  } else if (ct.includes('text/html')) {
    html = await request.text();
  } else {
    throw new HttpError(415, 'Send the page as an HTML file.');
  }
  return checkPage(html);
}

function checkPage(html) {
  if (enc.encode(html).length > PLANNING_MAX_BYTES) throw new HttpError(413, 'That file is too big.');
  if (!/^\s*(<!doctype html|<html)/i.test(html)) throw new HttpError(400, "That doesn't look like an HTML page.");
  return html;
}

// POST /planning/publish: Nate's PC replaces the page, so nobody has to upload a file. The body is the page as
// text/html. x-planning-time (ms since 1970) and x-planning-signature (base64url RSASSA-PKCS1-v1_5 / SHA-256 over
// "planning-publish\n<time>\n<SHA-256 hex of the body bytes>") must verify against PLANNING_PUBLISH_KEY in
// wrangler.jsonc. That is a public key; its private half never leaves that PC's Windows key store. Publishing can
// only replace the page, never read it. Each publish must be newer than the last, so an old request can't be replayed.
async function publishPlanning(request, env) {
  if (!env.PLANNING_PUBLISH_KEY) throw new HttpError(404, 'No such page.');
  if (!(request.headers.get('content-type') || '').includes('text/html')) throw new HttpError(415, 'Send the page as text/html.');
  if (Number(request.headers.get('content-length') || 0) > 2 * PLANNING_MAX_BYTES) throw new HttpError(413, 'That file is too big.');
  const time = Number(request.headers.get('x-planning-time'));
  if (!Number.isSafeInteger(time) || Math.abs(Date.now() - time) > 5 * 60000) throw new HttpError(401, 'Missing or stale x-planning-time.');
  let sig;
  try { sig = unb64u(request.headers.get('x-planning-signature') || ''); } catch { throw new HttpError(401, 'Bad signature.'); }
  const bytes = new Uint8Array(await request.arrayBuffer());
  const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.PLANNING_PUBLISH_KEY),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!sig.length || !(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, enc.encode(`planning-publish\n${time}\n${hex}`)))) {
    throw new HttpError(401, 'Bad signature.');
  }
  const html = checkPage(new TextDecoder().decode(bytes));
  await ensureDb(env);
  const last = Number(await env.DB.prepare(`SELECT v FROM meta WHERE k = 'planning_published_at'`).first('v') || 0);
  if (time <= last) throw new HttpError(409, 'A newer page is already published.');
  await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO planning_page (id, html, updated_at) VALUES (1, ?, ?)`).bind(html, new Date().toISOString()),
    env.DB.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('planning_published_at', ?)`).bind(String(time)),
  ]);
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

const uploadForm = (note = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Planning page</title>
<style>body{margin:0;color-scheme:light dark;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:560px;margin:0 auto;padding:24px 16px}button{font:inherit;padding:6px 14px}</style></head>
<body><main><h1>Planning page</h1>${note ? `<p>${note}</p>` : ''}
<p>Upload the latest <code>spending_charts.html</code>. It replaces the page at /planning.</p>
<form method="post" action="${PLANNING}/upload" enctype="multipart/form-data">
<p><input type="file" name="page" accept=".html,text/html" required></p><p><button>Upload</button></p></form></main></body></html>`;

// ---------------------------------------------------------------- learning queue ("Up next")

// Nate's "Up next" list: the tunes he means to learn soon, best first (public/fiddle/queue.html). One JSON list of
// tune ids in meta 'queue'. Owner only: never in /data or a backup, and viewers can't read it.
const QUEUE_MAX = 500;
const QUEUEABLE = new Set([1, 2]); // Played, still learning; Not played yet
async function readQueue(env) {
  try {
    const v = JSON.parse(await env.DB.prepare(`SELECT v FROM meta WHERE k = 'queue'`).first('v') || '[]');
    return Array.isArray(v) ? v.filter(Number.isInteger) : [];
  } catch { return []; }
}
const writeQueue = (env, order) => env.DB.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('queue', ?)`).bind(JSON.stringify(order)).run();
// A tune leaves the list when it's memorized, set aside (Played, not maintaining) or deleted.
async function dropFromQueue(env, id) {
  const order = await readQueue(env);
  if (order.includes(id)) await writeQueue(env, order.filter(x => x !== id));
}

// ---------------------------------------------------------------- requests ("Asked to learn")

const requestData = async env => ({ requests: (await env.DB.prepare(`SELECT * FROM requests ORDER BY id`).all()).results });

// Someone asked Nate to learn this tune: its popularity becomes 10, it's starred, and it goes to the top of Up next
// (unless he already knows it). Asking again with the same name just updates the link and note.
async function addRequest(env, body) {
  const person = clean('text', body?.person), url = clean('text', body?.url), note = clean('text', body?.note);
  if (!person || person.length > 80) throw new HttpError(400, 'Who asked? Give a name (up to 80 characters).');
  if (url && !/^https?:\/\//.test(url)) throw new HttpError(400, 'The link must start with http:// or https://.');
  const tune = await getRow(env, 'tunes', Number(body?.tune_id));
  const now = new Date().toISOString();
  const stmts = [env.DB.prepare(`INSERT INTO requests (tune_id, person, url, note, created_at) VALUES (?,?,?,?,?)
    ON CONFLICT (tune_id, person) DO UPDATE SET url = excluded.url, note = excluded.note`).bind(tune.id, person, url, note, now)];
  if (!tune.high_interest) {
    stmts.push(env.DB.prepare(`UPDATE tunes SET high_interest = ?, updated_at = ? WHERE id = ?`).bind(1, now, tune.id),
      await logEdit(env, { action: 'update', tbl: 'tunes', row_id: tune.id, label: tune.name, field: 'high_interest', old: 0, new: 1 }));
  }
  await env.DB.batch(stmts);
  if (QUEUEABLE.has(tune.status)) await writeQueue(env, [tune.id, ...(await readQueue(env)).filter(x => x !== tune.id)].slice(0, QUEUE_MAX));
  return requestState(env, tune.id);
}

// Taking a request back removes the 10. The star and the place in Up next stay: by then they may be Nate's own choice.
async function removeRequest(env, id) {
  const row = await env.DB.prepare(`SELECT * FROM requests WHERE id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, 'Not found. It may have been deleted.');
  await env.DB.prepare(`DELETE FROM requests WHERE id = ?`).bind(id).run();
  return requestState(env, row.tune_id);
}

// Rescores the tune and returns everything the page needs to redraw it.
async function requestState(env, id) {
  const requests = (await env.DB.prepare(`SELECT * FROM requests WHERE tune_id = ? ORDER BY id`).bind(id).all()).results;
  const tune = await env.DB.prepare(`SELECT * FROM tunes WHERE id = ?`).bind(id).first();
  const popularity = tune ? await setRequestEvidence(env.DB, tune, requests.length) : null;
  return { tune, requests, popularity, order: await readQueue(env) };
}

// ---------------------------------------------------------------- practice log

const practiceRows = async env => (await env.DB.prepare(`SELECT id, tune_id, day, lane, note FROM practice ORDER BY day, id`).all()).results;

// "Played it": one row per tune per day. Sending the same day again only changes the note, and only if one is given.
async function logPractice(env, body) {
  const day = String(body?.day || '');
  const at = Date.parse(day + 'T00:00:00Z');
  // The page sends Nate's own date, which can be a day ahead of the server's.
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(at) || at > Date.now() + 36 * 36e5) throw new HttpError(400, 'That day is not valid.');
  const tune = await getRow(env, 'tunes', Number(body?.tune_id));
  const hasNote = typeof body.note === 'string', note = clean('text', body.note);
  await env.DB.prepare(`INSERT INTO practice (tune_id, day, lane, note, created_at) VALUES (?,?,?,?,?)
    ON CONFLICT (tune_id, day) DO UPDATE SET note = ${hasNote ? 'excluded.note' : 'practice.note'}`)
    .bind(tune.id, day, ['know', 'learning', 'new', ''][tune.status] ?? '', note, new Date().toISOString()).run();
  return env.DB.prepare(`SELECT id, tune_id, day, lane, note FROM practice WHERE tune_id = ? AND day = ?`).bind(tune.id, day).first();
}

// ---------------------------------------------------------------- mixtape

const MIX_TABLES = ['mix_tunes', 'mix_picks', 'mix_trims', 'mix_files'];
async function mixRows(env) {
  const [rows, picks, trims, files] = await Promise.all(MIX_TABLES.map(t => env.DB.prepare(`SELECT * FROM ${t}`).all()));
  return { rows: rows.results, picks: picks.results, trims: trims.results, files: files.results };
}

const seconds = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n < 0 || n > 4 * 3600) throw new HttpError(400, 'That time is not valid.');
  return n;
};

// PUT /mixtape/pick { tune_id, src, verdict: "keep" | "no" | "" | null, t0, t1, ok }. "" is undecided: the recording is only
// marked. null forgets it, marks and all. Anything left out keeps its stored value.
async function mixPick(env, body) {
  const tune = await getRow(env, 'tunes', Number(body?.tune_id)), src = String(body?.src || '');
  const m = src.match(/^(m:([A-Za-z0-9_-]{10,100})|r:(\d{1,9}))$/);
  if (!m) throw new HttpError(400, 'Unknown recording.');
  if (body.verdict === null) {
    await env.DB.prepare(`DELETE FROM mix_picks WHERE tune_id = ? AND src = ?`).bind(tune.id, src).run();
    return { tune_id: tune.id, src, verdict: null };
  }
  const found = m[2] ? await env.DB.prepare(`SELECT id FROM media WHERE id = ?`).bind(m[2]).first()
    : await env.DB.prepare(`SELECT id FROM refs WHERE id = ? AND tune_id = ?`).bind(Number(m[3]), tune.id).first();
  if (!found) throw new HttpError(404, 'That recording is gone. Reload the page.');
  const mine = (await env.DB.prepare(`SELECT * FROM mix_picks WHERE tune_id = ?`).bind(tune.id).all()).results, was = mine.find(p => p.src === src);
  const verdict = body.verdict ?? was?.verdict ?? '';
  if (!['keep', 'no', ''].includes(verdict)) throw new HttpError(400, 'verdict must be keep, no, empty or null.');
  const others = mine.filter(p => p.verdict === 'keep' && p.src !== src);
  if (verdict === 'keep' && others.length >= MAX_KEEPS) throw new HttpError(400, `A tune can have ${MAX_KEEPS} recordings. Take one off first.`);
  const t0 = 't0' in body ? seconds(body.t0) : was?.t0 ?? null, t1 = 't1' in body ? seconds(body.t1) : was?.t1 ?? null;
  if (t0 !== null && t1 !== null && t1 - t0 < 3) throw new HttpError(400, 'The end has to come after the start.');
  const ord = was?.verdict === 'keep' ? was.ord : Math.max(0, ...others.map(p => p.ord)) + 1;
  await env.DB.prepare(`INSERT OR REPLACE INTO mix_picks (tune_id, src, verdict, t0, t1, ok, ord, updated_at) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(tune.id, src, verdict, t0, t1, ('ok' in body ? body.ok : was?.ok) ? 1 : 0, ord, new Date().toISOString()).run();
  return env.DB.prepare(`SELECT * FROM mix_picks WHERE tune_id = ? AND src = ?`).bind(tune.id, src).first();
}

// PUT /mixtape/tune { tune_id, state: "" | "in" | "out", side, say, dig }. Anything left out stays as it was.
async function mixTune(env, body) {
  const tune = await getRow(env, 'tunes', Number(body?.tune_id));
  const was = await env.DB.prepare(`SELECT * FROM mix_tunes WHERE tune_id = ?`).bind(tune.id).first();
  const row = { state: '', side: '', say: '', dig: '', dig_at: '', ...was };
  for (const f of ['state', 'side', 'say', 'dig']) if (f in body) row[f] = clean('text', body[f]).slice(0, 300);
  if (!['', 'in', 'out'].includes(row.state) || (row.side && !SIDES.includes(row.side))) throw new HttpError(400, 'That change is not valid.');
  if ('dig' in body) row.dig_at = row.dig ? new Date().toISOString() : '';
  await env.DB.prepare(`INSERT OR REPLACE INTO mix_tunes (tune_id, state, side, say, dig, dig_at) VALUES (?,?,?,?,?,?)`)
    .bind(tune.id, row.state, row.side, row.say, row.dig, row.dig_at).run();
  return env.DB.prepare(`SELECT * FROM mix_tunes WHERE tune_id = ?`).bind(tune.id).first();
}

// POST /mixtape/upload?tune_id=&name=&src=  body: an audio file Nate bought or was given. It's saved to Drive, becomes a
// recording of the tune, and is kept on the mixtape in place of src (the YouTube pick it stands in for, if given).
async function mixUpload(ctx) {
  const { env, request, url } = ctx, q = url.searchParams;
  const tune = await getRow(env, 'tunes', Number(q.get('tune_id'))), src = q.get('src') || '';
  const name = (q.get('name') || '').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(-120);
  if (kindOf(name, '') !== 'audio') throw new HttpError(400, 'That doesn\'t look like an audio file.');
  if (Number(request.headers.get('content-length') || 0) > 90e6) throw new HttpError(413, 'That file is too big (90 MB at most).');
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength < 1000) throw new HttpError(400, 'That file is empty.');
  const w = await writer(env);
  if (!w) throw new HttpError(409, 'Saving to Drive isn\'t turned on. Turn it on in the tune book under Drive recordings.');
  let f;
  try { f = await uploadFile(w.cfg, w.token, await ensureFolder(w.cfg, w.token, env.DRIVE_FOLDER_ID, MIX_SOURCES), name, serveType(name, ''), bytes); }
  catch (e) { throw new HttpError(502, e.message); }
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO media (id,name,mime,kind,size,folder,path,modified,url,first_seen) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .bind(f.id, f.name || name, serveType(name, ''), 'audio', Number(f.size || bytes.byteLength), MIX_SOURCES, MIX_SOURCES, f.modifiedTime || now, f.webViewLink || '', now),
    env.DB.prepare(`INSERT OR IGNORE INTO media_links (media_id, tune_id, state, source, created_at) VALUES (?,?,1,'manual',?)`).bind(f.id, tune.id, now),
  ]);
  if (src) await env.DB.prepare(`DELETE FROM mix_picks WHERE tune_id = ? AND src = ?`).bind(tune.id, src).run();
  return mixPick(env, { tune_id: tune.id, src: 'm:' + f.id, verdict: 'keep' });
}

// What the finished mixtape should hold: two files for every kept recording that exists as a file in Drive.
// A kept YouTube pick isn't here, because there's no file to cut; the page lists those under "Needs a file".
async function mixPlan(env) {
  const [{ rows, picks, trims, files }, tunes, media] = await Promise.all([mixRows(env),
    env.DB.prepare(`SELECT t.id, t.name, t.key, t.genre, r.genres, r.type FROM tunes t LEFT JOIN research r ON r.tune_id = t.id`).all(), env.DB.prepare(`SELECT id, name, size, modified, gone FROM media WHERE kind = 'audio'`).all()]);
  const T = new Map(tunes.results.map(t => [t.id, t])), M = new Map(media.results.map(m => [m.id, m]));
  const own = new Map(rows.map(r => [r.tune_id, r])), cut = new Map(trims.map(t => [t.media_id, t]));
  const have = new Map(files.map(f => [`${f.tune_id} ${f.src} ${f.version}`, f])), items = [], wanted = new Set(), nth = new Map(), used = new Set();
  for (const p of picks.filter(p => p.verdict === 'keep').sort((a, b) => a.tune_id - b.tune_id || a.ord - b.ord)) {
    const t = T.get(p.tune_id), m = M.get(p.src.slice(2)), o = own.get(p.tune_id) || {};
    if (!t || o.state === 'out') continue;
    if (!p.src.startsWith('m:') || !m) continue;
    const n = (nth.get(t.id) || 0) + 1; nth.set(t.id, n);
    const auto = cut.get(m.id) || {};
    let name = fileName(t.name, n);
    if (used.has(name.toLowerCase())) name = fileName(`${t.name} [${t.id}]`, n);      // two different tunes with one name
    used.add(name.toLowerCase());
    const base = { tune_id: t.id, src: p.src, media_id: m.id, media_name: m.name, t0: p.t0 ?? auto.t0 ?? null, t1: p.t1 ?? auto.t1 ?? null,
      title: t.name, key: t.key, side: t.genre || 'Other', n, name };
    for (const version of Object.keys(MIX_VERSIONS)) {
      const k = `${t.id} ${p.src} ${version}`, f = have.get(k); wanted.add(k);
      // A Drive file he hasn't cut keeps its old copy while it's out of reach (gone = 1), and comes back by itself.
      if (m.gone) continue;
      const spoken = version === 'named' ? { say: o.say || '', french: isFrench(t), kind: kindWords(t.genre, t.genres, t.type) } : {};
      const hash = JSON.stringify([MIX_RENDER, m.id, m.modified, base.t0, base.t1, t.name, t.key, base.side, n, spoken]);
      items.push({ ...base, ...spoken, version, hash, todo: f?.hash !== hash });
    }
  }
  return { items, stale: files.filter(f => !wanted.has(`${f.tune_id} ${f.src} ${f.version}`)), files };
}

// Every tune's spoken name, and whether the stored clip still matches it.
async function mixNames(env) {
  const [tunes, rows, have] = await Promise.all([env.DB.prepare(`SELECT t.id, t.name, t.key, t.genre, r.genres, r.type FROM tunes t LEFT JOIN research r ON r.tune_id = t.id`).all(),
    env.DB.prepare(`SELECT tune_id, say FROM mix_tunes WHERE say != ''`).all(), env.DB.prepare(`SELECT tune_id, hash FROM mix_names`).all()]);
  const say = new Map(rows.results.map(r => [r.tune_id, r.say])), old = new Map(have.results.map(r => [r.tune_id, r.hash]));
  return tunes.results.map(t => {
    const n = { tune_id: t.id, title: t.name, key: t.key, say: say.get(t.id) || '', french: isFrench(t), kind: kindWords(t.genre, t.genres, t.type) };
    const hash = JSON.stringify([MIX_RENDER, n.title, n.key, n.say, n.french, n.kind]);
    return { ...n, hash, todo: old.get(t.id) !== hash };
  });
}

async function mixFolder(env, w, version) {
  const k = 'mix_folder_' + version, known = await env.DB.prepare(`SELECT v FROM meta WHERE k = ?`).bind(k).first('v');
  if (known) return known;
  const top = await ensureFolder(w.cfg, w.token, env.DRIVE_FOLDER_ID, MIX_FOLDER), id = await ensureFolder(w.cfg, w.token, top, MIX_VERSIONS[version]);
  await env.DB.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES (?,?)`).bind(k, id).run();
  return id;
}

// The mixtape part of the job (tools/mixtape): GET job/mixtape says what to do, and the rest report back.
async function mixJob(ctx, path, method) {
  const { env, request, url } = ctx;
  let m;
  if (path === 'job/mixtape' && method === 'GET') {
    const connected = !!(await env.DB.prepare(`SELECT v FROM meta WHERE k = 'drive_writer'`).first('v')) && !!oauthConfig(env);
    const plan = await mixPlan(env), token = await signToken(ctx, 'media', { exp: Date.now() + 6 * 36e5 });
    const link = (id, name) => `${url.origin}${API}media/${id}/${token}/${encodeURIComponent(name)}`;
    // Recordings of a known tune whose start and end haven't been looked for yet; kept ones first.
    const kept = new Set(plan.items.map(i => i.media_id));
    const fresh = (await env.DB.prepare(`SELECT id, name FROM media WHERE kind = 'audio' AND gone = 0 AND ignored = 0
      AND id NOT IN (SELECT media_id FROM mix_trims) AND (id IN (SELECT media_id FROM media_links WHERE state = 1) OR id IN (SELECT substr(src, 3) FROM mix_picks))
      ORDER BY first_seen DESC LIMIT 400`).all()).results.sort((a, b) => kept.has(b.id) - kept.has(a.id));
    const todo = plan.items.filter(i => i.todo);
    return json({ connected, listen: fresh.map(f => ({ id: f.id, name: f.name, url: link(f.id, f.name) })),
      make: todo.map(({ todo: _, ...i }) => ({ ...i, url: link(i.media_id, i.media_name) })), stale: plan.stale.length,
      names: (await mixNames(env)).filter(n => n.todo).map(({ todo: _, ...n }) => n), total: plan.items.length });
  }
  if (path === 'job/mixtape/trim' && method === 'POST') {
    const b = await readJson(request), id = String(b?.media_id || '');
    if (!await env.DB.prepare(`SELECT id FROM media WHERE id = ?`).bind(id).first()) throw new HttpError(404, 'Unknown recording.');
    await env.DB.prepare(`INSERT OR REPLACE INTO mix_trims (media_id, t0, t1, dur, at) VALUES (?,?,?,?,?)`)
      .bind(id, seconds(b.t0), seconds(b.t1), seconds(b.dur), new Date().toISOString()).run();
    return json({ ok: true });
  }
  if ((m = path.match(/^job\/mixtape\/name\/(\d+)$/)) && method === 'POST') {
    const n = (await mixNames(env)).find(n => n.tune_id === Number(m[1]));
    if (!n || b64u(enc.encode(n.hash)) !== request.headers.get('x-mix-hash')) return json({ ok: false, changed: true });
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length < 500 || bytes.length > 400000) throw new HttpError(400, 'That is not a spoken name.');
    await env.DB.prepare(`INSERT OR REPLACE INTO mix_names (tune_id, hash, audio, at) VALUES (?,?,?,?)`).bind(n.tune_id, n.hash, b64u(bytes), new Date().toISOString()).run();
    return json({ ok: true });
  }
  const w = await writer(env);
  if (!w) throw new HttpError(409, 'Saving to Drive is not connected.');
  if ((m = path.match(/^job\/mixtape\/file\/(\d+)\/(m:[A-Za-z0-9_-]{10,100})\/(plain|named)$/)) && method === 'POST') {
    const [, tune, src, version] = m, item = (await mixPlan(env)).items.find(i => i.tune_id === Number(tune) && i.src === src && i.version === version);
    // He changed his mind while it was being made: drop this one, the next run makes the right one.
    if (!item || b64u(enc.encode(item.hash)) !== request.headers.get('x-mix-hash')) return json({ ok: false, changed: true });
    if (Number(request.headers.get('content-length') || 0) > 60e6) throw new HttpError(413, 'Audio file is too big.');
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength < 1000) throw new HttpError(400, 'Empty audio file.');
    const old = await env.DB.prepare(`SELECT * FROM mix_files WHERE tune_id = ? AND src = ? AND version = ?`).bind(item.tune_id, src, version).first();
    // The same Drive file gets new contents, so a playlist or an offline copy that points at it stays good.
    let f = old ? await replaceFile(w.cfg, w.token, old.drive_id, item.name, 'audio/mp4', bytes) : null;
    if (!f) {
      try { f = await uploadFile(w.cfg, w.token, await mixFolder(env, w, version), item.name, 'audio/mp4', bytes); }
      catch (e) { await env.DB.prepare(`DELETE FROM meta WHERE k = ?`).bind('mix_folder_' + version).run(); throw new HttpError(502, e.message); }
    }
    await env.DB.prepare(`INSERT OR REPLACE INTO mix_files (tune_id, src, version, drive_id, name, hash, dur, url, made_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(item.tune_id, src, version, f.id, item.name, item.hash, seconds(request.headers.get('x-mix-seconds')), f.webViewLink || '', new Date().toISOString()).run();
    return json({ ok: true });
  }
  // Files for recordings he took off again go to Drive's trash. Only files this job made are in mix_files.
  if (path === 'job/mixtape/tidy' && method === 'POST') {
    const { stale } = await mixPlan(env);
    for (const f of stale.slice(0, 20)) {
      await trashFile(w.cfg, w.token, f.drive_id);
      await env.DB.prepare(`DELETE FROM mix_files WHERE tune_id = ? AND src = ? AND version = ?`).bind(f.tune_id, f.src, f.version).run();
    }
    return json({ ok: true, trashed: Math.min(stale.length, 20), left: Math.max(0, stale.length - 20) });
  }
  throw new HttpError(404, 'No such job route.');
}

// ---------------------------------------------------------------- API

async function api(request, env, url) {
  await ensureDb(env);
  const path = url.pathname.slice(API.length).replace(/\/+$/, '');
  const method = request.method;
  const ctx = { env, request, url, key: null };
  const session = await readSession(ctx);
  const editor = session?.role === 'editor', viewer = session?.role === 'viewer', reader = editor || viewer;

  if (path === 'data' && method === 'GET') {
    const [tunes, open, notes, popularity] = await Promise.all([
      env.DB.prepare(`SELECT * FROM tunes ORDER BY id`).all(),
      env.DB.prepare(`SELECT * FROM open_titles ORDER BY id`).all(),
      reader ? env.DB.prepare(`SELECT v FROM meta WHERE k = 'working_notes'`).first('v') : null,
      popScores(env.DB).catch(e => { console.error('popularity scores', e); return {}; }),
    ]);
    const cookies = [];
    if (reader && (session.exp - Date.now() < RENEW_BELOW_DAYS * 864e5 || session.p !== SESSION_PATH)) {
      cookies.push(...await sessionCookies(ctx, session.email));
    }
    const signin = { editingEnabled: editorEmails(env).length + viewerEmails(env).length > 0, googleClientId: env.GOOGLE_CLIENT_ID || null };
    return json(reader
      ? { editor, viewer, email: session.email, ...signin, tunes: tunes.results, popularity, open: open.results, working_notes: notes || '',
          ...(await hearingData(env, true)), ...(await researchData(env, true, false)), ...(await sessionSourceData(env)), ...(await requestData(env)), ...(await mediaForReader(ctx, editor)) }
      : { editor: false, viewer: false, ...signin, tunes: tunes.results.map(publicTune), popularity,
          open: open.results.map(({ title, source, id }) => ({ id, title, source })), ...(await hearingData(env, false)), ...(await researchData(env, false, false)), ...(await sessionSourceData(env)) },
      200, { cookies });
  }

  if (path === 'logout' && method === 'POST') {
    checkSameOrigin(request, url);
    return json({ ok: true }, 200, { cookies: [clearCookie(COOKIE, SESSION_PATH), clearCookie(COOKIE)] });
  }

  // GET /popularity: every tune's popularity score with the evidence behind it, for the public /fiddle/popularity page.
  if (path === 'popularity' && method === 'GET') {
    if (popError) return json({ error: 'Popularity tables unavailable: ' + popError }, 500);
    try { return json(await popularityPayload(env.DB)); }
    catch (e) { console.error('popularity', e); return json({ error: 'Popularity data unavailable: ' + String(e?.message || e) }, 500); }
  }

  // GET /tunes/:id/detail: the long text /data leaves out (the research history and source links, and each
  // recording's note). Public like /data, with the same rule: signed-out readers only get research refs.
  let dm;
  if ((dm = path.match(/^tunes\/(\d+)\/detail$/)) && method === 'GET') {
    const id = Number(dm[1]);
    const [research, refs] = await Promise.all([
      env.DB.prepare(`SELECT tune_id, history, sources FROM research WHERE tune_id = ?`).bind(id).all(),
      env.DB.prepare(`SELECT id, tune_id, origin, note FROM refs WHERE tune_id = ? ORDER BY id`).bind(id).all(),
    ]);
    const r = research.results.find(x => x.tune_id === id);
    return json({ tune_id: id, research: r ? { history: r.history || '', sources: JSON.parse(r.sources || '[]') } : null,
      refs: refs.results.filter(x => x.tune_id === id && (reader || x.origin === 'research')).map(x => ({ id: x.id, note: x.note || '' })) });
  }
  // GET /search-index: every tune's research history, which the page's search box looks through. The page loads it
  // in the background after it draws, so a search still finds a name that only appears in a history.
  if (path === 'search-index' && method === 'GET') {
    const rows = await env.DB.prepare(`SELECT tune_id, history FROM research WHERE history != ''`).all();
    return json({ history: Object.fromEntries(rows.results.filter(r => r.history).map(r => [r.tune_id, r.history])) });
  }
  if (path.startsWith('auth/')) return authRoute(ctx, path, method, session);
  if (path.startsWith('job/')) return jobRoute(ctx, path, method);
  if (path === 'drive/callback' && method === 'GET') return driveCallback(ctx, session);

  // GET /media/:id/:token/:filename  -- the signed link works without a session so other apps can open it
  let mm;
  if ((mm = path.match(/^media\/([A-Za-z0-9_-]{10,100})\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/[^/]+$/)) && (method === 'GET' || method === 'HEAD')) {
    return streamMedia(ctx, mm[1], mm[2]);
  }

  // Everything below is for signed-in people, and writing is the owner's alone. A viewer may only read the history
  // and the exports; any other route, and every non-GET request, is refused for them.
  if (!reader) throw new HttpError(401, 'Sign in first.');
  if (viewer && !(method === 'GET' && VIEWER_GET.has(path))) {
    throw new HttpError(403, 'This account can read the tune book but not change it.');
  }
  if (method !== 'GET') checkSameOrigin(request, url);

  // POST /popularity/import   body: { reason, lists, replace_sources, evidence } (see src/popularity.js).
  // Stores the evidence, recomputes every tune's score and logs what changed. data/popularity/evidence_pipeline.js builds it.
  if (path === 'popularity/import' && method === 'POST') {
    const body = await readJson(request);
    const ids = new Set((await env.DB.prepare(`SELECT id FROM tunes`).all()).results.map(r => r.id));
    return json(await importPopularity(env.DB, body, ids));
  }
  // POST /popularity/recompute  -- rescore from stored evidence (after a scoring change or genre edits)
  if (path === 'popularity/recompute' && method === 'POST') return json(await recomputeAll(env.DB, 'recompute'));

  // POST /requests  body: { tune_id, person, url, note } -- someone asked Nate to learn a tune (see addRequest).
  // DELETE /requests/:id
  if (path === 'requests' && method === 'POST') return json(await addRequest(env, await readJson(request)), 201);
  const rq = path.match(/^requests\/(\d+)$/);
  if (rq && method === 'DELETE') return json(await removeRequest(env, Number(rq[1])));

  // The practice page's log, owner only (viewers are refused above). GET /practice -> { log }; POST { tune_id, day, note }.
  if (path === 'practice' && method === 'GET') return json({ log: await practiceRows(env) });
  if (path === 'practice' && method === 'POST') return json(await logPractice(env, await readJson(request)), 201);
  const pr = path.match(/^practice\/(\d+)$/);
  if (pr && method === 'DELETE') {
    await env.DB.prepare(`DELETE FROM practice WHERE id = ?`).bind(Number(pr[1])).run();
    return json({ ok: true });
  }

  // The mixtape, owner only (viewers are refused above).
  if (path === 'mixtape' && method === 'GET') return json(await mixRows(env));
  if (path === 'mixtape/pick' && method === 'PUT') return json(await mixPick(env, await readJson(request)));
  if (path === 'mixtape/tune' && method === 'PUT') return json(await mixTune(env, await readJson(request)));
  if (path === 'mixtape/upload' && method === 'POST') return json(await mixUpload(ctx), 201);

  const mn = path.match(/^mixtape\/name\/(\d+)$/);
  if (mn && method === 'GET') {
    const row = await env.DB.prepare(`SELECT audio FROM mix_names WHERE tune_id = ?`).bind(Number(mn[1])).first();
    if (!row) throw new HttpError(404, 'That name has not been recorded yet.');
    return new Response(unb64u(row.audio), { headers: { 'content-type': 'audio/mp4', 'cache-control': 'private, max-age=86400' } });
  }

  // GET /queue -> { order: [tune ids] }, best first. Tunes that are no longer queueable (say, a status change was
  // undone from the history) are left out, so the list never shows a memorized tune.
  if (path === 'queue' && method === 'GET') {
    if (!editor) throw new HttpError(403, 'Only the owner has an Up next list.');
    const [order, rows] = await Promise.all([readQueue(env), env.DB.prepare(`SELECT id, status FROM tunes`).all()]);
    const status = new Map(rows.results.map(r => [r.id, r.status]));
    return json({ order: order.filter(id => QUEUEABLE.has(status.get(id))) });
  }
  // PUT /queue body { order: [tune ids] } replaces the whole list. Every id must be a different tune that is being
  // learned or not played yet (status 1 or 2).
  if (path === 'queue' && method === 'PUT') {
    if (!editor) throw new HttpError(403, 'Only the owner has an Up next list.');
    const order = (await readJson(request))?.order;
    if (!Array.isArray(order) || order.length > QUEUE_MAX || !order.every(Number.isInteger) || new Set(order).size !== order.length) {
      throw new HttpError(400, 'order must be a list of different tune ids.');
    }
    const status = new Map((await env.DB.prepare(`SELECT id, status FROM tunes`).all()).results.map(r => [r.id, r.status]));
    const bad = order.filter(id => !QUEUEABLE.has(status.get(id)));
    if (bad.length) throw new HttpError(400, `Only tunes being learned or not played yet can be up next (not tune ${bad.join(', ')}).`);
    await writeQueue(env, order);
    return json({ order });
  }

  let m;
  // PATCH /tunes/:id or /open/:id   body: { field, value }
  if ((m = path.match(/^(tunes|open)\/(\d+)$/)) && method === 'PATCH') {
    const [, tbl, idStr] = m; const id = Number(idStr);
    const body = await readJson(request);
    const type = TABLES[tbl][body.field];
    if (!type) throw new HttpError(400, 'Unknown field.');
    const value = clean(type, body.value);
    const row = await getRow(env, tbl, id);
    if (row[body.field] === value) return json(row);
    const now = new Date().toISOString();
    const [, , res] = await env.DB.batch([
      env.DB.prepare(`UPDATE ${TABLE_NAME[tbl]} SET ${body.field} = ?, updated_at = ? WHERE id = ?`).bind(value, now, id),
      await logEdit(env, { action: 'update', tbl, row_id: id, label: labelOf(tbl, { ...row, [body.field]: value }),
                           field: body.field, old: row[body.field], new: value }),
      env.DB.prepare(`SELECT * FROM ${TABLE_NAME[tbl]} WHERE id = ?`).bind(id),
    ]);
    if (tbl === 'tunes' && body.field === 'status' && !QUEUEABLE.has(value)) await dropFromQueue(env, id);
    return json(res.results[0]);
  }

  // POST /tunes or /open   body: { fields }
  if ((m = path.match(/^(tunes|open)$/)) && method === 'POST') {
    const tbl = m[1];
    const body = await readJson(request);
    const fields = TABLES[tbl];
    const vals = {};
    for (const [f, type] of Object.entries(fields)) {
      if (body.fields && f in body.fields) vals[f] = clean(type, body.fields[f]);
    }
    if (tbl === 'tunes') {
      vals.name ??= 'New tune'; vals.genre ??= 'Old-time'; vals.status ??= 2;
    } else vals.title ??= 'New title';
    return json(await insertRow(env, tbl, vals, 'create'), 201);
  }

  // DELETE /tunes/:id or /open/:id
  if ((m = path.match(/^(tunes|open)\/(\d+)$/)) && method === 'DELETE') {
    const [, tbl, idStr] = m; const id = Number(idStr);
    const row = await getRow(env, tbl, id);
    const res = await env.DB.batch([
      env.DB.prepare(`DELETE FROM ${TABLE_NAME[tbl]} WHERE id = ?`).bind(id),
      await logEdit(env, { action: 'delete', tbl, row_id: id, label: labelOf(tbl, row), old: JSON.stringify(row) }),
    ]);
    if (tbl === 'tunes') await dropFromQueue(env, id);
    return json({ ok: true, edit_id: res[1].meta.last_row_id });
  }

  // POST /open/:id/promote   -> becomes a tune (Not played yet)
  if ((m = path.match(/^open\/(\d+)\/promote$/)) && method === 'POST') {
    const id = Number(m[1]);
    const row = await getRow(env, 'open', id);
    const body = await readJson(request);
    const genre = clean('text', body.genre || 'Old-time') || 'Old-time';
    const now = new Date().toISOString();
    const res = await env.DB.batch([
      env.DB.prepare(`INSERT INTO tunes (name,key,genre,common,form,origin,status,source,notes,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *`).bind(row.title, '?', genre, 0, '?', '', 2, row.source, row.notes, now, now),
      env.DB.prepare(`DELETE FROM open_titles WHERE id = ?`).bind(id),
      await logEdit(env, { action: 'promote', tbl: 'open', row_id: id, label: row.title, old: JSON.stringify(row) }),
    ]);
    const tune = res[0].results[0];
    await env.DB.batch([
      env.DB.prepare(`UPDATE edits SET new = ? WHERE id = (SELECT MAX(id) FROM edits WHERE action = 'promote' AND row_id = ?)`)
        .bind(String(tune.id), id),
      env.DB.prepare(`UPDATE hearings SET tune_id = ?, open_id = NULL WHERE open_id = ?`).bind(tune.id, id),
    ]);
    return json(tune, 201);
  }

  // POST /hearings/import  body: { occasions: [{ key, name, detail, series, kind, start, end, precision,
  //                                                hearings: [{ tune | tune_id | open | open_id, note }] }] }
  if (path === 'hearings/import' && method === 'POST') {
    const body = await readJson(request);
    return json(await importHearings(env, body.occasions));
  }
  if (path === 'research/import' && method === 'POST') {
    return json(await importResearch(env, await readJson(request)));
  }
  if (path === 'session-sources/import' && method === 'POST') {
    return json(await importSessionSources(env, await readJson(request)));
  }
  // DELETE /refs/:id
  if ((m = path.match(/^refs\/(\d+)$/)) && method === 'DELETE') {
    await env.DB.prepare(`DELETE FROM refs WHERE id = ?`).bind(Number(m[1])).run();
    return json({ ok: true });
  }
  // DELETE /occasions/:key  (and its hearings)
  if ((m = path.match(/^occasions\/([^/]{1,200})$/)) && method === 'DELETE') {
    const key = decodeURIComponent(m[1]);
    const occ = await env.DB.prepare(`SELECT id FROM occasions WHERE key = ?`).bind(key).first();
    if (!occ) throw new HttpError(404, 'No such occasion.');
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM hearings WHERE occasion_id = ?`).bind(occ.id),
      env.DB.prepare(`DELETE FROM occasions WHERE id = ?`).bind(occ.id),
    ]);
    await refreshSources(env);
    return json({ ok: true });
  }

  if (path === 'meta/working_notes' && method === 'PUT') {
    const body = await readJson(request);
    const value = String(body.value ?? '').replace(/\r\n?/g, '\n');
    if (value.length > 100000) throw new HttpError(400, 'Notes are too long.');
    await env.DB.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('working_notes', ?)`).bind(value).run();
    return json({ ok: true });
  }

  if (path === 'drive/connect' && method === 'GET') return driveConnect(ctx, session);
  if (path === 'drive/disconnect' && method === 'POST') {
    await env.DB.prepare(`DELETE FROM meta WHERE k = 'drive_writer'`).run();
    return json({ ok: true });
  }

  if (path === 'drive/rescan' && method === 'POST') {
    if (!serviceAccount(env)) throw new HttpError(503, "Drive isn't connected yet. See the setup steps in the Drive recordings section.");
    return json(await scanDrive(env));
  }

  // PUT /links  body: { media_id, tune_id, linked }
  if (path === 'links' && method === 'PUT') {
    const body = await readJson(request);
    const mediaId = String(body.media_id || ''), tuneId = Number(body.tune_id);
    if (!(await env.DB.prepare(`SELECT id FROM media WHERE id = ?`).bind(mediaId).first())) throw new HttpError(404, 'That Drive file is no longer known. Rescan Drive.');
    await getRow(env, 'tunes', tuneId);
    await env.DB.prepare(`INSERT INTO media_links (media_id, tune_id, state, source, created_at) VALUES (?,?,?,?,?)
      ON CONFLICT (media_id, tune_id) DO UPDATE SET state = excluded.state, source = 'manual'`)
      .bind(mediaId, tuneId, body.linked === false ? 0 : 1, 'manual', new Date().toISOString()).run();
    return json({ ok: true });
  }

  // PUT /media/:id/ignored  body: { value }
  if ((m = path.match(/^media\/([A-Za-z0-9_-]{10,100})\/ignored$/)) && method === 'PUT') {
    const body = await readJson(request);
    await env.DB.prepare(`UPDATE media SET ignored = ? WHERE id = ?`).bind(body.value ? 1 : 0, m[1]).run();
    return json({ ok: true });
  }

  if (path === 'history' && method === 'GET') {
    const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 500);
    const r = await env.DB.prepare(`SELECT * FROM edits ORDER BY id DESC LIMIT ?`).bind(limit).all();
    return json(r.results);
  }

  if ((m = path.match(/^undo\/(\d+)$/)) && method === 'POST') {
    return json(await undo(env, Number(m[1])));
  }

  if (path === 'export.json' && method === 'GET') {
    const data = await exportData(env);
    if (editor) { data.practice = await practiceRows(env); const { rows, picks } = await mixRows(env); data.mixtape = { rows, picks }; }
    return new Response(JSON.stringify(data, null, 1), { headers: {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="tune-book.json"' } });
  }
  if (path === 'export.md' && method === 'GET') {
    return new Response(toMarkdown(await exportData(env)), { headers: {
      'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="tune-book.md"' } });
  }

  throw new HttpError(404, 'No such API route.');
}

async function insertRow(env, tbl, vals, action, id = null) {
  const now = new Date().toISOString();
  const cols = Object.keys(vals);
  const allCols = (id != null ? ['id'] : []).concat(cols, ['created_at', 'updated_at']);
  const args = (id != null ? [id] : []).concat(cols.map(c => vals[c]), [vals.created_at || now, now]);
  const res = await env.DB.batch([
    env.DB.prepare(`INSERT INTO ${TABLE_NAME[tbl]} (${allCols.join(',')}) VALUES (${allCols.map(() => '?').join(',')}) RETURNING *`).bind(...args),
  ]);
  const row = res[0].results[0];
  await (await logEdit(env, { action, tbl, row_id: row.id, label: labelOf(tbl, row), new: JSON.stringify(row) })).run();
  return row;
}

async function undo(env, editId) {
  const e = await env.DB.prepare(`SELECT * FROM edits WHERE id = ?`).bind(editId).first();
  if (!e) throw new HttpError(404, 'That change is no longer in the history.');
  if (e.undone) throw new HttpError(409, 'That change was already undone.');
  const table = TABLE_NAME[e.tbl];
  const markUndone = env.DB.prepare(`UPDATE edits SET undone = 1 WHERE id = ?`).bind(editId);
  const now = new Date().toISOString();
  if (e.action === 'update') {
    const row = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(e.row_id).first();
    if (!row) throw new HttpError(409, 'That row has since been deleted.');
    const type = TABLES[e.tbl][e.field];
    const old = type === 'text' ? (e.old ?? '') : Number(e.old);
    await env.DB.batch([
      env.DB.prepare(`UPDATE ${table} SET ${e.field} = ?, updated_at = ? WHERE id = ?`).bind(old, now, e.row_id),
      await logEdit(env, { action: 'undo', tbl: e.tbl, row_id: e.row_id, label: e.label, field: e.field, old: row[e.field], new: old }),
      markUndone,
    ]);
  } else if (e.action === 'create') {
    const row = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(e.row_id).first();
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(e.row_id),
      await logEdit(env, { action: 'undo', tbl: e.tbl, row_id: e.row_id, label: e.label, old: row ? JSON.stringify(row) : null }),
      markUndone,
    ]);
  } else if (e.action === 'delete' || e.action === 'promote') {
    const row = JSON.parse(e.old);
    const exists = await env.DB.prepare(`SELECT id FROM ${table} WHERE id = ?`).bind(row.id).first();
    const stmts = [];
    if (e.action === 'promote' && e.new) stmts.push(env.DB.prepare(`DELETE FROM tunes WHERE id = ?`).bind(Number(e.new)));
    const cols = Object.keys(row).filter(c => !(exists && c === 'id'));
    stmts.push(env.DB.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...cols.map(c => row[c])));
    stmts.push(await logEdit(env, { action: 'undo', tbl: e.tbl, row_id: row.id, label: e.label, new: JSON.stringify(row) }));
    stmts.push(markUndone);
    await env.DB.batch(stmts);
  } else {
    throw new HttpError(409, "That kind of change can't be undone.");
  }
  return { ok: true };
}

async function exportData(env) {
  const [tunes, open, notes] = await Promise.all([
    env.DB.prepare(`SELECT * FROM tunes ORDER BY id`).all(),
    env.DB.prepare(`SELECT * FROM open_titles ORDER BY id`).all(),
    env.DB.prepare(`SELECT v FROM meta WHERE k = 'working_notes'`).first('v'),
  ]);
  const media = await env.DB.prepare(`SELECT m.id, m.name, m.path, m.kind, m.url, group_concat(l.tune_id) AS tunes FROM media m
    JOIN media_links l ON l.media_id = m.id AND l.state = 1 WHERE m.gone = 0 GROUP BY m.id ORDER BY m.path, m.name`).all();
  return { exported_at: new Date().toISOString(), tunes: tunes.results, open: open.results, working_notes: notes || '',
    ...(await hearingData(env, true)), ...(await researchData(env, true)), ...(await requestData(env)),
    media: media.results.map(x => ({ ...x, tunes: String(x.tunes || '').split(',').map(Number) })) };
}

function toMarkdown(d) {
  const cell = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
  const genres = [...new Set(d.tunes.map(t => t.genre))].sort((a, b) => {
    const ia = GENRE_ORDER.indexOf(a), ib = GENRE_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const counts = [0, 1, 2, 3].map(i => d.tunes.filter(t => t.status === i).length);
  const occasions = new Map((d.occasions || []).map(o => [o.id, o]));
  const heard = new Map();
  for (const h of d.hearings || []) {
    if (h.tune_id == null || !countsAsHeard(occasions.get(h.occasion_id))) continue;
    heard.set(h.tune_id, (heard.get(h.tune_id) || new Set()).add(h.occasion_id));
  }
  const out = [
    "# Nate's tune book", '',
    `Exported from nategrimwood.com/fiddle on ${d.exported_at.slice(0, 10)}.`, '',
    '## How the columns work', '',
    '- **Common**: rough 1-10 guess at how widely players of that genre know the tune. Blank means unrated.',
    "- **Also**: other genres the tune fits, besides the section it's grouped under.",
    '- **Status**: anything in the Google Drive Fiddle folder counts as played; tunes in the VOM 2026 subfolder are played but not memorized; everything else is not played yet. "Played, not maintaining" is set by hand for tunes Nate has played but isn\'t keeping up.',
    '- **High interest**: an explicit learning preference, independent of whether the tune has been played or memorized.',
    '- **From**: the first logged encounter with the tune, including lessons and classes.',
    '- **Heard**: separate non-teaching occasions (jams, sessions, camps and other encounters). Lessons and classes are logged but do not count here.',
    '- A `?` in Key, Form, or Origin means unconfirmed, not absent.', '',
    '## Totals', '',
    `- ${d.tunes.length} tunes traced`, `- ${counts[0]} memorized`, `- ${counts[1]} played, still learning`,
    `- ${counts[3]} played, not maintaining`, `- ${counts[2]} not played yet`, `- ${d.tunes.filter(t => t.high_interest === 1).length} high interest`,
    `- ${d.open.length} titles still unidentified`, '',
    '## Tunes', '',
  ];
  for (const g of genres) {
    const rows = d.tunes.filter(t => t.genre === g)
      .sort((a, b) => (b.common ? 1 : 0) - (a.common ? 1 : 0) || b.common - a.common || a.name.localeCompare(b.name));
    out.push(`### ${g}`, '', '| Tune | Key | Common | Form | Also | Origin | Status | High interest | From | Heard | Notes |', '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const t of rows) {
      out.push(`| ${cell(t.name)} | ${cell(t.key)} | ${t.common || ''} | ${cell(t.form)} | ${cell(t.genres2)} | ${cell(t.origin)} | ${KNOW[t.status]} | ${t.high_interest === 1 ? 'Yes' : ''} | ${cell(t.source)} | ${heard.get(t.id)?.size || ''} | ${cell(t.notes)} |`);
    }
    out.push('');
  }
  out.push('## Not yet identified', '', '| Title | From | Notes |', '|---|---|---|');
  for (const o of d.open) out.push(`| ${cell(o.title)} | ${cell(o.source)} | ${cell(o.notes)} |`);
  out.push('');
  if (d.working_notes) out.push(d.working_notes.trim(), '');
  return out.join('\n');
}

// ---------------------------------------------------------------- Drive recordings

async function mediaForEditor(ctx) {
  const { env } = ctx;
  const [media, links, last, writer, jobLast] = await Promise.all([
    env.DB.prepare(`SELECT id, name, mime, kind, size, folder, path, modified, url, ignored, audio_id FROM media WHERE gone = 0 ORDER BY path, name`).all(),
    env.DB.prepare(`SELECT media_id, tune_id FROM media_links WHERE state = 1`).all(),
    env.DB.prepare(`SELECT v FROM meta WHERE k = 'drive_last_scan'`).first('v'),
    env.DB.prepare(`SELECT v FROM meta WHERE k = 'drive_writer'`).first('v'),
    env.DB.prepare(`SELECT v FROM meta WHERE k = 'job_last'`).first('v'),
  ]);
  const sa = serviceAccount(env);
  const w = writer ? JSON.parse(writer) : null;
  return {
    media: media.results.map(x => ({ ...x, type: serveType(x.name, x.mime) })),
    links: links.results.map(l => [l.media_id, l.tune_id]),
    mediaToken: await signToken(ctx, 'media', { exp: Date.now() + MEDIA_TOKEN_HOURS * 36e5 }),
    drive: { configured: !!sa, robot: sa ? sa.client_email : null, folderId: env.DRIVE_FOLDER_ID || null,
             lastScan: last ? JSON.parse(last) : null,
             writer: { canConnect: !!oauthConfig(env), connected: !!w, email: w ? w.email : null, since: w ? w.at : null },
             job: jobLast ? JSON.parse(jobLast) : null, audioFolder: AUDIO_FOLDER },
  };
}

// Viewers can play and download every recording, but see nothing about how Drive is connected.
async function mediaForReader(ctx, editor) {
  const m = await mediaForEditor(ctx);
  if (editor) return m;
  const { configured, lastScan, job, audioFolder } = m.drive;
  return { ...m, drive: { configured, lastScan, job, audioFolder, robot: null, folderId: null,
    writer: { canConnect: false, connected: false, email: null, since: null } } };
}

async function streamMedia(ctx, id, token) {
  const { env, request, url } = ctx;
  if (!(await readToken(ctx, 'media', token))) throw new HttpError(403, 'This recording link has expired. Reload the tune book and try again.');
  const row = await env.DB.prepare(`SELECT * FROM media WHERE id = ? AND gone = 0`).bind(id).first();
  if (!row) throw new HttpError(404, 'That recording is no longer in Drive.');
  const sa = serviceAccount(env);
  if (!sa) throw new HttpError(503, "Drive isn't connected.");
  const upstream = await fetchMedia(sa, id, request.headers.get('range'));
  if (!upstream.ok && upstream.status !== 206) {
    if (upstream.status === 416) return new Response(null, { status: 416, headers: { 'content-range': upstream.headers.get('content-range') || '' } });
    throw new HttpError(502, `Drive wouldn't send that file (HTTP ${upstream.status}).`);
  }
  const h = new Headers();
  for (const k of ['content-length', 'content-range', 'etag', 'last-modified']) if (upstream.headers.get(k)) h.set(k, upstream.headers.get(k));
  h.set('content-type', serveType(row.name, row.mime));
  h.set('accept-ranges', 'bytes');
  h.set('cache-control', 'private, max-age=3600');
  const fname = encodeURIComponent(row.name).replace(/['()]/g, escape);
  h.set('content-disposition', `${url.searchParams.has('dl') ? 'attachment' : 'inline'}; filename*=UTF-8''${fname}`);
  return new Response(ctx.request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: h });
}

// List the Fiddle folder, record new/changed/removed files, and link new files to tunes when the match is clear.
async function scanDrive(env) {
  const db = env.DB;
  const started = new Date().toISOString();
  const summary = { at: started, files: 0, added: 0, removed: 0, linked: 0, unmatched: 0, error: null };
  try {
    if (!env.DRIVE_FOLDER_ID) throw new Error('DRIVE_FOLDER_ID is not set in wrangler.jsonc.');
    const found = (await listTree(serviceAccount(env), env.DRIVE_FOLDER_ID))
      .filter(f => f.path.split(' › ')[0] !== MIX_FOLDER)     // the finished mixtape is made from the recordings; it isn't one
      .map(f => ({ ...f, kind: kindOf(f.name, f.mime) })).filter(f => f.kind);
    summary.files = found.length;
    const [known, linked, tunes] = await Promise.all([
      db.prepare(`SELECT id, name, size, modified, path, url, gone FROM media`).all(),
      db.prepare(`SELECT DISTINCT media_id FROM media_links`).all(),
      db.prepare(`SELECT id, name, aka FROM tunes`).all(),
    ]);
    const byId = new Map(known.results.map(r => [r.id, r]));
    const hasLinks = new Set(linked.results.map(r => r.media_id));
    const seen = new Set();
    const stmts = [];
    for (const f of found) {
      seen.add(f.id);
      const k = byId.get(f.id);
      if (!k) {
        summary.added++;
        stmts.push(db.prepare(`INSERT INTO media (id,name,mime,kind,size,folder,path,modified,url,first_seen) VALUES (?,?,?,?,?,?,?,?,?,?)`)
          .bind(f.id, f.name, f.mime, f.kind, f.size, f.folder, f.path, f.modified, f.url, started));
      } else if (k.gone || k.name !== f.name || k.size !== f.size || k.modified !== f.modified || k.path !== f.path || k.url !== f.url) {
        stmts.push(db.prepare(`UPDATE media SET name=?, mime=?, kind=?, size=?, folder=?, path=?, modified=?, url=?, gone=0 WHERE id=?`)
          .bind(f.name, f.mime, f.kind, f.size, f.folder, f.path, f.modified, f.url, f.id));
      }
    }
    const goneIds = [];
    for (const k of known.results) {
      if (!k.gone && !seen.has(k.id)) { summary.removed++; goneIds.push(k.id); stmts.push(db.prepare(`UPDATE media SET gone = 1 WHERE id = ?`).bind(k.id)); }
    }
    // An audio copy deleted from Drive frees its video to be converted again.
    for (const id of goneIds) stmts.push(db.prepare(`UPDATE media SET audio_id = NULL WHERE audio_id = ?`).bind(id));
    // Pair audio copies in the "Audio from videos" folder with their videos (by name) and give them the video's tunes.
    const videosByStem = new Map(found.filter(f => f.kind === 'video').map(f => [stem(f.name).toLowerCase(), f]));
    for (const f of found) {
      if (f.kind !== 'audio' || f.folder !== AUDIO_FOLDER || f.path !== AUDIO_FOLDER) continue;
      const v = videosByStem.get(stem(f.name).replace(/\s*\(audio\)$/i, '').toLowerCase());
      if (!v) continue;
      stmts.push(db.prepare(`UPDATE media SET audio_id = ? WHERE id = ? AND (audio_id IS NULL OR audio_id = 'none')`).bind(f.id, v.id));
      if (!hasLinks.has(f.id)) {
        hasLinks.add(f.id);
        stmts.push(db.prepare(`INSERT OR IGNORE INTO media_links (media_id, tune_id, state, source, created_at)
          SELECT ?, tune_id, 1, 'video', ? FROM media_links WHERE media_id = ? AND state = 1`).bind(f.id, started, v.id));
      }
    }
    // Only files nobody has linked or unlinked yet get matched, so manual choices always stand.
    const index = buildIndex(tunes.results);
    for (const f of found) {
      if (hasLinks.has(f.id)) continue;
      const ids = matchFile(f.name, f.folder, index);
      if (!ids.length) { summary.unmatched++; continue; }
      for (const t of ids) {
        summary.linked++;
        stmts.push(db.prepare(`INSERT OR IGNORE INTO media_links (media_id, tune_id, state, source, created_at) VALUES (?,?,1,'auto',?)`)
          .bind(f.id, t, started));
      }
    }
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  } catch (e) {
    summary.error = e.message || String(e);
  }
  await db.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('drive_last_scan', ?)`).bind(JSON.stringify(summary)).run();
  return summary;
}

const stem = name => String(name).replace(/\.[A-Za-z0-9]{1,5}$/, '');

// ---------------------------------------------------------------- saving to Drive (Nate's permission)

async function driveConnect(ctx, session) {
  const cfg = oauthConfig(ctx.env);
  if (!cfg) throw new HttpError(503, 'Add the GOOGLE_CLIENT_SECRET secret in Cloudflare first (see the steps in Drive recordings).');
  const state = await signToken(ctx, 'drive-connect', { exp: Date.now() + 10 * 60000, email: session.email });
  const u = new URL(cfg.authUrl);
  u.search = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: ctx.url.origin + API + 'drive/callback', response_type: 'code',
    scope: WRITE_SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', login_hint: session.email, state }).toString();
  return Response.redirect(u.toString(), 302);
}

async function driveCallback(ctx, session) {
  const { env, url } = ctx;
  const back = msg => Response.redirect(`${url.origin}${HOME}?drive=${encodeURIComponent(msg)}#driveBox`, 302);
  if (!session || session.role !== 'editor') return back('Sign in to the tune book as its owner first, then try again.');
  if (url.searchParams.get('error')) return back(`Google said: ${url.searchParams.get('error')}`);
  const st = await readToken(ctx, 'drive-connect', url.searchParams.get('state'));
  if (!st || st.email !== session.email) return back('That took too long. Try again.');
  const cfg = oauthConfig(env);
  if (!cfg) return back('GOOGLE_CLIENT_SECRET is missing in Cloudflare.');
  try {
    const t = await exchangeCode(cfg, url.searchParams.get('code') || '', url.origin + API + 'drive/callback');
    if (!t.refresh_token) return back("Google didn't grant lasting access. Try again.");
    if (!String(t.scope || '').split(' ').includes(WRITE_SCOPE)) return back('Tick the box that lets Tune Book see and edit your Drive files, then try again.');
    const email = await whoAmI(cfg, t.access_token);
    if (!isEditor(env, email)) return back(`${email} isn't the tune book's owner.`);
    await env.DB.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('drive_writer', ?)`)
      .bind(JSON.stringify({ refresh_token: t.refresh_token, email, at: new Date().toISOString() })).run();
    return back('connected');
  } catch (e) {
    return back(e.message || String(e));
  }
}

async function writer(env) {
  const cfg = oauthConfig(env);
  const raw = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'drive_writer'`).first('v');
  if (!cfg || !raw) return null;
  const w = JSON.parse(raw);
  try { return { cfg, token: await writerToken(cfg, w.refresh_token) }; }
  catch (e) { throw new HttpError(502, `Saving to Drive stopped working (${e.message}). Click "Allow saving to Drive" again.`); }
}

// ---------------------------------------------------------------- nightly job (GitHub Actions)
// The job proves who it is with a GitHub OIDC token, so no secret has to be copied into GitHub.

async function jobAuth(ctx) {
  const { env, request } = ctx;
  const m = /^Bearer\s+(.+)$/.exec(request.headers.get('authorization') || '');
  if (!m) throw new HttpError(401, 'Job token missing.');
  const claims = await verifyRs256Jwt(m[1], {
    certsUrl: env.GITHUB_JWKS_URL || 'https://token.actions.githubusercontent.com/.well-known/jwks',
    issuers: [env.GITHUB_OIDC_ISSUER || 'https://token.actions.githubusercontent.com'],
    audience: JOB_AUDIENCE, maxAgeSec: 3600, label: 'job',
  });
  if (claims.repository !== env.GITHUB_REPO || claims.ref !== 'refs/heads/main') throw new HttpError(403, 'That job is not allowed here.');
  return claims;
}

async function jobRoute(ctx, path, method) {
  const { env, request, url } = ctx;
  await jobAuth(ctx);
  let m;
  if (path === 'job/mixtape' || path.startsWith('job/mixtape/')) return mixJob(ctx, path, method);
  if (path === 'job/pending' && method === 'GET') {
    const connected = !!(await env.DB.prepare(`SELECT v FROM meta WHERE k = 'drive_writer'`).first('v')) && !!oauthConfig(env);
    const rows = connected ? (await env.DB.prepare(`SELECT id, name, size, mime FROM media
      WHERE kind = 'video' AND gone = 0 AND ignored = 0 AND audio_id IS NULL ORDER BY first_seen DESC LIMIT 25`).all()).results : [];
    const token = await signToken(ctx, 'media', { exp: Date.now() + 6 * 36e5 });
    await env.DB.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('job_last', ?)`)
      .bind(JSON.stringify({ at: new Date().toISOString(), pending: rows.length, connected })).run();
    return json({ connected, videos: rows.map(r => ({ id: r.id, name: r.name, size: r.size,
      url: `${url.origin}${API}media/${r.id}/${token}/${encodeURIComponent(r.name)}` })) });
  }
  if ((m = path.match(/^job\/audio\/([A-Za-z0-9_-]{10,100})$/)) && method === 'POST') {
    const video = await env.DB.prepare(`SELECT * FROM media WHERE id = ? AND kind = 'video'`).bind(m[1]).first();
    if (!video) throw new HttpError(404, 'Unknown video.');
    const len = Number(request.headers.get('content-length') || 0);
    if (len > 90e6) throw new HttpError(413, 'Audio file is too big.');
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength) throw new HttpError(400, 'Empty audio file.');
    const w = await writer(env);
    if (!w) throw new HttpError(409, 'Saving to Drive is not connected.');
    let folderId = await env.DB.prepare(`SELECT v FROM meta WHERE k = 'audio_folder_id'`).first('v');
    if (!folderId) {
      folderId = await ensureFolder(w.cfg, w.token, env.DRIVE_FOLDER_ID, AUDIO_FOLDER);
      await env.DB.prepare(`INSERT OR REPLACE INTO meta (k,v) VALUES ('audio_folder_id', ?)`).bind(folderId).run();
    }
    let f;
    try { f = await uploadFile(w.cfg, w.token, folderId, `${stem(video.name)} (audio).m4a`, 'audio/mp4', bytes); }
    catch (e) {
      // the folder may have been deleted by hand; forget it and let the next run recreate it
      await env.DB.prepare(`DELETE FROM meta WHERE k = 'audio_folder_id'`).run();
      throw new HttpError(502, e.message);
    }
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(`INSERT OR REPLACE INTO media (id,name,mime,kind,size,folder,path,modified,url,first_seen) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .bind(f.id, f.name, f.mimeType || 'audio/mp4', 'audio', Number(f.size || bytes.byteLength), AUDIO_FOLDER, AUDIO_FOLDER, f.modifiedTime || now, f.webViewLink || '', now),
      env.DB.prepare(`UPDATE media SET audio_id = ? WHERE id = ?`).bind(f.id, video.id),
      env.DB.prepare(`INSERT OR IGNORE INTO media_links (media_id, tune_id, state, source, created_at)
        SELECT ?, tune_id, 1, 'video', ? FROM media_links WHERE media_id = ? AND state = 1`).bind(f.id, now, video.id),
    ]);
    return json({ ok: true, id: f.id, name: f.name });
  }
  if ((m = path.match(/^job\/skip\/([A-Za-z0-9_-]{10,100})$/)) && method === 'POST') {
    await env.DB.prepare(`UPDATE media SET audio_id = 'none' WHERE id = ? AND kind = 'video'`).bind(m[1]).run();
    return json({ ok: true });
  }
  throw new HttpError(404, 'No such job route.');
}
