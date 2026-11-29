/* Shells and the coins they come in. Values come from the rules file ([coins]),
   so a new denomination is one line there. A purse is { scallop: 12, whelk: 3, ... }. */
import { ruleSection } from "./text.js";
import { fmt } from "./util.js";

const DEFAULT = { scallop: 1, whelk: 10, cowrie: 100, abalone: 1000, conch: 10000, nautilus: 1000000 };
export function denominations() {
  const s = ruleSection("coins"); const out = [];
  for (const k in s) { const v = parseInt(String(s[k]).replace(/,/g, "")); if (v > 0) out.push({ id: k, value: v }); }
  if (!out.length) for (const k in DEFAULT) out.push({ id: k, value: DEFAULT[k] });
  return out.sort((a, b) => b.value - a.value);
}
const D = () => denominations();
export function total(purse) { let t = 0; for (const d of D()) t += (+(purse || {})[d.id] || 0) * d.value; return t; }
export function clean(purse) { const o = {}; for (const d of D()) { const n = Math.max(0, Math.floor(+(purse || {})[d.id] || 0)); if (n) o[d.id] = n; } return o; }
/* The fewest standard coins for an amount. */
export function standard(amount) { const o = {}; let r = Math.max(0, Math.round(amount)); for (const d of D()) { const n = Math.floor(r / d.value); if (n) { o[d.id] = n; r -= n * d.value; } } return o; }
export function add(a, b, sign = 1) { const o = {}; for (const d of D()) { const n = (+(a || {})[d.id] || 0) + sign * (+(b || {})[d.id] || 0); if (n) o[d.id] = n; } return o; }
export function shells(n) { return fmt(n) + " SH"; }
export function coinsText(purse) { const parts = []; for (const d of D()) { const n = (purse || {})[d.id]; if (n) parts.push(`${fmt(n)} ${d.id}${n === 1 ? "" : "s"}`); } return parts.length ? parts.join(", ") : "no coin"; }

/* Pay an amount out of a purse.
   Exact coins if the purse holds them; otherwise the smallest coin that covers what's left
   is broken and the change comes back in standard coins.
   Returns { ok, give, change, after } or { ok:false, short } */
export function pay(purse, amount) {
  amount = Math.round(amount);
  const have = clean(purse), t = total(have);
  if (amount <= 0) return { ok: true, give: {}, change: {}, after: have };
  if (t < amount) return { ok: false, short: amount - t };
  const ds = D();
  // Exact, largest coins first.
  let rem = amount; const give = {};
  for (const d of ds) { const n = Math.min(have[d.id] || 0, Math.floor(rem / d.value)); if (n) { give[d.id] = n; rem -= n * d.value; } }
  if (rem === 0) return { ok: true, give, change: {}, after: add(have, give, -1) };
  // Not exact: keep the smaller coins already counted, and break the smallest coin that covers the rest.
  for (let guard = 0; rem > 0 && guard < 50; guard++) {
    const left = add(have, give, -1);
    const cover = ds.slice().reverse().find(d => (left[d.id] || 0) > 0 && d.value >= rem);
    if (cover) { give[cover.id] = (give[cover.id] || 0) + 1; rem -= cover.value; break; }
    // Nothing big enough on its own: hand over the largest coin left and keep going.
    const big = ds.find(d => (left[d.id] || 0) > 0);
    if (!big) break;
    give[big.id] = (give[big.id] || 0) + 1; rem -= big.value;
  }
  // Coins handed over beyond the price may make some smaller ones unnecessary; take back what isn't needed.
  for (const d of ds.slice().reverse()) {
    while ((give[d.id] || 0) > 0 && total(give) - d.value >= amount) { give[d.id]--; if (!give[d.id]) delete give[d.id]; }
  }
  const change = standard(total(give) - amount);
  return { ok: true, give, change, after: add(add(have, give, -1), change) };
}

/* Split an amount evenly among n shares; what can't be split goes to the leftover. */
export function splitEven(amount, n) {
  if (n <= 0) return { each: 0, left: amount };
  const each = Math.floor(amount / n); return { each, left: amount - each * n };
}
