// The mixtape (/fiddle/mixtape): which tunes are on its two playlists, and which recording to play him next for each.
// Pure functions, so they can be tested and shared with the worker.

export const SIDES = ["buddies", "columbia", "scottish", "quebec", "irish", "other"];
export const SIDE_NAME = { buddies:"Old Time Buddies", columbia:"Columbia City Old Time Jam", scottish:"Scottish", quebec:"Qu\u00e9b\u00e9cois",
  irish:"Irish Tunes (Couth Buzzard)", other:"Everything else" };
export const PER_SIDE = 25;
export const MAX_KEEPS = 3;

const SIDE = { "Scottish":"scottish", "Shetland":"scottish", "Cape Breton":"scottish", "Orkney":"scottish",
  "Qu\u00e9b\u00e9cois":"quebec", "Gasp\u00e9":"quebec", "Irish":"irish", "Donegal":"irish", "Sliabh Luachra":"irish" };

// p is a tune's entry in the popularity data: { score, local, lists: { columbia: 44, nwsf: 1, ... } }. local is how much it's
// played around here, 0 to 1. NW Scottish Fiddlers and Old Time Buddies are lists without counts. An Old Time Buddies
// tune can also have been heard there (see heardAt).
const CLUBS = ["nwsf", "otb"];
export const LIST_NAME = { columbia:"Columbia City Jam", quebecois:"PNW Qu\u00e9b\u00e9cois session", couth:"Couth Buzzard session", nwsf:"NW Scottish Fiddlers", otb:"Old Time Buddies" };
const count = (p, k) => (p && p.lists && p.lists[k]) || 0;

// Where he's heard each tune: Map of tune id to { otb: 2, vom: 1 }, counted by event. data is what GET /fiddle/api/data
// returns. Old Time Buddies meetings have keys like "otb-2027-01-01"; the 2026 ones start with "ritz-".
const EVENTS = [["otb-", "otb"], ["ritz-", "otb"], ["nw-scottish-fiddlers-", "nwsf"], ["vom-", "vom"], ["pan-celtic-", "celtic"]];
const EVENT_NAME = { otb:"Old Time Buddies", nwsf:"NW Scottish Fiddlers", vom:"Valley of the Moon", celtic:"the Pan Celtic session" };
export function heardAt(data){
  const kind = new Map((data.occasions || []).map(o => [o.id, (EVENTS.find(e => String(o.key).startsWith(e[0])) || [])[1]])), seen = new Set(), at = new Map();
  for (const h of data.hearings || []){
    const k = kind.get(h.occasion_id), id = h.tune_id + " " + h.occasion_id;
    if (!k || !h.tune_id || seen.has(id)) continue;
    seen.add(id);
    if (!at.has(h.tune_id)) at.set(h.tune_id, {});
    at.get(h.tune_id)[k] = (at.get(h.tune_id)[k] || 0) + 1;
  }
  return at;
}

const times = n => `${n} time${n === 1 ? "" : "s"}`;
// "heard 2 times at Old Time Buddies; played 44 times at Columbia City Jam; on the NW Scottish Fiddlers list"
export function playedWords(p, heard = {}){
  const l = (p && p.lists) || {};
  return [...Object.keys(EVENT_NAME).filter(k => heard[k]).map(k => `heard ${heard[k] > 1 ? times(heard[k]) + " " : ""}at ${EVENT_NAME[k]}`),
    ...Object.keys(LIST_NAME).filter(k => l[k] && !CLUBS.includes(k)).sort((a, b) => l[b] - l[a]).map(k => `played ${times(l[k])} at ${LIST_NAME[k]}`),
    ...[...CLUBS].reverse().filter(k => l[k]).map(k => `on the ${LIST_NAME[k]} list`)].join("; ");
}

