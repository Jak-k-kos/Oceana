/* Inventory, purses, chests, loot piles, debts and coin flows.
   data/purses/{id}   { coins:{scallop:..}, view:"coins"|"total" }   ids: "pc-<sheet>", "party", "chest-<place>"
   data/chests/{id}   { name, place|null }                           "party" travels with the party
   data/items/{id}    { name, qty, at:"pc:<id>"|"chest:<id>"|"pile:<id>", loc, worn, important,
                        magic, attune, charges, chargesMax, notes, unid, ammo, holds, bazaar, paid }
   data/piles/{id}    { name, place, revealed }                       loot piles (Keeper builds them)
   data/debts/{id}    { who, owed, amount, note, date, rate, every, paid }
   data/flows/{id}    { place|null, name, dir:"in"|"out", amount, every:"day"|"week"|"month", swing, paused, days }
   Coins live in purses; the group purse is the Party Chest's purse ("party"). */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, fmt, rnd, roll, toArr, sum, lc } from "../core/util.js";
import { say, ruleNum } from "../core/text.js";
import { ask, toast, confirmTwice, confirmBox, snark, fitFrame, tell } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go } from "../core/app.js";
import * as C from "../core/coins.js";
import { readSite, price, col, bazaarNameFor } from "../core/bazaar.js";
import { fmtDate, diffDays } from "../core/date.js";
import { entries, renderLog } from "../core/log.js";
import { places, place, peopleAt, linkedTo, personName, setCrewDress } from "./people.js";
import { wxOf, dressPenalty } from "./weather.js";

/* ---------------- Owners, purses, chests ---------------- */
export const sheets = () => store.all("sheets").filter(s => !s.archived).sort((a, b) => String(a.name).localeCompare(b.name));
export const purseId = at => at === "chest:party" ? "party" : at.startsWith("pc:") ? "pc-" + at.slice(3) : at.startsWith("chest:") ? "chest-" + at.slice(6) : null;
export const purse = id => store.get("purses/" + id) || { coins: {} };
export const purseTotal = id => C.total(purse(id).coins);
export function ownerName(at) {
  const [t, id] = at.split(":");
  if (t === "pc") return (store.get("sheets/" + id) || {}).name || "Someone";
  if (t === "chest") return id === "party" ? "the Party Chest" : `the chest at ${(place(id) || {}).name || "somewhere"}`;
  if (t === "pile") return (store.get("piles/" + id) || {}).name || "a loot pile";
  if (t === "foe") return (store.get("screen/foes/" + id) || {}).name || "a foe";
  if (t === "enc") return "the encounter's spoils";
  if (t === "card") return (store.get("cards/" + id) || {}).name || "a shipmate";
  if (t === "crew") {
    const p = store.get("people/" + id); if (p) return personName(Object.assign({ id }, p));
    const r = store.get("rows/" + id) || {}, ps = store.all("people").filter(x => x.row === id); return (ps.length === 1 ? personName(ps[0], r) : r.name) || "the crew";   // an old bag, kept by bunk row
  }
  return at;
}
const purseName = id => id === "party" ? "the Party Chest" : id.startsWith("pc-") ? ownerName("pc:" + id.slice(3)) : ownerName("chest:" + id.slice(6));
/* Log entries that would give away a hidden loot pile, or an unidentified thing's true name, are the Keeper's. */
const hiddenAt = at => { if (!at || !at.startsWith("pile:")) return false; const p = store.get("piles/" + at.slice(5)); return !!(p && !p.revealed); };
export const shownName = i => i.unid || i.name;
/* Whose purse a debt is paid from by default: the debtor's own, or the Party Chest for the party. */
const debtPurse = d => { const w = String(d.who || ""); const sh = sheets().find(s => s.id === w || s.name === w); return sh ? "pc-" + sh.id : "party"; };
export const itemsAt = at => store.all("items").filter(i => i.at === at).sort((a, b) => String(a.name).localeCompare(b.name));
export const LOCS = ["carried", "backpack", "stowed"];
/* Where a character keeps things: worn or in hand, their own backpack, or stowed (the ship's chest
   aboard, the inn chest ashore). Containers they own hold things too; see "Containers" below. */
export const LOC_NAME = { carried: "Carried (worn)", backpack: "Backpack", stowed: "Stowed" };
/* ---------------- The crew's sea bags ----------------
   Every crew member has a sea bag of their own: a named shipmate's goes with their card (card:<id>), so
   it follows them from ship to ship; a hired hand's with that hand (crew:<person id>). What they wear
   and wield from it is what they have on: weapons give a card its attacks, armor its AC, clothes their
   warmth in the cold. */
export const bagOf = p => !p || (p.link && p.link.type === "pc") ? null : p.link && p.link.type === "card" ? "card:" + p.link.id : "crew:" + p.id;
export const isCrewBag = at => /^(card|crew):/.test(at || "");
const wearer = at => /^(pc|card|crew):/.test(at || "");
const CREW_LOCS = ["carried", "backpack"], CREW_LOC_NAME = { carried: "Worn or wielded", backpack: "In the sea bag" };

/* Pay from a purse; if it's short, offer the Party Chest; else "not enough". Calls done(paidFrom) or nothing. */
export function payDialog(amount, fromPurse, what, done) {
  const res = C.pay(purse(fromPurse).coins, amount);
  const doPay = async (pid, r) => {
    const u = { ["purses/" + pid + "/coins"]: r.after };
    await store.commit(u, { label: "paying for " + what, log: { kind: "pay", text: say("inv.paid", { purse: cap1(purseName(pid)), amount: C.shells(amount), what, change: C.total(r.change) ? C.coinsText(r.change) : "", gave: C.coinsText(r.give) }), purse: pid } });
    done && done(pid);
  };
  if (res.ok) return doPay(fromPurse, res);
  if (fromPurse !== "party") {
    // Short: the purse gives all it has, and the Party Chest covers the rest.
    const own = C.total(purse(fromPurse).coins), rest = amount - own, pr = C.pay(purse("party").coins, rest);
    if (pr.ok) return confirmBox("Not Enough Coin", `${cap1(purseName(fromPurse))} has ${C.shells(own)}, ${C.shells(res.short)} short. Take the rest from the Party Chest?`, "Cover it from the Party Chest", async () => {
      await store.commit({ ["purses/" + fromPurse + "/coins"]: {}, ["purses/party/coins"]: pr.after }, { label: "paying for " + what, log: { kind: "pay", text: say("inv.paidCovered", { amount: C.shells(amount), what, own: C.shells(own), purse: purseName(fromPurse), rest: C.shells(rest) }), purse: fromPurse, purses: ["party"] } });
      done && done(fromPurse);
    });
  }
  toast(`Not enough coin: ${C.shells(res.short)} short.`);
}
const cap1 = s => s.charAt(0).toUpperCase() + s.slice(1);
export async function addCoins(pid, coins, why, logIt = true) {
  const after = C.add(purse(pid).coins, coins);
  await store.commit({ ["purses/" + pid + "/coins"]: after }, { label: why, log: logIt ? { kind: "coin", text: say("inv.coinsIn", { coins: C.coinsText(coins), total: C.shells(C.total(coins)), why, purse: purseName(pid) }), purse: pid } : null });
}

/* ---------------- The Bazaar catalog for buying ---------------- */
let CATALOG = null, PORT = null, MODS = [], DOUBLE = [];
/* The Gunsmith's table: each mod with its price, what it fits and what it does. A second little
   table prices the double barrel by the gun. */
function readMods(t) {
  const pc = col(t.head, /^price$/), fc = col(t.head, /^fits$/i), ec = col(t.head, /^effect$/i);
  if (fc >= 0) { for (const r of t.rows) if (r[0]) MODS.push({ name: r[0].replace(/\*+/g, ""), price: price(r[pc]), fits: fc >= 0 ? r[fc] : "", effect: ec >= 0 ? r[ec] : "" }); return; }
  if (pc >= 0) for (const r of t.rows) if (r[0] && !isNaN(price(r[pc]))) DOUBLE.push({ guns: r[0], price: price(r[pc]), mod: t.head[0] });
}
export const gunMods = () => MODS;
/* Which mods fit a gun: "Any firearm", "Any without scatter", or a list of guns by name. */
export function modsFor(gunName, props) {
  const n = String(gunName).toLowerCase(), p = String(props || "").toLowerCase();
  const nameHit = list => String(list).toLowerCase().split(/,|\band\b/).map(x => x.trim().replace(/ gun$/, "")).filter(Boolean).some(x => n.includes(x));
  return MODS.filter(m => {
    const f = String(m.fits || "").toLowerCase().trim();
    if (/^any/.test(f)) { const w = f.match(/without (.+)$/); return !w || !p.includes(w[1].trim()); }
    return nameHit(f);
  }).map(m => {
    if (!isNaN(m.price)) return m;
    const d = DOUBLE.find(x => String(x.mod).toLowerCase() === m.name.toLowerCase() && nameHit(x.guns)) || DOUBLE.find(x => nameHit(x.guns));
    return d ? Object.assign({}, m, { price: d.price }) : null;
  }).filter(Boolean);
}
/* The columns that say how an item behaves (read into the catalog, never into its note). */
const TRAIT_COL = /^(size|when soaked|slot|warmth|protection|holds|tags)$/i;
const WORDN = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100 };
const numWord = w => /^\d+$/.test(w) ? +w : WORDN[lc(w)] || null;
/* What a container's Holds says: a number is a limit, no number is none; the words say what fits. */
export function parseHolds(t) {
  t = lc(String(t || "").replace(/\*+/g, "")).trim(); if (!t || t === "-") return null;
  const m = t.match(/\b(\d+)\b/), n = m ? +m[1] : null;
  const kind = /\bbig\b/.test(t) ? "big" : /\bsmall\b/.test(t) ? "small" : /sheet|paper|letter|parchment|map|scroll|chart/.test(t) ? "papers"
    : /vial|potion|draught|bottle/.test(t) ? "vials" : /valuable|gem|jewel|coin/.test(t) ? "valuables" : /spice|herb|powder|component/.test(t) ? "components"
    : /arrow|bolt|bullet|needle|ball|shot|round/.test(t) ? "ammo" : "any";
  return { n, kind, text: t };
}
const SLOTS = ["head", "hands", "body", "outer", "over", "accessory"];
/* One row's traits, by the column names the Bazaar uses. */
function traitsOf(head, r) {
  const v = re => { const k = head.findIndex(h => re.test(String(h).trim())); return k < 0 ? "" : lc(String(r[k] || "").replace(/\*+/g, "")).trim(); };
  const o = {}, sz = v(/^size$/), so = v(/^when soaked$/), sl = v(/^slot$/), wa = v(/^warmth$/), pr = v(/^protection$/), ho = v(/^holds$/), tg = v(/^tags$/);
  if (/big/.test(sz)) o.size = "big"; else if (/small/.test(sz)) o.size = "small";
  if (/ruin/.test(so)) o.soak = "ruined"; else if (/wet/.test(so)) o.soak = "wet"; else if (/fine/.test(so)) o.soak = "fine";
  if (sl) { const ss = sl.split(/[,\/&]+|\band\b/).map(x => x.trim()).filter(x => SLOTS.includes(x)); if (ss.length) o.slot = ss; }
  if (/cold/.test(wa)) o.warmth = "cold"; else if (/warm/.test(wa)) o.warmth = "warm";
  if (/proof/.test(pr)) o.prot = "proof"; else if (/resist/.test(pr)) o.prot = "resist"; else if (pr) o.prot = "none";
  const h = parseHolds(ho); if (h && h.kind !== "ammo") o.holds = h;
  if (tg) o.tags = tg.split(/[,;]+/).map(x => x.trim()).filter(Boolean);
  return o;
}
let BAGS_IN_USE = 1;
export const bagsInUse = () => BAGS_IN_USE;
/* A row of Arms and Armor said in full, every column by its name: a weapon's damage and properties,
   armor's AC, Stealth, Swimming, Strength, and the time to don and to doff it. */
function armsNote(head, r, pc, wc) {
  const out = [];
  head.forEach((h, i) => {
    if (!i || i === pc || i === wc || TRAIT_COL.test(String(h).trim())) return;
    const v = String(r[i] == null ? "" : r[i]).replace(/\*+/g, "").trim(); if (!v || v === "-") return;
    const H = String(h).replace(/\*+/g, "").trim();
    if (/^(damage|properties|effect|range)$/i.test(H)) out.push(/^damage$/i.test(H) ? v : `${H}: ${v}`);
    else if (/^ac$/i.test(H)) out.push(`AC ${v}`);
    else out.push(`${H} ${v}`);
  });
  return out.join("; ");
}
export async function loadCatalog() {
  try {
    const site = await readSite({ only: ["store", "arms", "apothecary", "clothier", "port"] });
    const out = []; MODS = []; DOUBLE = [];
    for (const k of ["store", "arms", "apothecary", "clothier"]) {
      const pg = site.pages[k]; if (!pg) continue;
      for (const t of pg.tables) {
        if (/gunsmith/i.test(t.h1 || "")) { readMods(t); continue; }   // mods are fitted to guns, never carried
        if (/services/i.test(t.h1 || "")) continue;                   // services are paid for, not carried
        const pc = col(t.head, /^price$/); if (pc < 0) continue;
        const wc = col(t.head, /^(weight|wt\.?|lbs?\.?)$/i), nc0 = col(t.head, /^notes?$/);
        // The notes: a Notes column, or else the last column that isn't the price or one of the traits
        let nc = nc0; if (nc < 0) for (let k = t.head.length - 1; k > 0; k--) if (k !== pc && k !== wc && !TRAIT_COL.test(String(t.head[k]).trim())) { nc = k; break; }
        for (const r of t.rows) { const p = price(r[pc]); if (!r[0] || isNaN(p)) continue; const wt = wc >= 0 ? parseFloat(String(r[wc]).replace(/[^\d.\/]/g, "")) : NaN; out.push({ name: r[0].replace(/\*+/g, ""), price: p, wt: isNaN(wt) ? null : wt, shop: pg.title, section: t.h1, note: k === "arms" ? armsNote(t.head, r, pc, wc) : (nc >= 0 ? r[nc] || "" : ""), ammo: /^ammunition$/i.test(t.h1), arms: /arms and armor/i.test(pg.title), clothing: k === "clothier" || /^clothing$/i.test(t.h1 || ""), ...traitsOf(t.head, r) }); }
      }
    }
    // Armor says what it is ("Leather" on the page is "Leather armor" in a pack); Breastplate, Chain mail and the like already do
    for (const c of out) if (/^armou?r$/i.test(c.section || "") && !/armou?r|mail|shirt|breastplate|half plate|shield/i.test(c.name)) { c.page = c.name; c.name = c.name + " armor"; }
    // A single round of any ammunition, priced at its pack's share rounded up to the next scallop
    for (const c of out.slice()) { const k = packCount(c.name); if (c.ammo && k > 1 && ammoKind(c.name)) out.push(Object.assign({}, c, { name: c.name.replace(/\(\d+\)\s*$/, "(1)"), price: Math.ceil(c.price / k), single: true })); }
    const cont = ((site.pages.store || {}).tables || []).find(t => /^containers$/i.test(t.h1 || ""));
    const said = cont ? cont.after.join(" ") : ""; const bm = said.match(/only (\w+) protective bags?/i); BAGS_IN_USE = bm ? numWord(bm[1]) || 1 : 1;
    CATALOG = out.map(c => Object.assign(c, { gun: /^firearms?$/i.test(c.section || "") }));
    BLOCKS = []; for (const k of ["store", "arms", "apothecary"]) if (site.pages[k]) BLOCKS.push(...(site.pages[k].sections || site.pages[k].blocks || []));
    const pg = site.pages.port; PORT = [];
    if (pg) for (const t of pg.tables) {
      const pc = col(t.head, /^price$/); const fx = col(t.head, /^effects?$/);
      for (const r of t.rows) { const p = price(r[pc >= 0 ? pc : 1]); if (!r[0] || isNaN(p)) continue; PORT.push({ name: r[0], price: p, section: t.h1, effect: fx >= 0 ? r[fx] : "" }); }
    }
  } catch (e) { CATALOG = CATALOG || []; PORT = PORT || []; }
}
export const catalog = () => CATALOG || [];
export const portRows = () => PORT || [];
let BLOCKS = [];
/* What a remedy does when it's used on a character: the Bazaar's Effect, or its own write-up
   where the table says "See below.", with how long it lasts. Nothing for what is done at once. */
