/* People: places (ships, storehouses, ashore), bunks, and the souls in them.
   data/places/{id}  { name, kind: "ship"|"store"|"ashore", maxCrew?, order }
   data/rows/{id}    { place, name, order, template?, paid? }      one bunk row: a single soul or a crowd
   data/people/{id}  { row, place, name?, no, food, water, ash, nsp, re, rd, con, adv, ex, link? }
                      link = { type: "pc"|"card", id }  one shared record with a sheet or crew card
   Everyone keeps their own food, water, ticks and exhaustion, even inside a crowd. */
import { wxOf } from "./weather.js";
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, cap } from "../core/util.js";
import { say, crewTemplates } from "../core/text.js";
import { ask, confirmBox, confirmTwice, toast, snark, fitFrame } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go } from "../core/app.js";
import { entries, renderLog } from "../core/log.js";
import { say as lsay } from "./larder/words.js";

/* Other modules add lines to a place's page here: f(placeId) -> html */
export const PLACE_EXTRAS = [];
export const KIND_NAME = { ship: "Ship", store: "Storehouse", ashore: "Ashore" };
export const places = () => store.all("places").sort((a, b) => (a.order || 0) - (b.order || 0) || String(a.name).localeCompare(b.name));
export const place = id => { const p = store.get("places/" + id); return p ? Object.assign(p, { id }) : null; };
export const rowsAt = pid => store.all("rows").filter(r => r.place === pid).sort((a, b) => (a.order || 0) - (b.order || 0));
/* Everyone at a place, in the order of the bunks (the order set on the Bunks page, used everywhere). */
export const peopleAt = pid => { const ord = {}; for (const r of store.all("rows")) if (r.place === pid) ord[r.id] = r.order || 0; return store.all("people").filter(p => p.place === pid).sort((a, b) => ((ord[a.row] ?? 1e9) - (ord[b.row] ?? 1e9)) || ((a.no || 0) - (b.no || 0))); };
export const peopleIn = rid => store.all("people").filter(p => p.row === rid).sort((a, b) => (a.no || 0) - (b.no || 0));
export const linkedTo = (type, id) => store.all("people").find(p => p.link && p.link.type === type && p.link.id === id) || null;
/* A row of one carries the name on the row; in a crowd each member may have their own, else "Hired hand 3". */
export function personName(p, row) {
  row = row || store.get("rows/" + p.row) || {};
  if (p.link) {
    const src = store.get((p.link.type === "pc" ? "sheets/" : "cards/") + p.link.id);
    if (src && src.name) return src.name;
  }
  if (p.name) return p.name;
  const members = store.all("people").filter(x => x.row === p.row);
  if (members.length <= 1) return row.name || "Someone";
  return singular(row.name || "Hand") + " " + (p.no || 1);
}
const singular = n => String(n).replace(/\bhands\b/i, "hand").replace(/\bsailors\b/i, "sailor").replace(/\bmarines\b/i, "marine").replace(/s$/, "");
export const freshPerson = (row, place, extra = {}) => Object.assign({ row, place, no: 1, food: "full", water: "full", ash: false, nsp: false, re: false, rd: false, con: 0, adv: false, ex: 0, rested: true }, extra);
const placeName = id => (place(id) || {}).name || "somewhere";
const names = list => list.length <= 5 ? list.join(", ") : list.slice(0, 5).join(", ") + ` and ${list.length - 5} others`;

/* ---------------- Moving, joining, leaving ---------------- */
/* Move people to another place in one save. Whole rows travel as rows; part of a crowd gets a row of its own there. */
export async function movePeople(ids, to, { label = "a move" } = {}) {
  const ps = ids.map(id => Object.assign(store.get("people/" + id), { id })).filter(Boolean);
  if (!ps.length) return;
  const from = ps[0].place, u = {}, byRow = {};
  const toKind = (place(to) || {}).kind, fromKind = (place(from) || {}).kind;
  for (const p of ps) { if (toKind === "ashore") u["people/" + p.id + "/ash"] = true; else if (fromKind === "ashore") u["people/" + p.id + "/ash"] = false; }
  for (const p of ps) (byRow[p.row] = byRow[p.row] || []).push(p);
  let order = Math.max(0, ...rowsAt(to).map(r => r.order || 0)) + 1;
  for (const rid in byRow) {
    const row = store.get("rows/" + rid) || {}, all = peopleIn(rid), moving = byRow[rid];
    if (moving.length === all.length) { u["rows/" + rid + "/place"] = to; u["rows/" + rid + "/order"] = order++; for (const p of moving) u["people/" + p.id + "/place"] = to; }
    else {
      const nr = uid("r"); u["rows/" + nr] = { place: to, name: moving.length === 1 ? personName(moving[0], row) : row.name, order: order++, template: row.template || null, paid: !!row.paid };
      moving.forEach((p, i) => { u["people/" + p.id + "/place"] = to; u["people/" + p.id + "/row"] = nr; u["people/" + p.id + "/no"] = i + 1; if (moving.length === 1 && !p.name && !p.link) u["people/" + p.id + "/name"] = personName(p, row); });
    }
  }
  // Today's meals travel with them, so no one is fed twice.
  const fh = store.get("holds/" + from), th = store.get("holds/" + to);
  const fed = fh && fh.jour && fh.jour.d === fh.day && fh.jour.fed ? fh.jour.fed : {};
  if (th && ps.some(p => fed[p.id])) {
    const j = th.jour && th.jour.d === (th.day || 1) ? JSON.parse(JSON.stringify(th.jour)) : { d: th.day || 1, add: {}, rem: {}, stash: {}, unstash: {}, fed: {}, food: 0, water: 0 };
    j.fed = j.fed || {}; for (const p of ps) if (fed[p.id]) j.fed[p.id] = fed[p.id];
    u["holds/" + to + "/jour"] = j;
  }
  const words = whoWords(ps), both = isHoldPlace(place(from)) && isHoldPlace(place(to));
  const text = both ? lsay("bunkMove", words, ps.length, placeName(from), placeName(to)) : say("people.move", { name: words, from: placeName(from), to: placeName(to) });
  await store.commit(u, { label, log: [{ kind: "move", text, place: from, people: ps.map(p => p.id) }, { kind: "move", text, place: to, people: ps.map(p => p.id) }] });
}
export async function addRow(pid, opts) {
  const r = await addRow0(pid, opts);
  try { const C = await import("./crew.js"); for (const id of r.ids) { const p = store.get("people/" + id); if (p) await C.startingKit(Object.assign({ id }, p)); } } catch (e) { console.error(e); }
  return r;
}
async function addRow0(pid, { name, count = 1, template = null, link = null, paid = false }) {
  const rid = uid("r"), u = {};
  u["rows/" + rid] = { place: pid, name, order: Math.max(0, ...rowsAt(pid).map(r => r.order || 0)) + 1, template, paid };
  const ids = [];
  const ashore = (place(pid) || {}).kind === "ashore"; // ashore, people eat at inns unless ticked otherwise
  for (let i = 0; i < count; i++) { const id = uid("p"); ids.push(id); u["people/" + id] = freshPerson(rid, pid, { no: i + 1, link: i === 0 && link ? link : null, ash: ashore }); }
  await store.commit(u, { label: "signing on " + name, log: { kind: "join", text: isHoldPlace(place(pid)) ? lsay("bunkAdd", count > 1 ? `${count} ${String(name).toLowerCase()}` : name, count, placeName(pid)) : count > 1 ? say("people.joinCrowd", { name, count, place: placeName(pid) }) : say("people.join", { name, place: placeName(pid) }), place: pid, people: ids } });
  return { rid, ids };
}
/* way: "leave" | "retire" | "died" */
export async function removePeople(ids, way) {
  const ps = ids.map(id => Object.assign(store.get("people/" + id), { id }));
  const u = {}, pid = ps[0].place, gone = {};
  for (const p of ps) {
    u["people/" + p.id] = null; gone[p.row] = (gone[p.row] || 0) + 1;
    if (p.link && (way === "retire" || way === "died")) u[(p.link.type === "pc" ? "sheets/" : "cards/") + p.link.id + "/archived"] = { way, at: Date.now(), date: store.get("meta/date") };
  }
  for (const rid in gone) if (peopleIn(rid).length === gone[rid]) u["rows/" + rid] = null;
  const who = whoWords(ps), rowsBefore = Object.fromEntries(ps.map(p => [p.row, store.get("rows/" + p.row) || {}]));
  let bagLines = [];
  if (way === "died") try { const C = await import("./crew.js"); bagLines = await C.bagsOfTheDead(ps.filter(p => !(p.link && p.link.type === "pc")), pid, u); } catch (e) { console.error(e); }
  const key = way === "died" ? "people.died" : way === "retire" ? "people.retire" : "people.leave";
  const pl = place(pid);
  await store.commit(u, { label: (way === "died" ? "a death" : "a leaving"), log: [{ kind: way, text: way === "leave" && isHoldPlace(pl) ? lsay("bunkLeave", who, ps.length, pl.name, pl.kind === "store") : say(key, { name: who, place: placeName(pid) }), place: pid, people: ids, bad: way === "died" || undefined }, ...bagLines] });
  try { const C = await import("./crew.js"); await C.afterLeaving(ps.map(p => Object.assign({}, p, { shownAs: personName(p, rowsBefore[p.row]) })), way, pid); } catch (e) { console.error(e); }
}

