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
import { $, esc, uid, fmt, rnd, toArr, sum, lc } from "../core/util.js";
import { say, ruleNum } from "../core/text.js";
import { ask, toast, confirmTwice, confirmBox, snark, fitFrame } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go } from "../core/app.js";
import * as C from "../core/coins.js";
import { readSite, price, col, bazaarNameFor } from "../core/bazaar.js";
import { fmtDate, diffDays } from "../core/date.js";
import { entries, renderLog } from "../core/log.js";
import { places, place, peopleAt, linkedTo, personName } from "./people.js";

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
  return at;
}
const purseName = id => id === "party" ? "the Party Chest" : id.startsWith("pc-") ? ownerName("pc:" + id.slice(3)) : ownerName("chest:" + id.slice(6));
/* Log entries that would give away a hidden loot pile, or an unidentified thing's true name, are the Keeper's. */
const hiddenAt = at => { if (!at || !at.startsWith("pile:")) return false; const p = store.get("piles/" + at.slice(5)); return !!(p && !p.revealed); };
const shownName = i => i.unid || i.name;
/* Whose purse a debt is paid from by default: the debtor's own, or the Party Chest for the party. */
const debtPurse = d => { const w = String(d.who || ""); const sh = sheets().find(s => s.id === w || s.name === w); return sh ? "pc-" + sh.id : "party"; };
export const itemsAt = at => store.all("items").filter(i => i.at === at).sort((a, b) => String(a.name).localeCompare(b.name));
export const LOCS = ["carried", "backpack", "oilskin bag", "sea chest aboard", "ashore"];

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
/* A row of Arms and Armor said in full, every column by its name: a weapon's damage and properties,
   armor's AC, Stealth, Swimming, Strength, and the time to don and to doff it. */