export function useEffect(c) {
  if (!c || !/healing|disease and poison|draughts and tinctures|folk remedies|behind the counter/i.test(c.section || "")) return null;
  let text = String(c.note || "").trim();
  if (/^see below/i.test(text)) { const b = BLOCKS.find(x => lc(x.name) === lc(c.name)); text = b ? b.lines.join(" ") : text; }
  if (!text) return null;
  const draught = /draught|tincture|tonic|elixir|potion/i.test(c.name);
  const m = text.match(/\b(?:for|lasts)\s+(?:the next\s+)?(\d+|one|an?)\s+(rounds?|minutes?|hours?|days?)/i);
  let until = "";
  if (m && /day/i.test(m[2])) until = "dawn";
  else if (m) until = (/^(one|an?)$/i.test(m[1]) ? "1" : m[1]) + " " + m[2].toLowerCase();
  else if (/short rest/i.test(text) && /when you spend hit dice/i.test(text)) until = "short";
  else if (/^(removes|ends|cures|as an action, pack|neutralizes|you regain|regain)/i.test(text)) return { now: true, text, draught };
  return { name: c.name, text, until, draught, ends: /ends every draught and tincture/i.test(text) };
}
/* The Bazaar's row for a name (its own name, or Aurora's through the aliases list) */
export function catalogMatch(name) {
  const norm = x => String(x || "").toLowerCase().replace(/[\u2018\u2019']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const alias = bazaarNameFor(name);
  const keys = [norm(alias || name), norm(name), norm(name).replace(/s$/, "")];
  for (const k of keys) { const hit = catalog().find(c => norm(c.name) === k || norm(c.name).replace(/s$/, "") === k); if (hit) return hit; }
  // The Bazaar's own way of writing a name: "Arrows (20)", "Quiver (holds 20 arrows)", armor listed as plain "Leather"
  const bare = x => norm(String(x || "").replace(/\s*\([^)]*\)\s*$/, "")), plainArmor = k => k.replace(/\s+armou?r$/, "");
  for (const k of keys) { const hit = catalog().find(c => bare(c.name) === k || bare(c.name).replace(/s$/, "") === k); if (hit) return hit; }
  for (const k of keys.map(plainArmor)) { if (!k) continue; const hit = catalog().find(c => /armou?r/i.test(c.section || c.cat || "") && (plainArmor(norm(c.name)) === k || plainArmor(bare(c.name)) === k)); if (hit) return hit; }
  return null;
}
/* Containers and what they hold, for ready ammunition. */
// A container holds what its name says ("Sling pouch (holds 40 sling bullets)"), or its usual count
export const capOf = (name, cont) => +(String(name || "").match(/holds\s+(\d+)/i) || [])[1] || (cont || {}).cap || 20;
// Every kind of ammunition has its own worn container: arrows a quiver, bolts a case, balls and
// scattershot a shot bag, sling bullets a sling pouch, blowgun needles a needle case.
export const CONTAINERS = [{ re: /^quiver/i, holds: "arrow", cap: 20 }, { re: /^bolt case/i, holds: "bolt", cap: 20 }, { re: /^shot bag/i, holds: "gun", cap: 20 },
  { re: /^(sling|bullet) pouch/i, holds: "sling", cap: 20 }, { re: /^needle case/i, holds: "needle", cap: 50 }];
/* A shot bag holds balls or scattershot, one kind at a time: whichever goes in first, until it's empty.
   (A bag from before scattershot was counted apart says holds "ball", and is read as a bag of balls.) */
const GUN_KINDS = ["ball", "shot"];
export const bagLoad = c => (c.holds === "gun" || c.holds === "ball") ? ((c.ready || 0) > 0 ? (c.load || "ball") : null) : c.holds;
export const takes = (c, kind) => c.holds === kind || ((c.holds === "gun" || c.holds === "ball") && GUN_KINDS.includes(kind) && (!bagLoad(c) || bagLoad(c) === kind));
/* Containers for a kind: those already holding it first, then empty ones. */
/* Containers for a kind: those already holding it; only when none does, one empty bag. So a second
   shot bag stays free for the other kind, and extra rounds go to spare. */
export const contsFor = (list, kind) => {
  const all = list.filter(c => takes(c, kind)), mine = all.filter(c => bagLoad(c) === kind);
  if (mine.length || !GUN_KINDS.includes(kind)) return all.filter(c => bagLoad(c) === kind || c.holds === kind);
  return all.slice(0, 1);
};
export const SPARE_NAMES = { arrow: "Arrows (spare)", bolt: "Crossbow bolts (spare)", ball: "Balls and powder (spare)", shot: "Scattershot and powder (spare)", needle: "Blowgun needles (spare)", sling: "Sling bullets (spare)" };
export const AMMO_WORDS = { arrow: "arrows", bolt: "bolts", ball: "rounds of ball and powder", shot: "rounds of scattershot and powder", needle: "needles", sling: "sling bullets" };
/* What kind of ammunition a name is, if it is ammunition at all (a quiver, a ballista or a bag of
   ball bearings is not). */
export const ammoKind = name => {
  const n = String(name || "").toLowerCase().replace(/\s*\((?:\d+|spare)\)\s*$/, "").trim();
  if (CONTAINERS.some(c => c.re.test(n))) return null;
  if (/^(\+\d\s+)?arrows?\b/.test(n)) return "arrow";
  if (/^(\+\d\s+)?(crossbow\s+)?bolts?\b/.test(n)) return "bolt";
  if (/^(blowgun\s+)?needles?\b/.test(n)) return "needle";
  if (/^sling\s+bullets?\b/.test(n)) return "sling";
  if (/^(scattershot|shot)(\s+and\s+powder)?$/.test(n)) return "shot";
  if (/^balls?(\s+and\s+powder)?$|^(lead|musket|pistol)\s+balls?\b/.test(n)) return "ball";
  return null;
};
/* "Arrows (20)" bought once is 20 arrows. */
export const packCount = name => { const m = String(name).match(/\((\d+)\)\s*$/); return m ? +m[1] : 1; };

/* What the Bazaar and the rules index say about an item: weight each, notes, charges. */
export async function itemFacts(name) {
  const n = String(name || "").trim(); if (!n) return null;
  const c = catalogMatch(n), pack = packCount(n), bare = n.replace(/\s*\(\d+\)\s*$/, "");
  let aur = null; try { aur = await (await import("./index/index.js")).quietItem(bare); } catch (e) { }
  const note = c && c.note ? String(c.note) : "";
  const ch = note.match(/(\d+)\s+(uses|charges)\b/i);
  let weight = c && c.wt != null ? c.wt : aur && aur.wt != null ? +aur.wt : null;
  if (weight != null && pack > 1 && aur && /\(\d+\)/.test(aur.n || "")) weight = Math.round(weight / pack * 1000) / 1000;
  return { name: c ? c.name : n, weight, notes: note, charges: ch ? +ch[1] : null, ammo: ammoKind(n), pack, cont: CONTAINERS.find(x => x.re.test(n)) || null, found: !!(c || aur), gun: !!(c && c.gun) };
}
/* Put ammunition in: fill a container's ready count first, the rest goes to spare. */
export function stowAmmo(at, kind, n, u) {
  const conts = contsFor(itemsAt(at), kind);
  for (const c of conts) { const room = (c.cap || 20) - (c.ready || 0); const put = Math.min(room, n); if (put > 0) { u["items/" + c.id + "/ready"] = (c.ready || 0) + put; if (c.holds === "gun" || c.holds === "ball") u["items/" + c.id + "/load"] = kind; n -= put; } }
  return n; // left over, for spare
}

/* Everyone starts in a set of common clothes, worn. Returns the update (or adds to one given). */
export const CLOTHES_RE = /\b(clothes|slops|uniform|vestments|robes?|costume|dress|sweater|shirt)\b/i;
export function startingClothes(sheetId, u = {}) {
  u["items/" + uid("i")] = { name: "Common clothes", qty: 1, at: "pc:" + sheetId, loc: "carried", worn: true, wk: "wear", size: "big", bazaar: (catalogMatch("Common clothes") || {}).name || null, notes: "" };
  return u;
}
/* The Keeper's "Give everyone clothes": a worn set of common clothes for every character wearing none. */
export async function clothesForAll() {
  const u = {}, given = [];
  for (const sh of sheets()) { if (itemsAt("pc:" + sh.id).some(i => i.worn && CLOTHES_RE.test(i.name))) continue; startingClothes(sh.id, u); given.push(sh.name); }
  if (!given.length) return toast("Everyone is already dressed.");
  await store.commit(u, { label: "clothes for everyone", log: { kind: "item", text: `Common clothes for ${given.join(", ")}, put on.` } });
  toast(`Dressed ${given.length}: ${given.join(", ")}.`);
}
/* How well something is kept from the water: the best protection of the containers around it. */
const RANK = { none: 0, resist: 1, proof: 2 };
function shelter(i) { let best = 0, k = i, d = 0; while (k && k.in && d++ < 4) { k = item(k.in); if (k) best = Math.max(best, RANK[protOf(k)] || 0); } return best; }
/* Is the outermost layer they wear waterproof? (Over, or Outer if nothing is Over.) */
export function outerProof(at) {
  const worn = itemsAt(at).filter(i => i.worn && !i.ruined && isClothing(i)), over = worn.filter(i => slotsOf(i).includes("over")), outer = worn.filter(i => slotsOf(i).includes("outer"));
  const top = over.length ? over : outer;
  return top.some(i => [].concat(i.tags || rowOf(i).tags || []).some(t => /waterproof/i.test(t)) || /oilskin coat|poncho|rain cape|waxed canvas cape|sealskin coat/i.test(i.name || ""));
}
/* What a soaking reaches. Levels: "spray" (rain and spray), "heavy" (heavy rain: what would be ruined
   is), "under" (going under). On a person: worn things and pockets (unless the outermost layer is
   waterproof, which doesn't help under water), and the backpack, where protective containers keep
   their contents dry: water-resistant from rain and spray, waterproof from everything. */
export function reached(at, level) {
  const need = level === "under" ? 2 : 1, cover = level !== "under" && outerProof(at);
  return itemsAt(at).filter(i => {
    const loc = i.loc || homeLoc(i); if (loc === "stowed") return false;
    if (shelter(i) >= need) return false;
    // A waterproof coat keeps your pockets dry, but not a gun in your hands: that needs sure-fire or a rain lock
    if (cover && loc === "carried" && !i.in && !gunOf(i)) return false;
    return true;
  });
}
/* Stowed things in a chest that took water: a struck hull or a flooded inn is "spray", a swamped hold
   or a swept-away inn is "under". */
export function reachedStowed(at, level) { const need = level === "under" ? 2 : 1; return itemsAt(at).filter(i => i.loc === "stowed" && shelter(i) < need); }
export const SOAK_WHY = { spray: "caught in the rain and spray", heavy: "soaked by heavy rain", under: "soaked through" };
export async function soakPeople(ids, level, stowed = false) {
  if (level === "rain") level = "spray"; if (level === "soak") level = "under";
  let any = false;
  if (!stowed && level !== "under") await wetCrewGuns(ids.map(sid => (linkedTo("pc", sid) || {}).place).filter(Boolean));
  for (const sid of ids) {
    const at = "pc:" + sid, list = stowed ? reachedStowed(at, level) : reached(at, level);
    if (!list.length) continue;
    const r = await soakItems(list, stowed ? (level === "under" ? "the chest went under" : "water got into the chest") : SOAK_WHY[level], {}, level, true);
    if (r && (r.wet.length || r.ruined.length)) any = true;
  }
  if (!any) toast("Nothing there minds the water.");
}
/* ---------------- Pages ---------------- */
function invHome(arg, el) {
  const pcs = sheets();
  const pc = s => `<div class="drow"><div class="row" style="justify-content:space-between"><a class="dhead" href="#/inv/pc:${esc(s.id)}">${esc(s.name)}</a><span class="tag">${C.shells(purseTotal("pc-" + s.id))} &middot; ${itemsAt("pc:" + s.id).length} items</span></div></div>`;
  const chest = (id, name) => `<div class="drow"><div class="row" style="justify-content:space-between"><a class="dhead" href="#/inv/chest:${esc(id)}">${esc(name)}</a><span class="tag">${C.shells(purseTotal(id === "party" ? "party" : "chest-" + id))} &middot; ${itemsAt("chest:" + id).length} items</span></div></div>`;
  const piles = store.all("piles").filter(p => p.revealed || isKeeper());
  el.innerHTML = `<div class="card"><h2>Inventories</h2><p class="sub">Purses, packs and chests.</p>
    <h3 class="sub3">The Party</h3><div class="dlist">${pcs.map(pc).join("") || `<p class="note">No characters yet.</p>`}</div>
    <div class="row"><button id="addPc" class="sm">Add a character</button></div>
    ${crewBags().length ? `<h3 class="sub3">The Crew's Sea Bags</h3><div class="dlist">${crewBags().map(([k, n]) => `<div class="drow"><a class="dhead" href="#/inv/${esc(k)}">${esc(n.replace(/^Sea bag: /, ""))}</a> <span class="tag">${itemsAt(k).length} items</span></div>`).join("")}</div>` : ""}
    <h3 class="sub3">Chests</h3><div class="dlist">${chest("party", "The Party Chest (the group purse)")}${places().filter(p => p.kind !== "ashore").map(p => chest(p.id, "Chest at " + p.name)).join("")}</div>
    <h3 class="sub3">Loot</h3><div class="dlist">${piles.map(p => `<div class="drow"><a class="dhead" href="#/inv/pile:${esc(p.id)}">${esc(p.name)}</a> <span class="tag">${esc((place(p.place) || {}).name || "")}${p.revealed ? "" : " &middot; hidden"}</span></div>`).join("") || `<p class="note">Nothing to loot.</p>`}</div>
    ${isKeeper() ? `<div class="row"><button id="newPile" class="sm">Make a loot pile</button></div>` : ""}
    <div class="row" style="margin-top:12px"><button id="toDebts">Debts</button><button id="toFlows">Coin flows and costs</button><button id="toPort">Port of Call</button></div></div>`;
  $("addPc").onclick = () => ask(`<h2>A New Character</h2><p class="sub">Their full sheet comes with the character sheets; for now, a name for their purse and pack.</p><div class="grid"><label>Name</label><input type="text" name="n" required></div>`, async fd => {
    const id = String(fd.get("n")).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || uid("pc");
    await store.commit(startingClothes(id, { ["sheets/" + id]: { name: String(fd.get("n")).trim() } }), { label: "adding a character" }); go("inv", "pc:" + id);
  }, "Add");
  if ($("newPile")) $("newPile").onclick = () => ask(`<h2>A Loot Pile</h2><p class="sub">Hidden from the players until you tick Revealed.</p><div class="grid"><label>Name</label><input type="text" name="n" placeholder="Captain's cabin" required><label>At</label><select name="p">${places().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}<option value="">Somewhere else</option></select></div>`, async fd => {
    const id = uid("l"); await store.commit({ ["piles/" + id]: { name: String(fd.get("n")).trim(), place: fd.get("p") || null, revealed: false } }, { label: "making a loot pile", log: { kind: "pile", keeperOnly: true, text: say("inv.pileMade", { pile: fd.get("n") }), keeperOnly: true } }); go("inv", "pile:" + id);
  }, "Make it");
  $("toDebts").onclick = () => go("debts"); $("toFlows").onclick = () => go("flows"); $("toPort").onclick = () => go("port");
}

/* What putting an item on means: armor, shields and quivers are worn; weapons are wielded. An
   item can be set by hand (Wear / Wield / neither); ammunition is never worn or wielded. */
/* The Bazaar row an item came from (its traits ride along on it). */
const rowOf = i => catalogMatch(i.bazaar || String(i.name || "").replace(/^\(ruined\)\s*/, "").replace(/\s*\+\d+$/, "")) || {};
/* Clothing: by the slot its row gives, or by its name. */
export function isClothing(i) { const c = rowOf(i); return !!(i.slot || c.slot || c.clothing || CLOTHES_RE.test(i.name || "") || /\b(coat|cloak|cape|poncho|hat|cap|hood|gloves|mittens|gauntlets|scarf|knits|furs|leathers|parka|mantle|tabard|fatigues|gown|suit)\b/i.test(i.name || "")); }
export function slotsOf(i) {
  if (i.slot) return [].concat(i.slot);
  const c = rowOf(i); if (c.slot) return c.slot;
  const n = String(i.name || "");
  if (/poncho|rain cape|oilskin coat|waxed canvas cape|straw rain/i.test(n)) return ["over"];
  if (/\b(coat|cloak|cape|mantle|tabard|parka|greatcoat)\b/i.test(n)) return /hood/i.test(n) ? ["outer", "head"] : ["outer"];
  if (/\b(hat|cap|hood|helm|scarf|tricorn)\b/i.test(n)) return ["head"];
  if (/\b(gloves|mittens|gauntlets)\b/i.test(n)) return ["hands"];
  if (CLOTHES_RE.test(n) || /\b(knits|furs|leathers|fatigues|gown|suit|garb)\b/i.test(n)) return ["body"];
  if (/\b(ring|necklace|earrings?|pendant|chain|pin|sash|baldric|money belt|cleats|apron|collar)\b/i.test(n)) return ["accessory"];
  return [];
}
export const warmthOf = i => i.warmth === "none" ? null : i.warmth || rowOf(i).warmth || null;
function wearKind(i) {
  if (i.wk !== undefined && i.wk !== null) return i.wk || null;
  if (i.slot || rowOf(i).slot) return "wear";
  if (i.holds) return "wear";
  if (i.spare || i.ration || ammoKind(i.name) || /\b(arrows?|bolts?|bullets?|needles?)\b/i.test(i.name)) return null;
  const c = catalogMatch(i.bazaar || String(i.name).replace(/\s*\+\d+$/, "")) || {}, sec = String(c.section || "");
  if (/ammunition/i.test(sec)) return null;
  if (/armou?r|shield/i.test(sec) || /\b(armou?r|shield|mail|breastplate|half plate|splint|plate)\b/i.test(i.name) || i.ac) return "wear";
  if (/clothing/i.test(sec) || /\b(clothes|slops|coat|cloak|cape|hat|cap|hood|boots|gloves|mittens|sweater|vestments|uniform|costume|robes?|dress|poncho)\b/i.test(i.name)) return "wear";
  if (c.arms && !/thrown gear/i.test(sec)) return "wield";
  if (/\b(dagger|sword|cutlass|axe|bow|crossbow|mace|spear|club|staff|hammer|pistol|musket|blunderbuss|rapier|scimitar|trident|whip|sling|javelin|flail|pike|halberd|glaive|lance|sickle|maul|morningstar|harpoon)\b/i.test(i.name)) return "wield";
  return null;
}
/* Big or small, for the oilskin bag: set by hand, or guessed from what it is. */
const SMALL_RE = /\b(arrows?|bolts?|bullets?|needles?|balls?|scattershot|letters?|paper|parchment|ink|pen|potions?|vials?|draughts?|tinctures?|tonics?|elixirs?|rings?|amulets?|necklaces?|earrings?|pendants?|tokens?|holy symbol|pouch|dice|cards|pipe|tobacco|snuff|cigars?|candles?|chalk|whistles?|keys?|coins?|gems?|pearls?|compass|sealing wax|soap|flasks?|bottles?|rations?|salts|powder|oil|drops|pills|wax|charm|trinket|locket|brooch|pin|comb|mirror)\b/i;
export function sizeOf(i) {
  if (i.size) return i.size;
  if (rowOf(i).size) return rowOf(i).size;
  // Pouches, cases, tubes, boxes and bottles that hold small things are small themselves
  const h = !i.holds && holdsOf(i); if (h && ["papers", "vials", "valuables", "components", "small"].includes(h.kind)) return "small";
  if (i.spare || i.ration || i.letter || ammoKind(i.name)) return "small";
  const c = catalogMatch(i.bazaar || i.name) || {}, sec = String(c.section || "");
  if (/ammunition|draughts|tinctures|remedies|healing|poison/i.test(sec)) return "small";
  if (/armou?r|weapons|firearms|tools|instruments|clothing|containers|sea gear/i.test(sec) && !SMALL_RE.test(i.name)) return "big";
  if (c.arms) return "big";
  // Found valuables (a ruby, a gold ring, a pearl necklace) are small; a silver sword is not
  if (fitsKind(i, "valuables") && !/\b(sword|blade|dagger|axe|mace|spear|mail|plate|armou?r|shield|bow|pistol|musket|gun|statue|chest|candelabra|plate)\b/i.test(i.name || "")) return "small";
  return SMALL_RE.test(i.name) ? "small" : "big";
}
/* What a soaking does to it: "fine", "wet" (unusable until it dries) or "ruined". */
export const SOAK_NAME = { fine: "Fine", wet: "Wet until dry", ruined: "Ruined" };
/* The row's chip says what a soaking would do, never that it has: a ruined thing has its own chip. */
const SOAK_CHIP = { fine: "fine if soaked", wet: "wet if soaked", ruined: "ruins if soaked" };
export function soakOf(i) {
  if (i.soak) return i.soak;
  const n = String(i.name || ""), row = rowOf(i);
  // Clothes never get wet; finery is ruined, and only by going under (see soakItems)
  if (isClothing(i) && !i.holds) return row.soak === "ruined" || /silk|velvet|lace|court|gown|feathered|kid gloves/i.test(n) ? "ruined" : "fine";
  if (row.soak) return row.soak;
  if (i.magic || i.attune) return "fine";
  if (/oilskin|sealskin|waterproof/i.test(n)) return "fine";
  if (i.spare === "ball" || i.spare === "shot") return "ruined";
  if (i.ration === "food" || i.letter) return "ruined";
  if (/spellbook/i.test(n)) return "wet";
  if (/\b(paper|parchment|letters?|books?|logbook|maps?|scrolls?|charts?|tobacco|snuff|cigars?|playing cards)\b/i.test(n)) return "ruined";
  const c = catalogMatch(i.bazaar || String(n).replace(/\s*\+\d+$/, "")) || {};
  if (c.gun && !/sure-fire/i.test(c.note || "") && !/rain lock/i.test(i.mod || "")) return "wet";
  if (/(navigator|cartographer|calligrapher|painter|disguise|forgery|herbalism|poisoner)'?s?\b/i.test(n)) return "wet";
  if (/\b(drum|fiddle|lute|hurdy-gurdy|squeezebox|pan flute|clothes|slops|coat|cloak|cape|costume|blanket|bedroll|hammock|tinderbox|torch(es)?|boots|hat|cap|hood|gloves|mittens|sweater|shirt|trousers|robes?|vestments|uniform|tent|dress)\b/i.test(n)) return "wet";
  return "fine";
}
/* What gets used up (and so can be "used one" of): charges, rations, rounds, remedies, the Apothecary's
   wares, and the plainly spent: torches, candles, oil, bombs and the like. A cutlass is not. */
function consumable(i) {
  if (i.chargesMax || i.ration || i.spare || i.letter || ammoKind(i.name) || /waterskin/i.test(i.name || "")) return true;
  const c = catalogMatch(i.bazaar || i.name);
  if (c && (useEffect(c) || /apothecary/i.test(c.shop || "") || /thrown gear|games and smokes/i.test(c.section || ""))) return true;
  return /\b(potions?|draughts?|tinctures?|tonics?|elixirs?|salves?|oil|torch(es)?|candles?|chalk|caltrops|ball bearings|slush pot|bombs?|flares?|soap|tobacco|cigars?|snuff|ink|paper|parchment|sealing wax|pitons?|rations?|antitoxin|powder|salts|drops|pills)\b/i.test(i.name);
}
/* ---------------- Containers: things kept inside other things ----------------
   Everyone has a backpack of their own (the "Backpack" place) and needn't buy one. Any container
   they own can hold things too (item.in = the container's id); what's inside goes where it goes.
   Small containers (pouches, cases, tubes, boxes) fit in a backpack or a protective bag; big ones
   never go inside anything, except that a protective bag can line a backpack. A number in a
   container's Holds is a limit; none means no limit. Only so many protective bags (the Bazaar's
   Containers note says how many) can be in use on a person at once; the ship's chest takes any. */
const CONTAINER_RE = /\b(bags?|backpack|pack|sack|pouch(es)?|case|tube|chest|box|crate|barrel|cask|quiver|bandolier|basket|satchel|haversack|purse|trunk)\b/i;
export function holdsOf(i) {
  if (!i || i.holds) return null;   // quivers, bolt cases and shot bags keep their own rounds
  const r = rowOf(i); if (r.holds) return r.holds;
  const n = lc(String(i.name || "").replace(/^\(ruined\)\s*/, ""));
  if (/oilskin bag/.test(n)) return { n: 4, kind: "big" };
  if (/blackjack/.test(n)) return { n: 3, kind: "big" };
  if (/spice case|component pouch/.test(n)) return { n: null, kind: "components" };
  if (/coin purse|^purse$/.test(n)) return { n: null, kind: "valuables" };
  if (/dispatch box/.test(n)) return { n: 30, kind: "papers" };
  if (/scroll case|map case|map or scroll|brass tube|scroll tube/.test(n)) return { n: 10, kind: "papers" };
  if (/wax-sealed bottle|sealed bottle/.test(n)) return { n: 1, kind: "papers" };
  if (/vial case/.test(n)) return { n: 10, kind: "vials" };
  if (/\bpouch\b/.test(n)) return { n: 20, kind: "small" };
  if (/\b(backpack|pack|sack|haversack|satchel|basket|chest|crate|trunk|sea bag|kit bag)\b/.test(n)) return { n: null, kind: "any" };
  return null;
}
export const isContainer = i => !!(i && (i.holds || holdsOf(i) || (i.cont && CONTAINER_RE.test(i.name || ""))));
/* How well it keeps water out: "none", "resist" (rain and spray) or "proof" (going under too). */
export function protOf(i) {
  if (i.prot) return i.prot; const r = rowOf(i); if (r.prot) return r.prot;
  const n = lc(i.name || "");
  if (/blackjack|dispatch box|brass tube|wax-sealed|sealed bottle/.test(n)) return "proof";
  if (/oilskin|scroll case|map case|map or scroll|shot bag|sea chest/.test(n)) return "resist";
  return "none";
}
export const isProtBag = i => !!i && /oilskin bag|blackjack/i.test(i.name || "") || (!!i && protOf(i) !== "none" && (holdsOf(i) || {}).kind === "big");
const smallCont = i => isContainer(i) && sizeOf(i) === "small";
const bigCont = i => isContainer(i) && !smallCont(i);
const personal = loc => !loc || loc === "carried" || loc === "backpack";
const item = id => { const x = store.get("items/" + id); return x ? Object.assign({ id }, x) : null; };
export const inside = c => store.all("items").filter(x => x.in && x.in === c.id);
/* Everything inside it, and inside what's inside it. */
export function contentsOf(c) { const out = []; const walk = k => { for (const x of inside(k)) { out.push(x); walk(x); } }; walk(c); return out; }
const KIND_SAY = { big: "", small: "small things", papers: "papers, letters, maps and scrolls", vials: "vials and bottles of draughts", valuables: "valuables: gems, jewelry and coin", components: "small things: spices, herbs, powders and components" };
function fitsKind(i, kind) {
  const n = lc(i.name || "");
  if (kind === "big" || kind === "any") return true;
  if (kind === "small") return sizeOf(i) === "small";
  if (kind === "papers") return !!i.letter || /\b(letters?|paper|parchment|maps?|scrolls?|charts?|sheets?|deeds?|orders|writs?|notes)\b/.test(n);
  if (kind === "vials") return /potion|vial|draught|tincture|tonic|elixir|\boil\b|drops|venom|salts|philter|tears|poison|antitoxin|acid|holy water|perfume|extract/.test(n);
  if (kind === "valuables") return !!i.coins || /\b(gems?|pearls?|rings?|necklace|jewel\w*|earrings?|pendant|chain|coral|ivory|gold|silver|coins?|trade bars?|brooch|pin|diamonds?|rub(y|ies)|emeralds?|sapphires?)\b/.test(n);
  if (kind === "components") return sizeOf(i) === "small" && !isContainer(i);
  return true;
}
/* How full it is: big things for a protective bag, everything for the rest. */
function used(c, but) { const h = holdsOf(c) || {}; return sum(inside(c).filter(x => x.id !== but && (h.kind !== "big" || sizeOf(x) === "big")), x => +x.qty || 1); }
/* Why something won't go where it was put: said at once, or gathered when several are moved together. */
let HEARD = null;
const warn = m => { if (HEARD) HEARD.push(m); else toast(m); };
const bagsBusy = (at, but) => itemsAt(at).filter(b => b.id !== but && isProtBag(b) && personal(b.loc) && !b.in && inside(b).length);
function bagLimitOk(bag, loc) {
  if (!personal(loc)) return true;
  const busy = bagsBusy(bag.at, bag.id), lim = bagsInUse();
  if (busy.length >= lim) { warn(`Only ${lim === 1 ? "one protective bag" : lim + " protective bags"} can be in use on you at a time. Empty or stow ${busy.map(shownName).join(", ")} first; spares can be carried empty, and the ship's chest takes any number.`); return false; }
  return true;
}
/* Can this go inside that container? Says why not if it can't. */
export function canPutIn(i, c) {
  if (!c || c.id === i.id) return false;
  if (c.at !== i.at) { warn("It can only go into a container of the same owner."); return false; }
  if (contentsOf(i).some(x => x.id === c.id)) { warn(`${shownName(c)} is inside ${shownName(i)}.`); return false; }
  if (isContainer(i)) {
    if (bigCont(i) && !(isProtBag(i) && /\b(backpack|pack|haversack|satchel|sea bag)\b/i.test(c.name || ""))) { warn(`${shownName(i)} is too big to go inside anything. A protective bag can line a backpack; nothing else big goes in another.`); return false; }
    if (smallCont(c)) { warn(`A small container can't hold another container.`); return false; }
    if (c.in) { warn(`${shownName(c)} is already inside something, so it can't take a container too.`); return false; }
    if (inside(i).some(isContainer)) { warn(`${shownName(i)} has a container inside it. Take that out first.`); return false; }
  }
  if (c.in && inside(i).length && isContainer(i)) return false;
  const h = holdsOf(c) || { kind: "any", n: null };
  if (!fitsKind(i, h.kind)) { warn(`${shownName(c)} only takes ${KIND_SAY[h.kind] || "certain things"}.`); return false; }
  const add = h.kind === "big" ? (sizeOf(i) === "big" ? +i.qty || 1 : 0) : (+i.qty || 1);
  if (h.n != null && add && used(c, i.id) + add > h.n) { warn(`${shownName(c)} holds ${h.n}${h.kind === "big" ? " big things" : ""}, and ${used(c, i.id)} ${used(c, i.id) === 1 ? "is" : "are"} in already.${h.kind === "big" ? " Small things don't count." : ""}`); return false; }
  if (isProtBag(c) && !inside(c).length && personal(c.loc) && !bagLimitOk(c, c.loc)) return false;
  return true;
}
/* Putting on clothes: one thing per slot (any number of accessories). Whatever already fills a slot it
   needs comes off into the backpack. */
const WEAR_SLOTS = ["head", "hands", "body", "outer", "over"];
/* A hooded coat or cloak ("Outer, Head") can have its hood pushed back: then it fills Outer only, and a
   hat (or nothing) goes on the head. */
export const hooded = i => { const sl = slotsOf(i) || []; return sl.includes("head") && sl.length > 1; };
export const wornSlots = i => (slotsOf(i) || []).filter(sl => !(sl === "head" && i.hoodDown && hooded(i)));
/* hood: true up, false back, left out: back if a hat is staying on, else up. */
export function wearUpdate(i, u = {}, hood) {
  const mine = (slotsOf(i) || []).filter(x => x !== "accessory"), nonHead = mine.filter(sl => sl !== "head");
  const others = itemsAt(i.at).filter(x => x.id !== i.id && x.worn && isClothing(x));
  const off = new Set(others.filter(x => (slotsOf(x) || []).some(sl => nonHead.includes(sl))).map(x => x.id));
  const down = hooded(i) && (hood === false || (hood === undefined && others.some(x => !off.has(x.id) && wornSlots(x).includes("head"))));
  if (mine.includes("head") && !down) for (const x of others) if (!off.has(x.id) && wornSlots(x).includes("head")) { if (hooded(x)) u["items/" + x.id + "/hoodDown"] = true; else off.add(x.id); }
  for (const x of others) if (off.has(x.id)) keptUpdate(x, "backpack", u);
  if (!i.worn) keptUpdate(i, "carried", u); else LAST_ONE = null;
  if (hooded(i)) setF(u, LAST_ONE || i.id, "hoodDown", down || null);
  return u;
}
/* What someone's wearing: by slot, and their warmth (the warmest thing on Body or Outer; a warm hat and
   gloves finish an outfit of cold-weather gear). */
export const outfitOf = at => outfitFrom(itemsAt(at).filter(i => i.worn && isClothing(i)));
export function outfitFrom(list) {
  const worn = list.filter(i => isClothing(i) && !i.holds && !isArmor(i)), by = {};
  for (const i of worn) for (const sl of wornSlots(i)) if (sl !== "accessory") by[sl] = i;
  const w = i => i && !i.ruined ? warmthOf(i) : null, core = [w(by.body), w(by.outer)];
  const level = core.includes("cold") ? "cold" : core.includes("warm") ? "warm" : "none";
  const capped = !!(level === "cold" && by.head && by.hands && w(by.head) && w(by.hands));
  return { by, level, full: capped, accessories: worn.filter(i => slotsOf(i).includes("accessory")) };
}
/* How warmly they're dressed, for the Weather table: "none", "warm", "cold", or "full" (cold-weather gear
   with a warm hat and gloves). */
export const dressOf = at => dressFrom(outfitOf(at));
const dressFrom = o => o.level === "cold" && o.full ? "full" : o.level;
/* Armor: body armor or a shield, by its AC, its Bazaar section, or its name. */
const ARMOR_NAME = /\b(armou?r|shield|mail|breastplate|half plate|splint|plate|brigandine|cuirass)\b/i;
export function isArmor(i) {
  if (!i || i.holds) return false;
  if (i.ac && +i.ac.base) return true;
  const r = rowOf(i); if (r.arms && /armou?r|shields?/i.test(r.section || "")) return true;
  return !r.clothing && !r.slot && ARMOR_NAME.test(String(i.name || ""));
}
export const isShield = i => isArmor(i) && !!((i.ac && i.ac.shield) || /\bshield\b/i.test(i.name || "") || /^shields?$/i.test(rowOf(i).section || ""));
/* How long armor takes to put on and take off, from its Arms and Armor row ("Don 5 minutes"). */
function armorTime(i, which) { const m = String(rowOf(i).note || "").match(new RegExp("\\b" + which + "\\s+([^,;.]+)", "i")); return m ? m[1].trim() : null; }
/* What an outfit is made of: clothes and armor, never weapons or containers. */
const outfitPiece = i => !i.holds && (isArmor(i) || (isClothing(i) && !isContainer(i)));
/* What kind of thing it is, for the inventory's filters. */
export function kindsOf(i) {
  const k = [], am = !!(i.spare || ammoKind(i.name || "") || (i.holds && /arrow|bolt|ball|gun|shot|needle|sling/.test(String(i.holds))));
  if (isArmor(i)) k.push("armor");
  else if (!am && wearKind(i) === "wield") k.push("weapons");
  if (!isArmor(i) && isClothing(i) && !i.holds && !isContainer(i)) k.push("clothes");
  if (isContainer(i)) k.push("containers");
  if (am) k.push("ammo");
  if (!am && (consumable(i) || /waterskin/i.test(i.name || ""))) k.push("consumables");
  if (!k.length) k.push("other");
  return k;
}
/* A character's weather penalty where they are now: to Sail checks, Acrobatics, Sleight of Hand,
   Stealth and Dexterity saves. The Keeper can switch it off for someone (shelter, magic). */
export function pcWeather(sid) {
  const p = store.all("people").find(x => x.link && x.link.type === "pc" && x.link.id === sid); if (!p) return { pen: 0 };
  const w = wxOf(p.place), dress = dressOf("pc:" + sid), off = !!(store.get("sheets/" + sid) || {}).wxOff;
  return { pen: off ? 0 : dressPenalty(w.temp, dress), temp: w.temp, dress, pid: p.place, off };
}
/* Where a thing goes when nothing says otherwise: big containers are carried, the rest in the backpack. */
export const homeLoc = i => bigCont(i) && !isProtBag(i) ? "carried" : "backpack";
/* Can this be kept loose in that place? */
function canKeep(i, loc) {
  if (isCrewBag(i.at)) return true;   // a sea bag takes anything
  if (loc === "backpack" && bigCont(i) && !isProtBag(i)) { warn(`${shownName(i)} won't go in a backpack. Carry it, or stow it.`); return false; }
  if (isProtBag(i) && inside(i).length && !personal(i.loc) && personal(loc) && !bagLimitOk(i, loc)) return false;
  return true;
}
/* Spending a charge (a use) from a stack: the part-used one goes first, the rest are full. A kit that's
   used up is thrown away; a magic thing stays, empty, to recharge. Returns false if there's none left. */
export const chargesLeft = i => !i.chargesMax ? null : Math.max(0, i.charges ?? i.chargesMax) + ((+i.qty || 1) - 1) * i.chargesMax;
export function spendCharge(i, u) {
  const q = +i.qty || 1, P = "items/" + i.id; let c = i.charges ?? i.chargesMax;
  if (c <= 0 && q > 1) { u[P + "/qty"] = q - 1; u[P + "/charges"] = i.chargesMax - 1; return true; }   // an empty one left in a stack goes first
  if (c <= 0) return false;
  c -= 1;
  if (c > 0) { u[P + "/charges"] = c; return true; }
  if (q > 1) { u[P + "/qty"] = q - 1; u[P + "/charges"] = i.chargesMax; return true; }
  if (i.magic) u[P + "/charges"] = 0; else u[P] = null;
  return true;
}
/* Taking some off a stack: the part taken becomes an item of its own, and what's counted per piece goes
   fairly: full waterskins first, full kits (the part-used one stays behind), ready rounds up to what the
   holders hold. Contents stay with the stack. Returns the new item (with its id). */
let LAST_ONE = null;
export function splitOff(i, n, u) {
  const q = +i.qty || 1; n = Math.max(1, Math.min(q - 1, n));
  const id = uid("i"), copy = Object.assign({}, i, { qty: n, in: null, worn: false }); delete copy.id; delete copy._rev;
  u["items/" + i.id + "/qty"] = q - n;
  if (/waterskin/i.test(i.name || "")) { const full = skinsFull(i), mv = Math.min(full, n); copy.water = mv; u["items/" + i.id + "/water"] = full - mv; }
  if (i.chargesMax) copy.charges = i.chargesMax;
  if (i.holds) { const r = +i.ready || 0, mv = Math.min(r, (+i.cap || 20) * n); copy.ready = mv; u["items/" + i.id + "/ready"] = r - mv; }
  if (i.attune) copy.attune = false;
  u["items/" + id] = copy; LAST_ONE = id;
  return Object.assign({ id }, copy);
}
/* A whole new record and a change to one of its fields can't go in one write; fold the change in. */
export function foldNew(u) {
  for (const k of Object.keys(u)) { const m = k.match(/^items\/([^/]+)\/(.+)$/); if (m && u["items/" + m[1]] && typeof u["items/" + m[1]] === "object") { u["items/" + m[1]][m[2]] = u[k]; delete u[k]; } }
  return u;
}
const setF = (u, id, k, v) => { const o = u["items/" + id]; if (o && typeof o === "object") o[k] = v; else u["items/" + id + "/" + k] = v; };
/* Moving an item to a place (out of any container), with whatever is inside it. "Carried" is worn: one
   piece of a stack is put on, the rest stay where they were. */
function keptUpdate(i, loc, u) {
  LAST_ONE = null;
  if (loc === "carried" && wearer(i.at) && !i.worn && (+i.qty || 1) > 1 && (wearKind(i) || isClothing(i) || isArmor(i))) {
    const n = splitOff(i, 1, u); Object.assign(u["items/" + n.id], { loc, in: null, worn: true }); LAST_ONE = n.id; return u;
  }
  const P = "items/" + i.id + "/";
  u[P + "loc"] = loc; if (i.in) u[P + "in"] = null;
  if (wearer(i.at)) u[P + "worn"] = loc === "carried";
  for (const x of contentsOf(i)) { u["items/" + x.id + "/loc"] = loc; if (x.worn) u["items/" + x.id + "/worn"] = false; }
  return u;
}
/* Putting an item into a container: it goes where the container is. */
let LAST_INTO = null;
function putInUpdate(i, c, u) {
  LAST_INTO = null;
  if ((+c.qty || 1) > 1 && !inside(c).length) { const n = splitOff(c, 1, u); c = n; LAST_INTO = n.id; }
  const P = "items/" + i.id + "/";
  u[P + "in"] = c.id; u[P + "loc"] = c.loc || "backpack"; if (i.worn) u[P + "worn"] = false;
  for (const x of contentsOf(i)) u["items/" + x.id + "/loc"] = c.loc || "backpack";
  return u;
}
/* Handing things over: what's inside a container goes with it; anything taken out of a container
   that stays behind lands loose in the new owner's pack. */
export function withContents(list) { const seen = new Set(list.map(i => i.id)), out = list.slice(); for (const i of list) for (const x of contentsOf(i)) if (!seen.has(x.id)) { seen.add(x.id); out.push(x); } return out; }
function handOver(list, to, u) {
  const all = withContents(list), ids = new Set(all.map(i => i.id)), pc = to.startsWith("pc:");
  for (const i of all) {
    const P = "items/" + i.id + "/"; u[P + "at"] = to;
    const top = !i.in || !ids.has(i.in);
    if (top) { if (i.in) u[P + "in"] = null; u[P + "worn"] = false; u[P + "loc"] = pc ? homeLoc(i) : null; }
  }
  for (const i of all) if (i.in && ids.has(i.in)) { let c = all.find(x => x.id === i.in); while (c && c.in && ids.has(c.in)) c = all.find(x => x.id === c.in); u["items/" + i.id + "/loc"] = c ? (u["items/" + c.id + "/loc"] ?? c.loc) : null; }
  return all;
}
/* The Stowed place: the ship's chest aboard, the inn chest ashore. It goes where its owner goes. */
export function stowedName(at) {
  if (!String(at || "").startsWith("pc:")) return "Stowed";
  const p = store.all("people").find(x => x.link && x.link.type === "pc" && x.link.id === at.slice(3)), pl = p && place(p.place);
  return pl && pl.kind === "ship" && !p.ash ? "The ship's chest" : "The inn chest";
}
export const locName = (loc, at) => isCrewBag(at) ? CREW_LOC_NAME[loc] || loc : loc === "stowed" ? stowedName(at) : LOC_NAME[loc] || loc;
/* ---------------- The inventory's view: search, filters, sorting, folding ----------------
   Search and filters last while the window is open; the sort, the view (by where kept or by group) and
   what's folded are kept on the device. Filters of kind (weapons, clothes...) widen each other; marks
   (worn, wet...) narrow. */
const VIEW = {}, VIEW_KEY = "oceana-tools-inv-view", FOLD_KEY = "oceana-tools-inv-fold";
const KINDS = [["weapons", "Weapons"], ["armor", "Armor"], ["clothes", "Clothes"], ["containers", "Containers"], ["ammo", "Ammunition"], ["consumables", "Used up"], ["other", "Other"]];
const MARKS = [["worn", "Worn"], ["wet", "Wet"], ["ruined", "Ruined"], ["magic", "Magic"], ["important", "Important"]];
const SORTS = [["added", "Order added"], ["newest", "Newest first"], ["name", "By name"], ["kind", "By kind"], ["big", "Big first"], ["small", "Small first"]];
const loadJson = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
const saveJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };
function viewOf(at) {
  if (!VIEW[at]) { const kept = loadJson(VIEW_KEY, {}); VIEW[at] = { q: "", kinds: [], marks: [], group: "", by: kept.by || "kept", sort: kept.sort || "added" }; }
  return VIEW[at];
}
const folded = () => new Set(loadJson(FOLD_KEY, []));
const allGroups = () => [...new Set(store.all("items").map(i => i.group).filter(Boolean))].sort((a, b) => a.localeCompare(b));
function toggleFold(key) { const f = folded(); if (f.has(key)) f.delete(key); else f.add(key); saveJson(FOLD_KEY, [...f].slice(-400)); }
const KIND_ORDER = KINDS.map(k => k[0]);
function sortItems(list, how) {
  const by = {
    added: (a, b) => String(a.id).localeCompare(String(b.id)),
    newest: (a, b) => String(b.id).localeCompare(String(a.id)),
    name: (a, b) => shownName(a).localeCompare(shownName(b)),
    kind: (a, b) => KIND_ORDER.indexOf(kindsOf(a)[0]) - KIND_ORDER.indexOf(kindsOf(b)[0]) || shownName(a).localeCompare(shownName(b)),
    big: (a, b) => (sizeOf(a) === "big" ? 0 : 1) - (sizeOf(b) === "big" ? 0 : 1) || shownName(a).localeCompare(shownName(b)),
    small: (a, b) => (sizeOf(a) === "small" ? 0 : 1) - (sizeOf(b) === "small" ? 0 : 1) || shownName(a).localeCompare(shownName(b)),
  };
  return list.slice().sort(by[how] || by.added);
}
/* How full a place or container is, in a few words. */
function countSay(list) {
  const big = sum(list.filter(x => sizeOf(x) === "big"), x => +x.qty || 1), small = sum(list.filter(x => sizeOf(x) !== "big"), x => +x.qty || 1);
  return [big ? `${fmt(big)} big` : "", small ? `${fmt(small)} small` : ""].filter(Boolean).join(", ");
}
const meter = (n, of) => `<span class="meter${n >= of ? " full" : ""}" title="${n} of ${of}"><i style="width:${Math.min(100, Math.round(100 * n / Math.max(1, of)))}%"></i></span>`;
/* Moving several things at once: each goes if it can; what can't stays, and the reasons are said together. */
async function moveItems(list, dest, isPc) {
  const ids = new Set(list.map(i => i.id)), tops = list.filter(i => { let c = i.in; while (c) { if (ids.has(c)) return false; c = (item(c) || {}).in; } return true; });
  const fails = [], moved = []; HEARD = [];
  try {
    for (const i0 of tops) {
      const i = item(i0.id); if (!i) continue; HEARD.length = 0;
      if (dest.startsWith("in:")) {
        const c = item(dest.slice(3)); if (!c || c.id === i.id || i.in === c.id) continue;
        if (!canPutIn(i, c)) { fails.push(`${shownName(i)}: ${HEARD[0] || "it won't go in there."}`); continue; }
        await store.commit(foldNew(putInUpdate(i, c, {})), { label: "putting " + i.name + " in " + c.name });
        if (LAST_INTO) dest = "in:" + LAST_INTO;
      } else if (!isPc) { if (!i.in) continue; await store.commit({ ["items/" + i.id + "/in"]: null }, { label: "taking out " + i.name }); }
      else {
        if (!i.in && (i.loc || homeLoc(i)) === dest) continue;
        if (!canKeep(i, dest)) { fails.push(`${shownName(i)}: ${HEARD[0] || "it can't be kept there."}`); continue; }
        await store.commit(foldNew(dest === "carried" && isClothing(i) ? wearUpdate(i, {}) : keptUpdate(i, dest, {})), { label: (dest === "carried" ? "putting on " : "moving ") + i.name });
      }
      moved.push(i);
    }
  } finally { HEARD = null; }
  if (fails.length) tell("Some Stayed Put", `<ul>${fails.map(f => `<li>${esc(f)}</li>`).join("")}</ul>`);
  return moved;
}
/* Outfits: what's worn (clothes and armor, never weapons) saved under a name on the sheet, to change into
   in one go. What comes off goes to the backpack. */