/* ---------------- Berths ---------------- */
/* Passengers is how many can live aboard comfortably and safely, crew and PCs included. Past it the
   tools only warn: a rescue at sea may cram more in. */
export function berths(pid) {
  const pl = place(pid) || {}, cap = +pl.passengers || +((pl.stats || {}).passengers) || 0;
  const aboard = peopleAt(pid).filter(p => !(p.link && p.link.type === "pc" && (store.get("sheets/" + p.link.id) || {}).archived)).length;
  return { cap, aboard, over: !!cap && aboard > cap };
}
export function berthWarn(pid) {
  const b = berths(pid); if (!b.over) return "";
  return `<p class="warn">She berths ${b.cap} comfortably; ${b.aboard} are aboard.</p>`;
}

/* ---------------- Crew Bonus and wages ---------------- */
/* What a soul aboard does in a fight at sea: folded into the Crew Bonus, acting on their own,
   a passenger, or out of action. PCs are always themselves. Set on the person (p.role); older
   records fall back to what they said before (row.solo, a card's out-of-action box). */
export const ROLES = { bonus: "In the Crew Bonus", own: "Acts on their own", passenger: "Passenger", out: "Out of action" };
export const ROLE_CHIP = { bonus: "crew bonus", own: "on their own", passenger: "passenger", out: "out of action" };
export function roleOf(p) {
  if (!p) return "passenger";
  if (p.link && p.link.type === "pc") return "pc";
  const row = store.get("rows/" + p.row) || {};
  if (p.link && p.link.type === "card") {
    const c = store.get("cards/" + p.link.id) || {};
    if (c.outOfAction || c.archived) return "out";
    if (p.role) return p.role;
    return c.companion || c.crew === false ? "passenger" : "own";   // a named shipmate acts on their own unless folded in
  }
  if (p.role) return p.role;
  if (p.out) return "out";
  if (!row.template) return "passenger";
  return row.solo ? "own" : "bonus";
}
let DRESS_OF = null;
export const setCrewDress = f => { DRESS_OF = f; };
const dressOfP = p => (DRESS_OF && DRESS_OF(p)) || p.dress || "warm";
export function crewAboard(pid) {
  const ps = peopleAt(pid);
  const pcs = ps.filter(p => p.link && p.link.type === "pc" && !(store.get("sheets/" + p.link.id) || {}).archived);
  const able = ps.filter(p => roleOf(p) === "bonus");
  const own = ps.filter(p => roleOf(p) === "own").length;
  const pl = place(pid) || {}, max = pl.maxCrew || 0;
  // In the cold, a hand with nothing warm (people/{id}/dress = "none") is half a hand; in extreme cold, none
  const temp = wxOf(pid).temp, cold = temp === "cold" || temp === "extreme cold";
  const weight = p => !cold || dressOfP(p) !== "none" ? 1 : temp === "cold" ? 0.5 : 0;
  const ableW = Math.floor(able.reduce((a, p) => a + weight(p), 0)), chilled = able.filter(p => weight(p) < 1).length;
  const usable = max ? Math.max(0, Math.min(ableW, max - pcs.length - own)) : ableW;
  const bonus = pcs.length ? Math.floor(usable / pcs.length) : 0;
  // The players may split the bonus unevenly (pl.cbSplit = { "pc:<sheet id>": n }); it can't hand out more than there is
  const keys = pcs.map(p => "pc:" + p.link.id), split = pl.cbSplit || null;
  let per = Object.fromEntries(keys.map(k => [k, bonus])), given = bonus * keys.length, uneven = false;
  if (split && keys.some(k => split[k] != null)) {
    const want = Object.fromEntries(keys.map(k => [k, Math.max(0, +split[k] || 0)])), tot = keys.reduce((a, k) => a + want[k], 0);
    if (tot <= usable) { per = want; given = tot; uneven = true; }
  }
  const of = k => per[k] || 0;
  return { pcs: pcs.length, able: able.length, chilled, temp, own, usable, bonus, per, of, uneven, leftover: usable - given, max, over: max && (pcs.length + able.length + own) > max };
}