// Each tune belongs to one side. Old Time Buddies comes first, whatever the tradition, because it matters most to him.
// Then the tune's own tradition, and for a tune from elsewhere (M\u00e9tis, a waltz) the Scottish club if it plays it, or
// else the session that plays it most.
export function homeSide(t, p, heard = {}){
  if (heard.otb || count(p, "otb")) return "buddies";
  if (SIDE[t.genre]) return SIDE[t.genre];
  if (/^(Old-time|Bluegrass)$/.test(t.genre)) return count(p, "columbia") ? "columbia" : "other";
  if (heard.nwsf || count(p, "nwsf")) return "scottish";
  const top = [["columbia", "columbia"], ["quebecois", "quebec"], ["couth", "irish"]].sort((a, b) => count(p, b[0]) - count(p, a[0]))[0];
  return count(p, top[0]) ? top[1] : "other";
}

// The two lists. They never share a tune:
//   started  every tune he has begun (memorized, learning, or played and let go), however many that is.
//   on       up to 25 a side of tunes he hasn't begun, ordered by what other people around here play. Every tune
//            he has heard at Old Time Buddies is on, even when that makes more than 25.
// "Everything else" holds the tunes he starred or was asked to learn that didn't make another side, whatever their
// tradition; then the best-known tunes that are left, by how widely they're played everywhere (wide), fill it up. A tune with a kept recording always has its place.
// rows: [{ tune_id, state: "out"|"in"|"", side }]; picks: [{ tune_id, src, verdict }]; asked: Set of tune ids;
// heard: what heardAt returns.
export function playlists(tunes, { popularity = {}, rows = [], picks = [], asked = new Set(), heard = new Map() } = {}){
  const own = new Map(rows.map(r => [r.tune_id, r])), kept = new Set(picks.filter(p => p.verdict === "keep").map(p => p.tune_id));
  const row = t => own.get(t.id) || {}, pop = t => popularity[t.id] || {}, met = t => heard.get(t.id) || {}, listed = (t, k) => count(pop(t), k) ? 1 : 0;
  const firm = t => kept.has(t.id) || row(t).state === "in";
  const keen = t => t.high_interest === 1 || asked.has(t.id);
  const local = t => pop(t).local || 0, plays = k => t => count(pop(t), k);
  // Each side's order: the first of these that tells two tunes apart decides.
  const BY = {
    // Times heard there plus a place on the list. Heard beats listed. Other jams have no say.
    buddies: [t => (met(t).otb || 0) + listed(t, "otb"), t => met(t).otb ? 1 : 0],
    columbia: [local, plays("columbia")],
    // On the club's list or played at one of its meetings, then how often he's heard it at Scottish events.
    scottish: [t => listed(t, "nwsf") || met(t).nwsf ? 1 : 0, t => (met(t).nwsf || 0) + (met(t).vom || 0) + (met(t).celtic || 0)],
    quebec: [plays("quebecois")],
    irish: [plays("couth")],
    other: [keen, t => pop(t).wide || 0],
  };
  const order = s => (a, b) => { for (const f of [...BY[s], keen, t => pop(t).score || 0]){ const d = f(b) - f(a); if (d) return d; } return a.name.localeCompare(b.name); };
  const empty = () => Object.fromEntries(SIDES.map(s => [s, []]));
  const on = empty(), bench = empty(), started = empty(), names = new Set();
  const live = tunes.filter(t => row(t).state !== "out"), side = t => row(t).side || homeSide(t, pop(t), met(t));
  for (const t of live.filter(t => t.status !== 2).sort(order("other"))){ started[side(t)].push(t); names.add(t.name.toLowerCase()); }
  // A tune that's in the book twice takes one place: the entry he kept a recording for, starred or was asked about.
  const fresh = [];
  for (const t of live.filter(t => t.status === 2).sort((a, b) => firm(b) - firm(a) || order("other")(a, b))){
    const n = t.name.toLowerCase();
    if (names.has(n) && !firm(t)) bench[side(t)].push(t); else { names.add(n); fresh.push(t); }
  }
  // Tunes that are sure of a place hold one of the 25 without jumping the order.
  const fill = (s, pool) => {
    const sure = t => firm(t) || (s === "buddies" && met(t).otb > 0);
    pool.sort(order(s));
    let room = PER_SIDE - pool.filter(sure).length;
    for (const t of pool) (sure(t) || room-- > 0 ? on : bench)[s].push(t);
  };
  const main = SIDES.filter(s => s !== "other");
  for (const s of main) fill(s, fresh.filter(t => side(t) === s));
  const over = main.flatMap(s => bench[s]).filter(t => fresh.includes(t) && !row(t).side);
  fill("other", [...over, ...fresh.filter(t => side(t) === "other")]);
  for (const s of main) bench[s] = bench[s].filter(t => !on.other.includes(t));
  bench.other = bench.other.filter(t => side(t) === "other");
  return { on, bench, started };
}