const outfitsOf = sid => Object.entries((store.get("sheets/" + sid) || {}).outfits || {}).map(([id, o]) => Object.assign({ id }, o)).sort((a, b) => String(a.name).localeCompare(b.name));
function outfitPlan(at, of) {
  const mine = itemsAt(at), ids = Object.keys(of.pieces || {});
  const want = ids.map(id => mine.find(x => x.id === id)).filter(Boolean), missing = ids.filter(id => !mine.some(x => x.id === id)).map(id => of.pieces[id]);
  const off = mine.filter(x => x.worn && outfitPiece(x) && !want.includes(x)), on = want.filter(x => !x.worn);
  const stowed = on.filter(x => (x.in ? (item(x.in) || {}).loc : x.loc) === "stowed");
  return { want, missing, off, on, stowed };
}
function outfitDialog(at, of) {
  const sid = at.slice(3), pl = outfitPlan(at, of), w = pcWeather(sid), downs = of.down || {};
  const dressNew = dressFrom(outfitFrom(pl.want.map(x => hooded(x) ? Object.assign({}, x, { hoodDown: !!downs[x.id] }) : x)));
  const hoodsOff = pl.want.filter(x => x.worn && hooded(x) && !!x.hoodDown !== !!downs[x.id]);
  const penNew = w.temp ? dressPenalty(w.temp, dressNew) : 0, names = l => l.map(shownName).join(", ");
  const times = [...pl.off.filter(isArmor).map(x => armorTime(x, "doff") ? `taking off ${shownName(x)}: ${armorTime(x, "doff")}` : ""), ...pl.on.filter(isArmor).map(x => armorTime(x, "don") ? `putting on ${shownName(x)}: ${armorTime(x, "don")}` : "")].filter(Boolean);
  if (!pl.on.length && !pl.off.length && !hoodsOff.length) return toast(pl.missing.length ? `They're already in what's left of ${of.name}.` : `They're already wearing ${of.name}.`);
  ask(`<h2>Change into ${esc(of.name)}</h2><div class="dlist">
    ${pl.on.length ? `<div class="drow"><b>Goes on:</b> ${esc(names(pl.on))}</div>` : ""}
    ${pl.off.length ? `<div class="drow"><b>Comes off, into the backpack:</b> ${esc(names(pl.off))}</div>` : ""}
    ${pl.missing.length ? `<div class="drow"><b>No longer theirs:</b> ${esc(pl.missing.join(", "))}. The rest goes on.</div>` : ""}
    ${pl.stowed.length ? `<div class="drow"><b>From ${esc(lc(stowedName(at)))}:</b> ${esc(names(pl.stowed))}. The tools don't know whether they're near it, so make sure they are.</div>` : ""}
    ${times.length ? `<div class="drow"><b>Armor takes time:</b> ${esc(times.join("; "))}.</div>` : ""}
    ${w.temp && !w.off ? `<div class="drow"><b>In the ${esc(w.temp)}:</b> ${w.pen ? w.pen : "no penalty"} now, ${penNew ? penNew : "no penalty"} in this.</div>` : ""}</div>`, async () => {
    const u = {}, moved = {}; for (const x of pl.off) keptUpdate(x, "backpack", u);
    for (const x of pl.on) { keptUpdate(x, "carried", u); if (LAST_ONE) moved[x.id] = LAST_ONE; }
    for (const x of pl.want) if (hooded(x)) setF(u, moved[x.id] || x.id, "hoodDown", downs[x.id] ? true : null);
    if (Object.keys(moved).length) {   // the outfit follows the piece taken off a stack
      const re = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [moved[k] || k, v]));
      u["sheets/" + sid + "/outfits/" + of.id + "/pieces"] = re(of.pieces); if (of.down) u["sheets/" + sid + "/outfits/" + of.id + "/down"] = re(of.down);
    }
    await store.commit(foldNew(u), { label: "changing into " + of.name });
  }, "Change");
}
function invPage(at, el) {
  const hadQ = document.activeElement && document.activeElement.id === "invQ";
  const [t, id] = at.split(":");
  if ((t === "foe" || t === "enc") && !isKeeper()) { el.innerHTML = `<div class="card"><p class="note">Nothing here.</p></div>`; return; }
  if (t === "pile") { const p = store.get("piles/" + id); if (!p || (!p.revealed && !isKeeper())) { el.innerHTML = `<div class="card"><p class="note">Nothing here.</p></div>`; return; } }
  const pid = purseId(at), pr = purse(pid || "x"), items = itemsAt(at);
  const view = pr.view || "coins";
  const coinsHtml = C.denominations().slice().reverse().map(d => `<span class="chip">${esc(d.id)}: <b>${fmt(pr.coins && pr.coins[d.id] || 0)}</b></span>`).join("");
  const isPc = t === "pc", isCrew = isCrewBag(at), locs = isPc ? LOCS : isCrew ? CREW_LOCS : null, pile = t === "pile" ? store.get("piles/" + id) : null;
  const conts = items.filter(isContainer).filter(c => !c.holds);
  /* Kept: the places a character keeps things, then any container of theirs that could take it. */
  const keptSel = i => {
    const here = i.in ? "in:" + i.in : (i.loc || homeLoc(i)), bad = new Set([i.id, ...contentsOf(i).map(x => x.id)]);
    const opts = (locs ? locs.map(l => [l, locName(l, at)]) : [["", "Loose"]]).concat(conts.filter(c => !bad.has(c.id)).map(c => ["in:" + c.id, "In " + shownName(c)]));
    if (!locs && !conts.some(c => !bad.has(c.id)) && !i.in) return "";
    return `<select data-loc="${esc(i.id)}">${opts.map(([v, n]) => `<option value="${esc(v)}" ${here === v ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>`;
  };
  const V = viewOf(at), F = folded();
  const row = (i, hk, flat) => {
    const flags = [i.worn ? "worn" : "", i.important ? "Important" : "", i.magic ? "magic" : "", i.attune ? "attuned" : "", i.unid && !isKeeper() ? "" : (i.unid ? "unidentified" : "")].filter(Boolean).map(f => `<span class="chip">${f}</span>`).join("")
      + (i.wet ? ` <span class="chip dis">wet</span>` : "") + (i.ruined ? ` <span class="chip bad" title="Spoiled by water; it can be thrown out">ruined</span>` : ` <span class="chip soak soak-${soakOf(i)}" title="What a soaking would do to it">${SOAK_CHIP[soakOf(i)]}</span>`);
    const nm = i.unid && !isKeeper() ? i.unid : i.name;
    const ready = i.holds ? ` <span class="chip good">${(i.holds === "gun" || i.holds === "ball") ? (bagLoad(i) === "shot" ? "scattershot, " : bagLoad(i) ? "balls, " : "empty, ") : ""}ready ${i.ready || 0}/${i.cap || 20}</span> <button class="sm" data-refill="${esc(i.id)}">Refill</button>` : "";
    const charges = i.chargesMax ? ` <span class="tracker"><button class="sm" data-ch="-1" data-i="${esc(i.id)}">-</button>${i.charges ?? i.chargesMax}/${i.chargesMax}<button class="sm" data-ch="1" data-i="${esc(i.id)}">+</button></span>${(+i.qty || 1) > 1 ? ` <span class="mini">and ${+i.qty - 1} more full</span>` : ""}` : "";
    const kept = isKeeper() && i.unid ? ` <button class="sm" data-ident="${esc(i.id)}" title="Reveal what it truly is">Identify</button>${i.idNotes ? `<div class="mini"><i>Once identified:</i> ${esc(i.idNotes)}</div>` : ""}` : "";
    const full = skinsFull(i), skin = /waterskin/i.test(i.name) ? ` <span class="chip${full ? " good" : ""}">${(+i.qty || 1) > 1 ? `${full} of ${+i.qty} full` : full ? "full" : "empty"}</span>${full ? ` <button class="sm" data-drink="${esc(i.id)}" title="Empties one full skin">Drink</button>` : ""}${full < (+i.qty || 1) ? ` <button class="sm" data-fill="${esc(i.id)}">Fill</button>` : ""}` : "";
    const coinsItem = i.coins ? ` <span class="chip good">${C.shells(i.coins)}</span>${pid ? ` <button class="sm" data-pour="${esc(i.id)}" title="Into the purse">Pour into the purse</button>` : ""}` : "";
    const packed = i.ration ? ` <span class="chip${i.spoiled ? " dis" : ""}">${i.spoiled ? `spoiled (${esc(i.spoiled)})` : "eaten first where there's no larder"}</span>` : "";
    const wk = locs ? wearKind(i) : null;
    const wearBtn = wk ? ` <button class="sm${i.worn ? "" : " primary-sm"}" data-wear="${esc(i.id)}">${i.worn ? (wk === "wield" ? "Put away" : "Take off") : (wk === "wield" ? "Wield" : "Wear")}</button>` : "";
    const depth = flat ? 0 : (() => { let d = 0, k = i; while (k && k.in && d < 3) { k = items.find(x => x.id === k.in); d++; } return d; })();
    const box = isContainer(i) && !i.holds, kids = box ? items.filter(x => x.in === i.id) : [];
    const inner = box ? (() => { const h = holdsOf(i) || {}, n = used(i); return ` ${h.n != null ? `${meter(n, h.n)} <span class="mini">${n} of ${h.n}${h.kind === "big" ? " big" : ""}</span>` : `<span class="chip">${kids.length ? countSay(kids) || "empty" : "empty"}</span>`}${protOf(i) !== "none" ? ` <span class="chip good">${protOf(i) === "proof" ? "waterproof" : "water-resistant"}</span>` : ""}`; })() : "";
    const marks = MARKS.map(m => m[0]).filter(m => i[m === "magic" ? "magic" : m === "important" ? "important" : m]).map(m => "m-" + m);
    const said = lc([nm, i.group || "", i.notes || "", i.unid && isKeeper() ? i.name : ""].join(" "));
    const fold = box && kids.length && !flat ? `<button type="button" class="fold" data-fold="c:${esc(i.id)}" title="Fold">${F.has("c:" + i.id) ? "\u25B8" : "\u25BE"}</button>` : "";
    const grp = i.group && V.by !== "group" ? ` <span class="chip grpchip" title="Group">${esc(i.group)}</span>` : "";
    return `<tr class="irow ${depth ? "nest nest" + depth : ""}" data-id="${esc(i.id)}" data-h="${esc(hk || "")}" data-par="${esc(flat ? "" : i.in || "")}" data-k="${esc([...kindsOf(i), ...marks].join(" "))}" data-g="${esc(i.group || "")}" data-s="${esc(said)}" draggable="true"${box ? ` data-drop="in:${esc(i.id)}"` : ""}><td>${fold}<input type="checkbox" class="pick" value="${esc(i.id)}"> ${esc(nm)}${inner}${grp}${i.unid && isKeeper() ? ` <span class="mini">(shown as "${esc(i.unid)}")</span>` : ""} ${flags}${coinsItem}${ready}${charges}${skin}${packed}${wearBtn} <button class="sm" data-edit="${esc(i.id)}" title="Edit this item">Edit</button>${kept}${i.notes ? `<div class="mini">${esc(i.notes)}</div>` : ""}</td>
      <td>${fmt(i.qty || 1)}</td><td>${keptSel(i)}</td></tr>`;
  };
  /* Wearing: a dropdown per slot with everything they own that fits it, and their accessories. */
  const wearingHtml = () => {
    const o = outfitOf(at), clothes = items.filter(i => isClothing(i) && !i.holds && !isArmor(i)), arms = items.filter(isArmor);
    if (!clothes.length && !arms.length) return "";
    const armSel = (key, label, list) => { if (!list.length) return ""; const on = list.find(x => x.worn); return `<label>${label}</label><select data-armor="${key}"><option value="">none</option>${list.map(i => `<option value="${esc(i.id)}" ${on && on.id === i.id ? "selected" : ""}>${esc(shownName(i))}${i.ruined ? " (ruined)" : ""}</option>`).join("")}</select>`; };
    const body = arms.filter(i => !isShield(i)), shields = arms.filter(isShield), onArm = arms.filter(i => i.worn);
    const armTimes = onArm.map(i => armorTime(i, "doff") ? `${shownName(i)} takes ${armorTime(i, "doff")} to take off` : "").filter(Boolean);
    const ofs = isPc ? outfitsOf(at.slice(3)) : [];
    const outfits = `<div class="row outfits"><select id="ofSel"><option value="">${ofs.length ? "Outfits..." : "No outfits saved"}</option>${ofs.map(f => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join("")}</select>${ofs.length ? `<button type="button" class="sm" id="ofOn">Change into it</button><button type="button" class="sm" id="ofDel">Forget it</button>` : ""}<button type="button" class="sm" id="ofSave" title="Clothes and armor worn now, under a name">Save what's worn as an outfit</button></div>`;
    const NAME = { head: "Head", hands: "Hands", body: "Body", outer: "Outer", over: "Over (rain)" };
    const sel = sl => { const fits = clothes.filter(i => slotsOf(i).includes(sl)); if (!fits.length && !o.by[sl]) return ""; const hoodBack = sl === "head" && clothes.find(i => i.worn && hooded(i) && i.hoodDown); return `<label>${NAME[sl]}</label><select data-slot="${sl}"><option value="">${hoodBack ? "nothing (hood back)" : "nothing"}</option>${fits.map(i => `<option value="${esc(i.id)}" ${o.by[sl] && o.by[sl].id === i.id ? "selected" : ""}>${sl === "head" && hooded(i) ? `${esc(shownName(i))}, hood up` : esc(shownName(i)) + (slotsOf(i).length > 1 ? " (" + slotsOf(i).join(", ") + ")" : "")}${i.ruined ? " (ruined)" : warmthOf(i) ? " (" + (warmthOf(i) === "cold" ? "cold-weather" : "warm") + ")" : ""}</option>`).join("")}</select>`; };
    const acc = clothes.filter(i => slotsOf(i).includes("accessory"));
    const warm = o.level === "cold" ? (o.full ? "cold-weather gear, with a warm hat and gloves" : "cold-weather gear") : o.level === "warm" ? "warm" : "nothing warm";
    return `<div class="block wearing"><div class="titlerow"><h3>Wearing</h3><span class="tag">${esc(warm)}</span></div><div class="wgrid">${WEAR_SLOTS.map(sel).join("")}${armSel("body", "Armor", body)}${armSel("shield", "Shield", shields)}</div>${armTimes.length ? `<p class="mini">${esc(armTimes.join("; "))}.</p>` : ""}${acc.length ? `<div class="choices">${acc.map(i => `<label class="inline"><input type="checkbox" data-acc="${esc(i.id)}" ${i.worn ? "checked" : ""}> ${esc(shownName(i))}</label>`).join("")}</div>` : ""}${isPc ? outfits : ""}</div>`;
  };
  /* The list, by where things are kept (each container followed by what's inside it), or by the owner's
     own groups. Every heading folds, picks all under it, and takes things dragged onto it. */
  const grouped = () => {
    const kids = c => sortItems(items.filter(x => x.in === c.id), V.sort);
    const tree = (list, hk) => list.flatMap(i => [row(i, hk), ...tree(kids(i), hk)]);
    const head = (key, label, extra, drop) => `<tr class="grp" data-hk="${esc(key)}"${drop != null ? ` data-drop="${esc(drop)}"` : ""}><td colspan="3"><button type="button" class="fold" data-fold="${esc(key)}" title="Fold">${F.has(key) ? "\u25B8" : "\u25BE"}</button><input type="checkbox" class="pickgrp" data-pg="${esc(key)}" title="Pick everything here"> ${esc(label)}${extra ? ` <span class="mini">${esc(extra)}</span>` : ""}</td></tr>`;
    if (V.by === "group") {
      const names = [...new Set(items.map(i => i.group).filter(Boolean))].sort((x, y) => x.localeCompare(y));
      return names.concat([""]).map(g => { const l = sortItems(items.filter(i => (i.group || "") === g), V.sort), key = at + "|g:" + g; return l.length ? head(key, g || "No group", countSay(l)) + l.map(i => row(i, key, true)).join("") : ""; }).join("");
    }
    const loose = sortItems(items.filter(i => !i.in || !items.some(x => x.id === i.in)), V.sort), locOf = i => i.loc || homeLoc(i);
    if (!locs) { const key = at + "|all"; return items.length ? head(key, "Everything here", countSay(items), "loc:") + tree(loose, key).join("") : ""; }
    const rest = loose.filter(i => !locs.includes(locOf(i))), rk = at + "|other";
    return locs.map(l => { const key = at + "|" + l, top = loose.filter(i => locOf(i) === l); return head(key, locName(l, at), countSay(items.filter(i => locOf(i) === l)) || "nothing", "loc:" + l) + tree(top, key).join(""); }).join("")
      + (rest.length ? head(rk, "Elsewhere", countSay(rest)) + tree(rest, rk).join("") : "");
  };
  /* The bar over the list: search, filters by kind and by mark, the owner's groups, the view and the sort. */
  const groups = [...new Set(items.map(i => i.group).filter(Boolean))].sort((x, y) => x.localeCompare(y));
  const chip = (k, n, on) => `<button type="button" class="fchip${on ? " on" : ""}" data-f="${esc(k)}">${esc(n)}</button>`;
  const barHtml = `<div class="invbar"><div class="row"><input type="search" id="invQ" placeholder="search names, groups and notes" value="${esc(V.q)}" style="flex:1;min-width:12em">
      ${groups.length ? `<select id="invG"><option value="">Every group</option>${groups.map(g => `<option ${V.group === g ? "selected" : ""}>${esc(g)}</option>`).join("")}</select>` : ""}
      <select id="invBy"><option value="kept" ${V.by !== "group" ? "selected" : ""}>${locs ? "By where it's kept" : "As it lies"}</option><option value="group" ${V.by === "group" ? "selected" : ""}>By group</option></select>
      <select id="invSort">${SORTS.map(([k, n]) => `<option value="${k}" ${V.sort === k ? "selected" : ""}>${n}</option>`).join("")}</select></div>
    <div class="row fchips">${KINDS.map(([k, n]) => chip("k:" + k, n, V.kinds.includes(k))).join("")}<span class="fsep"></span>${MARKS.map(([k, n]) => chip("m:" + k, n, V.marks.includes(k))).join("")}<button type="button" class="sm" id="invClear" hidden>Clear</button><span class="mini" id="invShown"></span></div></div>`;
  const giveBar = `<div class="givebar" id="giveBar" hidden>Drop here to give: ${holders().filter(([k]) => k !== at && /^(pc|chest|crew):/.test(k)).map(([k, n]) => `<span class="givechip" data-drop="give:${esc(k)}">${esc(n)}</span>`).join("")}</div>`;
  el.innerHTML = `<div class="card"><div class="titlerow"><h2>${esc(isCrew ? ownerName(at) + "'s sea bag" : cap1(ownerName(at)))}</h2><a class="sm" href="#/inv">&larr; All Inventories</a>${isPc ? `<a class="sm" href="#/sheet/${esc(id)}">&larr; ${esc(ownerName(at))}'s sheet</a>` : ""}${pile ? `<label class="inline">${isKeeper() ? `<input type="checkbox" id="reveal" ${pile.revealed ? "checked" : ""}> Revealed` : ""}</label>` : ""}</div>
    ${pid ? `<div class="block"><div class="titlerow"><h3>Purse: ${C.shells(C.total(pr.coins))}</h3><label class="inline"><input type="checkbox" id="viewCoins" ${view === "coins" ? "checked" : ""}> Show coins</label></div>
      ${view === "coins" ? `<div>${coinsHtml}</div>` : ""}
      <div class="row" style="margin-top:6px"><button class="sm" id="coinIn">Add coin</button><button class="sm" id="coinPay">Pay</button><button class="sm" id="coinGive">Give coin</button><button class="sm" id="coinBag" title="Coin as a thing you can drop, hide or put in a coin purse">Bag some coin</button>${isPc ? "" : `<button class="sm" id="coinSplit">Split</button>`}</div></div>` : ""}
    ${locs ? wearingHtml() : ""}
    <h3 class="sub3">Items</h3>
    ${isKeeper() && isPc ? `<div class="row"><button class="sm danger" id="lostPack" title="Everything in their backpack goes to a hidden loot pile">Lost their pack...</button></div>` : ""}
    ${isKeeper() && pile ? `<div class="row"><button class="sm" id="pileCoins">Add coins</button><button class="sm danger" id="scatter">Scatter the pile...</button></div>` : ""}
    <div class="row"><button id="buy">Buy</button><button id="add">Add</button><button id="sell">Sell picked</button><button id="give">Give picked</button><button id="use">Use one</button><button id="drop" class="danger">Drop picked</button><button id="movePk" title="Into a place or a container, all at once">Move picked...</button><button id="groupPk" title="A label of your own: climbing kit, trade goods...">Group picked...</button><button id="mark">Mark picked...</button><button id="split">Split picked</button><button id="soakOne" title="This got wet">Waterlog picked</button>${items.some(i => i.ruined) ? `<button id="ruinOut" class="danger">Throw out what's ruined</button>` : ""}${isPc ? `<button id="letter">Add a letter</button>` : ""}${isPc ? `<button id="drawRat" title="Pack rations and fill waterskins from a ship's or storehouse's stores">Draw rations...</button>` : ""}${isPc && items.some(i => i.ration === "food" && i.src) ? `<button id="retRat" title="Put packed rations back into the stores where they are">Return rations...</button>` : ""}${t !== "pile" && (!CATALOG || items.some(i => gunOf(i))) ? `<button id="gunsmith">Gunsmith...</button>` : ""}${t === "pile" ? `<button id="take">Take picked</button>` : isCrew ? "" : `<button id="addAmmo">Add ammo</button>`}</div>
    ${barHtml}${giveBar}
    <div class="tablewrap"><table class="items"><thead><tr><th>Item</th><th>Qty</th><th>${locs ? "Kept" : ""}</th></tr></thead><tbody>${grouped() || `<tr class="empty"><td colspan="3">Nothing here.</td></tr>`}<tr class="empty nomatch" hidden><td colspan="3">Nothing matches.</td></tr></tbody></table></div>
    <h3 class="sub3">Log</h3>${renderLog(entries(pid ? { purse: pid } : { text: ownerName(at) }), { max: 30 })}</div>`;
  const picked = () => [...el.querySelectorAll(".pick:checked")].map(c => Object.assign(store.get("items/" + c.value), { id: c.value }));
  /* A container goes with what's inside it: say so first, so things can be taken out. */
  const withInside = (ps, verb, go2) => { const all = withContents(ps); if (all.length === ps.length) return go2(all); const extra = all.filter(x => !ps.some(p => p.id === x.id)); confirmBox("What's Inside Goes Too", `${extra.map(shownName).join(", ")} ${extra.length === 1 ? "is" : "are"} inside, and will be ${verb} along with ${ps.length === 1 ? "it" : "them"}. Take anything out first if it should stay.`, "Go on", () => go2(all)); };
  /* The view: what the search and filters let through (with the containers they're in, dimmed), and
     what's folded away when nothing is being searched for. */
  const applyView = () => {
    const rows = [...el.querySelectorAll("tr.irow")], byId = Object.fromEntries(rows.map(r => [r.dataset.id, r]));
    const q = lc(V.q.trim()), active = !!(q || V.kinds.length || V.marks.length || V.group);
    const hit = r => { const k = r.dataset.k.split(" "); return (!q || r.dataset.s.includes(q)) && (!V.kinds.length || V.kinds.some(x => k.includes(x))) && V.marks.every(m => k.includes("m-" + m)) && (!V.group || r.dataset.g === V.group); };
    const show = new Set(), ctx = new Set();
    if (active) for (const r of rows) if (hit(r)) { show.add(r); let p = r.dataset.par; while (p && byId[p]) { if (!show.has(byId[p])) ctx.add(byId[p]); p = byId[p].dataset.par; } }
    const foldedAway = r => { if (F.has(r.dataset.h)) return true; let p = r.dataset.par; while (p && byId[p]) { if (F.has("c:" + p)) return true; p = byId[p].dataset.par; } return false; };
    for (const r of rows) { r.hidden = active ? !(show.has(r) || ctx.has(r)) : foldedAway(r); r.classList.toggle("ctx", active && ctx.has(r) && !show.has(r)); }
    el.querySelectorAll("tr.grp").forEach(h => { h.hidden = active && !rows.some(r => r.dataset.h === h.dataset.hk && !r.hidden); });
    const nm = el.querySelector("tr.nomatch"); if (nm) nm.hidden = !(active && !show.size && rows.length);
    const sh = el.querySelector("#invShown"); if (sh) sh.textContent = active ? `${show.size} of ${rows.length} shown` : "";
    const cl = el.querySelector("#invClear"); if (cl) cl.hidden = !active;
  };
  const redraw = () => invPage(at, el);
  const qIn = el.querySelector("#invQ");
  if (qIn) { qIn.oninput = () => { V.q = qIn.value; applyView(); }; if (hadQ) { qIn.focus(); try { qIn.setSelectionRange(qIn.value.length, qIn.value.length); } catch (e) { } } }
  el.querySelectorAll("[data-f]").forEach(b => b.onclick = () => {
    const [w, k] = b.dataset.f.split(":"), arr = w === "k" ? V.kinds : V.marks, at2 = arr.indexOf(k);
    if (at2 >= 0) arr.splice(at2, 1); else arr.push(k); b.classList.toggle("on", at2 < 0); applyView();
  });
  if (el.querySelector("#invG")) el.querySelector("#invG").onchange = e => { V.group = e.target.value; applyView(); };
  el.querySelector("#invBy").onchange = e => { V.by = e.target.value; saveJson(VIEW_KEY, { by: V.by, sort: V.sort }); redraw(); };
  el.querySelector("#invSort").onchange = e => { V.sort = e.target.value; saveJson(VIEW_KEY, { by: V.by, sort: V.sort }); redraw(); };
  el.querySelector("#invClear").onclick = () => { Object.assign(V, { q: "", kinds: [], marks: [], group: "" }); redraw(); };
  el.querySelectorAll("[data-fold]").forEach(b => b.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); toggleFold(b.dataset.fold); redraw(); });
  el.querySelectorAll("[data-pg]").forEach(c => c.onchange = () => { el.querySelectorAll("tr.irow").forEach(r => { if (r.dataset.h === c.dataset.pg && !r.hidden) r.querySelector(".pick").checked = c.checked; }); });
  // Shift-click ticks every row between this one and the last one ticked
  let lastPick = null;
  el.querySelectorAll("tr.irow .pick").forEach(c => c.addEventListener("click", e => {
    const vis = [...el.querySelectorAll("tr.irow:not([hidden]) .pick")];
    if (e.shiftKey && lastPick && vis.includes(lastPick) && lastPick !== c) { const a = vis.indexOf(lastPick), b = vis.indexOf(c); for (const x of vis.slice(Math.min(a, b), Math.max(a, b) + 1)) x.checked = c.checked; }
    lastPick = c;
  }));
  /* Drag and drop: onto a heading (a place), a container, or someone to give it to. A ticked row
     carries everything ticked with it. */
  let dragIds = null; const gb = el.querySelector("#giveBar");
  const giveNow = (list, to) => kitGuard(list, "give away", () => withInside(list, "given", () => confirmBox("Give Them?", `${list.map(shownName).join(", ")}, to ${ownerName(to)}.`, "Give", async () => {
    const u = {}; handOver(list, to, u);
    await store.commit(u, { label: "giving", log: { kind: "give", keeperOnly: hiddenAt(at) || hiddenAt(to) || undefined, text: say("inv.given", { who: cap1(ownerName(at)), items: list.map(shownName).join(", "), to: ownerName(to) }) } });
  })));
  const dropOn = (d, list) => {
    if (d.startsWith("give:")) return giveNow(list, d.slice(5));
    if (d.startsWith("in:") && list.some(i => i.id === d.slice(3))) return;
    moveItems(list, d.startsWith("loc:") ? (d.slice(4) || "loose") : d, !!locs);
  };
  el.querySelectorAll("tr.irow").forEach(r => {
    r.addEventListener("dragstart", e => {
      if (/^(INPUT|SELECT|BUTTON|TEXTAREA)$/.test((e.target || {}).tagName || "")) return;
      const tick = r.querySelector(".pick"); dragIds = tick && tick.checked ? picked().map(i => i.id) : [r.dataset.id];
      try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", dragIds.join(",")); } catch (x) { }
      if (gb) gb.hidden = false; r.classList.add("dragging");
    });
    r.addEventListener("dragend", () => { dragIds = null; if (gb) gb.hidden = true; r.classList.remove("dragging"); el.querySelectorAll(".dragover").forEach(x => x.classList.remove("dragover")); });
  });
  el.querySelectorAll("[data-drop]").forEach(t => {
    t.addEventListener("dragover", e => { if (!dragIds) return; e.preventDefault(); t.classList.add("dragover"); });
    t.addEventListener("dragleave", () => t.classList.remove("dragover"));
    t.addEventListener("drop", e => { e.preventDefault(); t.classList.remove("dragover"); const ids = dragIds; dragIds = null; if (gb) gb.hidden = true; if (ids && ids.length) dropOn(t.dataset.drop, ids.map(item).filter(Boolean)); });
  });
  /* Armor and shields from the Wearing panel: one of each; what comes off goes to the backpack. */
  el.querySelectorAll("[data-armor]").forEach(sel => sel.onchange = () => {
    const sh = sel.dataset.armor === "shield", list = items.filter(i => isArmor(i) && isShield(i) === sh), u = {}, i = sel.value ? item(sel.value) : null;
    const off = list.filter(x => x.worn && x.id !== sel.value);
    for (const x of off) keptUpdate(x, "backpack", u); if (i && !i.worn) keptUpdate(i, "carried", u);
    const say2 = [...off.map(x => armorTime(x, "doff") ? `Taking off ${shownName(x)}: ${armorTime(x, "doff")}.` : ""), i && armorTime(i, "don") ? `Putting on ${shownName(i)}: ${armorTime(i, "don")}.` : ""].filter(Boolean);
    if (say2.length) toast(say2.join(" "));
    store.commit(foldNew(u), { label: i ? "putting on " + i.name : "taking off " + (off[0] || {}).name, log: i ? crewArms(i) : null });
  });
  /* Outfits */
  if ($("ofSave")) $("ofSave").onclick = () => {
    const worn = items.filter(i => i.worn && outfitPiece(i)); if (!worn.length) return toast("They're wearing nothing to save.");
    ask(`<h2>Save as an Outfit</h2><p class="sub">${esc(worn.map(shownName).join(", "))}</p><div class="grid"><label>Name</label><input type="text" name="n" required autocomplete="off" placeholder="Northern watch, port finery..."></div><p class="note">An outfit of the same name is replaced.</p>`, async fd => {
      const name = String(fd.get("n")).trim(), ex = outfitsOf(id).find(f => lc(f.name) === lc(name));
      await store.commit({ ["sheets/" + id + "/outfits/" + (ex ? ex.id : uid("o"))]: { name, pieces: Object.fromEntries(worn.map(i => [i.id, shownName(i)])), down: Object.fromEntries(worn.filter(i => hooded(i) && i.hoodDown).map(i => [i.id, true])) } }, { label: "saving an outfit" });
    }, "Save");
  };
  const ofPicked = () => outfitsOf(id).find(x => x.id === ($("ofSel") || {}).value);
  if ($("ofOn")) $("ofOn").onclick = () => { const f = ofPicked(); if (!f) return toast("Choose an outfit first."); outfitDialog(at, f); };
  if ($("ofDel")) $("ofDel").onclick = () => { const f = ofPicked(); if (!f) return toast("Choose an outfit first."); confirmBox("Forget the Outfit?", `${f.name}: the clothes stay where they are; only the outfit is forgotten.`, "Forget it", () => store.commit({ ["sheets/" + id + "/outfits/" + f.id]: null }, { label: "forgetting an outfit" })); };
  /* Moving, grouping, and throwing out what's ruined */
  $("movePk").onclick = () => {
    const ps = picked(); if (!ps.length) return toast("Tick what's being moved.");
    const bad = new Set(ps.flatMap(p => [p.id, ...contentsOf(p).map(x => x.id)]));
    const opts = (locs ? locs.map(l => [l, locName(l, at)]) : [["loose", "Loose"]]).concat(conts.filter(c => !bad.has(c.id)).map(c => ["in:" + c.id, "In " + shownName(c)]));
    ask(`<h2>Move Them</h2><p class="sub">${esc(ps.map(shownName).join(", "))}</p><div class="grid"><label>To</label><select name="to">${opts.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join("")}</select></div><p class="note">Whatever won't fit stays where it is, and you'll be told why.</p>`, fd => moveItems(ps, fd.get("to") || "loose", !!locs), "Move");
  };
  $("groupPk").onclick = () => {
    const ps = picked(); if (!ps.length) return toast("Tick what's being grouped.");
    ask(`<h2>Group Them</h2><p class="sub">${esc(ps.map(shownName).join(", "))}. A group is only a label: nothing moves.</p><div class="grid"><label>Group</label><input type="text" name="g" list="grpPk" autocomplete="off" placeholder="empty: out of any group" value="${esc(ps.every(i => i.group === ps[0].group) ? ps[0].group || "" : "")}"><datalist id="grpPk">${allGroups().map(g => `<option value="${esc(g)}">`).join("")}</datalist></div>`, async fd => {
      const g = String(fd.get("g") || "").trim() || null;
      await store.commit(Object.fromEntries(ps.map(i => ["items/" + i.id + "/group", g])), { label: g ? "grouping as " + g : "ungrouping" });
    }, "Group");
  };
  if ($("ruinOut")) $("ruinOut").onclick = () => {
    const rs = items.filter(i => i.ruined), ids = new Set(rs.map(r => r.id));
    confirmBox("Throw Out What's Ruined?", `${rs.map(shownName).join(", ")}. Anything sound inside a ruined container is kept, loose where the container was.`, "Throw it out", async () => {
      const u = {}; for (const r of rs) { u["items/" + r.id] = null; for (const x of inside(r)) if (!ids.has(x.id)) u["items/" + x.id + "/in"] = null; }
      await store.commit(u, { label: "throwing out what's ruined", log: { kind: "drop", keeperOnly: hiddenAt(at) || undefined, text: say("inv.dropped", { who: cap1(ownerName(at)), items: rs.map(shownName).join(", ") }) } });
    });
  };
  applyView();
  el.querySelectorAll("[data-slot]").forEach(sel => sel.onchange = () => {
    const sl = sel.dataset.slot, cur = outfitOf(at).by[sl];
    if (!sel.value) {
      if (!cur) return;
      if (sl === "head" && hooded(cur)) return store.commit({ ["items/" + cur.id + "/hoodDown"]: true }, { label: "pushing back the hood" });
      return store.commit(keptUpdate(cur, "backpack", {}), { label: "taking off " + cur.name });
    }
    const i = item(sel.value); store.commit(foldNew(wearUpdate(i, {}, sl === "head" && hooded(i) ? true : sl === "outer" && hooded(i) && i.worn ? !!(!i.hoodDown) : undefined)), { label: sl === "head" && hooded(i) && i.worn ? "putting up the hood" : "putting on " + i.name });
  });
  el.querySelectorAll("[data-acc]").forEach(c => c.onchange = () => { const i = item(c.dataset.acc); store.commit(foldNew(c.checked ? keptUpdate(i, "carried", {}) : keptUpdate(i, "backpack", {})), { label: (c.checked ? "putting on " : "taking off ") + i.name }); });
  el.querySelectorAll("[data-loc]").forEach(sel => sel.onchange = () => {
    const i = item(sel.dataset.loc), v = sel.value, back = () => { sel.value = i.in ? "in:" + i.in : (i.loc || homeLoc(i)); };
    if (v.startsWith("in:")) { const c = item(v.slice(3)); if (!canPutIn(i, c)) return back(); return store.commit(foldNew(putInUpdate(i, c, {})), { label: "putting " + i.name + " in " + c.name }); }
    if (!locs) return store.commit({ ["items/" + i.id + "/in"]: null }, { label: "taking out " + i.name });
    if (!canKeep(i, v)) return back();
    store.commit(foldNew(v === "carried" && isClothing(i) ? wearUpdate(i, {}) : keptUpdate(i, v, {})), { label: v === "carried" ? "putting on " + i.name : "moving " + i.name });
  });
  el.querySelectorAll("[data-ch]").forEach(b => b.onclick = () => {
    const i = item(b.dataset.i); if (!i) return;
    if (+b.dataset.ch < 0) { const u = {}; if (!spendCharge(i, u)) return toast(`Nothing left in ${shownName(i)}.`); if (u["items/" + i.id] === null) toast(`${shownName(i)} is used up, and thrown away.`); return store.commit(u, { label: "a use of " + i.name }); }
    store.commit({ ["items/" + i.id + "/charges"]: Math.min(i.chargesMax, (i.charges ?? i.chargesMax) + 1) }, { label: "a charge" });
  });
  el.querySelectorAll("[data-ident]").forEach(b => b.onclick = () => identify([store.get("items/" + b.dataset.ident)].map((x, k) => Object.assign({ id: b.dataset.ident }, x))));
  el.querySelectorAll("[data-fill]").forEach(b => b.onclick = () => fillDialog(at, b.dataset.fill));
  el.querySelectorAll("[data-drink]").forEach(b => b.onclick = () => { const i = item(b.dataset.drink), f = i ? skinsFull(i) : 0; if (!f) return toast("Every skin is empty."); store.commit({ ["items/" + i.id + "/water"]: f - 1 }, { label: "a drink", log: { kind: "item", keeperOnly: hiddenAt(at) || undefined, text: say("inv.used", { who: cap1(ownerName(at)), item: "a drink from " + lc(shownName(i)) }) } }); });
  if ($("drawRat")) $("drawRat").onclick = () => drawDialog(at);
  if ($("retRat")) $("retRat").onclick = () => {
    const me = store.all("people").find(x => x.link && x.link.type === "pc" && x.link.id === id), pl = me && place(me.place);
    if (!pl || !store.get("holds/" + pl.id) || (pl.kind === "ship" && me.ash)) return toast("There are no stores here to put them back into.");
    const st = items.filter(i => i.ration === "food" && i.src);
    ask(`<h2>Back to the Stores</h2><p class="sub">Into the hold of ${esc(pl.name)}, at the Keep Die they've reached.</p><div class="grid">${st.map(i => `<label>${esc(shownName(i))}${i.keep ? ` <span class="mini">(${esc(i.keep)})</span>` : ""}</label><input type="number" name="r-${esc(i.id)}" min="0" max="${+i.qty || 1}" value="${+i.qty || 1}">`).join("")}</div>`, async fd => {
      const parts = [], u = {};
      for (const i of st) { const n = Math.max(0, Math.min(+i.qty || 1, parseInt(fd.get("r-" + i.id)) || 0)); if (!n) continue; parts.push({ src: i.src, rations: n, die: i.keep || null, days: i.days || null, spoiled: !!i.spoiled }); u["items/" + i.id + ((+i.qty || 1) > n ? "/qty" : "")] = (+i.qty || 1) > n ? (+i.qty || 1) - n : null; }
      if (!parts.length) return;
      const L = await import("./larder.js"); const back = await L.returnRations(pl.id, parts, ownerName(at));
      if (back) await store.commit(u, { label: "rations back to the stores" });
    }, "Put them back");
  };
  el.querySelectorAll("[data-wear]").forEach(b => b.onclick = () => { const i = Object.assign({ id: b.dataset.wear }, store.get("items/" + b.dataset.wear) || {}); store.commit(foldNew(i.worn ? keptUpdate(i, bigCont(i) && !isProtBag(i) && isPc ? "stowed" : "backpack", {}) : isClothing(i) ? wearUpdate(i, {}) : keptUpdate(i, "carried", {})), { label: i.worn ? "taking off " + i.name : "putting on " + i.name, log: crewArms(i) }); });
  el.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => editItemDialog(Object.assign({ id: b.dataset.edit }, store.get("items/" + b.dataset.edit))));
  el.querySelectorAll("[data-refill]").forEach(b => b.onclick = () => refill(at, b.dataset.refill));
  if ($("reveal")) $("reveal").onchange = () => store.commit({ ["piles/" + id + "/revealed"]: $("reveal").checked }, { label: "revealing loot", log: $("reveal").checked ? { kind: "pile", text: say("inv.pileOpen", { pile: pile.name }), place: pile.place } : null });
  el.querySelectorAll("[data-pour]").forEach(b => b.onclick = () => { const i = item(b.dataset.pour); store.commit({ ["items/" + i.id]: null, ["purses/" + pid + "/coins"]: C.add(purse(pid).coins, C.standard(i.coins)) }, { label: "pouring out coin", log: { kind: "coin", purse: pid, text: `${cap1(ownerName(at))} pours ${C.shells(i.coins)} into ${purseName(pid)}.` } }); });
  if ($("coinBag")) $("coinBag").onclick = () => ask(`<h2>Bag Some Coin</h2><p class="sub">Coin taken out of the purse as a thing of its own: to drop, hide, hand over, or keep in a coin purse.</p><div class="grid"><label>Amount (SH)</label><input type="number" name="a" min="1" required></div>`, async fd => {
    const a = +fd.get("a"), r = C.pay(purse(pid).coins, a); if (!r.ok) return toast(`Not enough coin: ${C.shells(r.short)} short.`);
    await store.commit({ ["purses/" + pid + "/coins"]: r.after, ["items/" + uid("i")]: { name: "Coins", coins: a, qty: 1, at, loc: isPc ? "carried" : null, size: "small", soak: "fine", notes: "" } }, { label: "bagging coin", log: { kind: "coin", purse: pid, text: `${cap1(ownerName(at))} takes ${C.shells(a)} out as loose coin.` } });
  }, "Take it out");
  if ($("pileCoins")) $("pileCoins").onclick = () => ask(`<h2>Coins in the Pile</h2><div class="grid"><label>Amount (SH)</label><input type="number" name="a" min="1" required></div>`, async fd => {
    await store.commit({ ["items/" + uid("i")]: { name: "Coins", coins: +fd.get("a"), qty: 1, at, size: "small", soak: "fine", notes: "" } }, { label: "coins for the loot" });
  }, "Add");
  if ($("scatter")) $("scatter").onclick = () => ask(`<h2>Scatter ${esc(pile.name)}?</h2><p class="sub">The pile is gone. What was in it (${items.length} thing${items.length === 1 ? "" : "s"})...</p><div class="grid"><label>Goes to</label><select name="to"><option value="">nowhere: it's lost</option>${holders().filter(([k]) => k !== at).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("")}</select></div>`, async fd => {
    const to = fd.get("to"), u = { ["piles/" + id]: null };
    if (to) handOver(items.filter(i => !i.in), to, u); else for (const i of items) u["items/" + i.id] = null;
    await store.commit(u, { label: "scattering " + pile.name, log: { kind: "pile", keeperOnly: true, text: `The loot pile ${pile.name} is scattered${to ? ", what was in it to " + ownerName(to) : ""}.` } });
    go("inv");
  }, "Scatter it");
  if ($("lostPack")) $("lostPack").onclick = () => {
    const top = items.filter(i => !i.in && (i.loc || homeLoc(i)) === "backpack"), all = withContents(top);
    if (!all.length) return toast("Their backpack is empty.");
    const me = store.all("people").find(x => x.link && x.link.type === "pc" && x.link.id === id);
    confirmTwice("Lost Their Pack?", `${all.map(shownName).join(", ")}: all of it goes to a hidden loot pile, for whoever finds it.`, "It's lost", async () => {
      const pl = uid("l"), u = { ["piles/" + pl]: { name: `${ownerName(at)}'s lost pack`, place: me ? me.place : null, revealed: false } };
      handOver(top, "pile:" + pl, u);
      await store.commit(u, { label: "a lost pack", log: { kind: "item", text: `${cap1(ownerName(at))} has lost their pack.` } });
    });
  };
  if (pid) {
    $("viewCoins").onchange = () => store.commit({ ["purses/" + pid + "/view"]: $("viewCoins").checked ? "coins" : "total" }, { undo: false });
    $("coinIn").onclick = () => coinDialog("Add Coin", c => addCoins(pid, c, "added"));
    $("coinPay").onclick = () => ask(`<h2>Pay</h2><div class="grid"><label>What for</label><input type="text" name="w" required><label>Price paid (SH)</label><input type="number" name="p" min="1" required></div>`, fd => payDialog(+fd.get("p"), pid, String(fd.get("w"))), "Pay");
    $("coinGive").onclick = () => giveCoinDialog(pid);
    if ($("coinSplit")) $("coinSplit").onclick = () => splitDialog(pid);
  }
  $("buy").onclick = async () => { if (!CATALOG || !CATALOG.length) await loadCatalog().catch(() => { }); buyDialog(at); };
  $("add").onclick = () => addDialog(at);
  $("sell").onclick = () => { const ps = picked(); if (!ps.length) return toast("Tick what's being sold."); kitGuard(ps, "sell", () => withInside(ps, "sold", all => sellDialog(at, all))); };
  $("give").onclick = () => { const ps = picked(); if (!ps.length) return toast("Tick what's being given."); kitGuard(ps, "give away", () => withInside(ps, "given", () => giveDialog(at, ps))); };
  $("drop").onclick = () => { const ps0 = picked(); if (!ps0.length) return toast("Tick what's being dropped."); kitGuard(ps0, "drop", () => withInside(ps0, "dropped", ps => dropNow(ps))); };
  const dropNow = ps => {
    if (!ps.length) return toast("Tick what's being dropped.");
    const drop = fd => { const u = {}, said = []; for (const i of ps) { const n = fd ? countOf(i, fd) : (+i.qty || 1); if (stacky(i) && n < +i.qty) u["items/" + i.id + "/qty"] = +i.qty - n; else u["items/" + i.id] = null; said.push(n > 1 || stacky(i) ? `${n} ${shownName(i)}` : shownName(i)); }
      return store.commit(u, { label: "dropping " + ps.map(i => i.name).join(", "), log: { kind: "drop", keeperOnly: hiddenAt(at) || undefined, text: say("inv.dropped", { who: cap1(ownerName(at)), items: said.join(", ") }) } }); };
    const go2 = fd => ps.some(i => i.important) ? confirmTwice("Drop Something Important?", ps.filter(i => i.important).map(i => i.name).join(", ") + " is marked Important.", "Drop it", () => drop(fd)) : drop(fd);
    if (ps.some(stacky)) ask(`<h2>Drop</h2><div class="grid">${countRows(ps)}</div>`, fd => go2(fd), "Drop"); else go2(null);
  };
  /* Use one: a charge if it has charges, otherwise one of them (the last one is gone). */
  $("use").onclick = () => {
    const ps = picked(); if (!ps.length) return toast("Tick what's being used.");
    const keep = ps.filter(i => !consumable(i)); if (keep.length) return toast(`${keep.map(shownName).join(", ")} ${keep.length === 1 ? "isn't" : "aren't"} used up. Drop, give or sell ${keep.length === 1 ? "it" : "them"} instead.`);
    const wet = ps.filter(i => i.wet || i.ruined); if (wet.length) return toast(`${wet.map(shownName).join(", ")} ${wet.length === 1 ? "is" : "are"} ${wet.some(i => i.ruined) ? "ruined" : "wet, and can't be used until dry"}.`);
    const u = {}, used = [], dry = [];
    for (const i of ps) {
      if (i.chargesMax) { if (!spendCharge(i, u)) { dry.push(shownName(i)); continue; } }
      else if (/waterskin/i.test(i.name || "")) { const f = skinsFull(i); if (!f) { dry.push(shownName(i)); continue; } u["items/" + i.id + "/water"] = f - 1; used.push("a drink from " + lc(shownName(i))); continue; }
      else { const q = i.qty || 1; u["items/" + i.id + (q > 1 ? "/qty" : "")] = q > 1 ? q - 1 : null; }
      used.push(shownName(i));
    }
    if (dry.length) toast(`Nothing left in ${dry.join(", ")}.`);
    if (!used.length) return;
    // A remedy used by a character goes on their sheet as an effect (two draughts at once; a third ends the oldest)
    if (t === "pc") {
      const sh = store.get("sheets/" + id) || {}, fx = Object.assign({}, sh.effects || {}), now = [];
      for (const i of ps) {
        const e = useEffect(catalogMatch(i.bazaar || i.name)); if (!e || e.now) { if (e && e.now) now.push(`${shownName(i)}: ${e.text}`); continue; }
        if (e.ends) for (const [k, x] of Object.entries(fx)) if (x.draught) { u["sheets/" + id + "/effects/" + k] = null; delete fx[k]; }
        const lim = ruleNum("effects", "draught_limit", 2), ds = Object.entries(fx).filter(([, x]) => x.draught).sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
        if (e.draught && ds.length >= lim) { u["sheets/" + id + "/effects/" + ds[0][0]] = null; now.push(`${ds[0][1].name} ends (only ${lim} draughts at once).`); }
        const k = uid("e"); u["sheets/" + id + "/effects/" + k] = { name: e.name, text: e.text, from: shownName(i), until: e.until, draught: e.draught, at: Date.now(), date: store.get("meta/date") };
        if (e.draught) fx[k] = { draught: true, at: Date.now(), name: e.name };
      }
      if (now.length) toast(now.join(" "));
    }
    store.commit(u, { label: "using " + used.join(", "), log: { kind: "item", keeperOnly: hiddenAt(at) || undefined, text: say("inv.used", { who: cap1(ownerName(at)), item: used.join(", ") }) } });
  };
  $("mark").onclick = () => { const ps = picked(); if (!ps.length) return toast("Tick what to mark."); markDialog(ps); };
  $("split").onclick = () => { const ps = picked(); if (ps.length !== 1) return toast("Tick the one stack to split."); splitStack(ps[0], !!locs); };
  $("soakOne").onclick = () => { const ps = picked(); if (!ps.length) return toast("Tick what got wet."); ask(`<h2>Waterlog Them?</h2><p class="sub">${esc(ps.map(shownName).join(", "))}</p><div class="grid"><label>How wet</label><select name="lv"><option value="spray">Rain and spray: wet until dry</option><option value="heavy">Heavy rain: what would be ruined is</option><option value="under">Went under: soaked through</option></select></div>`, fd => soakItems(ps, SOAK_WHY[fd.get("lv")] || "waterlogged", {}, fd.get("lv") || "under"), "Waterlog"); };
  if ($("letter")) $("letter").onclick = () => ask(`<h2>A Letter</h2><div class="grid"><label>Letter:</label><input type="text" name="w" placeholder="from Morvaine, to the harbormaster..." required><label>What it says</label><textarea name="n" rows="3" placeholder="optional"></textarea></div><p class="note">Small, and ruined by a soaking unless it's kept dry.</p>`, async fd => {
    const name = "Letter: " + String(fd.get("w")).trim();
    await store.commit({ ["items/" + uid("i")]: { name, qty: 1, at, loc: "backpack", letter: true, size: "small", soak: "ruined", notes: String(fd.get("n") || "").trim() } }, { label: "a letter", log: { kind: "item", text: say("inv.added", { item: name, who: ownerName(at) }) } });
  }, "Add it");
  if ($("gunsmith")) $("gunsmith").onclick = () => { const ps = picked(); if (ps.length !== 1) return toast("Tick the one gun to take to the gunsmith."); gunsmithDialog(at, ps[0]); };
  if ($("addAmmo")) $("addAmmo").onclick = () => ask(`<h2>Add Ammunition</h2><div class="grid"><label>Kind</label><select name="k"><option value="arrow">Arrows</option><option value="bolt">Crossbow bolts</option><option value="ball">Balls and powder</option><option value="shot">Scattershot and powder</option><option value="needle">Blowgun needles</option><option value="sling">Sling bullets</option></select><label>How many</label><input type="number" name="n" min="1" value="20"></div>`, fd => addAmmo(at, fd.get("k"), Math.max(1, +fd.get("n"))), "Add");
  if ($("take")) $("take").onclick = () => { const ps = picked(); if (!ps.length) return toast("Tick what's being taken."); takeDialog(at, ps); };
}