/* ---------------- Pages ---------------- */
function placesPage(arg, el) {
  const ps = places();
  const group = k => ps.filter(p => p.kind === k).map(p => {
    const n = peopleAt(p.id).length;
    return `<div class="drow"><div class="row" style="justify-content:space-between"><a href="#/place/${esc(p.id)}" class="dhead">${esc(p.name)}</a><span class="tag">${n} soul${n === 1 ? "" : "s"}</span></div></div>`;
  }).join("") || `<p class="note">None yet.</p>`;
  el.innerHTML = `<div class="card"><h2>Ships, Storehouses and Shores</h2><p class="sub">Where everyone is, and who sleeps where.</p>
    <h3 class="sub3">Ships</h3><div class="dlist">${group("ship")}</div>
    <h3 class="sub3">Storehouses</h3><div class="dlist">${group("store")}</div>
    <h3 class="sub3">Ashore</h3><div class="dlist">${group("ashore")}</div>
    <div class="row" style="margin-top:12px"><button id="addAshore">Mark a place ashore</button><button id="addShip">Add a ship or storehouse</button></div></div>`;
  $("addAshore").onclick = () => ask(`<h2>A Place Ashore</h2><p class="sub">Somewhere the party stays that isn't a ship or a storehouse of theirs. It has no hold; people here eat elsewhere unless you tick otherwise.</p><div class="grid"><label>Name</label><input type="text" name="n" placeholder="Ashore at Belna" required></div>`, async fd => {
    const id = uid("a"), name = String(fd.get("n")).trim();
    await store.commit({ ["places/" + id]: { name, kind: "ashore", order: Date.now() } }, { label: "marking " + name, log: { kind: "place", text: say("people.ashore", { place: name }), place: id } });
    go("place", id);
  }, "Mark it");
  $("addShip").onclick = () => {
    if (!isKeeper()) return snark("papers", "Unhand Those Papers!", "I put the quill down");
    ask(`<h2>A New Ship or Storehouse</h2><p class="sub">Its papers (type, tonnage, upgrades) are drawn up in the Larder.</p><div class="grid"><label>Name</label><input type="text" name="n" required><label>Kind</label><select name="k"><option value="ship">Ship</option><option value="store">Storehouse</option></select><label>Most crew</label><input type="number" name="m" min="0" placeholder="from the ship's notes"></div>`, async fd => {
      const id = uid(fd.get("k") === "ship" ? "s" : "h"), name = String(fd.get("n")).trim();
      await store.commit({ ["places/" + id]: { name, kind: fd.get("k"), maxCrew: parseInt(fd.get("m")) || 0, order: Date.now() } }, { label: "adding " + name, log: { kind: "place", text: say("people.register", { place: name }), place: id } });
      go("place", id);
    }, "Enter it");
  };
}

/* ---------------- The bunks, as the old Larder drew them ----------------
   Every row is one soul or a crowd; a crowd's controls set all its members at once, and each
   member keeps their own food, water, ticks, ills and exhaustion. Top of the list eats first. */