// ---------------------------------------------------------------- recordings

export const youtubeId = u => (String(u).match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/) || [])[1];
export function youtubeStart(u){
  const m = String(u).match(/[?&](?:t|start)=(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?(?:&|$)/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

const has = (list, s) => list.some(x => s.includes(x));
const plain = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2018\u2019]/g, "'").toLowerCase();
// After his own recordings: the three players he named, then players of the same circle, then his reference channels.
const FIRST = ["alasdair fraser", "hayden stern", "gilvry allen"];
const CIRCLE = ["natalie haas", "hanneke cassel", "galen fraser", "ryan mckasson", "jeremy kittel", "brittany haas", "laura cortese",
  "katie mcnally", "duncan chisholm", "aly bain", "elke baker", "raphaella", "calum mackinnon", "elias alexander", "john taylor", "paul machlis"];
const CHANNELS = ["stewart hardy", "fiddle channel", "devon leger", "liz faiella", "michael burnyeat", "nerea", "tim chaisson", "fergal scahill"];
const LESSON = /\b(lesson|tutorial|learn|how to play|slow(ly)?|play[- ]?along|backing track|practice|core melody|phrases?|walk ?through|taught|teach(es|ing)?|\d{2,3} ?bpm|half speed|beginner|by ear)\b/;
const MEDLEY = /\b(medley|set|suite|into)\b|\s[/|+>]\s|\/|;|→/;

// What can be told from the words alone. These are hints about what to check, never facts about the sound.
export function flagsOf(title, category){
  const s = plain(title);
  return { lesson: LESSON.test(s) || category === "teaching", medley: MEDLEY.test(s) };
}

// Every recording of a tune, best bet first. data is what GET /fiddle/api/data returns.
// Each: { src: "m:<media id>" | "r:<ref id>", label, who, kind: "drive"|"youtube"|"audio" (a sound file on another site)|"link", lesson, medley, score, ... }
export function candidates(t, data){
  const media = new Map((data.media || []).map(m => [m.id, m])), out = [], seen = new Set();
  const mine = (data.links || []).filter(l => l[1] === t.id).map(l => media.get(l[0])).filter(m => m && !m.ignored);
  const copies = new Set(mine.map(m => m.audio_id).filter(Boolean));
  for (const m of mine){
    if (m.kind === "pdf" || copies.has(m.id)) continue;
    const a = m.kind === "video" ? media.get(m.audio_id) : m;
    if (!a || a.ignored || a.kind !== "audio" || seen.has(a.name + a.size)) continue;
    seen.add(a.name + a.size);
    const label = m.name.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/\s*\(audio\)$/i, ""), f = flagsOf(label.replace(/_/g, " "), "");
    out.push({ src: "m:" + a.id, kind: "drive", label, who: "Your recording", media: a, ...f,
      score: 100 + (t.top_media === m.id || t.top_media === a.id ? 15 : 0) - (f.lesson ? 45 : 0) - (f.medley ? 30 : 0) });
  }
  for (const r of data.refs || []){
    if (r.tune_id !== t.id || r.kind !== "recording") continue;
    const yt = youtubeId(r.url), key = yt || r.url;
    if (seen.has(key)) continue;
    seen.add(key);
    const sound = /^https:.*\.(m4a|mp3|ogg|opus|wav)([?#]|$)/i.test(r.url);
    const who = plain(`${r.performer} ${r.title}`), f = flagsOf(r.title, r.category);
    const tier = has(FIRST, who) ? 85 : r.origin === "mine" ? 78 : has(CIRCLE, who) ? 70 : has(CHANNELS, who) ? 62
      : ({ source: 48, style: 50, band: 34, teaching: 30 })[r.category] ?? 32;
    out.push({ src: "r:" + r.id, kind: yt ? "youtube" : sound ? "audio" : "link", yt, at: yt ? youtubeStart(r.url) : 0, url: r.url, label: r.title || r.url,
      who: r.performer || "", ...f, score: tier + (t.top_media === "ref:" + r.id ? 12 : 0) - (f.lesson ? 22 : 0) - (f.medley ? 28 : 0) - (yt || sound ? 0 : 20) });
  }
  return out.sort((a, b) => b.score - a.score || a.src.localeCompare(b.src));
}

// Where a tune stands: its kept recordings in the order he kept them, and the next one to play him (null: he's heard them all).
export function standing(t, data, picks){
  const mine = picks.filter(p => p.tune_id === t.id), by = new Set(mine.filter(p => p.verdict).map(p => p.src)), all = candidates(t, data);
  const keeps = mine.filter(p => p.verdict === "keep").sort((a, b) => a.ord - b.ord).map(p => ({ ...p, rec: all.find(c => c.src === p.src) || null }));
  return { all, keeps, next: all.find(c => !by.has(c.src)) || null, left: all.filter(c => !by.has(c.src)).length };
}

// The tunes for one sitting: n undecided ones, taking turns between the sides so no stretch is all reels in D.
// lists: { side: [tune, ...] }.
// skip: tunes passed over in this sitting. only: one side, if he chose one. dug: tunes waiting on Claude to look for more.
export function dealSet(lists, decided, { n = 6, skip = new Set(), only = "", start = 0 } = {}){
  const piles = (only ? [only] : SIDES.map((_, i) => SIDES[(i + start) % SIDES.length]))
    .map(s => lists[s].filter(t => !decided.has(t.id) && !skip.has(t.id)));
  const out = [];
  while (out.length < n && piles.some(p => p.length)) for (const p of piles) if (p.length && out.length < n) out.push(p.shift());
  return out;
}

// ---------------------------------------------------------------- what kind of tune

// "contra jig", "old-time breakdown", "Swedish waltz". t.genre is the tradition, unless it's only a dance or where he learned
// it ("Waltz", "Camp composition"); then the first real tradition in the research does. An old-time reel and breakdown are
// the same thing, and he wants "breakdown", the usual word for it.
const NOT_A_TRADITION = ["Waltz", "Camp composition"];
export function kindWords(genre, genres, type){
  const all = [genre, ...String(genres || "").split(/,\s*/)].filter(g => g && !NOT_A_TRADITION.includes(g));
  const g = all[0] || "", k = g === "Old-time" && /^(reel|breakdown)$/.test(type) ? "breakdown" : type || "tune";
  return `${/^(Old-time|Contra|Bluegrass)$/.test(g) ? g.toLowerCase() : g} ${k}`.trim();
}

// ---------------------------------------------------------------- the finished files

const FRENCH = /\b(la|le|les|l'|d'|du|des|de|reel du|reel de|valse|gigue|grande|marche|brandy|quadrille|hommage|bastringue)\b|[\u00e0\u00e2\u00e7\u00e8\u00e9\u00ea\u00eb\u00ee\u00ef\u00f4\u00fb]/i;
// Say the title in French? Only for tunes of a French-speaking tradition whose title is French ("St. Anne's Reel" isn't).
export const isFrench = t => /^(Qu\u00e9b\u00e9cois|Gasp\u00e9|Acadian|M\u00e9tis)$/.test(t.genre) && FRENCH.test(t.name);

export const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// A safe file name, the same on Windows, a phone and Drive.
export const fileName = (name, n = 1) => `${String(name).replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().replace(/\.+$/, "")}${n > 1 ? ` (${n})` : ""}.m4a`;
