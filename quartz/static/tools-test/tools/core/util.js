/* Little helpers shared by every part of the tools. */
export const $ = id => document.getElementById(id);
export const clone = v => v == null ? null : JSON.parse(JSON.stringify(v));
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const cap = s => { s = String(s); return s.charAt(0).toUpperCase() + s.slice(1); };
export const lc = s => String(s).toLowerCase();
export const rnd = n => 1 + Math.floor(Math.random() * n);
export const fmt = n => { const v = Math.round(n * 1000) / 1000; return Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 3 }); };
export const slug = s => String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";
export const clean = t => String(t ?? "").replace(/\s+/g, " ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').trim();
/* The shared ledger turns lists into keyed boxes and drops empty ones. */
export const toArr = x => Array.isArray(x) ? x.filter(v => v != null) : (x && typeof x === "object" ? Object.values(x).filter(v => v != null) : []);
export const sum = (a, f = x => x) => a.reduce((t, x) => t + (+f(x) || 0), 0);
export const uid = (p = "") => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const when = ts => { try { return new Date(+ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) { return ""; } };

/* Dice: "2d6+3", "d8", "1d4 + 2", or a plain number. */
export function roll(expr) {
  const t = String(expr).replace(/\s+/g, "").toLowerCase();
  if (/^-?\d+$/.test(t)) return { total: +t, rolls: [] };
  let total = 0; const rolls = [];
  for (const part of t.match(/[+-]?[^+-]+/g) || []) {
    const sign = part[0] === "-" ? -1 : 1, p = part.replace(/^[+-]/, "");
    const m = p.match(/^(\d*)d(\d+)$/);
    if (m) { const n = +(m[1] || 1); for (let i = 0; i < n; i++) { const r = rnd(+m[2]); rolls.push(r); total += sign * r; } }
    else if (/^\d+$/.test(p)) total += sign * +p;
  }
  return { total, rolls };
}

/* Lines are dealt from a shuffled deck, so none repeats until all have been used. */
const DECKS = {}, LAST = {};
export function deal(key, arr) {
  if (!arr || !arr.length) return "";
  if (!DECKS[key] || !DECKS[key].length) {
    const d = arr.map((_, i) => i);
    for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
    if (LAST[key] === d[d.length - 1] && d.length > 1) d.unshift(d.pop());
    DECKS[key] = d;
  }
  const i = DECKS[key].pop(); LAST[key] = i; return arr[i];
}

/* A value written out the same way every time, so two copies can be compared fairly.
   Empty lists and boxes are dropped on both sides, as the shared ledger drops them. */
export function canon(v) {
  const empty = x => x && typeof x === "object" && !Object.keys(x).length;
  const o = x => {
    if (Array.isArray(x)) return x.map(o).filter(y => y != null && !empty(y));
    if (x && typeof x === "object") {
      const ks = Object.keys(x).filter(k => k !== "_rev"); // revs are bookkeeping, not content
      // The shared ledger keeps a list as a box numbered 0, 1, 2...; read it back as a list.
      if (ks.length && ks.every(k => /^\d+$/.test(k))) return ks.sort((a, b) => a - b).map(k => o(x[k])).filter(y => y != null && !empty(y));
      const r = {}; for (const k of ks.sort()) { const y = o(x[k]); if (y != null && !empty(y)) r[k] = y; } return r;
    }
    return x;
  };
  return JSON.stringify(o(v === undefined ? null : v));
}
