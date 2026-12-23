// A D1-shaped wrapper over node:sqlite and a signed-in worker environment, for tests that need the real SQL to run.
import { DatabaseSync } from 'node:sqlite';
import { createHmac, randomBytes } from 'node:crypto';

export const EDITOR = 'editor@example.test', VIEWER = 'viewer@example.test';

export function d1() {
  const db = new DatabaseSync(':memory:');
  const prepare = sql => {
    const run = args => {
      const st = db.prepare(sql);
      if (/^\s*(SELECT|PRAGMA|WITH)|\bRETURNING\b/i.test(sql)) return { success: true, results: st.all(...args).map(r => ({ ...r })), meta: {} };
      const r = st.run(...args);
      return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    const make = args => ({
      bind: (...a) => make(a),
      all: async () => run(args),
      run: async () => run(args),
      first: async col => { const r = run(args).results[0] ?? null; return col ? r?.[col] ?? null : r; },
    });
    return make([]);
  };
  return { raw: db, prepare, batch: async list => { const out = []; for (const s of list) out.push(await s.run()); return out; } };
}

// The caller imports its own copy of the worker (it sets the tables up once per copy).
export async function testSite(worker) {
  const DB = d1(), key = randomBytes(32).toString('base64url');
  DB.raw.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL); INSERT INTO meta VALUES ('seeded','test'),('session_key','${key}')`);
  const env = { DB, EDITOR_EMAILS: EDITOR, VIEWER_EMAILS: VIEWER };
  const cookie = email => {
    const p = Buffer.from(JSON.stringify({ email, exp: Date.now() + 400 * 864e5, p: '/' })).toString('base64url');
    return `tb_session=${p}.${createHmac('sha256', Buffer.from(key, 'base64url')).update('session.' + p).digest('base64url')}`;
  };
  const call = async (method, path, body, as = EDITOR) => {
    const headers = { origin: 'https://nategrimwood.com', 'content-type': 'application/json' };
    if (as) headers.cookie = cookie(as);
    const res = await worker.fetch(new Request(`https://nategrimwood.com/fiddle/api/${path}`,
      { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil() {} });
    return { status: res.status, body: await res.json() };
  };
  return { env, call, cookie };
}