/* ---------------- Coin dialogs ---------------- */
function coinDialog(title, done) {
  ask(`<h2>${esc(title)}</h2><div class="grid">${C.denominations().slice().reverse().map(d => `<label>${esc(d.id)}</label><input type="number" name="${d.id}" min="0" value="0">`).join("")}<label>Or shells</label><input type="number" name="sh" min="0" value="0" title="made into standard coins"></div>`, fd => {
    const c = {}; for (const d of C.denominations()) { const n = parseInt(fd.get(d.id)) || 0; if (n) c[d.id] = n; }
    const all = C.add(c, C.standard(parseInt(fd.get("sh")) || 0));
    if (!C.total(all)) return toast("No coin given.");
    done(all);
  }, "Done");
}
export const allPurses = () => [...sheets().map(s => ["pc-" + s.id, s.name]), ["party", "The Party Chest"], ...places().filter(p => p.kind !== "ashore").map(p => ["chest-" + p.id, "Chest at " + p.name])];
function giveCoinDialog(from) {
  ask(`<h2>Give Coin</h2><div class="grid"><label>To</label><select name="to">${allPurses().filter(([k]) => k !== from).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("")}</select><label>Amount (SH)</label><input type="number" name="a" min="1" required></div>`, async fd => {
    const a = +fd.get("a"), to = fd.get("to"), r = C.pay(purse(from).coins, a);
    if (!r.ok) return toast(`Not enough coin: ${C.shells(r.short)} short.`);
    // The coins handed over go across; the change comes back to the giver.
    await store.commit({ ["purses/" + from + "/coins"]: r.after, ["purses/" + to + "/coins"]: C.add(purse(to).coins, C.standard(a)) }, { label: "giving coin", log: { kind: "coin", text: say("inv.coinGiven", { from: cap1(purseName(from)), amount: C.shells(a), to: purseName(to) }), purse: from, purses: [to] } });
  }, "Give");
}
/* Even split among the chosen, leftover to the Party Chest; or a custom split. */
function splitDialog(from) {
  const pcs = sheets();
  ask(`<h2>Split the Coin</h2><p class="sub">${esc(cap1(purseName(from)))} holds ${C.shells(purseTotal(from))}.</p><div class="grid"><label>Amount to split</label><input type="number" name="a" min="1" value="${purseTotal(from)}"></div>
    <div class="choices">${pcs.map(s => `<label class="inline"><input type="checkbox" name="who" value="${esc(s.id)}" checked> ${esc(s.name)} <input type="number" name="c-${esc(s.id)}" placeholder="custom" style="width:90px"></label>`).join("")}</div>
    <p class="note">Leave the custom boxes empty to split evenly between the ticked; anything that can't be split evenly goes to the Party Chest.</p>`, async fd => {
    const a = +fd.get("a"), who = fd.getAll("who"); if (!who.length) return toast("Tick who shares.");
    const custom = who.map(id => parseInt(fd.get("c-" + id)) || 0), anyCustom = custom.some(Boolean);
    let shares, left;
    if (anyCustom) { shares = custom; left = a - sum(custom); if (left < 0) return toast("The custom shares come to more than the amount."); }
    else { const s = C.splitEven(a, who.length); shares = who.map(() => s.each); left = s.left; }
    const r = C.pay(purse(from).coins, a); if (!r.ok) return toast(`Not enough coin: ${C.shells(r.short)} short.`);
    const u = { ["purses/" + from + "/coins"]: r.after };
    who.forEach((id, i) => { if (shares[i]) u["purses/pc-" + id + "/coins"] = C.add(purse("pc-" + id).coins, C.standard(shares[i])); });
    if (left && from !== "party") u["purses/party/coins"] = C.add(purse("party").coins, C.standard(left));
    else if (left && from === "party") u["purses/party/coins"] = C.add(u["purses/party/coins"], C.standard(left));
    await store.commit(u, { label: "splitting coin", log: { kind: "coin", text: say("inv.split", { amount: C.shells(a), shares: who.map((id, i) => `${(store.get("sheets/" + id) || {}).name} ${C.shells(shares[i])}`).join(", "), left: left ? C.shells(left) : "" }), purse: from } });
  }, "Split it", { extraButtons: `<button type="button" class="sm" id="allParty">All to the Party Chest</button>` });
  const b = document.getElementById("allParty"); if (b) b.onclick = async () => {
    if (from === "party") return toast("It's already in the Party Chest.");
    const all = purse(from).coins; document.querySelector(".pop .cancel")?.click();
    await store.commit({ ["purses/" + from + "/coins"]: {}, ["purses/party/coins"]: C.add(purse("party").coins, all) }, { label: "putting coin in the Party Chest", log: { kind: "coin", text: say("inv.toChest", { amount: C.shells(C.total(all)) }), purse: from } });
  };
}

