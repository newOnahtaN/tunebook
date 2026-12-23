// Reading the free-text key field ("D", "A mix", "A (AEae; also G)", "Em / E dor") so tunes can be found by key.
// A key is written "<tonic> <mode>", mode one of maj, mix, dor, min: "D maj", "A mix", "E min".

export const MODES = ["maj", "mix", "dor", "min"];
const MODE_NAME = { maj:"major", mix:"mixolydian", dor:"dorian", min:"minor" };
const MODE_OF = { "":"maj", m:"min", mi:"min", min:"min", minor:"min", aeolian:"min", maj:"maj", major:"maj", ion:"maj", ionian:"maj",
  mix:"mix", mixo:"mix", mixolydian:"mix", dor:"dor", dorian:"dor" };
const MODE_WORDS = "mixolydian|mixo|mix|dorian|dor|minor|min|aeolian|major|maj|m";
export const UNKNOWN = "?";

const tonicOf = (letter, acc) => letter.toUpperCase() + (/^(#|♯|s)/.test(acc || "") ? "#" : /^(b|♭|f)/.test(acc || "") ? "b" : "");

// Every key a tune is noted in, main one first. Tunings (AEae) and remarks about key signatures don't count.
export function parseKeys(text){
  const s = String(text || "")
    .replace(/\b[A-G]#?(?:[A-Ga-g]#?){3}(?![A-Za-z#])/g, " ")            // fiddle tunings
    .replace(/\b[A-G][#b]?-based\b|\b[A-G][#b]? key signature\b|,? with [^;)]*/g, " ");
  const out = [];
  const add = k => { if (!out.includes(k)) out.push(k); };
  const re = new RegExp(`(?<![A-Za-z#])([A-G])([#♯b♭]?)(?:\\s?(${MODE_WORDS})(?![a-z]))?((?:\\s?[-/]\\s?(?:mix|dor|min|maj)(?![a-z]))*)(?![A-Za-z#])`, "g");
  for (const m of s.matchAll(re)){
    const tonic = tonicOf(m[1], m[2]);
    add(`${tonic} ${MODE_OF[m[3] || ""]}`);
    for (const x of m[4].match(/mix|dor|min|maj/g) || []) add(`${tonic} ${x}`);   // "A dor/mix"
  }
  return out.length ? out : [UNKNOWN];
}

const tonicRank = k => "DGACEFB".indexOf(k[0]) + (k[1] === "#" || k[1] === "b" ? .5 : 0);
// The filter's options: each tonic ("D *", any mode) with the modes in use under it when there's more than one.
export function keyOptions(tunes){
  const used = new Set(tunes.flatMap(t => parseKeys(t.key)));
  const tonics = [...new Set([...used].filter(k => k !== UNKNOWN).map(k => k.split(" ")[0]))].sort((a, b) => tonicRank(a) - tonicRank(b));
  const out = [];
  for (const t of tonics){
    out.push(`${t} *`);
    for (const m of MODES) if (used.has(`${t} ${m}`)) out.push(`${t} ${m}`);
  }
  if (used.has(UNKNOWN)) out.push(UNKNOWN);
  return out;
}
export function keyLabel(k){
  if (k === UNKNOWN) return "Key not known";
  const [t, m] = k.split(" ");
  return m === "*" ? `${t} (any mode)` : `${t} ${MODE_NAME[m]}`;
}
export function keyMatches(text, wanted){
  const keys = parseKeys(text);
  return [...wanted].some(w => w.endsWith(" *") ? keys.some(k => k.startsWith(w.slice(0, -1))) : keys.includes(w));
}

const KEY = `([a-g])(?:\\s?(#|♯|♭|sharp|flat)|(b)(?=$|\\s))?\\s*(${MODE_WORDS}|modal|any)?`;
// What someone typed in the search box, if it names a key: "D", "Em", "a mix", "key of G", "reel in A minor".
// Returns { rest, keys, label } or null. A bare letter means major or mixolydian, which is what "in D" means at a jam;
// a plain "minor" takes in dorian, since the two get mixed up all the time.
export function keyQuery(term){
  const s = String(term || "").trim().toLowerCase();
  const m = s.match(new RegExp(`^(?:key(?: of)?:?\\s+|in(?: the key of)?\\s+)?${KEY}$`)) ;
  const tail = m ? null : s.match(new RegExp(`^(.+?)\\s+in\\s+(?:the key of\\s+)?${KEY}$`));
  if (!m && !tail) return null;
  const [rest, letter, acc, flat, mode] = m ? ["", ...m.slice(1)] : tail.slice(1);
  const t = tonicOf(letter, acc || flat);
  const modes = !mode ? ["maj", "mix"] : mode === "any" ? MODES : mode === "modal" ? ["mix", "dor", "min"]
    : MODE_OF[mode] === "min" ? ["min", "dor"] : [MODE_OF[mode]];
  const names = modes.length === MODES.length ? "any mode" : modes.map(x => MODE_NAME[x]).join(" or ").replace(/ or (?=.* or )/, ", ");
  return { rest, keys: modes.map(x => `${t} ${x}`), label: `${t} ${names}` };
}