const DISN = { flux: "Bilge Flux", rot: "Rot Gut", fever: "Fish Fever" };
const sick = p => !!(p.flux || p.rot || p.fever);
const holdDay = pid => ((store.get("holds/" + pid) || {}).day) || 1;
const OPEN_ROWS = new Set(), OPEN_P = new Set();
const isHoldPlace = pl => pl && (pl.kind === "ship" || pl.kind === "store");
/* The old Larder's approved lines for ships and storehouses; plain ones ashore. */
function bunkWords(kind, pid, ...a) {
  const pl = place(pid) || {};
  if (isHoldPlace(pl)) return lsay(kind, ...a);
  return null;
}
function whoWords(ps) {
  const byRow = new Map(); for (const p of ps) { if (!byRow.has(p.row)) byRow.set(p.row, []); byRow.get(p.row).push(p); }
  const parts = [];
  for (const [rid, ys] of byRow) { const all = peopleIn(rid), row = store.get("rows/" + rid) || {}; if (all.length > 1 && ys.length === all.length) parts.push(`the ${String(row.name || "hands").toLowerCase()} (${ys.length})`); else for (const y of ys) parts.push(personName(y, row)); }
  if (parts.length > 5) { const rest = parts.length - 4; return parts.slice(0, 4).join(", ") + ` and ${rest} others`; }
  return parts.length < 2 ? parts.join("") : parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1];
}
function roleChip(ps) {
  const rs = ps.map(roleOf).filter(r => r !== "pc"); if (!rs.length) return "";
  const kinds = [...new Set(rs)];
  if (kinds.length === 1) return `<span class="chip role-${kinds[0]}">${ROLE_CHIP[kinds[0]]}</span>`;
  return kinds.map(k => `<span class="chip role-${k}">${rs.filter(r => r === k).length} ${ROLE_CHIP[k]}</span>`).join("");
}
/* In a fight at sea, as a dropdown right on the bunk; and in the cold, how warmly the crew are dressed. */
function roleSel(ps, attr) {
  const rs = ps.map(roleOf).filter(r => r !== "pc"); if (!rs.length) return "";
  const kinds = [...new Set(rs)], cur = kinds.length === 1 ? kinds[0] : "";
  return ` <select class="rolesel role-${cur || "mixed"}" data-b="role" ${attr} title="In a fight at sea">${cur ? "" : `<option value="" selected>${kinds.map(k => rs.filter(r => r === k).length + " " + ROLE_CHIP[k]).join(", ")}</option>`}${Object.entries(ROLE_CHIP).map(([k, n]) => `<option value="${k}" ${cur === k ? "selected" : ""}>${n}</option>`).join("")}</select>`;
}
const DRESS = { none: "nothing warm", warm: "dressed warm", cold: "cold-weather gear" };
/* In the cold, how warmly a crew member is dressed: what they wear from their sea bag. */
function dressSel(ps, attr, pid) {
  const t = wxOf(pid).temp; if (t !== "cold" && t !== "extreme cold") return "";
  const crew = ps.filter(p => roleOf(p) !== "pc"); if (!crew.length) return "";
  if (DRESS_OF) { const ds = [...new Set(crew.map(dressOfP))]; return ds.map(d => ` <span class="chip${d === "none" ? " dis" : ""}" title="From what they wear out of their sea bag">${DRESS[d === "full" ? "cold" : d] || d}</span>`).join(""); }
  const ds = [...new Set(crew.map(p => p.dress || "warm"))], cur = ds.length === 1 ? ds[0] : "";
  return ` <select class="rolesel" data-b="dress" ${attr} title="In the cold, a hand with nothing warm is half a hand for the Crew Bonus; in extreme cold, none">${cur ? "" : `<option value="" selected>mixed</option>`}${Object.entries(DRESS).map(([k, n]) => `<option value="${k}" ${cur === k ? "selected" : ""}>${n}</option>`).join("")}</select>`;
}
function chipsOf(p, pid, inGroup) {
  const c = [];
  if (p.flux) c.push(`<span class="chip dis">Bilge Flux${p.fluxLv ? `, ${p.fluxLv} from it` : ""}</span>`);
  if (p.rot) c.push(`<span class="chip dis">Rot Gut</span>`);
  if (p.fever) c.push(`<span class="chip dis">Fish Fever${p.feverP ? `, ${p.feverP} pass` : ""}</span>`);
  if (p.pois && p.pois >= holdDay(pid)) c.push(`<span class="chip pois">Poisoned till dawn</span>`);
  if (p.ash) c.push(`<span class="chip ash">Fed elsewhere</span>`);
  if (+p.con || p.adv) c.push(`<span class="chip">Con ${(+p.con || 0) >= 0 ? "+" : ""}${+p.con || 0}${p.adv ? ", adv" : ""}</span>`);
  if (p.nsp && !inGroup) c.push(`<span class="chip">Won't eat spoiled</span>`);
  if ((p.re || p.rd) && !inGroup) c.push(`<span class="chip">Larder rolls ${p.re && p.rd ? "all saves" : p.re ? "exhaustion" : "disease"}</span>`);
  if (p.rested === false) c.push(`<span class="chip">Kept the watch</span>`);
  if ((p.ex || 0) >= 6) c.push(`<span class="chip dis">Six levels</span>`);
  if (inGroup && roleOf(p) !== "pc") c.push(roleSel([p], `data-pid="${esc(p.id)}"`) + dressSel([p], `data-pid="${esc(p.id)}"`, pid));
  if (p.link) c.push(p.link.type === "pc" ? `<a class="chip good" href="#/sheet/${esc(p.link.id)}">sheet</a>` : `<a class="chip" href="#/card/${esc(p.link.id)}">card</a>`);
  return c.length ? `<div class="chips">${c.join("")}</div>` : "";
}
function ticksOf(p, id) {
  const t = (k, lab, on) => `<label><input type="checkbox" data-b="${k}" ${id} ${on ? "checked" : ""}>${lab}</label>`;
  let h = `<div class="ticks">${t("ash", "Fed elsewhere", p.ash)}${t("sp", "Will eat spoiled", !p.nsp)}${t("rested", "Rested", p.rested !== false)}${t("re", "Roll for exhaustion", p.re)}${t("rd", "Roll for disease", p.rd)}${t("flux", "Bilge Flux", p.flux)}${t("rot", "Rot Gut", p.rot)}${t("fever", "Fish Fever", p.fever)}</div>`;
  if (sick(p)) h += `<div class="ticks"><span>Remedies till dawn:</span>${t("ease", "Eased", p.ease)}${t("tend", "Tended", p.tend)}${t("ther", "Theriac", p.ther)}${p.flux ? `<span>Water need: ${p.ease ? 1 : 2} gallon${p.ease ? "" : "s"} at full</span>` : ""}</div>`;
  return h;
}
const sel = (b, v, id, mixed) => `<select data-b="${b}" ${id}>${mixed ? `<option value="" selected>Mixed</option>` : ""}${FOOD.map(o => `<option value="${o}" ${!mixed && v === o ? "selected" : ""}>${cap(o)}</option>`).join("")}</select>`;
const FOOD = ["full", "half", "none"];
export function drawBunks(el, pid, opts = {}) {
  if (!el) return;
  const pl = place(pid) || {}, st = pl.kind === "store", ash = pl.kind === "ashore";
  const rows = rowsAt(pid).map(r => ({ r, ps: peopleIn(r.id) })).filter(x => x.ps.length);
  const everyone = rows.flatMap(x => x.ps);
  const allAsh = everyone.length && everyone.every(p => p.ash);
  let h = `<div class="row bunkbar"><button class="sm primary-sm" data-bk="add">${ash ? "Someone Arrives" : "Take Aboard"}</button><button class="sm" data-bk="crowd">A Crowd</button>${rows.some(r => peopleIn(r.id).some(p => !(p.link && p.link.type === "pc"))) ? `<button class="sm" data-bk="buycrew" title="Buy gear for a crew member's sea bag">Buy for the crew</button>` : ""}${rows.length ? `<button class="sm" data-bk="ashore">${allAsh ? (ash ? "All Eat From Stores" : "All Back Aboard") : st || ash ? "All Fed Outside" : "Whole Crew Ashore"}</button>` : ""}<span class="note" style="margin-left:auto">Top of the list eats first.</span></div>`;
  if (!rows.length) h += `<p class="note">No one is ${st ? "kept here" : ash ? "staying here" : "aboard"}. Take someone aboard to give them a bunk.</p>`;
  h += `<div class="bunks">`;
  rows.forEach(({ r, ps }, ri) => {
    const one = ps.length === 1, p0 = ps[0];
    const same = k => ps.every(p => p[k] === p0[k]);
    const anyAll = k => { const n = ps.filter(p => !!p[k]).length; return n === ps.length ? 1 : n ? 0.5 : 0; };
    const rid = `data-rid="${esc(r.id)}"`;
    const exs = ps.map(p => p.ex || 0), lo = Math.min(...exs), hi = Math.max(...exs);
    const gchips = one ? chipsOf(p0, pid) : (() => { const c = []; for (const k of Object.keys(DISN)) { const n = ps.filter(p => p[k]).length; if (n) c.push(`<span class="chip dis">${n} with ${DISN[k]}</span>`); } const a = ps.filter(p => p.ash).length; if (a) c.push(`<span class="chip ash">${a === ps.length ? "Fed elsewhere" : a + " fed elsewhere"}</span>`); if (r.template) c.push(`<span class="chip">${esc(r.template)}${r.paid ? ", paid at dawn" : ""}</span>`); return c.length ? `<div class="chips">${c.join("")}</div>` : ""; })();
    const id1 = one ? `data-pid="${esc(p0.id)}"` : rid;
    h += `<div class="bunk${ps.some(sick) ? " sick" : ""}${one ? " one" : ""}${one && OPEN_P.has(p0.id) ? " tk" : ""}" ${rid} draggable="true" title="Drag to change the order"><div class="bmain">
      <div class="ord"><button class="ar" data-bk="up" ${rid} ${ri ? "" : "disabled"} aria-label="Up">&#9650;</button><button class="ar" data-bk="down" ${rid} ${ri < rows.length - 1 ? "" : "disabled"} aria-label="Down">&#9660;</button></div>
      <div class="who">${esc(one ? personName(p0, r) : r.name)}${one ? ` <button class="linkish tkbtn" data-bk="popen" data-pid="${esc(p0.id)}">${OPEN_P.has(p0.id) ? "&#9662; ticks" : "&#9656; ticks"}</button>` : ` <span class="cnt">&times; ${ps.length}</span>`}${roleSel(ps, id1)}${dressSel(ps, id1, pid)}${gchips}</div>
      <label class="f"><span class="lbl">Food</span>${sel("food", p0.food, id1, !one && !same("food"))}</label>
      <label class="w"><span class="lbl">Water</span>${sel("water", p0.water, id1, !one && !same("water"))}</label>
      <label class="x"><span class="lbl">Exh</span>${one ? `<input type="number" data-b="ex" ${id1} min="0" max="6" value="${p0.ex || 0}">` : `<span class="mixed">${lo === hi ? lo : lo + " to " + hi}</span>`}</label>
      <button class="sm menu" data-bk="menu" ${rid} aria-label="More">&#8943;</button></div>`;
    if (one) h += ticksOf(p0, id1);
    else {
      const g = (k, lab) => { const v = anyAll(k); return `<label><input type="checkbox" data-b="${k}" ${rid} ${v === 1 ? "checked" : ""} ${v === 0.5 ? 'data-ind="1"' : ""}>${lab}</label>`; };
      const nsp = ps.filter(p => !p.nsp).length, rest = ps.filter(p => p.rested !== false).length;
      const open = OPEN_ROWS.has(r.id);
      h += `<div class="ticks">${g("ash", "Fed elsewhere")}<label><input type="checkbox" data-b="sp" ${rid} ${nsp === ps.length ? "checked" : ""} ${nsp && nsp < ps.length ? 'data-ind="1"' : ""}>Will eat spoiled</label><label><input type="checkbox" data-b="rested" ${rid} ${rest === ps.length ? "checked" : ""} ${rest && rest < ps.length ? 'data-ind="1"' : ""}>Rested</label>${g("re", "Roll for exhaustion")}${g("rd", "Roll for disease")}<button class="linkish" data-bk="open" ${rid}>${open ? "&#9662; hide the " + ps.length : "&#9656; show the " + ps.length}</button></div>`;
      if (open) {
        h += `<div class="heads">`;
        for (const p of ps) {
          const pidA = `data-pid="${esc(p.id)}"`, po = OPEN_P.has(p.id);
          h += `<div class="head${sick(p) ? " sick" : ""}"><div class="hn"><button class="linkish" data-bk="popen" ${pidA} aria-label="Ticks">${po ? "&#9662;" : "&#9656;"}</button> ${esc(personName(p, r))}${chipsOf(p, pid, true)}</div>
            ${sel("food", p.food, pidA)}${sel("water", p.water, pidA)}<label class="x"><span class="lbl">Exh</span><input type="number" data-b="ex" ${pidA} min="0" max="6" value="${p.ex || 0}"></label>
            <button class="sm menu" data-bk="pmenu" ${pidA} aria-label="More">&#8943;</button>${po ? `<div class="hticks">${ticksOf(p, pidA)}</div>` : ""}</div>`;
        }
        h += `</div>`;
      }
    }
    h += `</div>`;
  });
  h += `</div>`;
  if (el.__drawn !== h) { el.innerHTML = h; el.__drawn = h; }
  el.querySelectorAll("input[data-ind]").forEach(x => x.indeterminate = true);
  el.onclick = e => onBunkClick(e, pid, el);
  el.onchange = e => onBunkChange(e, pid);
  // Drag a bunk to its place in the list: the order everyone is fed in, and shown in, everywhere
  let dragging = null;
  el.ondragstart = e => { const b = e.target.closest && e.target.closest(".bunk[data-rid]"); if (!b || /^(INPUT|SELECT|BUTTON|TEXTAREA)$/.test(e.target.tagName)) return; dragging = b.dataset.rid; b.classList.add("dragging"); try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", dragging); } catch (x) { } };
  el.ondragover = e => { if (!dragging) return; const b = e.target.closest && e.target.closest(".bunk[data-rid]"); if (!b) return; e.preventDefault(); el.querySelectorAll(".bunk.dropat").forEach(x => x.classList.remove("dropat")); if (b.dataset.rid !== dragging) b.classList.add("dropat"); };
  el.ondragend = () => { dragging = null; el.querySelectorAll(".bunk.dragging,.bunk.dropat").forEach(x => x.classList.remove("dragging", "dropat")); };
  el.ondrop = e => {
    const b = e.target.closest && e.target.closest(".bunk[data-rid]"), from = dragging; dragging = null;
    el.querySelectorAll(".bunk.dragging,.bunk.dropat").forEach(x => x.classList.remove("dragging", "dropat"));
    if (!b || !from || b.dataset.rid === from) return; e.preventDefault();
    reorderRows(pid, from, b.dataset.rid);
  };
}
/* Move one bunk row to where another stands, the rest closing up around it. */
export function reorderRows(pid, fromRid, toRid) {
  const rows = rowsAt(pid).filter(r => peopleIn(r.id).length), i = rows.findIndex(r => r.id === fromRid), j = rows.findIndex(r => r.id === toRid);
  if (i < 0 || j < 0 || i === j) return;
  const list = rows.slice(), [mv] = list.splice(i, 1); list.splice(j, 0, mv);
  const u = {}; list.forEach((r, n) => { if ((r.order || 0) !== n + 1) u["rows/" + r.id + "/order"] = n + 1; });
  return store.commit(u, { label: "the order of the bunks" });
}
function onBunkClick(e, pid, el) {
  const b = e.target.closest("[data-bk]"); if (!b) return;
  const rid = b.dataset.rid, id = b.dataset.pid, k = b.dataset.bk;
  if (k === "add") return addOneDialog(pid);
  if (k === "crowd") return addCrowdDialog(pid);
  if (k === "buycrew") {
    const crew = rowsAt(pid).filter(r => peopleIn(r.id).some(p => !(p.link && p.link.type === "pc")));
    return ask(`<h2>Buy for the Crew</h2><div class="grid"><label>Whose sea bag</label><select name="r">${crew.flatMap(r => peopleIn(r.id).filter(q => !(q.link && q.link.type === "pc")).map(q => `<option value="${esc(q.link && q.link.type === "card" ? "card:" + q.link.id : "crew:" + q.id)}">${esc(personName(q, r))}</option>`)).join("")}</select></div>`, async fd => { const I = await import("./inventory.js"); setTimeout(() => I.buyFor(fd.get("r")), 0); }, "Next");
  }
  if (k === "ashore") { const ps = peopleAt(pid), all = ps.every(p => p.ash); const u = {}; for (const p of ps) u["people/" + p.id + "/ash"] = !all; return store.commit(u, { label: all ? "everyone back aboard" : "everyone fed elsewhere" }); }
  if (k === "up" || k === "down") {
    const rows = rowsAt(pid).filter(r => peopleIn(r.id).length), i = rows.findIndex(r => r.id === rid), j = i + (k === "up" ? -1 : 1);
    if (i < 0 || j < 0 || j >= rows.length) return;
    const u = {}; rows.forEach((r, n) => { const o = n === i ? j : n === j ? i : n; if ((r.order || 0) !== o + 1) u["rows/" + r.id + "/order"] = o + 1; });
    return store.commit(u, { label: "the order of the bunks" });
  }
  if (k === "open") { if (OPEN_ROWS.has(rid)) OPEN_ROWS.delete(rid); else OPEN_ROWS.add(rid); el.__drawn = null; return drawBunks(el, pid); }
  if (k === "popen") { if (OPEN_P.has(id)) OPEN_P.delete(id); else OPEN_P.add(id); el.__drawn = null; return drawBunks(el, pid); }
  if (k === "menu") return bunkMenu(pid, rid);
  if (k === "pmenu") { const p = store.get("people/" + id); if (p) bunkMenu(pid, p.row, id); }
}
/* A setting changed: one soul, or every soul in a row. */
function onBunkChange(e, pid) {
  const t = e.target, k = t.dataset.b; if (!k) return;
  const v = t.type === "checkbox" ? t.checked : t.value;
  const ids = t.dataset.pid ? [t.dataset.pid] : peopleIn(t.dataset.rid).map(p => p.id);
  const u = {};
  let six = [];
  for (const id of ids) {
    const p = store.get("people/" + id) || {}, P = "people/" + id + "/";
    if (k === "role") { if (!v) return; if (roleOf(Object.assign({ id }, p)) === "pc") continue; u[P + "role"] = v; if (p.link && p.link.type === "card") { const c = store.get("cards/" + p.link.id) || {}; if (!!c.outOfAction !== (v === "out")) u["cards/" + p.link.id + "/outOfAction"] = v === "out"; } continue; }
    if (k === "dress") { if (!v) return; if (roleOf(Object.assign({ id }, p)) === "pc") continue; u[P + "dress"] = v === "warm" ? null : v; continue; }
    if (k === "food" || k === "water") { if (!v) return; u[P + k] = v; }
    else if (k === "ex") { const n = Math.max(0, Math.min(6, parseInt(v) || 0)); u[P + "ex"] = n; if (n >= 6 && (p.ex || 0) < 6) six.push(Object.assign({}, p, { id })); }
    else if (k === "sp") u[P + "nsp"] = v ? null : true;
    else if (k === "rested") u[P + "rested"] = v ? true : false;
    else if (k === "flux") { u[P + "flux"] = v || null; if (!v) u[P + "fluxLv"] = null; }
    else if (k === "fever") { u[P + "fever"] = v || null; u[P + "feverP"] = v ? (p.feverP || 0) : null; }
    else u[P + k] = v || null;
    const after = Object.assign({}, p); for (const q in u) if (q.startsWith(P)) after[q.slice(P.length)] = u[q];
    if (!sick(after)) { if (p.ease) u[P + "ease"] = null; if (p.tend) u[P + "tend"] = null; }
  }
  store.commit(u, { label: "a tick in the bunks", log: six.length ? { kind: "ex", text: say("people.sixLevels", { names: whoWords(six), count: six.length }), bad: true, place: pid } : null });
}
function bunkMenu(pid, rid, id) {
  const row = store.get("rows/" + rid); if (!row) return;
  const ps = peopleIn(rid), one = ps.length === 1;
  const opts = [];
  if (!ps.every(q => q.link && q.link.type === "pc")) opts.push(["bag", one || id ? "Sea bag" : "Sea bags"]);
  const unkitted = (id ? [Object.assign(store.get("people/" + id), { id })] : ps).filter(q => !(q.link && q.link.type === "pc") && !(q.link && q.link.type === "card" ? (store.get("cards/" + q.link.id) || {}).kitted : q.kitted));
  if (unkitted.length) opts.push(["kit", unkitted.length > 1 ? "Give them their starting kits" : "Give their starting kit"]);
  if (id) opts.push(["name", "Name"], ["con", "Con save and advantage"], ["split", "Split off"], ["move", "Move to another place"], ["leave", "Leave"]);
  else if (one) opts.push(["rename", "Rename"], ["con", "Con save and advantage"], ["move", "Move to another place"], ["combine", "Combine with another row"], ["leave", "Leave"]);
  else opts.push(["rename", "Rename the group"], ["more", "Take more aboard"], ["role", "Crew role and wages"], ["move", "Move how many"], ["combine", "Combine with another row"], ["leave", "Leave how many"]);
  // What they do in a fight at sea (not for PCs)
  if (ps.some(q => roleOf(q) !== "pc") && (id ? roleOf(store.get("people/" + id)) !== "pc" : true)) opts.splice(opts.length - 1, 0, ["role2", "In a fight at sea: crew bonus, own, passenger, out"]);
  const p = id ? Object.assign(store.get("people/" + id), { id }) : (one ? ps[0] : null);
  const h = ask(`<h2>${esc(id ? personName(p, row) : one ? personName(ps[0], row) : row.name)}</h2><div class="choices">${opts.map(([v, t]) => `<button type="submit" class="choice" value="x-${v}">${esc(t)}</button>`).join("")}</div>`, () => { }, "Close", { noCancel: true });
  h.pop.querySelectorAll(".choices button").forEach(b => b.onclick = ev => {
    ev.preventDefault(); h.close(); const v = b.value.slice(2);
    if (v === "bag") {
      const crew = (id ? [p] : ps).filter(q => !(q.link && q.link.type === "pc"));
      const bag = q => q.link && q.link.type === "card" ? "card:" + q.link.id : "crew:" + q.id;
      if (crew.length === 1) { location.hash = "#/inv/" + bag(crew[0]); return; }
      ask(`<h2>Sea Bags</h2><div class="dlist">${crew.map(q => `<div class="drow"><a href="#/inv/${esc(bag(q))}">${esc(personName(q, row))}</a></div>`).join("")}</div>`, () => { }, "Close");
      return;
    }
    if (v === "kit") { import("./crew.js").then(C => (async () => { for (const q of unkitted) await C.startingKit(q); toast(unkitted.length > 1 ? "Their starting kits are in their sea bags." : "The starting kit is in their sea bag."); })()); return; }
    if (v === "name" || v === "rename") renameDialog(pid, rid, id);
    else if (v === "con") conDialog(p.id);
    else if (v === "split") splitOff(pid, id);
    else if (v === "move") moveDialog(pid, rid, id);
    else if (v === "leave") leaveDialog(pid, rid, id);
    else if (v === "combine") combineDialog(pid, rid);
    else if (v === "more") moreDialog(pid, rid);
    else if (v === "role") roleDialog(pid, rid);
    else if (v === "role2") roleInFight(pid, id ? [id] : ps.filter(q => roleOf(q) !== "pc").map(q => q.id));
  });
}
/* Dock: the whole crew eats and sleeps ashore (fed elsewhere); Cast Off brings them back to the stores. */
export const docked = pid => { const ps = peopleAt(pid); return ps.length > 0 && ps.every(p => p.ash); };
export function dockToggle(pid) {
  const ps = peopleAt(pid), on = !docked(pid), u = {};
  for (const p of ps) u["people/" + p.id + "/ash"] = on;
  return store.commit(u, { label: on ? "docking" : "casting off", log: { kind: "place", text: on ? `${placeName(pid)} ties up; the whole crew goes ashore.` : `The crew comes back aboard ${placeName(pid)}.`, place: pid } });
}
export function roleInFight(pid, ids, after) {
  const ps = ids.map(i => Object.assign({}, store.get("people/" + i), { id: i })), now = [...new Set(ps.map(roleOf))];
  const h = ask(`<h2>In a Fight at Sea</h2><p class="sub">${esc(ps.length === 1 ? personName(ps[0]) : ps.length + " souls")}. Only those in the Crew Bonus are folded into it; those on their own take their own rolls.</p><div class="choices">${Object.entries(ROLES).map(([k, t]) => `<button type="submit" class="choice${now.length === 1 && now[0] === k ? " on" : ""}" value="x-${k}">${esc(t)}</button>`).join("")}</div>`, () => { }, "Close", { noCancel: true });
  h.pop.querySelectorAll(".choices button").forEach(b => b.onclick = async ev => {
    ev.preventDefault(); h.close(); const k = b.value.slice(2), u = {};
    for (const p of ps) {
      u["people/" + p.id + "/role"] = k;
      if (p.link && p.link.type === "card") { const c = store.get("cards/" + p.link.id) || {}; if (!!c.outOfAction !== (k === "out")) u["cards/" + p.link.id + "/outOfAction"] = k === "out"; }
    }
    const who = ps.length === 1 ? personName(ps[0]) : ps.length + " souls";
    await store.commit(u, { label: "a role at sea", log: { kind: "crew", text: `${who} ${ps.length === 1 ? "is" : "are"} now ${k === "bonus" ? "in the Crew Bonus" : k === "own" ? "acting on their own" : k === "passenger" ? "a passenger" + (ps.length === 1 ? "" : "s") : "out of action"} at ${placeName(pid)}.`, place: pid } });
    if (after) after();
  });
}
function renameDialog(pid, rid, id) {
  const row = store.get("rows/" + rid) || {}, p = id ? Object.assign(store.get("people/" + id), { id }) : null;
  ask(`<h2>A Name for the Roll</h2><div class="grid"><label>Name</label><input type="text" name="name" value="${esc(p ? (p.name || "") : row.name || "")}" placeholder="${esc(p ? personName(p, row) : "")}"></div>${p ? `<p class="note">Leave it empty to go back to being ${esc(singular(row.name || "Hand"))} ${p.no || ""}.</p>` : ""}`, fd => {
    const name = String(fd.get("name") || "").trim(); if (!name && !p) return;
    store.commit(p ? { ["people/" + id + "/name"]: name || null } : { ["rows/" + rid + "/name"]: name }, { label: "a new name" });
  }, "Write It Down");
}
function conDialog(id) {
  const p = Object.assign(store.get("people/" + id) || {}, { id });
  ask(`<h2>Constitution</h2><p class="sub">${esc(personName(p))}. Used when the larder rolls a save for them.</p><div class="grid"><label>Con save bonus</label><input type="number" name="c" value="${+p.con || 0}" min="-5" max="20"><label>Advantage</label><label class="inline"><input type="checkbox" name="a" ${p.adv ? "checked" : ""}> On every Constitution save</label></div>`, fd => {
    store.commit({ ["people/" + id + "/con"]: parseInt(fd.get("c")) || 0, ["people/" + id + "/adv"]: !!fd.get("a") }, { label: "a Constitution save" });
  }, "Set It");
}
async function splitOff(pid, id) {
  const p = Object.assign(store.get("people/" + id), { id }), row = store.get("rows/" + p.row) || {};
  if (peopleIn(p.row).length < 2) return;
  const nm = personName(p, row), nr = uid("r"), u = {};
  const rows = rowsAt(pid), at = rows.findIndex(r => r.id === p.row);
  rows.forEach((r, n) => { const o = n <= at ? n + 1 : n + 2; if ((r.order || 0) !== o) u["rows/" + r.id + "/order"] = o; });
  u["rows/" + nr] = { place: pid, name: nm, order: at + 2, template: row.template || null, paid: !!row.paid };
  u["people/" + id + "/row"] = nr; u["people/" + id + "/no"] = 1; u["people/" + id + "/name"] = null;
  await store.commit(u, { label: "splitting off " + nm, log: { kind: "split", text: bunkWords("bunkSplit", pid, nm, (place(pid) || {}).name) || `${nm} took a bunk of their own at ${placeName(pid)}.`, place: pid, people: [id] } });
}
function combineDialog(pid, rid) {
  const row = store.get("rows/" + rid) || {}, others = rowsAt(pid).filter(r => r.id !== rid && peopleIn(r.id).length);
  if (!others.length) return toast("There is no one else here to share a mess with.");
  const n = peopleIn(rid).length;
  ask(`<h2>Share a Mess</h2><p class="sub">${esc(row.name)} and another row become one group. Everyone keeps their own settings.</p><div class="grid"><label>Together with</label><select name="o">${others.map(r => `<option value="${esc(r.id)}">${esc(r.name)}${peopleIn(r.id).length > 1 ? ` (${peopleIn(r.id).length})` : ""}</option>`).join("")}</select><label>The group's name</label><input type="text" name="name" value="${esc(n > 1 ? row.name : "")}" placeholder="The hired hands"></div>`, async fd => {
    const oid = fd.get("o"), name = String(fd.get("name") || "").trim() || "The hired hands";
    const b = store.get("rows/" + oid) || {}, u = {};
    const all = [...peopleIn(rid), ...peopleIn(oid)];
    for (const [r, rr] of [[rid, row], [oid, b]]) { const ms = peopleIn(r); if (ms.length === 1 && !ms[0].name && !ms[0].link) u["people/" + ms[0].id + "/name"] = rr.name; }
    let no = 1; for (const p of all) { u["people/" + p.id + "/row"] = rid; if (!p.name && !u["people/" + p.id + "/name"] && !p.link) u["people/" + p.id + "/no"] = no++; }
    u["rows/" + rid + "/name"] = name; u["rows/" + oid] = null;
    await store.commit(u, { label: "sharing a mess", log: { kind: "combine", text: bunkWords("bunkCombine", pid, row.name, b.name, (place(pid) || {}).name) || `${row.name} and ${b.name} now share a mess at ${placeName(pid)}.`, place: pid } });
  }, "Combine Them");
}
function moreDialog(pid, rid) {
  const row = store.get("rows/" + rid) || {};
  ask(`<h2>More ${esc(row.name)}</h2><div class="grid"><label>How many more</label><input type="number" name="n" min="1" max="500" value="1"></div><p class="note">They join on the group's food and water if the whole group agrees on them, and on full otherwise.</p>`, async fd => {
    const n = Math.max(1, Math.min(500, parseInt(fd.get("n")) || 1)), ps = peopleIn(rid);
    const same = k => ps.every(p => p[k] === ps[0][k]) ? ps[0][k] : "full";
    const u = {}, ids = []; let no = Math.max(0, ...ps.map(p => p.no || 0));
    const ashore = (place(pid) || {}).kind === "ashore";
    for (let i = 0; i < n; i++) { const id = uid("p"); ids.push(id); u["people/" + id] = freshPerson(rid, pid, { no: ++no, food: same("food"), water: same("water"), ash: ashore }); }
    const w = `${n} more ${String(row.name).toLowerCase()}`;
    await store.commit(u, { label: "taking more aboard", log: { kind: "join", text: bunkWords("bunkAdd", pid, w, n, (place(pid) || {}).name) || say("people.joinCrowd", { name: row.name, count: n, place: placeName(pid) }), place: pid, people: ids } });
    try { const C = await import("./crew.js"); for (const id of ids) await C.startingKit(Object.assign({ id }, store.get("people/" + id))); } catch (e) { console.error(e); }
  }, "Take Them Aboard");
}
function roleDialog(pid, rid) {
  const row = store.get("rows/" + rid) || {};
  ask(`<h2>${esc(row.name)}</h2><div class="grid"><label>Crew role</label><select name="t"><option value="">None: passengers (they eat and take a berth, but don't crew her)</option>${roles().map(r => `<option ${row.template === r ? "selected" : ""}>${esc(r)}</option>`).join("")}</select><label>Paid at dawn</label><input type="checkbox" name="paid" ${row.paid ? "checked" : ""}></div>`, fd => {
    store.commit({ ["rows/" + rid + "/template"]: fd.get("t") || null, ["rows/" + rid + "/paid"]: !!fd.get("paid") && !!fd.get("t") }, { label: "a crew role" });
  }, "Set It");
}
/* Who goes when a number leaves: unnamed souls first, bottom to top, then the named. */
function pickLeavers(rid, n) { const ps = peopleIn(rid).slice().reverse(); return ps.filter(p => !p.name && !p.link).concat(ps.filter(p => p.name || p.link)).slice(0, n); }
function leaveDialog(pid, rid, id) {
  const row = store.get("rows/" + rid) || {}, ps = peopleIn(rid), one = !!id || ps.length === 1;
  const nm = id ? personName(Object.assign(store.get("people/" + id), { id }), row) : one ? personName(ps[0], row) : row.name;
  ask(`<h2>Leaving</h2><p class="sub">${one ? `${esc(nm)} leaves ${esc(placeName(pid))}.` : `How many of the ${esc(String(row.name).toLowerCase())} leave? Those without names go first, from the bottom up.`}</p>${one ? "" : `<div class="grid"><label>How many</label><input type="number" name="n" min="1" max="${ps.length}" value="1"></div>`}
    <div class="choices"><label class="inline"><input type="radio" name="w" value="leave" checked> Leaves (goes ashore, signs off)</label><label class="inline"><input type="radio" name="w" value="retire"> Retired (sheet or card laid away)</label><label class="inline"><input type="radio" name="w" value="died"> Died</label></div>`, fd => {
    const n = one ? 1 : Math.max(1, parseInt(fd.get("n")) || 1);
    const ids = id ? [id] : one ? [ps[0].id] : pickLeavers(rid, n).map(p => p.id);
    const w = fd.get("w"), who = whoWords(ids.map(x => Object.assign(store.get("people/" + x), { id: x })));
    if (w === "died") confirmTwice("A Death Aboard", `Mark ${who} as dead? Their sheet or card is laid away, not deleted.`, "Mark it", () => removePeople(ids, "died"));
    else removePeople(ids, w);
  }, "Let Them Go");
}
function moveDialog(pid, rid, id) {
  const row = store.get("rows/" + rid) || {}, ps = peopleIn(rid), one = !!id || ps.length === 1;
  const dests = places().filter(p => p.id !== pid);
  if (!dests.length) return toast("There is nowhere else in the Register to send them.");
  const nm = id ? personName(Object.assign(store.get("people/" + id), { id }), row) : row.name;
  ask(`<h2>Across to Another</h2><p class="sub">${one ? esc(nm) : "Some of the " + esc(String(row.name).toLowerCase())} to another ship, storehouse or place ashore. They keep their settings, their ills and today's meals.</p><div class="grid"><label>Bound for</label><select name="to">${dests.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.kind === "store" ? " (storehouse)" : p.kind === "ashore" ? " (ashore)" : ""}</option>`).join("")}</select>${one ? "" : `<label>How many</label><input type="number" name="n" min="1" max="${ps.length}" value="${ps.length}">`}</div>`, fd => {
    const to = fd.get("to"); if (!to) return;
    const n = one ? 1 : Math.max(1, parseInt(fd.get("n")) || 1);
    const ids = id ? [id] : one ? [ps[0].id] : (n >= ps.length ? ps.map(p => p.id) : pickLeavers(rid, n).reverse().map(p => p.id));
    movePeople(ids, to);
  }, "Send Them");
}
function addOneDialog(pid) {
  ask(`<h2>Take Aboard</h2><div class="grid"><label>Name</label><input type="text" name="n" required>
      <label>Is</label><select name="l"><option value="">Just a name in a bunk</option>${store.all("sheets").filter(s => !s.archived && !linkedTo("pc", s.id)).map(s => `<option value="pc:${esc(s.id)}">PC: ${esc(s.name)}</option>`).join("")}${store.all("cards").filter(c => !c.archived && !linkedTo("card", c.id)).map(c => `<option value="card:${esc(c.id)}">Crew: ${esc(c.name)}</option>`).join("")}</select></div>`,
    async fd => { const l = String(fd.get("l") || ""); const link = l ? { type: l.split(":")[0], id: l.split(":")[1] } : null; await addRow(pid, { name: String(fd.get("n")).trim(), link }); }, "Take Them Aboard");
  const pop = [...document.querySelectorAll("form.pop")].pop(), sel = pop && pop.querySelector("select[name=l]"), inp = pop && pop.querySelector("input[name=n]");
  if (sel) sel.onchange = () => { if (sel.value && !inp.value) { const [t, i] = sel.value.split(":"); inp.value = (store.get((t === "pc" ? "sheets/" : "cards/") + i) || {}).name || ""; } };
}
function addCrowdDialog(pid) {
  ask(`<h2>Sign On a Crowd</h2><p class="sub">Hired hands, passengers, anyone not worth a name. With a crew role they count for wages and the Crew Bonus.</p><div class="grid"><label>Called</label><input type="text" name="n" placeholder="Hired hands" required><label>How many</label><input type="number" name="c" min="1" max="500" value="4" required>
      <label>Crew role</label><select name="t"><option value="">None (passengers)</option>${roles().map(r => `<option>${esc(r)}</option>`).join("")}</select><label>Paid at dawn</label><input type="checkbox" name="paid" checked></div>`,
    async fd => { await addRow(pid, { name: String(fd.get("n")).trim(), count: Math.max(1, Math.min(500, parseInt(fd.get("c")) || 1)), template: fd.get("t") || null, paid: !!fd.get("paid") && !!fd.get("t") }); }, "Sign them on");
}

function placePage(pid, el) {
  const pl = place(pid);
  if (!pl) { el.innerHTML = `<div class="card"><p class="note">That place isn't on the register.</p></div>`; return; }
  const cb = crewAboard(pid);
  const crewLine = pl.kind === "ship" ? `<p class="crewchk ${cb.over ? "short" : ""}">Aboard: <b>${cb.pcs}</b> PC${cb.pcs === 1 ? "" : "s"}, <b>${cb.able}</b> hand${cb.able === 1 ? "" : "s"} in the Crew Bonus${cb.own ? `, ${cb.own} acting on their own` : ""}.${cb.chilled ? ` ${cb.chilled} of the hands ${cb.chilled === 1 ? "has" : "have"} nothing warm in the ${cb.temp}, and count${cb.chilled === 1 ? "s" : ""} for ${cb.temp === "cold" ? "half" : "nothing"}.` : ""}${cb.max ? ` She has room to crew ${cb.max}, PCs and those on their own included, so <b>${cb.usable}</b> of the hands count.` : ""} <b>Crew Bonus +${cb.bonus}</b> each${cb.leftover ? `, with ${cb.leftover} hand${cb.leftover === 1 ? "" : "s"} over` : ""}.${cb.over ? " She carries more crew than she's made for; the extra hands don't count." : ""}</p>` : "";
  if (!el.querySelector || el.dataset.place !== pid || !el.querySelector("#bunkHere")) {
    el.dataset.place = pid;
    el.innerHTML = `<div class="card"><div class="titlerow"><h2 id="plName"></h2><span class="tag">${KIND_NAME[pl.kind] || ""}</span></div><div id="plTop"></div>
      <h3 class="sub3">The Bunks</h3><div id="bunkHere"></div>
      <div id="plKeeper"></div>
      <h3 class="sub3">Log</h3><div id="plLog"></div></div>`;
  }
  $("plName").textContent = pl.name;
  const bt = berths(pid), berthLine = pl.kind === "ship" && bt.cap ? (bt.over ? berthWarn(pid) : `<p class="mini">Souls aboard: <b>${bt.aboard}</b> of ${bt.cap} berths (crew and passengers together).</p>`) : "";
  $("plTop").innerHTML = crewLine + berthLine + PLACE_EXTRAS.map(f => { try { return f(pid) || ""; } catch (e) { console.error(e); return ""; } }).join("");
  drawBunks($("bunkHere"), pid);
  $("plKeeper").innerHTML = pl.kind === "ship" && isKeeper() ? `<div class="row keeperrow"><label class="inline">Most crew <input type="number" id="maxCrew" min="0" value="${pl.maxCrew || 0}"></label><label class="inline">Passengers <input type="number" id="berthCap" min="0" value="${pl.passengers || 0}"></label></div>` : "";
  $("plLog").innerHTML = renderLog(entries({ place: pid }), { max: 40 });
  const bc = $("berthCap"); if (bc) bc.onchange = () => store.commit({ ["places/" + pid + "/passengers"]: Math.max(0, parseInt(bc.value) || 0) || null }, { label: "her berths" });
  const mc = $("maxCrew"); if (mc) mc.onchange = () => store.commit({ ["places/" + pid + "/maxCrew"]: Math.max(0, parseInt(mc.value) || 0) }, { label: "the most crew" });
}
export const roles = () => crewTemplates().map(t => t.role);

register({
  id: "people",
  home: [{ label: "Ships and Bunks", route: "places", note: "Who sleeps where", order: 30 }],
  routes: { places: placesPage, place: placePage },
  placeParts: [pid => [...rowsAt(pid).map(r => "rows/" + r.id), ...peopleAt(pid).map(p => "people/" + p.id)]],
});