/* ---------------- Item dialogs ---------------- */
function buyDialog(at) {
  const cat = (CATALOG || []).filter(c => !c.single);   // ammunition is sold by the pack; single rounds are only found
  const pid = at.startsWith("pc:") ? "pc-" + at.slice(3) : purseId(at) || "party";
  ask(`<h2>Buy</h2><div class="grid"><label>Pays</label><select name="purse">${allPurses().map(([k, n]) => `<option value="${esc(k)}" ${k === pid ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>
    <label>Item</label><span><input type="text" name="q" list="bazaarList" placeholder="search the Bazaar" required autocomplete="off"><span class="mini"><a href="#" id="pickCat">Look through the Bazaar</a> &middot; ammunition is sold by the pack</span></span><datalist id="bazaarList">${cat.map(c => `<option value="${esc(c.name)}">${esc(catLine(c))}</option>`).join("")}</datalist>
    <label>How many</label><input type="number" name="n" min="1" value="1"><label>Price paid (SH)</label><input type="number" name="p" min="0" style="min-width:9em" title="the market price once an item is picked; change it if they paid otherwise"></div><p class="note" id="mkt"></p>`, async fd => {
    const name = String(fd.get("q")).trim(), n = Math.max(1, +fd.get("n") || 1), c = cat.find(x => x.name.toLowerCase() === name.toLowerCase());
    const paid = fd.get("p") === "" ? (c ? c.price * n : 0) : +fd.get("p");
    payDialog(paid, fd.get("purse"), `${n > 1 ? n + " x " : ""}${name}`, () => receive(at, name, n, c, paid));
  }, "Buy");
  const q = document.querySelector(".pop input[name=q]"), mk = document.getElementById("mkt");
  const pop = q && q.closest("form"), p = pop && pop.querySelector("[name=p]"), nIn = pop && pop.querySelector("[name=n]");
  // The price box shows the market price for the count, until someone types their own
  const fill = () => { const c = cat.find(x => x.name.toLowerCase() === q.value.trim().toLowerCase()); mk.textContent = c ? `Market price: ${C.shells(c.price)} each (${c.shop}, ${c.section}). Change the price if they paid otherwise.` : ""; if (!p.dataset.touched) p.value = c ? c.price * Math.max(1, +nIn.value || 1) : ""; };
  if (q) { q.oninput = fill; q.onchange = fill; nIn.oninput = fill; p.oninput = () => { p.dataset.touched = "1"; }; }
  const pk = pop && pop.querySelector("#pickCat"); if (pk) pk.onclick = ev => { ev.preventDefault(); catalogPicker(c => { q.value = c.name; fill(); }); };
}
export async function receive(at, name, n, c, paid) {
  const u = {}, kind = ammoKind(name), cont = CONTAINERS.find(x => x.re.test(name));
  if (kind) { const count = packCount(name) * n; const left = stowAmmo(at, kind, count, u); if (left) spareInto(at, kind, left, u); await store.commit(u, { label: "buying " + name }); return; }
  const id = uid("i"), f = await itemFacts(name) || {};
  u["items/" + id] = { name, qty: n, at, loc: homeLoc({ name, holds: cont ? cont.holds : null }), water: /waterskin/i.test(name) ? 0 : null, bazaar: c ? c.name : null, paid: paid || 0, holds: cont ? cont.holds : null, cap: cont ? capOf(name, cont) : null, ready: 0, arms: !!(c && c.arms), notes: f.notes || "", chargesMax: f.charges || null, charges: f.charges || null };
  await store.commit(u, { label: "buying " + name });
}
function spareInto(at, kind, n, u) {
  const names = SPARE_NAMES;
  const ex = itemsAt(at).find(i => i.spare === kind);
  if (ex) u["items/" + ex.id + "/qty"] = (u["items/" + ex.id + "/qty"] ?? ex.qty ?? 0) + n;
  else u["items/" + uid("i")] = { name: names[kind] || kind + " (spare)", qty: n, at, loc: "backpack", spare: kind };
}
export async function addAmmo(at, kind, n) {
  const u = {}; const left = stowAmmo(at, kind, n, u); if (left) spareInto(at, kind, left, u);
  await store.commit(u, { label: "adding ammunition", log: { kind: "ammo", text: say("inv.ammo", { who: cap1(ownerName(at)), n, what: AMMO_WORDS[kind] || kind + "s", spare: left || 0 }) } });
  if (left && n !== left) toast(`${n - left} went into the ready container; ${left} more went to spare.`);
}
/* Top up a container from spare the character can reach. */
async function refill(at, contId) {
  const c = Object.assign(store.get("items/" + contId), { id: contId });
  const room = (c.cap || 20) - (c.ready || 0); if (room <= 0) return toast("It's already full.");
  const kinds = (c.holds === "gun" || c.holds === "ball") ? (bagLoad(c) ? [bagLoad(c)] : GUN_KINDS) : [c.holds];
  const sp = itemsAt(at).find(i => kinds.includes(i.spare) && (i.qty || 0) > 0);
  if (!sp) return toast("No spare to refill from.");
  const n = Math.min(room, sp.qty), u = { ["items/" + contId + "/ready"]: (c.ready || 0) + n, ["items/" + sp.id + "/qty"]: sp.qty - n };
  if (c.holds === "gun" || c.holds === "ball") u["items/" + contId + "/load"] = sp.spare;
  if (sp.qty - n <= 0) { delete u["items/" + sp.id + "/qty"]; u["items/" + sp.id] = null; }
  await store.commit(u, { label: "refilling " + c.name });
  toast(`Refilled ${c.name}: ${n} more ready.`);
}
/* Firing takes one ready round (used by the sheet's fire panel). */
/* Ammunition to hand (in a worn quiver, case or bag) and in the pack (spare), for the sheet's Actions */
export function ammoState(at, kind) {
  const ready = sum(itemsAt(at).filter(i => i.worn && takes(i, kind) && bagLoad(i) === kind), i => +i.ready || 0);
  const spare = sum(itemsAt(at).filter(i => i.spare === kind), i => +i.qty || 0);
  return { ready, spare };
}
/* Reloading from the pack: one round out of the spare */
export async function takeSpare(at, kind) {
  const sp = itemsAt(at).find(i => i.spare === kind && (i.qty || 0) > 0); if (!sp) return false;
  await store.commit({ ["items/" + sp.id + ((sp.qty || 0) > 1 ? "/qty" : "")]: (sp.qty || 0) > 1 ? sp.qty - 1 : null }, { label: "reloading from the pack" });
  return true;
}
export async function fireOne(at, kind) {
  // Only a quiver, case or bag that is worn is to hand; one in the pack has to be put on first
  const all = itemsAt(at).filter(i => takes(i, kind) && bagLoad(i) === kind && (i.ready || 0) > 0), c = all.find(i => i.worn);
  if (!c) { toast(all.length ? `The ${lc(all[0].name.replace(/\s*\(.*\)$/, ""))} isn't worn. Mark it worn in the inventory to fire from it.` : `Nothing ready to fire. Refill first (it takes an action).`); return false; }
  await store.commit({ ["items/" + c.id + "/ready"]: c.ready - 1 }, { label: "firing" });
  return true;
}
/* The fields for adding or editing an item, the same in both, in the order the Keeper thinks in:
   the real name and its real notes first, then what the players are shown. */
function itemForm(i, at, adding) {
  const k = isKeeper(), hidden = !adding && i.unid && !k, kind = i.wk !== undefined && i.wk !== null ? (i.wk || "none") : "auto";
  const realNotes = i.unid ? (i.idNotes || "") : (i.notes || ""), shownNotes = i.unid ? (i.notes || "") : "";
  return `<div class="grid">
    ${hidden ? "" : `<label>${k ? "Real name" : "Name"}</label><span><input type="text" name="name" value="${esc(i.name || "")}" required autocomplete="off"${adding ? ` list="addList"` : ""}>${adding ? `<span class="mini"><a href="#" id="pickCat">Look through the Bazaar</a></span><datalist id="addList"></datalist>` : ""}</span>`}
    ${hidden ? "" : `<label>${k ? "Real notes" : "Notes"}</label><textarea name="notes" rows="2">${esc(k ? realNotes : (i.notes || ""))}</textarea>`}
    ${k ? `<label>Shown to players as</label><input type="text" name="unid" value="${esc(i.unid || "")}" placeholder="leave empty if they know what it is">
    <label>Notes players see</label><textarea name="shownNotes" rows="2" placeholder="only while it's unidentified">${esc(shownNotes)}</textarea>` : ""}
    ${hidden ? `<label>Notes</label><textarea name="notes" rows="2">${esc(i.notes || "")}</textarea>` : ""}
    <label>How many</label><input type="number" name="qty" min="${adding ? 1 : 0}" step="any" value="${+i.qty || 1}">
    <label>Size</label><select name="size"><option value="">${adding ? "Work it out" : "As guessed (" + sizeOf(Object.assign({}, i, { size: null })) + ")"}</option><option value="big" ${i.size === "big" ? "selected" : ""}>Big</option><option value="small" ${i.size === "small" ? "selected" : ""}>Small</option></select>
    <label>When soaked</label><select name="soak"><option value="">${adding ? "Work it out" : "As guessed (" + SOAK_NAME[soakOf(Object.assign({}, i, { soak: null }))].toLowerCase() + ")"}</option>${Object.entries(SOAK_NAME).map(([v, n]) => `<option value="${v}" ${i.soak === v ? "selected" : ""}>${n}</option>`).join("")}</select>
    <label>Worn or wielded</label><select name="wk"><option value="auto" ${kind === "auto" ? "selected" : ""}>Work it out</option><option value="wear" ${kind === "wear" ? "selected" : ""}>Worn (a Wear button)</option><option value="wield" ${kind === "wield" ? "selected" : ""}>Wielded (a Wield button)</option><option value="none" ${kind === "none" ? "selected" : ""}>Neither</option></select>
    <label>Worn on</label><span class="row" title="Tick where it's worn to make it clothing: it joins the Wearing panel. Leave them all empty to go by the Bazaar.">${SLOTS.map(x => `<label class="inline"><input type="checkbox" name="sl-${x}" ${[].concat(i.slot || []).includes(x) ? "checked" : ""}> ${x[0].toUpperCase() + x.slice(1)}</label>`).join("")}${!i.slot && (rowOf(i).slot || []).length ? `<span class="mini">(the Bazaar says ${esc(rowOf(i).slot.join(", "))})</span>` : ""}</span>
    <label>Warmth</label><select name="warmth"><option value="" ${!i.warmth ? "selected" : ""}>${adding ? "Work it out" : "As the Bazaar has it (" + (rowOf(i).warmth ? WARM_SAY[rowOf(i).warmth] : "none") + ")"}</option><option value="none" ${i.warmth === "none" ? "selected" : ""}>None</option><option value="warm" ${i.warmth === "warm" ? "selected" : ""}>Warm</option><option value="cold" ${i.warmth === "cold" ? "selected" : ""}>Cold-weather</option></select>
    <label>Group</label><span><input type="text" name="group" value="${esc(i.group || "")}" list="grpForm" autocomplete="off" placeholder="none (a label of your own)"><datalist id="grpForm">${allGroups().map(g => `<option value="${esc(g)}">`).join("")}</datalist></span>
    <label>Marks</label><span class="row"><label class="inline"><input type="checkbox" name="imp" ${i.important ? "checked" : ""}> Important</label><label class="inline"><input type="checkbox" name="mag" ${i.magic ? "checked" : ""}> Magic</label>${isKeeper() && isCrewBag(i.at || at) ? `<input type="hidden" name="kitbox" value="1"><label class="inline" title="Only the Keeper can take it out of their bag; it isn't handed back when they leave"><input type="checkbox" name="kitpart" ${i.kit ? "checked" : ""}> Part of their starting kit</label>` : ""}${i.wet ? `<label class="inline"><input type="checkbox" name="wet" checked> Wet</label>` : ""}</span>
    ${i.holds ? `<label>Holds</label><input type="number" name="cap" min="1" value="${+i.cap || 20}" title="how many rounds it holds">` : ""}
    ${armorFields(i.ac)}
    <label>Charges</label><span class="row"><input type="number" name="ch" min="0" value="${i.chargesMax ? (i.charges ?? i.chargesMax) : ""}" style="width:70px" placeholder="none"> of <input type="number" name="chMax" min="0" value="${i.chargesMax || ""}" style="width:70px" placeholder="none"></span></div>`;
}
/* What the form says, as an item's fields (the name, notes and charges handled by the callers). */
function formFields(fd, i) {
  const k = isKeeper(), out = {}, unid = k ? String(fd.get("unid") || "").trim() || null : (i.unid || null);
  const real = String(fd.get("notes") || "").trim() || null, shown = k ? (String(fd.get("shownNotes") || "").trim() || null) : null;
  if (k) { out.unid = unid; if (unid) { out.notes = shown; out.idNotes = real; } else { out.notes = real; out.idNotes = null; } }
  else out.notes = real;
  out.size = fd.get("size") || null; out.soak = fd.get("soak") || null; out.group = String(fd.get("group") || "").trim() || null;
  const wk = fd.get("wk"); out.wk = wk === "auto" ? null : wk === "none" ? "" : wk;
  const sl = SLOTS.filter(x => fd.get("sl-" + x)); out.slot = sl.length ? sl : null; out.warmth = fd.get("warmth") || null;
  out.important = !!fd.get("imp"); out.magic = !!fd.get("mag");
  if (fd.get("kitbox")) out.kit = !!fd.get("kitpart") || null;
  if (i.wet) out.wet = !!fd.get("wet");
  out.ac = armorFrom(fd);
  const chMax = parseInt(fd.get("chMax")) || 0, ch = parseInt(fd.get("ch"));
  out.chargesMax = chMax || (ch > 0 && !i.chargesMax ? ch : null) || null;
  out.charges = out.chargesMax ? Math.min(out.chargesMax, ch >= 0 ? ch : out.chargesMax) : null;
  return out;
}
/* Rations typed in by hand are packed rations, eaten at dawn where there's no larder. */
const RATION_RE = /^(packed\s+)?rations?(\s*\(.*\))?$/i;
function addDialog(at) {
  const h = ask(`<h2>Add an Item</h2>${itemForm({ qty: 1 }, at, true)}<p class="note" id="addHint"></p>`, async fd => {
    const name = String(fd.get("name")).trim(), cont = CONTAINERS.find(x => x.re.test(name)), q = Math.max(1, +fd.get("qty") || 1);
    // Shells typed as an item are coin: "shells", "SH", "250 SH" (a real one off the beach is a "sea shell")
    const coin = name.replace(/,/g, "").match(/^(\d+)?\s*(shells?|sh)$/i);
    if (coin && !fd.get("mag")) {
      const n = (coin[1] ? +coin[1] : 1) * q, pid = purseId(at);
      if (!pid) return toast("Coin goes in a purse or a chest. Add it there, or call a real one a sea shell.");
      return addCoins(pid, C.standard(n), "added by hand");
    }
    const kind = !fd.get("mag") ? ammoKind(name) : null;
    if (kind) return addAmmo(at, kind, q * packCount(name));   // ammunition is counted one by one, in quivers and spare
    const f = formFields(fd, {}), ration = RATION_RE.test(name);
    const it = Object.assign({ name: ration ? "Packed rations" : name, qty: q, at, loc: ration ? "backpack" : homeLoc({ name, holds: cont ? cont.holds : null }), holds: cont ? cont.holds : null, cap: cont ? capOf(name, cont) : null, ready: 0, bazaar: (catalogMatch(name) || {}).name || null }, f);
    if (ration) { it.ration = "food"; it.notes = it.notes || "One a day. Eaten at dawn where there's no larder."; const ex = itemsAt(at).find(x => x.ration === "food" && !x.spoiled); if (ex) return store.commit({ ["items/" + ex.id + "/qty"]: (+ex.qty || 0) + q }, { label: "adding rations", log: { kind: "item", text: say("inv.added", { item: q + " packed ration" + (q === 1 ? "" : "s"), who: ownerName(at) }) } }); }
    if (/waterskin/i.test(name)) it.water = 0;
    const id = uid("i"), u = { ["items/" + id]: it };
    if (at.startsWith("pc:") && it.wk && fd.get("wearNow")) keptUpdate(Object.assign({ id }, it), "carried", u);
    await store.commit(u, { label: "adding " + name, log: { kind: "item", keeperOnly: hiddenAt(at) || undefined, text: say("inv.added", { item: it.unid || it.name, who: ownerName(at) }) } });
  }, "Add");
  const form = h.pop;
  // Suggestions from the Bazaar as the name is typed (filled once the Bazaar has been read)
  const dl = form.querySelector("#addList"), fillList = () => { if (dl) dl.innerHTML = (CATALOG || []).map(c => `<option value="${esc(c.name)}">${esc(catLine(c))}</option>`).join(""); };
  if (CATALOG && CATALOG.length) fillList(); else loadCatalog().then(fillList).catch(() => { });
  wireFacts(form.querySelector("input[name=name]"), { notes: "notes", ch: "chMax" }, document.getElementById("addHint"));
  const pc = form.querySelector("#pickCat"); if (pc) pc.onclick = ev => { ev.preventDefault(); catalogPicker(c => { const n = form.querySelector("input[name=name]"); n.value = c.name; n.dispatchEvent(new Event("change")); }, false); };
}
/* What a Bazaar row is, in a few words: its shop, price, and the traits that matter in a pack. */
const WARM_RANK = { cold: 2, warm: 1 }, WARM_SAY = { cold: "cold-weather", warm: "warm" };
const catSize = c => c.size || sizeOf({ name: c.name });
function catTraits(c) {
  const t = [];
  if (c.slot) t.push(c.slot.map(x => x[0].toUpperCase() + x.slice(1)).join(", "));
  if (c.warmth) t.push(WARM_SAY[c.warmth] || c.warmth);
  t.push(catSize(c));
  if (c.prot === "proof") t.push("waterproof"); else if (c.prot === "resist") t.push("water-resistant");
  if (c.soak) t.push(c.soak === "fine" ? "fine when soaked" : c.soak === "wet" ? "wet when soaked" : "ruined when soaked");
  return t;
}
const catLine = c => `${c.shop}: ${C.shells(c.price)} \u00b7 ${catTraits(c).join(", ")}`;
/* A look through the Bazaar: search by name, narrow by shop and section or by what it's worn on, sort
   by name, price, weight, warmth or size. Picking a row hands it back. */
function catalogPicker(onPick, buying = true) {
  const cat = (CATALOG || []).filter(c => !buying || !c.single);
  if (!cat.length) return toast("The Bazaar couldn't be read just now.");
  const secs = [...new Set(cat.map(c => c.shop + " | " + (c.section || "")))];
  const h = ask(`<h2>The Bazaar</h2><div class="row"><input type="search" id="cpQ" placeholder="search by name" style="flex:1"><select id="cpS"><option value="">Every shop and section</option>${secs.map(x => `<option value="${esc(x)}">${esc(x.replace(" | ", ": "))}</option>`).join("")}</select><select id="cpW"><option value="">Worn anywhere, or not</option>${SLOTS.map(x => `<option value="${x}">Worn: ${x[0].toUpperCase() + x.slice(1)}</option>`).join("")}<option value="-warm">Warm or cold-weather</option></select><select id="cpO"><option value="name">By name</option><option value="price">By price</option><option value="wt">By weight</option><option value="warm">Warmest first</option><option value="size">Small first</option><option value="big">Big first</option></select></div><div class="dlist cplist" id="cpL" style="max-height:50vh;overflow:auto"></div>`, () => { }, "Close", { noCancel: true, wide: true });
  const q = h.pop.querySelector("#cpQ"), sc = h.pop.querySelector("#cpS"), wn = h.pop.querySelector("#cpW"), o = h.pop.querySelector("#cpO"), L = h.pop.querySelector("#cpL");
  const byName = (a, b) => String(a.name).localeCompare(b.name), szRank = c => catSize(c) === "small" ? 0 : 1;
  const draw = () => {
    const t = lc(q.value.trim()), s2 = sc.value, w2 = wn.value, ord = o.value;
    const rows = cat.filter(c => (!t || lc(c.name).includes(t)) && (!s2 || c.shop + " | " + (c.section || "") === s2) && (!w2 || (w2 === "-warm" ? !!c.warmth : (c.slot || []).includes(w2))))
      .sort((a, b) => (ord === "price" ? a.price - b.price : ord === "wt" ? (a.wt ?? 1e9) - (b.wt ?? 1e9) : ord === "warm" ? (WARM_RANK[b.warmth] || 0) - (WARM_RANK[a.warmth] || 0) : ord === "size" ? szRank(a) - szRank(b) : ord === "big" ? szRank(b) - szRank(a) : 0) || byName(a, b)).slice(0, 200);
    L.innerHTML = rows.map((c, k) => `<div class="drow"><div class="row" style="justify-content:space-between"><span><b>${esc(c.name)}</b> <span class="tag">${esc(c.shop)}${c.section ? ", " + esc(c.section) : ""}</span>${c.warmth ? ` <span class="chip good">${esc(WARM_SAY[c.warmth] || c.warmth)}</span>` : ""}<div class="mini">${esc(catTraits(c).filter(x => x !== WARM_SAY[c.warmth]).join(" \u00b7 "))}</div>${c.note ? `<div class="mini">${esc(String(c.note).slice(0, 140))}</div>` : ""}</span><span class="row"><span class="tag">${C.shells(c.price)}${c.wt != null ? " &middot; " + c.wt + " lb" : ""}</span><button class="sm" data-cp="${cat.indexOf(c)}">Pick</button></span></div></div>`).join("") || `<p class="note">Nothing matches.</p>`;
    L.querySelectorAll("[data-cp]").forEach(b => b.onclick = ev => { ev.preventDefault(); h.close(); onPick(cat[+b.dataset.cp]); });
  };
  q.oninput = draw; sc.onchange = draw; wn.onchange = draw; o.onchange = draw; draw(); q.focus();
}
/* As a name is chosen, fill in what the Bazaar and the index know, without overwriting what was typed. */
function wireFacts(inp, fields, hint) {
  if (!inp) return;
  const form = inp.form, filled = {};
  const put = (k, v) => { const el = form.querySelector(`[name=${fields[k]}]`); if (!el || v == null || v === "") return; if (el.value === "" || filled[k] === el.value) { el.value = v; filled[k] = String(el.value); } };
  const run = async () => {
    const f = await itemFacts(inp.value); if (!f || (!f.found && !f.ammo && !f.cont)) { if (hint) hint.textContent = ""; return; }
    put("notes", f.notes); put("ch", f.charges);
    if (hint) hint.textContent = f.ammo ? `Ammunition: ${f.pack > 1 ? f.pack + " to a pack, " : ""}counted one by one. It fills a ${f.ammo === "arrow" ? "quiver" : f.ammo === "bolt" ? "bolt case" : (f.ammo === "ball" || f.ammo === "shot") ? "shot bag" : "container"} first, and the rest goes to spare.` : f.cont ? `A ${f.cont.cap}-round ${f.cont.holds === "gun" ? "shot bag, for balls or scattershot (one kind at a time)" : f.cont.holds + " container"}: ammunition added later fills it first.` : f.gun ? "A firearm: a gunsmith can fit it with one mod (Gunsmith... in the inventory)." : "";
  };
  inp.addEventListener("change", run); inp.addEventListener("input", () => { clearTimeout(inp._t); inp._t = setTimeout(run, 250); });
}
/* The gunsmith fits one mod to a gun, for good. It is paid for, and it changes the gun on the sheet. */
export const gunOf = i => { const c = (CATALOG || []).find(x => x.name === i.bazaar) || catalogMatch(String(i.name).replace(/\s*\+\d+$/, "")); return c && c.gun ? c : null; };
function gunsmithDialog(at, item) {
  const g = gunOf(item);
  if (!g) return toast(`${item.name} isn't a firearm the Bazaar knows, so the gunsmith can't work on it.`);
  if (item.mod) return toast(`${item.name} already carries a mod (${item.mod}). A gun takes only one, and it's for good.`);
  const fits = modsFor(g.name, g.note);
  if (!fits.length) return toast("None of the gunsmith's mods fit that gun.");
  const pid = purseId(at) || "party";
  ask(`<h2>The Gunsmith</h2><p class="sub">${esc(item.name)}. A gun takes one mod, and every mod is permanent.</p>
    <div class="choices">${fits.map((m, i) => `<label class="inline"><input type="radio" name="m" value="${i}" ${i ? "" : "checked"}> <b>${esc(m.name)}</b>, ${C.shells(m.price)}: <span class="mini">${esc(m.effect)}</span></label>`).join("")}</div>
    <div class="grid"><label>Paid from</label><select name="purse">${allPurses().map(([k, n]) => `<option value="${esc(k)}" ${k === pid ? "selected" : ""}>${esc(n)}</option>`).join("")}</select><label>Price paid (SH)</label><input type="number" name="p" min="0" style="min-width:9em" value="${fits[0].price}"></div>`, fd => {
    const m = fits[+fd.get("m")], paid = fd.get("p") === "" ? m.price : +fd.get("p");
    payDialog(paid, fd.get("purse"), `a ${m.name.toLowerCase()} fitted to ${item.name}`, () => { const u = {}, one = (+item.qty || 1) > 1 ? splitOff(item, 1, u) : item; if (one.worn === false && item.worn) setF(u, one.id, "worn", true); setF(u, one.id, "mod", m.name); return store.commit(foldNew(u), { label: "fitting a " + m.name.toLowerCase() }); });
  }, "Pay the gunsmith");
  { const p = [...document.querySelectorAll(".pop [name=p]")].pop(); [...document.querySelectorAll(".pop input[name=m]")].forEach(r => r.onchange = () => { p.value = fits[+r.value].price; }); }
}
function sellDialog(at, items) {
  const pid = purseId(at) || "party";
  ask(`<h2>Sell</h2><div class="dlist">${items.map(i => { const c = (CATALOG || []).find(x => x.name === i.bazaar) || (!i.magic && !/\+\d/.test(i.name) ? catalogMatch(i.name) : null); const hint = i.worth ? i.worth * (i.qty || 1) : c ? Math.floor(c.price * (/engraved/i.test(i.mod || "") ? 1 : ruleNum("selling", c.arms ? "arms_and_armor" : "used_gear", 0.5))) * (i.qty || 1) : null; return `<div class="drow" data-each="${hint != null ? hint / (i.qty || 1) : ""}">${esc(i.name)} x${i.qty || 1}${c && !i.worth ? ` <span class="mini">(market ${C.shells(c.price * (i.qty || 1))}${hint != null ? `; shops usually pay about ${C.shells(hint)}` : ""})</span>` : hint != null ? ` <span class="mini">(worth about ${C.shells(hint)})</span>` : ""}<div class="row">${stacky(i) ? `<label class="inline">How many <input type="number" name="n-${esc(i.id)}" min="1" max="${+i.qty}" value="${+i.qty}" style="width:5em"></label>` : ""}<label class="inline">Received (SH) <input type="number" name="r-${esc(i.id)}" min="0" style="min-width:9em" value="${hint ?? ""}"></label></div></div>`; }).join("")}</div>
    <div class="grid"><label>Coin goes to</label><select name="purse">${allPurses().map(([k, n]) => `<option value="${esc(k)}" ${k === pid ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>`, fd => {
    const go2 = async () => {
      const to = fd.get("purse"); let got = 0; const u = {};
      for (const i of items) { got += parseInt(fd.get("r-" + i.id)) || 0; const n = countOf(i, fd); if (stacky(i) && n < +i.qty) u["items/" + i.id + "/qty"] = +i.qty - n; else u["items/" + i.id] = null; }
      u["purses/" + to + "/coins"] = C.add(purse(to).coins, C.standard(got));
      await store.commit(u, { label: "selling", log: { kind: "sell", text: say("inv.sold", { items: items.map(i => stacky(i) && countOf(i, fd) < +i.qty ? `${countOf(i, fd)} ${shownName(i)}` : shownName(i)).join(", "), amount: C.shells(got), purse: purseName(to) }), purse: to } });
    };
    if (items.some(i => i.important)) confirmTwice("Sell Something Important?", items.filter(i => i.important).map(i => i.name).join(", ") + " is marked Important.", "Sell it", go2); else go2();
  }, "Sell");
  // the price offered follows how many are sold
  document.querySelectorAll(".pop .drow[data-each]").forEach(r => { const n = r.querySelector("input[name^='n-']"), got = r.querySelector("input[name^='r-']"), each = parseFloat(r.dataset.each); if (n && got && !isNaN(each)) n.oninput = () => { got.value = Math.floor(each * (parseInt(n.value) || 0)); }; });
}
/* ---------------- Encounters: each foe's pack, made from its card ----------------
   A card's Wears (put on), Gear and Carries (its draughts) go into each copy's pack, and its Loot is
   rolled for each copy: coin ("2d6 x 10 SH"), or a thing with how many ("1d4") or its chance ("25%"). */
function amount(n) {
  const t = String(n || "").trim(); if (!t) return 1;
  const pc = t.match(/^(\d+)\s*%$/); if (pc) return rnd(100) <= +pc[1] ? 1 : 0;
  return Math.max(0, roll(t.replace(/\s+/g, "")).total || 0);
}
function coinsFrom(name) {
  const m = String(name).replace(/,/g, "").match(/^(.*?)\s*(?:x|\*)\s*(\d+)\s*SH$/i) || String(name).replace(/,/g, "").match(/^(.*?)\s*SH$/i);
  if (!m) return null; const base = Math.max(0, roll(m[1].replace(/\s+/g, "")).total || 0); return base * (m[2] ? +m[2] : 1);
}
export function packFor(foeId, card, u = {}) {
  const at = "foe:" + foeId, put = (name, qty, extra = {}) => {
    const c = catalogMatch(name); u["items/" + uid("i")] = Object.assign({ name: c ? c.name : name, qty, at, bazaar: c ? c.name : null, notes: "" }, extra);
  };
  for (const w of toArr(card.wears)) put(w, 1, { worn: true });
  for (const g of toArr(card.gear)) put(g.name, Math.max(1, +g.n || 1));
  for (const x of toArr(card.carry)) put(x.name, Math.max(1, +x.n || 1));
  for (const l of toArr(card.loot)) {
    const sh = coinsFrom(l.name); if (sh != null) { if (sh > 0) put("Coins", 1, { coins: sh, size: "small", soak: "fine" }); continue; }
    const n = amount(l.n); if (n > 0) put(l.name, n);
  }
  return u;
}
/* Search the bodies: everything the fallen carried (worn clothes come off bloodied) and the encounter's
   spoils go into one loot pile, revealed. */
export async function searchBodies(placeId, name) {
  const foes = Object.entries(store.get("screen/foes") || {}).filter(([k, f]) => f && k[0] !== "_" && typeof f === "object" && (+f.hp || 0) <= 0 && !f.gone && !f.searched);
  const list = [...foes.flatMap(([id]) => itemsAt("foe:" + id)), ...itemsAt("enc:pool")];
  if (!list.length) return toast("The fallen carry nothing worth taking.");
  const pl = uid("l"), u = { ["piles/" + pl]: { name: name || "The fallen", place: placeId || null, revealed: true } };
  handOver(list.filter(i => !i.in), "pile:" + pl, u);
  for (const i of list) if (i.worn && isClothing(i) && !i.ruined) { u["items/" + i.id + "/name"] = "Bloodied " + lc(i.name[0]) + i.name.slice(1); u["items/" + i.id + "/bloodied"] = true; }
  for (const [id] of foes) u["screen/foes/" + id + "/searched"] = true;
  await store.commit(u, { label: "searching the bodies", log: { kind: "pile", text: say("inv.pileOpen", { pile: name || "The fallen" }), place: placeId || null } });
  return pl;
}
/* When loot is revealed, everyone looking gets a pop-up with the way to it. */
let SEEN_PILES = null;
function watchPiles() {
  const open = store.all("piles").filter(p => p.revealed).map(p => p.id);
  if (SEEN_PILES === null) { SEEN_PILES = new Set(open); return; }
  const fresh = open.filter(id => !SEEN_PILES.has(id)); fresh.forEach(id => SEEN_PILES.add(id));
  if (!fresh.length || isKeeper()) return;
  const ps = fresh.map(id => store.get("piles/" + id) || {});
  tell("Loot!", `<p>${fresh.map((id, k) => `<a href="#/inv/pile:${esc(id)}">${esc(ps[k].name || "Loot")}</a>${ps[k].place ? ` <span class="mini">at ${esc((place(ps[k].place) || {}).name || "")}</span>` : ""}`).join("<br>")}</p><p class="mini">There for the taking.</p>`);
}
/* The crew's sea bags: one for each bunk of crew (a crowd shares theirs). */
export const crewBags = () => store.all("people").map(p => bagOf(p)).filter(Boolean).map(at => [at, "Sea bag: " + ownerName(at)]);
/* A starting kit made into items in a sea bag: free, each ticked as part of their kit. A name the
   Bazaar sells becomes that item; any other becomes an item of its own, and a weapon takes its damage
   from the card's attack of the same name. */
export function kitUpdate(at, kit, card, u = {}) {
  for (const k of kit || []) {
    const c = catalogMatch(k.name), worn = k.how !== "packed", a = card && (card.attacks || []).find(x => lc(x.name) === lc(k.name));
    u["items/" + uid("i")] = {
      name: c ? c.name : k.name, qty: k.qty || 1, at, loc: worn ? "carried" : "backpack", worn, bazaar: c ? c.name : null, paid: 0, kit: true,
      wk: k.how === "wielded" ? "wield" : k.how === "worn" && !c ? "wear" : null,
      atk: a ? { bonus: a.bonus, damage: a.damage || "", note: a.note || "" } : null,
    };
  }
  return u;
}
/* A crew member taking up a weapon or buckling on armor from their bag, for the log. */
function crewArms(i) {
  if (!i || i.worn || !isCrewBag(i.at)) return null;
  if (isArmor(i)) return { kind: "crew", text: say("crew.bucklesOn", { name: ownerName(i.at), item: shownName(i) }) };
  if (wearKind(i) === "wield") return { kind: "crew", text: say("crew.takesUp", { name: ownerName(i.at), item: shownName(i) }) };
  return null;
}
/* Taking something out of a crew member's starting kit is the Keeper's to allow. */
function kitGuard(list, verb, go2) {
  const kit = list.filter(i => i.kit && isCrewBag(i.at)); if (!kit.length) return go2();
  const names = kit.map(shownName).join(", "), whose = ownerName(kit[0].at), many = kit.length > 1;
  if (!isKeeper()) return toast(`${names} ${many ? "are" : "is"} part of ${whose}'s starting kit: only the Keeper can ${verb} ${many ? "them" : "it"}.`);
  confirmBox("Part of Their Kit", `${names} ${many ? "are" : "is"} part of ${whose}'s starting kit. ${verb[0].toUpperCase() + verb.slice(1)} ${many ? "them" : "it"} all the same?`, verb[0].toUpperCase() + verb.slice(1) + " it", go2);
}
/* How warmly a crew member is dressed, from what they wear out of their sea bag (null: no bag yet). */
export function crewDress(p) {
  const at = bagOf(p); if (!at) return null;
  const its = itemsAt(at); if (!its.length) return null;
  return dressFrom(outfitFrom(its.filter(i => i.worn && isClothing(i))));
}
/* Dress the crew: each one changes into what in their own sea bag gives the warmth asked for. Nothing
   warm takes off the warm things (plain clothes stay on); warm puts on a warm layer and takes off
   cold-weather gear; cold-weather puts it on, with a hat and gloves if they have them. Anyone short
   is named, so the players know what to buy. */
const DRANK = { none: 0, warm: 1, cold: 2, full: 2 }, W = i => warmthOf(i) || "none";
export async function dressCrew(pid, level) {
  const ps = peopleAt(pid).filter(p => bagOf(p)), short = [], ship = (place(pid) || {}).name || "";
  for (const p of ps) {
    const at = bagOf(p), its = () => itemsAt(at).filter(i => isClothing(i) && !i.holds && !isArmor(i) && !i.ruined);
    const on = (i, hood) => store.commit(foldNew(wearUpdate(i, {}, hood)), { undo: false, label: "dressing the crew" });
    const off = i => store.commit(keptUpdate(i, "backpack", {}), { undo: false, label: "dressing the crew" });
    const best = (slot, ok) => its().filter(i => slotsOf(i).includes(slot) && ok(W(i))).sort((a, b) => DRANK[W(b)] - DRANK[W(a)])[0];
    if (level === "none") { for (const i of its().filter(i => i.worn && W(i) !== "none")) await off(i); }
    if (level === "warm") {
      for (const i of its().filter(i => i.worn && W(i) === "cold")) await off(i);
      if (DRANK[dressFrom(outfitFrom(its().filter(i => i.worn)))] < 1) { const c = best("outer", w => w === "warm") || best("body", w => w === "warm"); if (c) await on(c); }
    }
    if (level === "cold") {
      if (DRANK[dressFrom(outfitFrom(its().filter(i => i.worn)))] < 2) { const c = best("outer", w => w === "cold") || best("body", w => w === "cold"); if (c) await on(c); }
      // no cold-weather gear: the warmest they have
      if (DRANK[dressFrom(outfitFrom(its().filter(i => i.worn)))] < 1) { const c = best("outer", w => w === "warm") || best("body", w => w === "warm"); if (c) await on(c); }
      for (const sl of ["head", "hands"]) if (!its().some(i => i.worn && slotsOf(i).includes(sl) && W(i) !== "none")) { const c = best(sl, w => w !== "none"); if (c && !(hooded(c) && c.worn)) await on(c, sl === "head" ? true : undefined); }
    }
    // clothes on their back, whatever the weather
    if (!its().some(i => i.worn && slotsOf(i).includes("body"))) { const c = best("body", w => level === "none" ? w === "none" : level === "warm" ? w !== "cold" : true); if (c) await on(c); }
    const got = dressFrom(outfitFrom(its().filter(i => i.worn)));
    const name = ownerName(at);
    if (level === "warm" && DRANK[got] < 1) short.push(`${name}: something warm (a warm coat or warm clothes)`);
    if (level === "cold" && DRANK[got] < 2) short.push(`${name}: cold-weather gear (a cold-weather coat or suit)`);
  }
  await store.commit({}, { undo: false, label: "dressing the crew", log: { kind: "crew", text: say(level === "cold" ? "crew.dressCold" : level === "warm" ? "crew.dressWarm" : "crew.dressNone", { ship }), place: pid } });
  if (short.length) tell("Short of Gear", `<p>These hands don't have it in their sea bags. Buy it for them at the next merchant (Buy for the crew on the bunks).</p><ul>${short.map(x => `<li>${esc(x)}</li>`).join("")}</ul>`);
  else toast("The crew are dressed.");
}
/* Guns in the crew's hands get wet in the rain like anyone's (a gun in hand isn't covered). */
export async function wetCrewGuns(pids) {
  const u = {};
  for (const pid of new Set(pids)) for (const p of peopleAt(pid)) { const at = bagOf(p); if (!at) continue; for (const i of itemsAt(at)) if (i.worn && !i.wet && gunOf(i)) u["items/" + i.id + "/wet"] = true; }
  if (Object.keys(u).length) await store.commit(u, { undo: false, label: "the crew's guns get wet" });
}
export const buyFor = at => buyDialog(at);
const holders = () => [...sheets().map(s => ["pc:" + s.id, s.name]), ...crewBags(), ["chest:party", "The Party Chest"], ...places().filter(p => p.kind !== "ashore").map(p => ["chest:" + p.id, "Chest at " + p.name]), ...(isKeeper() ? store.all("piles").map(p => ["pile:" + p.id, "Loot: " + p.name]) : [])];
/* How many of each stack: a box per stack (a container with things inside goes whole). countOf reads it;
   takeCounts swaps a part of a stack for a new item of that many, so only they go. */
const stacky = i => (+i.qty || 1) > 1 && !inside(i).length;
const countRows = items => items.filter(stacky).map(i => `<label>How many: ${esc(shownName(i))}</label><input type="number" name="n-${esc(i.id)}" min="1" max="${+i.qty}" value="${+i.qty}">`).join("");
const countOf = (i, fd) => stacky(i) ? Math.max(1, Math.min(+i.qty, parseInt(fd.get("n-" + i.id)) || +i.qty)) : (+i.qty || 1);
function takeCounts(items, fd, u) { return items.map(i => { const n = countOf(i, fd); return stacky(i) && n < +i.qty ? splitOff(i, n, u) : i; }); }
function giveDialog(at, items) {
  ask(`<h2>Give</h2><div class="grid"><label>To</label><select name="to">${holders().filter(([k]) => k !== at).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("")}</select>${countRows(items)}</div>`, async fd => {
    const to = fd.get("to"), u = {}; items = takeCounts(items, fd, u); handOver(items, to, u); foldNew(u);
    await store.commit(u, { label: "giving", log: { kind: "give", keeperOnly: hiddenAt(at) || hiddenAt(to) || undefined, text: say("inv.given", { who: cap1(ownerName(at)), items: items.map(shownName).join(", "), to: ownerName(to) }) } });
  }, "Give");
}
function takeDialog(at, items) {
  ask(`<h2>Take</h2><div class="grid"><label>Into</label><select name="to">${holders().filter(([k]) => !k.startsWith("pile:")).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("")}</select>${countRows(items)}</div>`, async fd => {
    const to = fd.get("to"), u = {}; items = takeCounts(items, fd, u); handOver(items, to, u); foldNew(u);
    await store.commit(u, { label: "taking loot", log: { kind: "loot", keeperOnly: hiddenAt(at) || undefined, text: say("inv.taken", { who: cap1(ownerName(to)), items: items.map(i => i.unid || i.name).join(", "), from: ownerName(at) }) } });
  }, "Take");
}
/* Identifying: the true name shows, and the notes written for "once identified" take the place of
   the notes the players had (the Keeper's). One approved log line each. */
async function identify(items) {
  const u = {};
  for (const i of items) { if (!i.unid) continue; u["items/" + i.id + "/unid"] = null; if (i.idNotes) { u["items/" + i.id + "/notes"] = i.idNotes; u["items/" + i.id + "/idNotes"] = null; } }
  if (!Object.keys(u).length) return;
  await store.commit(u, { label: "identifying" });
  for (const i of items.filter(i => i.unid)) store.commit({}, { log: { kind: "identify", text: say("inv.identified", { shown: i.unid, real: i.name }) } });
}
/* Editing one item. Players change what they can see; the Keeper also sets what it's shown as and
   the notes that replace the shown ones once it's identified. */
/* ---------------- Carried rations and waterskins ----------------
   Packed rations go with a character; where they sleep with no larder to feed them (ashore, or fed
   elsewhere), dawn eats one of these first, and a full waterskin is drunk. */
const larderPlaces = () => places().filter(p => (p.kind === "ship" || p.kind === "store") && store.get("holds/" + p.id));
function drawDialog(at) {
  const lp = larderPlaces(), here = (personOfAt(at) || {}).place || "";
  if (!lp.length) return toast("No ship or storehouse has stores to draw from.");
  const skins = itemsAt(at).filter(i => /waterskin/i.test(i.name)), empty = sum(skins, i => (+i.qty || 1) - skinsFull(i));
  ask(`<h2>Draw Rations</h2><div class="grid"><label>From</label><select name="p">${lp.map(p => `<option value="${esc(p.id)}" ${p.id === here ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
    <label>Food rations</label><input type="number" name="f" min="0" value="3"><label>Spoiled food rations</label><input type="number" name="sp" min="0" value="0" title="taken from the spoiled stores; they keep their spoilage and owe its save when eaten">
    <label>Waterskins to fill</label><input type="number" name="w" min="0" max="${empty}" value="${empty}" ${empty ? "" : "disabled"}></div>
    <p class="note">${empty ? `${empty} empty waterskin${empty === 1 ? "" : "s"}: one water ration fills each.` : "No empty waterskins to fill."} Packed rations are eaten first at dawn wherever there's no larder to feed them, the good ones before the spoiled.</p>`, async fd => {
    const L = await import("./larder.js"), pid = fd.get("p"), f = Math.max(0, parseInt(fd.get("f")) || 0), sp = Math.max(0, parseInt(fd.get("sp")) || 0), w = Math.min(empty, Math.max(0, parseInt(fd.get("w")) || 0)), who = ownerName(at);
    const u = {}; let note = [];
    if (f) { const r = await L.packRations(pid, false, f, who); if (r.got) { addPacked(at, r.parts, null, u); note.push(`${r.got} food ration${r.got === 1 ? "" : "s"}`); } else toast("No good food in those stores."); }
    if (sp) { const r = await L.packRations(pid, false, sp, who, true); if (r.got) { addPacked(at, r.parts, r.props[0] || "Sour", u); note.push(`${r.got} spoiled ration${r.got === 1 ? "" : "s"}`); } else toast("No spoiled food in those stores."); }
    if (w) { const r = await L.packRations(pid, true, w, who); fillSkins(skins, r.got, u); if (r.got) note.push(`${r.got} waterskin${r.got === 1 ? "" : "s"} filled`); else toast("No water in those stores."); }
    if (Object.keys(u).length) await store.commit(u, { label: "drawing rations", log: { kind: "item", text: `${cap1(who)} draws ${note.join(" and ")} from the stores of ${(place(pid) || {}).name}.` } });
  }, "Draw them");
}
/* Packed rations go in a stack of their own kind: good with good, and spoiled with the same spoilage. */
/* Packed rations drawn from a hold: one stack for each kind and Keep Die, so they keep spoiling as the
   stores they came from would have. */
function addPacked(at, parts, spoiled, u) {
  for (const p of parts) {
    const n = Math.floor(p.rations + 1e-9); if (n <= 0) continue;
    const sp = spoiled ? (p.spoil || spoiled) : null;
    const key = i => i.ration === "food" && (i.spoiled || null) === (sp || null) && i.src === p.src && (i.keep || null) === (p.die || null) && (i.days || null) === (p.days || null);
    const ex = itemsAt(at).find(key) || Object.entries(u).filter(([k, v]) => /^items\/[^/]+$/.test(k) && v && key(v)).map(([k, v]) => Object.assign({ id: k.slice(6) }, v))[0];
    if (ex) { u["items/" + ex.id + "/qty"] = (+(u["items/" + ex.id + "/qty"] ?? ex.qty) || 0) + n; continue; }
    u["items/" + uid("i")] = { name: `Packed rations (${lc(p.name)}${sp ? ", spoiled" : ""})`, qty: n, at, loc: "backpack", ration: "food", spoiled: sp || null, src: p.src, keep: p.die || null, days: p.days || null, spoil: p.spoil || "Sour", how: p.how || "", size: "small", notes: sp ? `Spoiled (${sp}): whoever eats one owes its save.` : "One a day, eaten at dawn where there's no larder. It keeps as the stores it came from would." };
  }
}
function addRations(at, n, spoiled, u) {
  const ex = itemsAt(at).find(i => i.ration === "food" && (i.spoiled || null) === (spoiled || null));
  if (ex) u["items/" + ex.id + "/qty"] = (+(u["items/" + ex.id + "/qty"] ?? ex.qty) || 0) + n;
  else u["items/" + uid("i")] = { name: spoiled ? `Packed rations (spoiled, ${spoiled})` : "Packed rations", qty: n, at, loc: "backpack", ration: "food", spoiled: spoiled || null, size: "small", notes: spoiled ? `Spoiled: whoever eats one owes its save.` : "One a day. Eaten at dawn where there's no larder." };
}
/* Fill n empty skins across the stacks given. */
function fillSkins(skins, n, u) {
  for (const sk of skins) { if (n <= 0) break; const full = skinsFull(sk), room = (+sk.qty || 1) - full, put = Math.min(room, n); if (put > 0) { u["items/" + sk.id + "/water"] = full + put; n -= put; } }
}
const personOfAt = at => at.startsWith("pc:") ? linkedTo("pc", at.slice(3)) : null;
function fillDialog(at, id) {
  const i = Object.assign({ id }, store.get("items/" + id) || {}), lp = larderPlaces(), here = personOfAt(at) ? personOfAt(at).place : "", empty = (+i.qty || 1) - skinsFull(i);
  const fill = (n, why) => { const u = {}; fillSkins([i], n, u); return store.commit(u, { label: "filling waterskins", log: { kind: "item", text: `${cap1(ownerName(at))} fills ${n === 1 ? "a waterskin" : n + " waterskins"}${why}.` } }); };
  const h = ask(`<h2>Fill the Waterskin${empty > 1 ? "s" : ""}</h2>${empty > 1 ? `<div class="grid"><label>How many</label><input type="number" name="n" min="1" max="${empty}" value="${empty}"></div>` : ""}<div class="choices">
    ${lp.length ? `<button type="submit" class="choice" value="x-larder">From the stores of ${esc((lp.find(p => p.id === here) || lp[0]).name)}</button>` : ""}
    <button type="submit" class="choice" value="x-buy">Buy the water (${C.shells(ruleNum("water", "skin_fill", 4))} a skin)</button>
    <button type="submit" class="choice" value="x-free">From a stream or a well (no cost)</button></div>`, () => { }, "Close", { noCancel: true });
  h.pop.querySelectorAll(".choices button").forEach(b => b.onclick = async ev => {
    ev.preventDefault(); const nIn = h.pop.querySelector("[name=n]"), n = Math.max(1, Math.min(empty, parseInt(nIn ? nIn.value : 1) || 1)); h.close(); const v = b.value.slice(2);
    if (v === "larder") { const L = await import("./larder.js"), pid = (lp.find(p => p.id === here) || lp[0]).id, r = await L.packRations(pid, true, n, ownerName(at)); if (!r.got) return toast("No water in those stores."); fill(r.got, ` from the stores of ${(place(pid) || {}).name}`); }
    else if (v === "buy") payDialog(ruleNum("water", "skin_fill", 4) * n, purseId(at), n === 1 ? "a skin fill of water" : n + " skin fills of water", () => fill(n, ""));
    else fill(n, "");
  });
}
/* At dawn, a PC with no larder feeding them eats a packed ration and drinks a full waterskin, if they carry them. */
/* Packed rations keep spoiling as their stores would: their Keep Die rolls each morning (and rests the
   morning after it slips, but not at d4), a slip may cost some to spoilage, a turning stack loses a share
   each day, and perishables count down their days. What spoils goes to a spoiled stack of the same food. */
const KEEP = ["d20", "d12", "d10", "d8", "d6", "d4"];
function dawnRations(ctx, p, pid) {
  if (!p.link || p.link.type !== "pc") return;
  const at = "pc:" + p.link.id, name = (store.get("sheets/" + p.link.id) || {}).name || "Someone", notes = [];
  const spoilSome = (i, n, qty) => {
    n = Math.min(qty, Math.max(1, n)); const left = qty - n;
    if (left > 0) ctx.set("items/" + i.id + "/qty", left); else ctx.set("items/" + i.id, null);
    const sp = i.spoil || "Sour", ex = store.all("items").find(x => x.at === at && x.ration === "food" && x.spoiled === sp && x.src === i.src && x.id !== i.id);
    if (ex) ctx.set("items/" + ex.id + "/qty", (+ctx.get("items/" + ex.id + "/qty") || 0) + n);
    else ctx.set("items/" + uid("i"), { name: String(i.name).replace(/\)$/, ", spoiled)"), qty: n, at, loc: i.loc || "backpack", in: i.in || null, ration: "food", spoiled: sp, src: i.src || null, size: "small", notes: `Spoiled (${sp}): whoever eats one owes its save.` });
    return n;
  };
  for (const i of store.all("items").filter(x => x.at === at && x.ration === "food" && !x.spoiled && x.keep)) {
    const qty = +ctx.get("items/" + i.id + "/qty") || 0; if (qty <= 0) continue;
    const P = "items/" + i.id + "/", what = lc(String(i.name).replace(/^Packed rations \(|\)$/g, ""));
    if (i.keep === "perish") { const d = (+i.days || 1) - 1; if (d <= 0) { spoilSome(i, qty, qty); notes.push(`the ${what} have spoiled`); } else ctx.set(P + "days", d); continue; }
    if (i.keep === "turning") { const n = spoilSome(i, Math.ceil(qty * rnd(4) * 0.1), qty); notes.push(`${n} of the ${what} spoiled`); continue; }
    if (!KEEP.includes(i.keep)) continue;
    if (i.rest) { ctx.set(P + "rest", null); continue; }
    if (rnd(+i.keep.slice(1)) !== 1) continue;
    const k = KEEP.indexOf(i.keep), to = k === KEEP.length - 1 ? "turning" : KEEP[k + 1];
    ctx.set(P + "keep", to); if (KEEP.includes(to) && to !== "d4") ctx.set(P + "rest", true);
    let lost = 0; if ((i.how === "Hardy" && rnd(6) <= 2) || (i.how === "Delicate" && rnd(4) <= 2)) lost = spoilSome(i, Math.ceil(qty * rnd(4) * 0.05), qty);
    notes.push(`the ${what} slip to ${to === "turning" ? "Turning" : to}${lost ? `, and ${lost} spoiled` : ""}`);
  }
  if (notes.length) ctx.line(`${name}'s packed food: ${notes.join("; ")}.`, { place: pid });
}
function dawnCarried(ctx, p, pid) {
  if (!p.link || p.link.type !== "pc") return;
  const hold = ctx.get("holds/" + pid), pl = ctx.get("places/" + pid) || {};
  if (hold && (pl.kind === "ship" || pl.kind === "store") && !p.ash) return;   // the larder feeds them
  const at = "pc:" + p.link.id, its = store.all("items").filter(i => i.at === at), name = (store.get("sheets/" + p.link.id) || {}).name || "Someone", bits = [];
  const left = i => +ctx.get("items/" + i.id + "/qty") || 0;
  // The good rations first; a spoiled one only when there's nothing else, and it owes its save
  // The good rations first, soonest to spoil first; a spoiled one only when there's nothing else
  const urg = i => i.keep === "perish" ? (+i.days || 1) : i.keep === "turning" ? 0 : i.keep ? 100 - KEEP.indexOf(i.keep) * 10 : 1000;
  const food = its.filter(i => i.ration === "food" && !i.spoiled && left(i) > 0).sort((a, b) => urg(a) - urg(b))[0] || its.find(i => i.ration === "food" && i.spoiled && left(i) > 0);
  if (food) {
    const q = left(food) - 1; if (q > 0) ctx.set("items/" + food.id + "/qty", q); else ctx.set("items/" + food.id, null);
    bits.push(food.spoiled ? `eats a spoiled packed ration (${food.spoiled})` : "eats a packed ration");
    if (food.spoiled) {
      const sv = ({ Stagnant: [13, "flux", "Bilge Flux"], Rancid: [12, "rot", "Rot Gut"], Fishy: [14, "fever", "Fish Fever"], Sour: [10, null, null] })[food.spoiled] || [10, null, null];
      ctx.save({ who: p.id, name, what: `a spoiled ration (${food.spoiled}): Constitution save, or poisoned${sv[2] ? " and " + sv[2] : ""}`, dc: sv[0], onFail(c2) { if (sv[1]) { c2.set("people/" + p.id + "/" + sv[1], true); if (sv[1] === "fever") c2.set("people/" + p.id + "/feverP", 0); } } });
    }
  }
  const skin = its.find(i => /waterskin/i.test(i.name) && (+ctx.get("items/" + i.id + "/water") || 0) > 0);
  if (skin) { ctx.set("items/" + skin.id + "/water", Math.max(0, Math.min(+skin.qty || 1, +ctx.get("items/" + skin.id + "/water") || 0) - 1)); bits.push("drains a waterskin"); }
  if (bits.length) ctx.line(`${name} ${bits.join(" and ")}.`, { place: pid });
}
/* At dawn, wet things dry for whoever had the night to spread them out (the "Dried their things"
   tick in the dawn pop-up, on unless the Keeper takes it off for a night fight in the rain). */
const wetThings = sid => itemsAt("pc:" + sid).filter(i => i.wet).concat(Object.entries((store.get("sheets/" + sid) || {}).guns || {}).filter(([, g]) => g && g.wet).map(([k]) => ({ id: k, gun: true })));
function dawnDry(ctx, p, pid) {
  const bag = bagOf(p);
  if (bag) { if (!wxOf(pid).night) for (const i of itemsAt(bag)) if (i.wet) ctx.set("items/" + i.id + "/wet", false); return; }
  if (!p.link || p.link.type !== "pc") return;
  // Everything wet dries overnight, unless the Keeper says a storm kept them soaked through the night
  const sid = p.link.id; if (wxOf(pid).night) return;
  const its = itemsAt("pc:" + sid).filter(i => i.wet), guns = Object.entries((store.get("sheets/" + sid) || {}).guns || {}).filter(([, g]) => g && g.wet);
  for (const [k] of guns) ctx.set("sheets/" + sid + "/guns/" + k + "/wet", false);
  if (!its.length) return;
  for (const i of its) ctx.set("items/" + i.id + "/wet", false);
  ctx.line(`${(store.get("sheets/" + sid) || {}).name || "Someone"}'s things are dry again: ${its.map(shownName).join(", ")}.`, { place: pid });
}
/* Custom armor: its AC worked out like the Arms page's ("12 + Dex (max 2)", "+2" for a shield). */
function armorFields(ac) {
  ac = ac || {};
  return `<label>Armor AC</label><span class="row"><input type="number" name="acBase" min="0" max="30" value="${ac.base || ""}" placeholder="none" style="width:64px" title="base AC (a shield: its bonus)"><label class="inline mini"><input type="checkbox" name="acDex" ${ac.dex ? "checked" : ""}> + Dex</label><label class="inline mini">max <input type="number" name="acMax" min="0" max="10" value="${ac.max ?? ""}" style="width:52px" placeholder="none"></label><label class="inline mini"><input type="checkbox" name="acShield" ${ac.shield ? "checked" : ""}> a shield (adds)</label><select name="acSwim" title="in the water"><option value="" ${!ac.swim ? "selected" : ""}>Swims fine</option><option value="Disadvantage" ${ac.swim === "Disadvantage" ? "selected" : ""}>Disadvantage to swim</option><option value="Sinks" ${ac.swim === "Sinks" ? "selected" : ""}>Sinks</option></select></span>`;
}
const armorFrom = fd => { const b = parseInt(fd.get("acBase")); if (!b) return null; const mx = parseInt(fd.get("acMax")); return { base: b, dex: !!fd.get("acDex"), max: isNaN(mx) ? null : mx, shield: !!fd.get("acShield"), swim: String(fd.get("acSwim") || "") || null }; };
function editItemDialog(i) {
  const k = isKeeper(), hidden = i.unid && !k;
  ask(`<h2>Edit ${esc(hidden ? i.unid : i.name)}</h2>${itemForm(i, i.at, false)}`, async fd => {
    const P = "items/" + i.id + "/", u = {}, f = formFields(fd, i);
    if (!hidden) u[P + "name"] = String(fd.get("name") || i.name).trim() || i.name;
    const q = parseFloat(fd.get("qty")); u[P + "qty"] = isNaN(q) ? (i.qty || 1) : q;
    for (const [key, v] of Object.entries(f)) u[P + key] = v;
    if (i.holds) { const cap = Math.max(1, parseInt(fd.get("cap")) || +i.cap || 20); u[P + "cap"] = cap; if ((+i.ready || 0) > cap) toast(`It now holds ${cap}; the ${(+i.ready) - cap} over stay in it until fired.`); }
    if (/waterskin/i.test(i.name) && skinsFull(i) > u[P + "qty"]) u[P + "water"] = u[P + "qty"];
    if (u[P + "qty"] <= 0) return confirmBox("Remove It?", "With none left, it leaves the inventory.", "Remove it", () => store.commit({ ["items/" + i.id]: null }, { label: "removing " + i.name }));
    // Taking a worn thing's Wear or Wield away takes it off
    if (i.worn && f.wk === "") { u[P + "worn"] = false; u[P + "loc"] = homeLoc(i); u[P + "worn"] = homeLoc(i) === "carried"; }
    // clearing "shown as" identifies it: the real notes become the notes
    if (k && i.unid && !f.unid) store.commit({}, { log: { kind: "identify", text: say("inv.identified", { shown: i.unid, real: u[P + "name"] || i.name }) } });
    await store.commit(u, { label: "editing " + (i.unid || i.name) });
  }, "Keep");
}
/* Breaking a stack in two, to keep some in one place and the rest in another. */
function splitStack(i, isPc) {
  const q = +i.qty || 1; if (q < 2) return toast("There's only one of it.");
  ask(`<h2>Split ${esc(shownName(i))}</h2><div class="grid"><label>How many to move</label><input type="number" name="n" min="1" max="${q - 1}" value="${Math.floor(q / 2)}">${isPc ? `<label>Kept in</label><select name="loc">${LOCS.map(l => `<option value="${l}" ${!i.in && l === (i.loc || "backpack") ? "selected" : ""}>${esc(locName(l, i.at))}</option>`).join("")}${i.in ? `<option value="" selected>Where it is now</option>` : ""}</select>` : ""}</div>`, async fd => {
    const n = Math.max(1, Math.min(q - 1, parseInt(fd.get("n")) || 1)), id = uid("i"), copy = Object.assign({}, i, { qty: n }); delete copy.id;
    if (/waterskin/i.test(i.name)) { const full = skinsFull(i), mv = Math.min(full, n); copy.water = mv; }
    const u = { ["items/" + i.id + "/qty"]: q - n, ["items/" + id]: copy };
    if (/waterskin/i.test(i.name)) u["items/" + i.id + "/water"] = skinsFull(i) - copy.water;
    if (isPc && fd.get("loc")) { const loc = fd.get("loc"); if (!canKeep(Object.assign({}, copy, { id }), loc)) return; copy.loc = loc; copy.in = null; copy.worn = loc === "carried"; }
    await store.commit(u, { label: "splitting " + i.name });
  }, "Split it");
}
/* How many of a stack of waterskins are full (an old single skin kept 1 or 0). */
export const skinsFull = i => Math.max(0, Math.min(+i.qty || 1, +i.water || 0));
/* A soaking, item by item, by what each does when wet: fine things shrug it off, wet things can't be
   used until they dry, ruined things are lost (rations turn, powder fouls). Guns on the sheet get wet too. */
export async function soakItems(items, why, extra = {}, level = "under", quiet = false) {
  const u = Object.assign({}, extra), wet = [], ruined = [], ruins = level === "heavy" || level === "under";
  for (const i of items) {
    if (i.ruined) continue;
    const s = soakOf(i), P = "items/" + i.id + "/";
    // Powder in a shot bag: the bag keeps out rain and spray, but not a dunking
    if (i.holds === "gun" || i.holds === "ball") { if ((+i.ready || 0) > 0 && (level === "under" || protOf(i) === "none")) { u[P + "ready"] = 0; ruined.push(`the powder in ${shownName(i)}`); } continue; }
    if (s === "fine") continue;
    // Clothes never get wet; finery is ruined only by going under
    if (isClothing(i) && !i.holds) { if (level !== "under" || s !== "ruined") continue; }
    // Packed rations shrug off rain and spray
    if (i.ration === "food" && level !== "under") continue;
    // Rain and spray only wet what heavy rain or going under would ruin
    if (s === "ruined" && !ruins && !i.ration) { if (!i.wet) { u[P + "wet"] = true; wet.push(shownName(i)); } continue; }
    if (s === "wet") { u[P + "wet"] = true; wet.push(shownName(i)); if (i.at && i.at.startsWith("pc:") && gunOf(i)) u["sheets/" + i.at.slice(3) + "/guns/" + i.id + "/wet"] = true; continue; }
    if (i.ration === "food") { if (!i.spoiled) { u[P + "spoiled"] = "Sour"; ruined.push(shownName(i) + " (spoiled)"); } continue; }
    u[P + "ruined"] = true; u[P + "name"] = "(ruined) " + i.name.replace(/^\(ruined\)\s*/, ""); if (i.spare) { u[P + "spare"] = null; u[P + "spareWas"] = i.spare; } u[P + "worn"] = false;
    ruined.push(shownName(i));
  }
  if (!wet.length && !ruined.length && !Object.keys(extra).length) { if (!quiet) toast("Nothing there minds the water."); return { wet, ruined }; }
  const who = items.length ? ownerName(items[0].at) : "";
  await store.commit(u, { label: why, log: (wet.length || ruined.length) ? { kind: "item", text: `${cap1(who)}: ${why}. ${wet.length ? "Wet until dry: " + wet.join(", ") + ". " : ""}${ruined.length ? "Ruined: " + ruined.join(", ") + "." : ""}`.trim() } : null });
  return { wet, ruined };
}
function markDialog(items) {
  const one = items.length === 1 ? items[0] : {};
  ask(`<h2>Mark</h2><div class="grid"><label>Worn or wielded</label><input type="checkbox" name="worn" ${one.worn ? "checked" : ""}><label>Important</label><input type="checkbox" name="imp" ${one.important ? "checked" : ""}><label>Attuned</label><input type="checkbox" name="att" ${one.attune ? "checked" : ""}>
    ${isKeeper() ? `<label>Shown to players as</label><input type="text" name="unid" value="${esc(one.unid || "")}" placeholder="empty = identified">` : ""}</div>`, async fd => {
    const u = {};
    for (const i0 of items) {
      let i = i0;
      if (fd.get("att") && !i.attune && (+i.qty || 1) > 1) i = splitOff(i, 1, u);   // one of a stack is attuned
      if (i.at && i.at.startsWith("pc:")) { keptUpdate(i, fd.get("worn") ? "carried" : (i.loc === "carried" ? homeLoc(i) : i.loc || homeLoc(i)), u); if (LAST_ONE) i = { id: LAST_ONE }; }
      else setF(u, i.id, "worn", !!fd.get("worn"));
      setF(u, i.id, "important", !!fd.get("imp")); setF(u, i.id, "attune", !!fd.get("att"));
      if (isKeeper()) { setF(u, i.id, "unid", String(fd.get("unid") || "") || null); if (i0.unid && !fd.get("unid") && i0.idNotes) { setF(u, i.id, "notes", i0.idNotes); setF(u, i.id, "idNotes", null); } }
    }
    if (isKeeper() && items.some(i => i.unid) && !fd.get("unid")) for (const i of items.filter(i => i.unid)) store.commit({}, { log: { kind: "identify", text: say("inv.identified", { shown: i.unid, real: i.name }) } });
    const att = store.all("items").filter(x => x.attune && !items.find(i => i.id === x.id) && items[0] && x.at === items[0].at).length + (fd.get("att") ? items.length : 0);
    if (att > 3) return toast("Only three things can be attuned at once.");
    await store.commit(foldNew(u), { label: "marking items" });
  }, "Mark");
}

/* ---------------- Debts ---------------- */
function debtsPage(arg, el) {
  const ds = store.all("debts").filter(d => !d.paid);
  const total = sum(ds, d => d.amount);
  el.innerHTML = `<div class="card"><h2>Debts</h2><p class="sub">Owed in all: <b>${C.shells(total)}</b></p>
    <div class="dlist">${ds.map(d => `<div class="drow"><div class="row" style="justify-content:space-between"><span><b>${esc(d.who)}</b> owes <b>${esc(d.owed)}</b> ${C.shells(d.amount)}${d.note ? ` <span class="mini">(${esc(d.note)})</span>` : ""}${d.rate ? ` <span class="chip">${d.rate}% every ${d.every} days</span>` : ""}</span><span class="row"><button class="sm" data-pay="${esc(d.id)}">Pay</button>${isKeeper() ? `<button class="sm danger" data-forgive="${esc(d.id)}">Forgive</button>` : ""}</span></div><div class="mini">${esc(d.date ? fmtDate(d.date) : "")}</div></div>`).join("") || `<p class="note">No one owes anything.</p>`}</div>
    <div class="row" style="margin-top:10px"><button id="addDebt">Add a debt</button></div></div>`;
  $("addDebt").onclick = () => ask(`<h2>A Debt</h2><div class="grid"><label>Who owes</label><input type="text" name="who" value="The party" required><label>To whom</label><input type="text" name="owed" required><label>Amount (SH)</label><input type="number" name="a" min="1" required><label>Note</label><input type="text" name="note"><label>Interest</label><span class="row"><input type="number" name="rate" min="0" step="0.5" placeholder="%" style="width:70px"> % every <input type="number" name="every" min="1" value="10" style="width:70px"> days</span></div>`, async fd => {
    await store.commit({ ["debts/" + uid("d")]: { who: fd.get("who"), owed: fd.get("owed"), amount: +fd.get("a"), note: fd.get("note") || "", date: store.get("meta/date"), rate: parseFloat(fd.get("rate")) || 0, every: parseInt(fd.get("every")) || 10, since: store.get("meta/date") } }, { label: "a debt", log: { kind: "debt", text: say("inv.debt", { who: fd.get("who"), whom: fd.get("owed"), amount: C.shells(+fd.get("a")), note: fd.get("note") || "" }) } });
  }, "Write it down");
  el.querySelectorAll("[data-pay]").forEach(b => b.onclick = () => { const d = Object.assign(store.get("debts/" + b.dataset.pay), { id: b.dataset.pay }); ask(`<h2>Pay a Debt</h2><p class="sub">${esc(d.who)} owes ${esc(d.owed)} ${C.shells(d.amount)}.</p><div class="grid"><label>From</label><select name="purse">${allPurses().map(([k, n]) => `<option value="${esc(k)}" ${k === debtPurse(d) ? "selected" : ""}>${esc(n)}</option>`).join("")}</select><label>Amount</label><input type="number" name="a" min="1" max="${d.amount}" value="${d.amount}"></div>`, fd => {
    const a = Math.min(d.amount, +fd.get("a"));
    payDialog(a, fd.get("purse"), `${d.owed} (a debt)`, () => store.commit(a >= d.amount ? { ["debts/" + d.id + "/paid"]: true, ["debts/" + d.id + "/amount"]: 0 } : { ["debts/" + d.id + "/amount"]: d.amount - a }, { label: "paying a debt", log: { kind: "debt", text: a >= d.amount ? `The debt to ${d.owed} is paid off.` : `${C.shells(a)} paid toward the debt to ${d.owed}; ${C.shells(d.amount - a)} still owed.` } }));
  }, "Pay"); });
  el.querySelectorAll("[data-forgive]").forEach(b => b.onclick = () => confirmBox("Forgive This Debt?", "It's crossed out of the book.", "Forgive it", () => store.commit({ ["debts/" + b.dataset.forgive + "/paid"]: true }, { label: "forgiving a debt" })));
}

/* ---------------- Coin flows and recurring costs ---------------- */
function flowsPage(arg, el) {
  const fs = store.all("flows");
  const per = f => f.every === "week" ? 5 : f.every === "month" ? 25 : 1; // the campaign's weeks are five days, months twenty-five
  const daily = f => f.paused ? 0 : (f.dir === "in" ? 1 : -1) * f.amount / per(f);
  const est10 = Math.round(sum(fs, f => daily(f) * (f.days > 0 ? Math.min(10, f.days) : 10)));
  el.innerHTML = `<div class="card"><h2>Coin Flows and Costs</h2><p class="sub">Paid in or out at each place's dawn. Over the next 10 days, about <b>${est10 >= 0 ? "+" : ""}${C.shells(est10)}</b> (wages not counted here).</p>
    <div class="dlist">${fs.map(f => `<div class="drow"><div class="row" style="justify-content:space-between"><span><b>${esc(f.name)}</b> ${f.dir === "in" ? "+" : "-"}${C.shells(f.amount)} a ${esc(f.every)}${f.swing ? ` &plusmn;${f.swing}%` : ""} <span class="tag">${esc(f.place ? (place(f.place) || {}).name || "" : "the Party Chest")}${f.days ? ` &middot; ${f.days} days left` : ""}</span></span><span class="row"><label class="inline"><input type="checkbox" data-pause="${esc(f.id)}" ${f.paused ? "checked" : ""}> paused</label><button class="sm danger" data-del="${esc(f.id)}">Remove</button></span></div></div>`).join("") || `<p class="note">No flows yet.</p>`}</div>
    <div class="row" style="margin-top:10px"><button id="addFlow">Add a flow or cost</button></div></div>`;
  $("addFlow").onclick = () => ask(`<h2>A Coin Flow</h2><div class="grid"><label>Name</label><input type="text" name="n" placeholder="Salt trade, rent, upkeep..." required><label>Direction</label><select name="d"><option value="in">Money in</option><option value="out">Money out</option></select><label>Amount (SH)</label><input type="number" name="a" min="1" required><label>Every</label><select name="e"><option value="day">day</option><option value="week">week (5 days)</option><option value="month">month (25 days)</option></select>
    <label>Swing &plusmn;%</label><input type="number" name="s" min="0" max="100" value="0"><label>At</label><select name="p"><option value="">The Party Chest</option>${places().filter(p => p.kind !== "ashore").map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select><label>For how many days</label><input type="number" name="days" min="0" placeholder="always"></div>`, async fd => {
    await store.commit({ ["flows/" + uid("f")]: { name: fd.get("n"), dir: fd.get("d"), amount: +fd.get("a"), every: fd.get("e"), swing: +fd.get("s") || 0, place: fd.get("p") || null, days: parseInt(fd.get("days")) || 0, paused: false, tick: 0 } }, { label: "a coin flow" });
  }, "Add it");
  el.querySelectorAll("[data-pause]").forEach(c => c.onchange = () => store.commit({ ["flows/" + c.dataset.pause + "/paused"]: c.checked }, { label: "pausing a flow" }));
  el.querySelectorAll("[data-del]").forEach(b => b.onclick = () => confirmBox("Remove This Flow?", "It stops paying in or out.", "Remove", () => store.commit({ ["flows/" + b.dataset.del]: null }, { label: "removing a flow" })));
}

/* ---------------- Port of Call ---------------- */
function portPage(arg, el) {
  const rows = PORT || [];
  const secs = [...new Set(rows.map(r => r.section))];
  el.innerHTML = `<div class="card"><h2>Port of Call</h2><p class="sub">Market prices from the note; enter what was actually paid.</p>
    ${secs.map(s => `<h3 class="sub3">${esc(s)}</h3><div class="dlist">${rows.filter(r => r.section === s).map((r, i) => `<div class="drow"><div class="row" style="justify-content:space-between"><span>${esc(r.name)} <span class="tag">${C.shells(r.price)}</span>${r.effect ? `<div class="mini">${esc(r.effect)}</div>` : ""}</span><button class="sm" data-buy="${esc(rows.indexOf(r))}">Buy</button></div></div>`).join("")}</div>`).join("") || `<p class="note">Port of Call couldn't be read from the site just now.</p>`}</div>`;
  el.querySelectorAll("[data-buy]").forEach(b => b.onclick = () => {
    const r = rows[+b.dataset.buy];
    ask(`<h2>${esc(r.name)}</h2><div class="grid"><label>Pays</label><select name="purse">${allPurses().map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("")}</select><label>For</label><select name="who" multiple size="4">${sheets().map(s => `<option value="${esc(s.id)}" selected>${esc(s.name)}</option>`).join("")}</select><label>Price paid (SH)</label><input type="number" name="p" min="0" value="${r.price}"></div><p class="note">The price is for one; the total is worked out for everyone picked.</p>`, fd => {
      const who = fd.getAll("who"), each = +fd.get("p"), total = each * Math.max(1, who.length);
      payDialog(total, fd.get("purse"), `${r.name}${who.length > 1 ? " for " + who.length : ""}`, async () => {
        const u = {};
        // A meal bought ashore feeds them for the day; an effect goes on their sheet.
        for (const id of who) {
          const p = linkedTo("pc", id);
          if (/meal/i.test(r.section) && p) u["people/" + p.id + "/ateOut"] = store.get("meta/date");
          if (r.effect) u["sheets/" + id + "/effects/" + uid("e")] = { name: (r.effect.match(/^\*?\*?([^.*]+)\.?/) || [, r.name])[1].trim(), text: r.effect, from: r.name, until: "dawn", date: store.get("meta/date") };
        }
        if (Object.keys(u).length) await store.commit(u, { label: r.name });
      });
    }, "Buy");
  });
}

/* ---------------- At dawn ---------------- */
const perDays = e => e === "week" ? 5 : e === "month" ? 25 : 1;
function flowAmount(f) { const s = (f.swing || 0) / 100; const mult = s ? 1 - s + Math.random() * 2 * s : 1; return Math.max(0, Math.round(f.amount * mult)); }
function dawnFlows(ctx, pid) {
  for (const f of store.all("flows").filter(f => f.place === pid && !f.paused)) runFlow(ctx, f, pid);
}
function runFlow(ctx, f, pid) {
  const tick = (ctx.get("flows/" + f.id + "/tick") || 0) + 1;
  ctx.set("flows/" + f.id + "/tick", tick);
  if (tick % perDays(f.every) !== 0) return;
  const a = flowAmount(f), purseKey = f.place ? "chest-" + f.place : "party";
  const coins = ctx.get("purses/" + purseKey + "/coins") || {};
  if (f.dir === "in") { ctx.set("purses/" + purseKey + "/coins", C.add(coins, C.standard(a))); ctx.line(say("dawn.flowIn", { flow: f.name, amount: C.shells(a), place: f.place ? (place(f.place) || {}).name : "the Party Chest" }), { place: pid, purse: purseKey }); }
  else {
    const r = C.pay(coins, a);
    if (r.ok) { ctx.set("purses/" + purseKey + "/coins", r.after); ctx.line(say("dawn.flowOut", { flow: f.name, amount: C.shells(a), place: f.place ? (place(f.place) || {}).name : "the Party Chest" }), { place: pid, purse: purseKey }); }
    else { const id = uid("d"); ctx.set("debts/" + id, { who: "The party", owed: f.name, amount: a, note: "couldn't be paid at dawn", date: ctx.date, rate: 0, every: 10 }); ctx.line(`${f.name}: ${C.shells(a)} couldn't be paid, and is written down as owed.`, { place: pid, bad: true }); }
  }
  if (f.days) { const left = f.days - 1; if (left <= 0) ctx.set("flows/" + f.id, null); else ctx.set("flows/" + f.id + "/days", left); }
}
async function dawnAfter(ctx) {
  if (!ctx.__placesWoke) return;
  // A night soaked through is over; tomorrow night things dry again unless the Keeper says otherwise
  for (const pid of ctx.__placesWoke) if (wxOf(pid).night) ctx.set("places/" + pid + "/wx/night", null);
  // Party-level flows run once per new day.
  if (ctx.newDay) for (const f of store.all("flows").filter(f => !f.place && !f.paused)) runFlow(ctx, f, null);
  // Wages for the paid crew at the places that woke, from the Party Chest.
  let total = 0; const { wagesAt } = await import("./crew.js");
  for (const pid of ctx.__placesWoke) total += wagesAt(pid).total;
  if (total) {
    const coins = ctx.get("purses/party/coins") || {}, have = C.total(coins);
    const pay = Math.min(have, total), r = C.pay(coins, pay);
    if (pay) { ctx.set("purses/party/coins", r.after); ctx.line(say("dawn.wage", { amount: C.shells(pay) }), { purse: "party" }); }
    if (pay < total) {
      const owed = total - pay, ex = store.all("debts").find(d => !d.paid && d.owed === "the crew" && d.note === "unpaid wages");
      if (ex) ctx.set("debts/" + ex.id + "/amount", (ctx.get("debts/" + ex.id + "/amount") || 0) + owed);
      else ctx.set("debts/" + uid("d"), { who: "The party", owed: "the crew", amount: owed, note: "unpaid wages", date: ctx.date, rate: 0, every: 10 });
      ctx.line(say("dawn.owed", { amount: C.shells(owed) }), { bad: true });
    }
  }
  // Interest on debts, once per new day.
  if (ctx.newDay) for (const d of store.all("debts").filter(d => !d.paid && d.rate > 0)) {
    const ticks = (ctx.get("debts/" + d.id + "/ticks") || 0) + 1; ctx.set("debts/" + d.id + "/ticks", ticks);
    if (ticks % (d.every || 10) === 0) { const add = Math.ceil(d.amount * d.rate / 100); ctx.set("debts/" + d.id + "/amount", d.amount + add); ctx.line(say("dawn.interest", { debt: `The debt to ${d.owed}`, amount: C.shells(add) }), { bad: true }); }
  }
}

register({
  id: "inventory",
  home: [{ label: "Inventories", route: "inv", note: "Purses, packs, chests and loot", order: 20 }],
  routes: { inv: (arg, el) => arg ? invPage(arg, el) : invHome(arg, el), debts: debtsPage, flows: flowsPage, port: portPage },
  dawnPlace: [(ctx, pid) => { (ctx.__placesWoke = ctx.__placesWoke || []).push(pid); }, dawnFlows],
  dawnAfter: [dawnAfter],
  dawnPerson: [dawnDry, dawnRations, dawnCarried],
  placeParts: [pid => [...store.all("items").filter(i => i.at === "chest:" + pid).map(i => "items/" + i.id), "purses/chest-" + pid, ...store.all("flows").filter(f => f.place === pid).map(f => "flows/" + f.id)]],
  start: () => { loadCatalog(); store.subscribe(watchPiles); },
  migrate(d, v) {
    if (!d.items) return d;
    // Version 2: "Carried" means worn or wielded. Things a character held loose move to the backpack.
    if (v < 2) for (const i of Object.values(d.items)) {
      if (!i || typeof i !== "object" || !String(i.at || "").startsWith("pc:")) continue;
      if (i.worn) i.loc = "carried"; else if (!i.loc || i.loc === "carried") i.loc = "backpack";
    }
    // Version 3: the ship's chest and things left ashore are both "stowed" (it goes where you go), and
    // what was in "the oilskin bag" goes inside the owner's own oilskin bag.
    if (v < 3) {
      const all = Object.entries(d.items).filter(([, i]) => i && typeof i === "object");
      for (const [, i] of all) if (i.loc === "sea chest aboard" || i.loc === "ashore") i.loc = "stowed";
      for (const [, i] of all) {
        if (i.loc !== "oilskin bag") continue;
        const bag = all.find(([, b]) => b.at === i.at && /oilskin bag/i.test(b.name || "") && b.loc !== "oilskin bag");
        if (bag) { i.in = bag[0]; i.loc = bag[1].loc || "backpack"; } else i.loc = "backpack";
        i.worn = false;
      }
    }
    // Version 4: every crew member has a sea bag of their own; what was in a bunk row's shared bag goes to
    // the chest where that row is
    if (v < 4) for (const i of Object.values(d.items)) {
      if (!i || typeof i !== "object" || !String(i.at || "").startsWith("crew:")) continue;
      const rid = i.at.slice(5), row = (d.rows || {})[rid]; if (!row) continue;   // a person's bag already
      i.at = "chest:" + (row.place || "party"); if (!row.place) i.at = "chest:party"; i.loc = null; i.worn = false;
    }
    return d;
  },
});
setCrewDress(p => crewDress(p));
export const _inv = { kitGuard, isContainer, wearKind, consumable, canKeep, canPutIn, keptUpdate, putInUpdate, handOver, holdsOf, protOf, sizeOf, soakOf, used };