function armsNote(head, r, pc, wc) {
  const out = [];
  head.forEach((h, i) => {
    if (!i || i === pc || i === wc) return;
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
    const site = await readSite({ only: ["store", "arms", "apothecary", "port"] });
    const out = []; MODS = []; DOUBLE = [];
    for (const k of ["store", "arms", "apothecary"]) {
      const pg = site.pages[k]; if (!pg) continue;
      for (const t of pg.tables) {
        if (/gunsmith/i.test(t.h1 || "")) { readMods(t); continue; }   // mods are fitted to guns, never carried
        if (/services/i.test(t.h1 || "")) continue;                   // services are paid for, not carried
        const pc = col(t.head, /^price$/); if (pc < 0) continue;
        const wc = col(t.head, /^(weight|wt\.?|lbs?\.?)$/i);
        for (const r of t.rows) { const p = price(r[pc]); if (!r[0] || isNaN(p)) continue; const wt = wc >= 0 ? parseFloat(String(r[wc]).replace(/[^\d.\/]/g, "")) : NaN; out.push({ name: r[0].replace(/\*+/g, ""), price: p, wt: isNaN(wt) ? null : wt, shop: pg.title, section: t.h1, note: k === "arms" ? armsNote(t.head, r, pc, wc) : (r[r.length - 1] !== r[pc] ? r[r.length - 1] : ""), ammo: /^ammunition$/i.test(t.h1), arms: /arms and armor/i.test(pg.title) }); }
      }
    }
    // Armor says what it is ("Leather" on the page is "Leather armor" in a pack); Breastplate, Chain mail and the like already do
    for (const c of out) if (/^armou?r$/i.test(c.section || "") && !/armou?r|mail|shirt|breastplate|half plate|shield/i.test(c.name)) { c.page = c.name; c.name = c.name + " armor"; }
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

/* ---------------- Pages ---------------- */
function invHome(arg, el) {
  const pcs = sheets();
  const pc = s => `<div class="drow"><div class="row" style="justify-content:space-between"><a class="dhead" href="#/inv/pc:${esc(s.id)}">${esc(s.name)}</a><span class="tag">${C.shells(purseTotal("pc-" + s.id))} &middot; ${itemsAt("pc:" + s.id).length} items</span></div></div>`;
  const chest = (id, name) => `<div class="drow"><div class="row" style="justify-content:space-between"><a class="dhead" href="#/inv/chest:${esc(id)}">${esc(name)}</a><span class="tag">${C.shells(purseTotal(id === "party" ? "party" : "chest-" + id))} &middot; ${itemsAt("chest:" + id).length} items</span></div></div>`;
  const piles = store.all("piles").filter(p => p.revealed || isKeeper());
  el.innerHTML = `<div class="card"><h2>Inventories</h2><p class="sub">Purses, packs and chests.</p>
    <h3 class="sub3">The Party</h3><div class="dlist">${pcs.map(pc).join("") || `<p class="note">No characters yet.</p>`}</div>
    <div class="row"><button id="addPc" class="sm">Add a character</button></div>
    <h3 class="sub3">Chests</h3><div class="dlist">${chest("party", "The Party Chest (the group purse)")}${places().filter(p => p.kind !== "ashore").map(p => chest(p.id, "Chest at " + p.name)).join("")}</div>
    <h3 class="sub3">Loot</h3><div class="dlist">${piles.map(p => `<div class="drow"><a class="dhead" href="#/inv/pile:${esc(p.id)}">${esc(p.name)}</a> <span class="tag">${esc((place(p.place) || {}).name || "")}${p.revealed ? "" : " &middot; hidden"}</span></div>`).join("") || `<p class="note">Nothing to loot.</p>`}</div>
    ${isKeeper() ? `<div class="row"><button id="newPile" class="sm">Make a loot pile</button></div>` : ""}
    <div class="row" style="margin-top:12px"><button id="toDebts">Debts</button><button id="toFlows">Coin flows and costs</button><button id="toPort">Port of Call</button></div></div>`;
  $("addPc").onclick = () => ask(`<h2>A New Character</h2><p class="sub">Their full sheet comes with the character sheets; for now, a name for their purse and pack.</p><div class="grid"><label>Name</label><input type="text" name="n" required></div>`, async fd => {
    const id = String(fd.get("n")).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") || uid("pc");
    await store.commit({ ["sheets/" + id]: { name: String(fd.get("n")).trim() } }, { label: "adding a character" }); go("inv", "pc:" + id);
  }, "Add");
  if ($("newPile")) $("newPile").onclick = () => ask(`<h2>A Loot Pile</h2><p class="sub">Hidden from the players until you tick Revealed.</p><div class="grid"><label>Name</label><input type="text" name="n" placeholder="Captain's cabin" required><label>At</label><select name="p">${places().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}<option value="">Somewhere else</option></select></div>`, async fd => {
    const id = uid("l"); await store.commit({ ["piles/" + id]: { name: String(fd.get("n")).trim(), place: fd.get("p") || null, revealed: false } }, { label: "making a loot pile", log: { kind: "pile", keeperOnly: true, text: say("inv.pileMade", { pile: fd.get("n") }), keeperOnly: true } }); go("inv", "pile:" + id);
  }, "Make it");
  $("toDebts").onclick = () => go("debts"); $("toFlows").onclick = () => go("flows"); $("toPort").onclick = () => go("port");
}

/* What putting an item on means: armor, shields, quivers and magic are worn; weapons are wielded. */
function wearKind(i) {
  if (i.holds) return "wear";
  const c = catalogMatch(i.bazaar || String(i.name).replace(/\s*\+\d+$/, "")) || {}, sec = String(c.section || "");
  if (/armou?r|shield/i.test(sec) || /\b(armou?r|shield|mail|breastplate|half plate|splint|plate)\b/i.test(i.name) || i.ac) return "wear";
  if (c.arms && !/ammunition|thrown gear/i.test(sec)) return "wield";
  if (/\b(dagger|sword|axe|bow|crossbow|mace|spear|club|staff|hammer|pistol|musket|blunderbuss|rapier|scimitar|trident|whip|sling|javelin|flail|pike|halberd|glaive|lance|sickle|maul|morningstar)\b/i.test(i.name)) return "wield";
  if (i.magic || i.attune) return "wear";
  return null;
}
function invPage(at, el) {
  const [t, id] = at.split(":");
  if (t === "pile") { const p = store.get("piles/" + id); if (!p || (!p.revealed && !isKeeper())) { el.innerHTML = `<div class="card"><p class="note">Nothing here.</p></div>`; return; } }
  const pid = purseId(at), pr = purse(pid || "x"), items = itemsAt(at);
  const view = pr.view || "coins";
  const coinsHtml = C.denominations().slice().reverse().map(d => `<span class="chip">${esc(d.id)}: <b>${fmt(pr.coins && pr.coins[d.id] || 0)}</b></span>`).join("");
  const isPc = t === "pc", pile = t === "pile" ? store.get("piles/" + id) : null;
  const row = i => {
    const flags = [i.worn ? "worn" : "", i.important ? "Important" : "", i.magic ? "magic" : "", i.attune ? "attuned" : "", i.unid && !isKeeper() ? "" : (i.unid ? "unidentified" : "")].filter(Boolean).map(f => `<span class="chip">${f}</span>`).join("");
    const nm = i.unid && !isKeeper() ? i.unid : i.name;
    const ready = i.holds ? ` <span class="chip good">${(i.holds === "gun" || i.holds === "ball") ? (bagLoad(i) === "shot" ? "scattershot, " : bagLoad(i) ? "balls, " : "empty, ") : ""}ready ${i.ready || 0}/${i.cap || 20}</span> <button class="sm" data-refill="${esc(i.id)}">Refill</button>` : "";
    const charges = i.chargesMax ? ` <span class="tracker"><button class="sm" data-ch="-1" data-i="${esc(i.id)}">-</button>${i.charges ?? i.chargesMax}/${i.chargesMax}<button class="sm" data-ch="1" data-i="${esc(i.id)}">+</button></span>` : "";
    const kept = isKeeper() && i.unid ? ` <button class="sm" data-ident="${esc(i.id)}" title="Reveal what it truly is">Identify</button>${i.idNotes ? `<div class="mini"><i>Once identified:</i> ${esc(i.idNotes)}</div>` : ""}` : "";
    const skin = /waterskin/i.test(i.name) ? ` <span class="chip${+i.water ? " good" : ""}">${+i.water ? "full" : "empty"}</span>${+i.water ? "" : ` <button class="sm" data-fill="${esc(i.id)}">Fill</button>`}` : "";
    const packed = i.ration ? ` <span class="chip">eaten first where there's no larder</span>` : "";
    const wk = isPc ? wearKind(i) : null;
    const wearBtn = wk ? ` <button class="sm${i.worn ? "" : " primary-sm"}" data-wear="${esc(i.id)}">${i.worn ? (wk === "wield" ? "Put away" : "Take off") : (wk === "wield" ? "Wield" : "Wear")}</button>` : "";
    return `<tr><td><input type="checkbox" class="pick" value="${esc(i.id)}"> ${esc(nm)}${i.unid && isKeeper() ? ` <span class="mini">(shown as "${esc(i.unid)}")</span>` : ""} ${flags}${ready}${charges}${skin}${packed}${wearBtn} <button class="sm" data-edit="${esc(i.id)}" title="Edit this item">Edit</button>${kept}${i.notes ? `<div class="mini">${esc(i.notes)}</div>` : ""}</td>
      <td>${fmt(i.qty || 1)}</td><td>${isPc ? `<select data-loc="${esc(i.id)}">${LOCS.map(l => `<option ${i.loc === l ? "selected" : ""}>${l}</option>`).join("")}</select>` : ""}</td></tr>`;
  };
  el.innerHTML = `<div class="card"><div class="titlerow"><h2>${esc(cap1(ownerName(at)))}</h2>${isPc ? `<a class="sm" href="#/sheet/${esc(id)}">&larr; ${esc(ownerName(at))}'s sheet</a>` : ""}${pile ? `<label class="inline">${isKeeper() ? `<input type="checkbox" id="reveal" ${pile.revealed ? "checked" : ""}> Revealed` : ""}</label>` : ""}</div>
    ${pid ? `<div class="block"><div class="titlerow"><h3>Purse: ${C.shells(C.total(pr.coins))}</h3><label class="inline"><input type="checkbox" id="viewCoins" ${view === "coins" ? "checked" : ""}> Show coins</label></div>
      ${view === "coins" ? `<div>${coinsHtml}</div>` : ""}
      <div class="row" style="margin-top:6px"><button class="sm" id="coinIn">Add coin</button><button class="sm" id="coinPay">Pay</button><button class="sm" id="coinGive">Give coin</button>${isPc ? "" : `<button class="sm" id="coinSplit">Split</button>`}</div></div>` : ""}
    <h3 class="sub3">Items</h3>
    <div class="tablewrap"><table class="items"><thead><tr><th>Item</th><th>Qty</th><th>${isPc ? "Kept" : ""}</th></tr></thead><tbody>${items.map(row).join("") || `<tr class="empty"><td colspan="3">Nothing here.</td></tr>`}</tbody></table></div>
    <div class="row"><button id="buy">Buy</button><button id="add">Add</button><button id="sell">Sell picked</button><button id="give">Give picked</button><button id="use">Use one</button><button id="drop" class="danger">Drop picked</button><button id="mark">Mark picked...</button>${isPc ? `<button id="drawRat" title="Pack rations and fill waterskins from a ship's or storehouse's stores">Draw rations...</button>` : ""}${t !== "pile" && (!CATALOG || items.some(i => gunOf(i))) ? `<button id="gunsmith">Gunsmith...</button>` : ""}${t !== "pile" ? `<button id="addAmmo">Add ammo</button>` : `<button id="take">Take picked</button>`}</div>
    <h3 class="sub3">Log</h3>${renderLog(entries(pid ? { purse: pid } : { text: ownerName(at) }), { max: 30 })}</div>`;
  const picked = () => [...el.querySelectorAll(".pick:checked")].map(c => Object.assign(store.get("items/" + c.value), { id: c.value }));
  el.querySelectorAll("[data-loc]").forEach(s => s.onchange = () => store.commit({ ["items/" + s.dataset.loc + "/loc"]: s.value }, { label: "moving an item" }));
  el.querySelectorAll("[data-ch]").forEach(b => b.onclick = () => { const i = store.get("items/" + b.dataset.i); store.commit({ ["items/" + b.dataset.i + "/charges"]: Math.max(0, Math.min(i.chargesMax, (i.charges ?? i.chargesMax) + +b.dataset.ch)) }, { label: "a charge" }); });
  el.querySelectorAll("[data-ident]").forEach(b => b.onclick = () => identify([store.get("items/" + b.dataset.ident)].map((x, k) => Object.assign({ id: b.dataset.ident }, x))));
  el.querySelectorAll("[data-fill]").forEach(b => b.onclick = () => fillDialog(at, b.dataset.fill));
  if ($("drawRat")) $("drawRat").onclick = () => drawDialog(at);
  el.querySelectorAll("[data-wear]").forEach(b => b.onclick = () => { const i = store.get("items/" + b.dataset.wear) || {}; store.commit({ ["items/" + b.dataset.wear + "/worn"]: !i.worn }, { label: i.worn ? "taking off " + i.name : "putting on " + i.name }); });
  el.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => editItemDialog(Object.assign({ id: b.dataset.edit }, store.get("items/" + b.dataset.edit))));
  el.querySelectorAll("[data-refill]").forEach(b => b.onclick = () => refill(at, b.dataset.refill));
  if ($("reveal")) $("reveal").onchange = () => store.commit({ ["piles/" + id + "/revealed"]: $("reveal").checked }, { label: "revealing loot", log: $("reveal").checked ? { kind: "pile", text: say("inv.pileOpen", { pile: pile.name }), place: pile.place } : null });
  if (pid) {
    $("viewCoins").onchange = () => store.commit({ ["purses/" + pid + "/view"]: $("viewCoins").checked ? "coins" : "total" }, { undo: false });
    $("coinIn").onclick = () => coinDialog("Add Coin", c => addCoins(pid, c, "added"));
    $("coinPay").onclick = () => ask(`<h2>Pay</h2><div class="grid"><label>What for</label><input type="text" name="w" required><label>Price paid (SH)</label><input type="number" name="p" min="1" required></div>`, fd => payDialog(+fd.get("p"), pid, String(fd.get("w"))), "Pay");
    $("coinGive").onclick = () => giveCoinDialog(pid);
    if ($("coinSplit")) $("coinSplit").onclick = () => splitDialog(pid);
  }
  $("buy").onclick = () => buyDialog(at);
  $("add").onclick = () => addDialog(at);
  $("sell").onclick = () => { const ps = picked(); if (!ps.length) return toast("Tick what's being sold."); sellDialog(at, ps); };
  $("give").onclick = () => { const ps = picked(); if (!ps.length) return toast("Tick what's being given."); giveDialog(at, ps); };
  $("drop").onclick = () => { const ps = picked(); if (!ps.length) return toast("Tick what's being dropped."); const go2 = () => store.commit(Object.fromEntries(ps.map(i => ["items/" + i.id, null])), { label: "dropping " + ps.map(i => i.name).join(", "), log: { kind: "drop", keeperOnly: hiddenAt(at) || undefined, text: say("inv.dropped", { who: cap1(ownerName(at)), items: ps.map(shownName).join(", ") }) } }); if (ps.some(i => i.important)) confirmTwice("Drop Something Important?", ps.filter(i => i.important).map(i => i.name).join(", ") + " is marked Important.", "Drop it", go2); else go2(); };
  /* Use one: a charge if it has charges, otherwise one of them (the last one is gone). */
  $("use").onclick = () => {
    const ps = picked(); if (!ps.length) return toast("Tick what's being used.");
    const u = {}, used = [], dry = [];
    for (const i of ps) {
      if (i.chargesMax) { const c = i.charges ?? i.chargesMax; if (c <= 0) { dry.push(shownName(i)); continue; } u["items/" + i.id + "/charges"] = c - 1; }
      else { const q = i.qty || 1; u["items/" + i.id + (q > 1 ? "/qty" : "")] = q > 1 ? q - 1 : null; }
      used.push(shownName(i));
    }
    if (dry.length) toast(`No charges left in ${dry.join(", ")}.`);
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
  const cat = CATALOG || [];
  const pid = at.startsWith("pc:") ? "pc-" + at.slice(3) : purseId(at) || "party";
  ask(`<h2>Buy</h2><div class="grid"><label>Pays</label><select name="purse">${allPurses().map(([k, n]) => `<option value="${esc(k)}" ${k === pid ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>
    <label>Item</label><input type="text" name="q" list="bazaarList" placeholder="search the Bazaar" required autocomplete="off"><datalist id="bazaarList">${cat.map(c => `<option value="${esc(c.name)}">${esc(c.shop)}: ${C.shells(c.price)}</option>`).join("")}</datalist>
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
}
export async function receive(at, name, n, c, paid) {
  const u = {}, kind = ammoKind(name), cont = CONTAINERS.find(x => x.re.test(name));
  if (kind) { const count = packCount(name) * n; const left = stowAmmo(at, kind, count, u); if (left) spareInto(at, kind, left, u); await store.commit(u, { label: "buying " + name }); return; }
  const id = uid("i"), f = await itemFacts(name) || {};
  u["items/" + id] = { name, qty: n, at, loc: "carried", bazaar: c ? c.name : null, paid: paid || 0, holds: cont ? cont.holds : null, cap: cont ? capOf(name, cont) : null, ready: 0, arms: !!(c && c.arms), notes: f.notes || "", chargesMax: f.charges || null, charges: f.charges || null };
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
function addDialog(at) {
  ask(`<h2>Add an Item</h2><div class="grid"><label>${isKeeper() ? "Real name" : "Name"}</label><input type="text" name="n" required list="bazaarList2" autocomplete="off"><datalist id="bazaarList2">${(CATALOG || []).map(c => `<option value="${esc(c.name)}">`).join("")}</datalist>
    ${isKeeper() ? `<label>Shown to players as</label><input type="text" name="unid" placeholder="leave empty if identified">` : ""}
    <label>${isKeeper() ? "Notes players see" : "Notes"}</label><input type="text" name="notes">
    ${isKeeper() ? `<label>Notes once identified</label><textarea name="idNotes" rows="2" placeholder="these replace the notes above when it's identified"></textarea>` : ""}
    <label>How many</label><input type="number" name="q" min="1" value="1"><label>Important</label><input type="checkbox" name="imp"><label>Magic</label><input type="checkbox" name="mag"><label>Charges</label><input type="number" name="ch" min="0" placeholder="none"></div><p class="note" id="addHint"></p>`, async fd => {
    const name = String(fd.get("n")).trim(), cont = CONTAINERS.find(x => x.re.test(name)), ch = parseInt(fd.get("ch")) || 0, q = Math.max(1, +fd.get("q") || 1);
    // Shells typed as an item are coin: "shells", "SH", "250 SH" (a real one off the beach is a "sea shell")
    const coin = name.replace(/,/g, "").match(/^(\d+)?\s*(shells?|sh)$/i);
    if (coin && !fd.get("mag")) {
      const n = (coin[1] ? +coin[1] : 1) * q, pid = purseId(at);
      if (!pid) return toast("Coin goes in a purse or a chest. Add it there, or call a real one a sea shell.");
      return addCoins(pid, C.standard(n), "added by hand");
    }
    const kind = !fd.get("mag") ? ammoKind(name) : null;
    if (kind) return addAmmo(at, kind, q * packCount(name));   // ammunition is counted one by one, in quivers and spare
    await store.commit({ ["items/" + uid("i")]: { name, qty: q, at, loc: "carried", notes: String(fd.get("notes") || ""), important: !!fd.get("imp"), magic: !!fd.get("mag"), chargesMax: ch || null, charges: ch || null, unid: String(fd.get("unid") || "") || null, idNotes: isKeeper() && fd.get("unid") ? (String(fd.get("idNotes") || "").trim() || null) : null, holds: cont ? cont.holds : null, cap: cont ? capOf(name, cont) : null, ready: 0, bazaar: (catalogMatch(name) || {}).name || null } }, { label: "adding " + name, log: { kind: "item", keeperOnly: hiddenAt(at) || undefined, text: say("inv.added", { item: String(fd.get("unid") || "") || name, who: ownerName(at) }) } });
  }, "Add");
  wireFacts(document.querySelector(".pop input[name=n]"), { notes: "notes", ch: "ch" }, document.getElementById("addHint"));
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
    payDialog(paid, fd.get("purse"), `a ${m.name.toLowerCase()} fitted to ${item.name}`, () => store.commit({ ["items/" + item.id + "/mod"]: m.name }, { label: "fitting a " + m.name.toLowerCase() }));
  }, "Pay the gunsmith");
  { const p = [...document.querySelectorAll(".pop [name=p]")].pop(); [...document.querySelectorAll(".pop input[name=m]")].forEach(r => r.onchange = () => { p.value = fits[+r.value].price; }); }
}
function sellDialog(at, items) {
  const pid = purseId(at) || "party";
  ask(`<h2>Sell</h2><div class="dlist">${items.map(i => { const c = (CATALOG || []).find(x => x.name === i.bazaar) || (!i.magic && !/\+\d/.test(i.name) ? catalogMatch(i.name) : null); const hint = i.worth ? i.worth * (i.qty || 1) : c ? Math.floor(c.price * (/engraved/i.test(i.mod || "") ? 1 : ruleNum("selling", c.arms ? "arms_and_armor" : "used_gear", 0.5))) * (i.qty || 1) : null; return `<div class="drow">${esc(i.name)} x${i.qty || 1}${c && !i.worth ? ` <span class="mini">(market ${C.shells(c.price * (i.qty || 1))}${hint != null ? `; shops usually pay about ${C.shells(hint)}` : ""})</span>` : hint != null ? ` <span class="mini">(worth about ${C.shells(hint)})</span>` : ""}<div class="row"><label class="inline">Received (SH) <input type="number" name="r-${esc(i.id)}" min="0" style="min-width:9em" value="${hint ?? ""}"></label></div></div>`; }).join("")}</div>
    <div class="grid"><label>Coin goes to</label><select name="purse">${allPurses().map(([k, n]) => `<option value="${esc(k)}" ${k === pid ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>`, fd => {
    const go2 = async () => {
      const to = fd.get("purse"); let got = 0; const u = {};
      for (const i of items) { got += parseInt(fd.get("r-" + i.id)) || 0; u["items/" + i.id] = null; }
      u["purses/" + to + "/coins"] = C.add(purse(to).coins, C.standard(got));
      await store.commit(u, { label: "selling", log: { kind: "sell", text: say("inv.sold", { items: items.map(shownName).join(", "), amount: C.shells(got), purse: purseName(to) }), purse: to } });
    };
    if (items.some(i => i.important)) confirmTwice("Sell Something Important?", items.filter(i => i.important).map(i => i.name).join(", ") + " is marked Important.", "Sell it", go2); else go2();
  }, "Sell");
}
const holders = () => [...sheets().map(s => ["pc:" + s.id, s.name]), ["chest:party", "The Party Chest"], ...places().filter(p => p.kind !== "ashore").map(p => ["chest:" + p.id, "Chest at " + p.name]), ...(isKeeper() ? store.all("piles").map(p => ["pile:" + p.id, "Loot: " + p.name]) : [])];
function giveDialog(at, items) {
  ask(`<h2>Give</h2><div class="grid"><label>To</label><select name="to">${holders().filter(([k]) => k !== at).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("")}</select></div>`, async fd => {
    const to = fd.get("to"), u = {}; for (const i of items) u["items/" + i.id + "/at"] = to;
    await store.commit(u, { label: "giving", log: { kind: "give", keeperOnly: hiddenAt(at) || hiddenAt(to) || undefined, text: say("inv.given", { who: cap1(ownerName(at)), items: items.map(shownName).join(", "), to: ownerName(to) }) } });
  }, "Give");
}
function takeDialog(at, items) {
  ask(`<h2>Take</h2><div class="grid"><label>Into</label><select name="to">${holders().filter(([k]) => !k.startsWith("pile:")).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("")}</select></div>`, async fd => {
    const to = fd.get("to"), u = {}; for (const i of items) u["items/" + i.id + "/at"] = to;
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
  const skins = itemsAt(at).filter(i => /waterskin/i.test(i.name) && !+i.water);
  ask(`<h2>Draw Rations</h2><div class="grid"><label>From</label><select name="p">${lp.map(p => `<option value="${esc(p.id)}" ${p.id === here ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
    <label>Food rations</label><input type="number" name="f" min="0" value="3"><label>Waterskins to fill</label><input type="number" name="w" min="0" max="${skins.length}" value="${skins.length}" ${skins.length ? "" : "disabled"}></div>
    <p class="note">${skins.length ? `${skins.length} empty waterskin${skins.length === 1 ? "" : "s"}: one water ration fills each.` : "No empty waterskins to fill."} Packed rations are eaten first at dawn wherever there's no larder to feed them.</p>`, async fd => {
    const L = await import("./larder.js"), pid = fd.get("p"), f = Math.max(0, parseInt(fd.get("f")) || 0), w = Math.min(skins.length, Math.max(0, parseInt(fd.get("w")) || 0)), who = ownerName(at);
    const u = {}; let note = [];
    if (f) { const r = await L.packRations(pid, false, f, who); if (r.got) { const ex = itemsAt(at).find(i => i.ration === "food"); if (ex) u["items/" + ex.id + "/qty"] = (+ex.qty || 0) + r.got; else u["items/" + uid("i")] = { name: "Packed rations", qty: r.got, at, loc: "backpack", ration: "food", notes: "One a day. Eaten at dawn where there's no larder." }; note.push(`${r.got} food ration${r.got === 1 ? "" : "s"}`); } else toast("No food in those stores."); }
    if (w) { const r = await L.packRations(pid, true, w, who); for (const sk of skins.slice(0, r.got)) u["items/" + sk.id + "/water"] = 1; if (r.got) note.push(`${r.got} waterskin${r.got === 1 ? "" : "s"} filled`); else toast("No water in those stores."); }
    if (Object.keys(u).length) await store.commit(u, { label: "drawing rations", log: { kind: "item", text: `${cap1(who)} draws ${note.join(" and ")} from the stores of ${(place(pid) || {}).name}.` } });
  }, "Draw them");
}
const personOfAt = at => at.startsWith("pc:") ? linkedTo("pc", at.slice(3)) : null;
function fillDialog(at, id) {
  const i = store.get("items/" + id) || {}, lp = larderPlaces(), here = personOfAt(at) ? personOfAt(at).place : "";
  const fill = (why) => store.commit({ ["items/" + id + "/water"]: 1 }, { label: "filling a waterskin", log: { kind: "item", text: `${cap1(ownerName(at))} fills a waterskin${why}.` } });
  const h = ask(`<h2>Fill the Waterskin</h2><div class="choices">
    ${lp.length ? `<button type="submit" class="choice" value="x-larder">From the stores of ${esc((lp.find(p => p.id === here) || lp[0]).name)}</button>` : ""}
    <button type="submit" class="choice" value="x-buy">Buy a skin fill (${C.shells(ruleNum("water", "skin_fill", 4))})</button>
    <button type="submit" class="choice" value="x-free">From a stream or a well (no cost)</button></div>`, () => { }, "Close", { noCancel: true });
  h.pop.querySelectorAll(".choices button").forEach(b => b.onclick = async ev => {
    ev.preventDefault(); h.close(); const v = b.value.slice(2);
    if (v === "larder") { const L = await import("./larder.js"), pid = (lp.find(p => p.id === here) || lp[0]).id, r = await L.packRations(pid, true, 1, ownerName(at)); if (!r.got) return toast("No water in those stores."); fill(` from the stores of ${(place(pid) || {}).name}`); }
    else if (v === "buy") payDialog(ruleNum("water", "skin_fill", 4), purseId(at), "a skin fill of water", () => fill(""));
    else fill("");
  });
}
/* At dawn, a PC with no larder feeding them eats a packed ration and drinks a full waterskin, if they carry them. */
function dawnCarried(ctx, p, pid) {
  if (!p.link || p.link.type !== "pc") return;
  const hold = ctx.get("holds/" + pid), pl = ctx.get("places/" + pid) || {};
  if (hold && (pl.kind === "ship" || pl.kind === "store") && !p.ash) return;   // the larder feeds them
  const at = "pc:" + p.link.id, its = store.all("items").filter(i => i.at === at), name = (store.get("sheets/" + p.link.id) || {}).name || "Someone", bits = [];
  const food = its.find(i => i.ration === "food" && (+ctx.get("items/" + i.id + "/qty") || 0) > 0);
  if (food) { const q = +ctx.get("items/" + food.id + "/qty") - 1; if (q > 0) ctx.set("items/" + food.id + "/qty", q); else ctx.set("items/" + food.id, null); bits.push("eats a packed ration"); }
  const skin = its.find(i => /waterskin/i.test(i.name) && +ctx.get("items/" + i.id + "/water"));
  if (skin) { ctx.set("items/" + skin.id + "/water", 0); bits.push("drains a waterskin"); }
  if (bits.length) ctx.line(`${name} ${bits.join(" and ")}.`, { place: pid });
}
/* Custom armor: its AC worked out like the Arms page's ("12 + Dex (max 2)", "+2" for a shield). */
function armorFields(ac) {
  ac = ac || {};
  return `<label>Armor AC</label><span class="row"><input type="number" name="acBase" min="0" max="30" value="${ac.base || ""}" placeholder="none" style="width:64px" title="base AC (a shield: its bonus)"><label class="inline mini"><input type="checkbox" name="acDex" ${ac.dex ? "checked" : ""}> + Dex</label><label class="inline mini">max <input type="number" name="acMax" min="0" max="10" value="${ac.max ?? ""}" style="width:52px" placeholder="none"></label><label class="inline mini"><input type="checkbox" name="acShield" ${ac.shield ? "checked" : ""}> a shield (adds)</label><select name="acSwim" title="in the water"><option value="" ${!ac.swim ? "selected" : ""}>Swims fine</option><option value="Disadvantage" ${ac.swim === "Disadvantage" ? "selected" : ""}>Disadvantage to swim</option><option value="Sinks" ${ac.swim === "Sinks" ? "selected" : ""}>Sinks</option></select></span>`;
}
const armorFrom = fd => { const b = parseInt(fd.get("acBase")); if (!b) return null; const mx = parseInt(fd.get("acMax")); return { base: b, dex: !!fd.get("acDex"), max: isNaN(mx) ? null : mx, shield: !!fd.get("acShield"), swim: String(fd.get("acSwim") || "") || null }; };
function editItemDialog(i) {
  const k = isKeeper(), hidden = i.unid && !k;
  const h0 = ask(`<h2>Edit ${esc(hidden ? i.unid : i.name)}</h2><div class="grid">
    ${hidden ? "" : `<label>${k ? "Real name" : "Name"}</label><input type="text" name="name" value="${esc(i.name)}" required>`}
    ${k ? `<label>Shown to players as</label><input type="text" name="unid" value="${esc(i.unid || "")}" placeholder="empty = identified">` : ""}
    <label>${k ? "Notes players see" : "Notes"}</label><textarea name="notes" rows="3">${esc(i.notes || "")}</textarea>
    ${k ? `<label>Notes once identified</label><textarea name="idNotes" rows="3" placeholder="these replace the notes above when it's identified">${esc(i.idNotes || "")}</textarea>` : ""}
    <label>How many</label><input type="number" name="qty" min="0" step="any" value="${+i.qty || 1}">
    ${i.holds ? `<label>Holds</label><input type="number" name="cap" min="1" value="${+i.cap || 20}" title="how many rounds it holds">` : ""}
    ${armorFields(i.ac)}
    <label>Charges</label><span class="row"><input type="number" name="ch" min="0" value="${i.chargesMax ? (i.charges ?? i.chargesMax) : ""}" style="width:70px"> of <input type="number" name="chMax" min="0" value="${i.chargesMax || ""}" style="width:70px"> <span class="mini">empty = none</span></span></div>`, async fd => {
    const P = "items/" + i.id + "/", u = {}, chMax = parseInt(fd.get("chMax")) || 0;
    if (!hidden) u[P + "name"] = String(fd.get("name") || i.name).trim() || i.name;
    const q = parseFloat(fd.get("qty")); u[P + "qty"] = isNaN(q) ? (i.qty || 1) : q;
    u[P + "notes"] = String(fd.get("notes") || "").trim() || null;
    if (i.holds) { const cap = Math.max(1, parseInt(fd.get("cap")) || +i.cap || 20); u[P + "cap"] = cap; if ((+i.ready || 0) > cap) toast(`It now holds ${cap}; the ${(+i.ready) - cap} over stay in it until fired.`); }
    u[P + "chargesMax"] = chMax || null; u[P + "charges"] = chMax ? Math.min(chMax, parseInt(fd.get("ch")) >= 0 ? parseInt(fd.get("ch")) : chMax) : null;
    if (k) { u[P + "unid"] = String(fd.get("unid") || "").trim() || null; u[P + "idNotes"] = String(fd.get("idNotes") || "").trim() || null; }
    u[P + "ac"] = armorFrom(fd);
    if (u[P + "qty"] <= 0) return confirmBox("Remove It?", "With none left, it leaves the inventory.", "Remove it", () => store.commit({ ["items/" + i.id]: null }, { label: "removing " + i.name }));
    // clearing "shown as" here identifies it: the once-identified notes come in unless the notes were changed too
    if (k && i.unid && !u[P + "unid"]) { if (u[P + "idNotes"] && u[P + "notes"] === (i.notes || null)) { u[P + "notes"] = u[P + "idNotes"]; u[P + "idNotes"] = null; } store.commit({}, { log: { kind: "identify", text: say("inv.identified", { shown: i.unid, real: u[P + "name"] || i.name }) } }); }
    await store.commit(u, { label: "editing " + (i.unid || i.name) });
  }, "Keep");
}
function markDialog(items) {
  const one = items.length === 1 ? items[0] : {};
  ask(`<h2>Mark</h2><div class="grid"><label>Worn or wielded</label><input type="checkbox" name="worn" ${one.worn ? "checked" : ""}><label>Important</label><input type="checkbox" name="imp" ${one.important ? "checked" : ""}><label>Attuned</label><input type="checkbox" name="att" ${one.attune ? "checked" : ""}>
    ${isKeeper() ? `<label>Shown to players as</label><input type="text" name="unid" value="${esc(one.unid || "")}" placeholder="empty = identified">` : ""}</div>`, async fd => {
    const u = {}; for (const i of items) { u["items/" + i.id + "/worn"] = !!fd.get("worn"); u["items/" + i.id + "/important"] = !!fd.get("imp"); u["items/" + i.id + "/attune"] = !!fd.get("att"); if (isKeeper()) { u["items/" + i.id + "/unid"] = String(fd.get("unid") || "") || null; if (i.unid && !fd.get("unid") && i.idNotes) { u["items/" + i.id + "/notes"] = i.idNotes; u["items/" + i.id + "/idNotes"] = null; } } }
    if (isKeeper() && items.some(i => i.unid) && !fd.get("unid")) for (const i of items.filter(i => i.unid)) store.commit({}, { log: { kind: "identify", text: say("inv.identified", { shown: i.unid, real: i.name }) } });
    const att = store.all("items").filter(x => x.attune && !items.find(i => i.id === x.id) && items[0] && x.at === items[0].at).length + (fd.get("att") ? items.length : 0);
    if (att > 3) return toast("Only three things can be attuned at once.");
    await store.commit(u, { label: "marking items" });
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
  dawnPerson: [dawnCarried],
  placeParts: [pid => [...store.all("items").filter(i => i.at === "chest:" + pid).map(i => "items/" + i.id), "purses/chest-" + pid, ...store.all("flows").filter(f => f.place === pid).map(f => "flows/" + f.id)]],
  start: loadCatalog,
});
