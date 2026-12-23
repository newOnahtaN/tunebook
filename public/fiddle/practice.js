// Which card comes next on the practice page (/fiddle/practice). Pure functions, so they can be tested.
//
// Three piles, by the tune's status: "know" (Memorized), "learning" (Played, still learning), "new" (Not played yet).
// Within a pile: high-interest tunes first, then popularity, and neighbours from different genre families where possible.
// "Played it" rests a tune. There is no grading, and skipping stores nothing.

export const LANES = ["learning", "know", "new"];
export const laneOf = t => t.status === 0 ? "know" : t.status === 1 ? "learning" : t.status === 2 ? "new" : null;

// How long a memorized tune rests after being played: longer each time, so a tune that stays in rotation asks for less.
export const REST_DAYS = [7, 14, 30, 60, 90];
export const LEARNING_REST = 1;   // a tune being learned comes back the next day

const dayNo = d => Math.round(Date.parse(d + "T00:00:00Z") / 864e5);
export const addDays = (d, n) => new Date((dayNo(d) + n) * 864e5).toISOString().slice(0, 10);
export const daysBetween = (a, b) => dayNo(b) - dayNo(a);

// log rows: { tune_id, day: "YYYY-MM-DD", lane }. Returns { plays, last, due } (last and due are null if never played).
export function restOf(tune, rows){
  const lane = laneOf(tune);
  const last = rows.reduce((a, r) => !a || r.day > a ? r.day : a, null);
  if (!last || lane === "new" || !lane) return { plays: rows.length, last, due: null };
  // Only plays since it was memorized stretch the rest: weeks of learning it shouldn't send it away for three months.
  const n = rows.filter(r => r.lane === "know").length;
  const rest = lane === "learning" ? LEARNING_REST : REST_DAYS[Math.min(Math.max(n, 1), REST_DAYS.length) - 1];
  return { plays: rows.length, last, due: addDays(last, rest) };
}

// Genres that feel like the same room: two Scottish-family tunes in a row aren't a change of genre.
const FAMILY = { "Old-time":"american", "Bluegrass":"american", "Western swing":"american", "Cajun":"american",
  "Irish":"irish", "Donegal":"irish", "Scottish":"scottish", "Shetland":"scottish", "Cape Breton":"scottish", "Orkney":"scottish",
  "Québécois":"french", "Gaspé":"french", "Acadian":"french", "Métis":"french" };
export const familyOf = t => FAMILY[t.genre] || t.genre || "";

// Best first. Tunes on Up next count as high interest, in the order Nate ranked them.
export function rank(tunes, { popularity = {}, queue = [] } = {}){
  const at = new Map(queue.map((id, i) => [id, i]));
  const pop = t => (popularity[t.id] || {}).score || 0;
  const keen = t => t.high_interest === 1 || at.has(t.id) ? 0 : 1;
  const spot = t => at.has(t.id) ? at.get(t.id) : Infinity;
  return tunes.map(t => ({ t, tier: keen(t) })).sort((a, b) => a.tier - b.tier
    || (spot(a.t) === spot(b.t) ? 0 : spot(a.t) - spot(b.t)) || pop(b.t) - pop(a.t) || a.t.name.localeCompare(b.t.name));
}

// Takes the best card whose family differs from the last two, then from the last one, then just the best.
// Interest is never traded away for variety: only cards in the same tier as the best one are considered.
function take(pile, recent){
  const same = pile.filter(x => x.tier === pile[0].tier);
  const pick = same.find(x => !recent.slice(-2).includes(familyOf(x.t))) || same.find(x => recent[recent.length - 1] !== familyOf(x.t)) || same[0];
  pile.splice(pile.indexOf(pick), 1);
  return pick.t;
}

// "Mix" leans on tunes he knows, with one in progress and one new tune in every four cards.
export const MIX = ["learning", "know", "new", "know"];

// Returns { cards: [tune...], resting: { lane: [tune...] } }. lane: "mix" or one of LANES.
// The page deals again after every card. turn is how many cards went by, so the mix carries on where it was; recent is
// the genre families of the last two, so the swap does too. skip: ids to leave out (skipped earlier today).
export function buildDeck(tunes, { lane = "mix", log = [], today, popularity, queue, skip = new Set(), recent = [], turn = 0 }){
  const rows = new Map();
  for (const r of log){ if (!rows.has(r.tune_id)) rows.set(r.tune_id, []); rows.get(r.tune_id).push(r); }
  const piles = { learning: [], know: [], new: [] }, resting = { learning: [], know: [], new: [] };
  for (const t of tunes){
    const l = laneOf(t);
    if (!l) continue;
    const mine = rows.get(t.id) || [], { due } = restOf(t, mine);
    if ((due && due > today) || mine.some(r => r.day === today)) resting[l].push(t);
    else if (!skip.has(t.id)) piles[l].push(t);
  }
  for (const l of LANES) piles[l] = rank(piles[l], { popularity, queue });
  const seen = [...recent], cards = [];
  const deal = l => { const t = take(piles[l], seen); seen.push(familyOf(t)); cards.push(t); };
  if (lane !== "mix"){ while (piles[lane].length) deal(lane); }
  else for (let i = turn; LANES.some(l => piles[l].length); i++){ const l = MIX[i % MIX.length]; if (piles[l].length) deal(l); }
  return { cards, resting };
}

// "today", "yesterday", "5 days ago", "3 weeks ago", "4 months ago"
export function ago(day, today){
  const n = daysBetween(day, today);
  if (n <= 0) return "today";
  if (n === 1) return "yesterday";
  if (n < 14) return `${n} days ago`;
  if (n < 60) return `${Math.round(n / 7)} weeks ago`;
  if (n < 730) return `${Math.round(n / 30.4)} months ago`;
  return `${Math.round(n / 365)} years ago`;
}
