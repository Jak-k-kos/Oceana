/* Ship actions: Sail, Command and Helm, and Fire. Tools for the table, not a round tracker.
   data/places/{id}/stats   { ac, hullMax, hullDice, threshold, slots, init, stations, speedUnit, maxSpeed, maxSpeedNote,
                              minCrew, props:{sailPowered, helmsman, cumbersome, agile, mixed, independent}, weapons:[{name, side, ammo:[...]}],
                              upgrades:[names] }
   data/places/{id}/hull    current Hull Points (the Owlbear bubbles follow this later)
   data/rounds/{id}         this round at the helm: wind, ticks, who sails and commands and how it went, shots fired.
                            "A new round" clears it; nothing here is history. */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, fmt, rnd, roll, toArr, sum, clean, lc } from "../core/util.js";
import { rule, ruleNum, ruleSection, say, crewTemplates } from "../core/text.js";
import { ask, toast, confirmBox, snark, fitFrame, closeAll } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go } from "../core/app.js";
import { fetchPage } from "../core/bazaar.js";
import { SITE_BASE } from "../config.js";
import { place, peopleAt, personName, crewAboard, berthWarn, PLACE_EXTRAS, roleOf, roleInFight, docked, dockToggle } from "./people.js";
import { ammoItem, ammoAboard, fireFromHold, holdItem, useFromHold } from "./larder.js";
import { sheetOf, mod, prof } from "./sheet.js";
import { pcWeather } from "./inventory.js";
import { shipPenalty, wxOf } from "./weather.js";
import { dressButton } from "./crew.js";

/* ---------------- Reading a ship's note and the Ship Weapons note ----------------
   Works on the note's markdown (pasted) or on the published page (turned back into the same shape). */
export function pageToText(doc) {
  const art = doc.querySelector("article") || doc.body, out = [];
  const walk = el => {
    for (const n of el.children) {
      const t = n.tagName;
      if (/^H[1-6]$/.test(t)) out.push("#".repeat(+t[1]) + " " + clean(n.textContent));
      else if (t === "P") { // a paragraph keeps its lines: Quartz writes them with <br>, plain markdown with newlines
        const c = n.cloneNode(true); c.querySelectorAll("br").forEach(b => b.replaceWith("\n"));
        for (const line of String(c.textContent).split("\n")) if (clean(line)) out.push(clean(line));
      }
      else if (t === "UL" || t === "OL") for (const li of n.children) out.push("* " + clean(li.textContent));
      else if (t === "TABLE") for (const tr of n.querySelectorAll("tr")) out.push("| " + [...tr.children].map(c => clean(c.textContent)).join(" | ") + " |");
      else if (t === "HR") out.push("***");
      else if (n.children.length) walk(n); else if (clean(n.textContent)) out.push(clean(n.textContent));
    }
  };
  walk(art);
  return out.join("\n");
}
const num = s => { const v = parseFloat(String(s || "").replace(/[^0-9.\-]/g, "")); return isNaN(v) ? null : v; };
/* One ammunition line: "Cannonball: Ranged Weapon Attack: range 600/2,400 ft., one target. Hit: 44 (8d10) bludgeoning damage." */
export function readAmmo(line) {
  const m = String(line).replace(/^[*\-]\s*/, "").match(/^([^:]+):\s*(.*)$/); if (!m) return null;
  const name = m[1].replace(/\s*\(\d+ uses?\)\s*$/i, "").trim(), text = m[2];
  const dmg = text.match(/(\d+)\s*\((\d+d\d+(?:\s*[+-]\s*\d+)?)\)\s*([a-z]+)\s+damage/i);
  const a = { name, text, uses: (m[1].match(/\((\d+) uses?\)/i) || [])[1] ? +m[1].match(/\((\d+) uses?\)/i)[1] : null };
  if (/weapon attack/i.test(text)) { a.attack = true; const r = text.match(/range ([\d,]+\/[\d,]+) ft/i) || text.match(/reach (\d+) ft/i); a.range = r ? r[1] : ""; }
  const sv = text.match(/DC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw/i);
  if (sv && !a.attack) { a.save = true; a.dc = +sv[1]; a.ability = sv[2]; }
  if (dmg) { a.avg = +dmg[1]; a.dice = dmg[2].replace(/\s+/g, ""); a.type = dmg[3].toLowerCase(); }
  return a;
}
/* Every weapon block in a text: "### Name" followed by its lines and "* Ammo: ..." bullets; side from "## Bow Weapons". */
export function readWeapons(text) {
  const out = []; let side = null, cur = null, inWeapons = !/# Installed Weapons/i.test(text);
  for (const raw of String(text).split(/\n/)) {
    const line = raw.trim();
    if (/^#\s+Installed Weapons/i.test(line)) { inWeapons = true; continue; }
    if (/^#\s+(?!Installed)/i.test(line) && !/^#\s+Weapons/i.test(line) && /Installed Weapons/i.test(text)) { if (inWeapons && cur) cur = null; if (inWeapons && !/^#\s*Installed/.test(line)) inWeapons = /^#\s+Weapons/i.test(line); }
    if (!inWeapons) continue;
    const s = line.match(/^##\s+(Bow|Stern|Port|Starboard)\s+Weapons/i); if (s) { side = s[1].toLowerCase(); cur = null; continue; }
    if (/^##\s+(Ranged|Melee) Weapons/i.test(line)) { side = null; cur = null; continue; }
    const h = line.match(/^###\s+(.+)$/); if (h) { cur = { name: h[1].trim(), side, ammo: [] }; out.push(cur); continue; }
    if (!cur) continue;
    const kv = line.match(/^(AC|HP|Weapon Slots):\s*(.*)$/i); if (kv) { cur[kv[1].toLowerCase().replace(" ", "")] = kv[2]; continue; }
    if (/^[*\-]\s+/.test(line)) { const a = readAmmo(line); if (a) cur.ammo.push(a); }
  }
  return out.filter(w => w.ammo.length);
}
/* A ship's stat block (the ship type notes and the party's own ship notes share it). */
export function readShipNote(text) {
  const t = String(text), st = { props: {} };
  const g = re => { const m = t.match(re); return m ? m : null; };
  let m;
  if ((m = g(/Armor Class:\s*(\d+)/i))) st.ac = +m[1];
  if ((m = g(/Hull Points:\s*(\d+)\s*\((\d+d\d+)\)/i))) { st.hullMax = +m[1]; st.hullDice = m[2]; }
  if ((m = g(/Damage Threshold:\s*(\d+)/i))) st.threshold = +m[1];
  if ((m = g(/^Weapon Slots:\s*(\d+)/im))) st.slots = +m[1];
  if ((m = g(/Crew Members:\s*(\d+)\s*\/\s*(\d+)/i))) { st.minCrew = +m[1]; st.maxCrew = +m[2]; }
  if ((m = g(/Passengers:\s*([\d,]+)/i))) st.passengers = num(m[1]);
  if ((m = g(/^Tonnage:\s*([\d.,]+(?:\s*\/\s*\d+)?)/im))) { const f = m[1].replace(/,/g, "").match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+)$/); st.tons = f ? +f[1] / +f[2] : num(m[1]); } // "3/5" is three fifths of a ton
  // The little table: Initiative | Sail Stations | Speed Unit | Max Speed | Travel Speed
  const rows = t.split(/\n/).filter(l => /^\s*\|/.test(l)).map(l => l.replace(/<[^>]+>/g, "").split("|").slice(1, -1).map(c => c.trim()));
  const hi = rows.findIndex(r => r.some(c => /^speed unit$/i.test(c)));
  if (hi >= 0) {
    const head = rows[hi], data = rows.slice(hi + 1).find(r => r.length === head.length && !r.every(c => /^-+$/.test(c)));
    if (data) {
      const c = re => data[head.findIndex(h => re.test(h))];
      st.init = num(c(/^initiative$/i)); st.stations = num(c(/^sail stations$/i)); st.speedUnit = num(c(/^speed unit$/i));
      const ms = String(c(/^max speed$/i) || ""); st.maxSpeed = num(ms.split("(")[0]); const alt = ms.match(/\(([^)]+)\)/); st.maxSpeedNote = alt ? alt[1] : "";
    }
  }
  const props = (t.split(/#\s+Properties/i)[1] || "").split(/\n#\s/)[0];
  st.props.sailPowered = /###\s*Sail Powered/i.test(props);
  st.props.helmsman = /###\s*Helmsman Required/i.test(props);
  st.props.cumbersome = /###\s*Cumbersome/i.test(props);
  st.props.agile = /###\s*Agile/i.test(props);
  st.props.mixed = /###\s*Mixed Propulsion/i.test(props);
  // Oars: a Mixed Propulsion (Oars) ship, or one whose description rows her (the Rowboat)
  st.props.oars = /###\s*Mixed Propulsion\s*\(\s*Oars?\s*\)/i.test(props) || /^\s*Desc:.*\boars?\b/im.test(t);
  const ip = props.match(/###\s*Independent Propulsion\s*\((\d+)/i); st.props.independent = ip ? +ip[1] : 0;
  st.props.fuel = /###\s*Fuel Powered/i.test(props);
  if (/Installed Weapons/i.test(t)) st.weapons = readWeapons(t);
  const up = (t.split(/#\s+Purchased Upgrades/i)[1] || "");
  if (up) { st.upgrades = []; for (const l of up.split(/\n/)) { const x = l.trim(); if (!x || /^#|^\*\*\*$/.test(x) || /^none$/i.test(x)) continue; st.upgrades.push(x.replace(/^[*\-]\s*/, "").replace(/\*\*/g, "").split(/[.(:]/)[0].trim()); } }
  return st;
}
let WEAPON_BOOK = null;
export async function weaponBook() {
  if (WEAPON_BOOK) return WEAPON_BOOK;
  try {
    const ci = await (await fetch(SITE_BASE + "static/contentIndex.json", { cache: "no-cache" })).json();
    const e = Object.entries(ci).find(([, v]) => /(^|\/)sails and seas\/ship weapons\.md$/i.test(v.filePath || ""));
    if (e) { const pg = await fetchPage(e[0]); if (pg) WEAPON_BOOK = readWeapons(pageToText(pg.doc)); }
  } catch (x) { }
  return WEAPON_BOOK || [];
}
export async function shipTypeNote(typeName) {
  try {
    const ci = await (await fetch(SITE_BASE + "static/contentIndex.json", { cache: "no-cache" })).json();
    const e = Object.entries(ci).find(([, v]) => /ship types\//i.test(v.filePath || "") && lc(v.title || "") === lc(typeName));
    if (e) { const pg = await fetchPage(e[0]); if (pg) return pageToText(pg.doc); }
  } catch (x) { }
  return null;
}

/* ---------------- The ship as it stands ---------------- */
const stats = pid => (place(pid) || {}).stats || {};
const upgrades = pid => toArr(stats(pid).upgrades);
function upgradeFx(pid) {
  const fx = { sail: 0, sail_dc: 0, init: 0, ac: 0, threshold: 0, figurehead: false, deck_grip: false }, book = ruleSection("upgrades");
  for (const u of upgrades(pid)) {
    const key = Object.keys(book).find(k => lc(k) === lc(u)); if (!key) continue;
    for (const part of String(book[key]).split(";")) {
      const m = part.trim().match(/^([a-z_]+)\s*([+-]\d+)?$/i); if (!m) continue;
      if (m[2] != null) fx[m[1]] = (fx[m[1]] || 0) + +m[2]; else fx[m[1]] = true;
    }
  }
  return fx;
}
/* The round's record, with the wind as the place's weather has it: the Keeper's Screen, Ship Actions and
   Owlbear all speak of one wind. */
const roundOf = pid => { const r = store.get("rounds/" + pid) || {}, w = (store.get("places/" + pid + "/wx") || {}).wind; if (w) r.wind = w; return r; };
/* The wind's speed in feet goes with the wind: rolled on the Environment table when a ship's wind turns
   Medium or Heavy (or changes between them), 0 in a Dead or Light wind. windFor says which wind it was
   rolled for, so it's rolled once. A speed set before this was kept stays. Done by the Keeper's window. */
let windBusy = false;
async function keepWindSpeeds() {
  if (windBusy || !isKeeper()) return;
  const u = {}, said = [];
  for (const p of store.all("places").filter(x => x.kind === "ship")) {
    const r = store.get("rounds/" + p.id) || {}, wind = (p.wx || {}).wind || r.wind; if (!wind || r.windFor === wind) continue;
    const K = "rounds/" + p.id + "/";
    if (wind === "medium" || wind === "heavy") {
      if (r.windFor == null && +r.windFt > 0) { u[K + "windFor"] = wind; continue; }
      const ft = rollWindSpeed(wind); u[K + "windFt"] = ft; u[K + "windFor"] = wind; said.push(`${p.name}: ${wind} wind, ${ft} ft`);
    } else { u[K + "windFt"] = 0; u[K + "windFor"] = wind; }
    if (r.wind !== wind) u[K + "wind"] = wind;
  }
  if (!Object.keys(u).length) return;
  windBusy = true;
  try { await store.commit(u, { undo: false, label: "the wind's speed" }); if (said.length) toast(`The wind's speed is rolled. ${said.join("; ")}.`); }
  catch (e) { console.error(e); } finally { windBusy = false; }
}
const setRound = (pid, u, label) => store.commit(Object.fromEntries(Object.entries(u).map(([k, v]) => ["rounds/" + pid + "/" + k, v])), { undo: false, label });

/* Who can take crew actions here: PCs, crew cards (not out of action), and lone hired hands left over from the Crew Bonus. */
function actors(pid) {
  const ps = peopleAt(pid), out = [], cb = crewAboard(pid);
  for (const p of ps) {
    if (p.link && p.link.type === "pc") { const s = store.get("sheets/" + p.link.id) || {}; if (!s.archived) out.push({ key: "pc:" + p.link.id, name: s.name || personName(p), pc: true }); }
    else if (p.link && p.link.type === "card") { const c = store.get("cards/" + p.link.id) || {}; if (roleOf(p) === "own") out.push({ key: "card:" + p.link.id, name: c.name || personName(p), pc: false, card: c }); }
  }
  // Hired hands set to act on their own: each takes their own roll, by their stat block
  const tpl = Object.fromEntries(crewTemplates().map(t => [lc(t.role), t]));
  for (const p of ps) { if (p.link || roleOf(p) !== "own") continue; const row = store.get("rows/" + p.row) || {}; const t = tpl[lc(row.template || "")] || {}; out.push({ key: "hand:" + p.id, name: personName(p, row), pc: false, card: { sail: t.sail || 0, operate: t.operate || 0, command: t.command || 0 } }); }
  // Hands left over after the Crew Bonus act on their own; the rest are folded into it.
  if (cb.leftover) out.push({ key: "hands", name: `Hired hands left over (${cb.leftover})`, pc: false, hands: cb.leftover });
  return out;
}
const actorBonus = (a, kind) => a.card ? (+a.card[kind] || 0) : 0;

/* ---------------- Sail ---------------- */
function sailDC(pid, r) {
  const st = stats(pid), fx = upgradeFx(pid), grip = fx.deck_grip ? ruleNum("sail", "deck_grip_reduction", 1) : 0;
  let dc = ruleNum("sail", "dc", 10) + (st.props && st.props.cumbersome ? ruleNum("sail", "cumbersome", 5) : 0) + (fx.sail_dc || 0);
  const parts = [];
  if (st.props && st.props.cumbersome) parts.push(`cumbersome +${ruleNum("sail", "cumbersome", 5)}`);
  if (fx.sail_dc) parts.push(`upgrades ${fx.sail_dc > 0 ? "+" : ""}${fx.sail_dc}`);
  for (const [name, v] of Object.entries(ruleSection("sail_dc"))) {
    if (!(r.ticks || {})[name]) continue;
    // a rise in [sail_dc] may also be a fall (a following sea = -2); Deck Grip only eases rises
    const lessened = +v > 0 && /\((weather|environment)\)/i.test(name) ? Math.max(0, +v - grip) : +v;
    dc += lessened; parts.push(`${name.replace(/\s*\((weather|environment)\)/i, "")} ${lessened < 0 ? "" : "+"}${lessened}${lessened !== +v ? " (Deck Grip)" : ""}`);
  }
  // The weather (House Rules' Weather table): a penalty to every Sail check aboard, worked in as a rise in the DC
  const wp = shipPenalty(pid, grip);
  if (wp) { dc -= wp; parts.push(`${wxOf(pid).temp} weather ${wp} to every check (+${-wp})${grip ? ", eased by Deck Grip" : ""}`); }
  if (+r.custom) { dc += +r.custom; parts.push(`other ${+r.custom > 0 ? "+" : ""}${+r.custom}`); }
  return { dc: Math.max(1, dc), parts };
}
/* How many of her Sail Stations are sails the wind fills: all of a Sail Powered ship's, none of a galley's
   oars, a steamer's engines or a Mixed Propulsion ship's (her oars keep her speed in a Dead Wind).
   The Keeper may set it by hand in her stat block. */
export function windStations(st) {
  if (st.windStations != null && st.windStations !== "") return Math.max(0, Math.min(+st.stations || 0, +st.windStations));
  return st.props && st.props.sailPowered && !st.props.mixed ? (+st.stations || 0) : 0;
}
/* Whether the wind's speed pushes her on or holds her back: sails of any kind, set. */
export const windBorne = st => !!(st.props && (st.props.sailPowered || st.props.mixed)) || windStations(st) > 0;
/* The wind's speed by the Environment note's table: 2d6, Medium 0 to 50 ft, Heavy 60 to 110 ft. */
/* The wind's speed as the Environment table gives it: the range for each wind, and a roll within it. */
export const WIND_RANGE = { medium: "0\u201350 ft", heavy: "60\u2013110 ft" };
/* The wind as Ship Actions reports it (set in the Keeper's Cabin). */
function windSay(pid, r, st) {
  const w = r.wind || "light", dir = (store.get("places/" + pid + "/wx") || {}).dir;
  if (w === "dead") return "Wind: dead calm";
  const sp = (w === "medium" || w === "heavy") && windBorne(st) ? `, ${+r.windFt || 0} ft` : "";
  return `Wind: ${w}${sp}${dir ? ", blowing " + dir : ""}`;
}
export function rollWindSpeed(wind) { const t = rnd(6) + rnd(6), d = Math.abs(7 - t) * 10; return wind === "heavy" ? 60 + d : wind === "medium" ? d : 0; }
function sailResult(pid, r) {
  const st = stats(pid), cb = crewAboard(pid), ws = windStations(st), all = +st.stations || 0;
  // In a Dead Wind the sails' share of her stations gives nothing; oars and engines still do
  const su = (+st.speedUnit || 0) * (r.wind === "dead" && all ? (all - ws) / all : 1);
  let move = 0, succ = 0, fail = 0; const fails = [];
  for (const [k, row] of Object.entries(r.sail || {})) {
    if (!row.on || !row.out) continue;
    const pc = k.startsWith("pc:"), times = k === "hands" ? (row.n || 1) : 1;
    for (let i = 0; i < times; i++) {
      const ok = row.out === "p" || (row.outs && row.outs[i] === "p");
      if (k === "hands" && row.outs) { if (row.outs[i] === "p") { succ++; move += su; } else if (row.outs[i] === "f") { fail++; fails.push(k); move += su / 2; } continue; }
      if (ok) { succ++; move += su * (1 + (pc ? cb.of(k) : 0)); }
      else { fail++; fails.push(k); move += su / 2 * (1 + (pc ? cb.of(k) : 0)); }
    }
  }
  if (r.figure) { succ++; fail--; move += su / 2; }
  const max = +st.maxSpeed || Infinity;
  const ind = st.props && st.props.independent && r.helm ? st.props.independent : 0;
  // The wind comes on top of what she makes herself (it's no part of her maximum): with it, its speed;
  // against it, less by its speed; across it, nothing
  const wf = windBorne(st) && (r.wind === "medium" || r.wind === "heavy") ? (+r.windFt || 0) * (r.facing === "with" ? 1 : r.facing === "against" ? -1 : 0) : 0;
  const own = Math.min(max, move + ind);
  return { su, move: Math.max(0, own + wf), own, wind: wf, raw: move + ind, capped: move + ind > max, succ, fail, fails, ind };
}

/* ---------------- The page ----------------
   The page is drawn afresh whenever anything changes; what's half-filled in the Fire panel is kept here. */
const FIRE = {};
/* A ship's own note can open straight to her: #/ship/<her id> or #/ship/<her name> */
export function shipByName(arg) {
  if (place(arg)) return arg;
  const norm = x => lc(String(x || "")).replace(/^the\s+/, "").replace(/\s+/g, " ").trim(), want = norm(arg);
  const hits = Object.entries(store.get("places") || {}).filter(([, p]) => p && p.kind === "ship" && !p.scuttled && norm(p.name) === want);
  const real = hits.filter(([, p]) => !p.test);
  return ((real.length ? real : hits)[0] || [])[0] || arg;
}
export function noteLink(pid) {
  const url = SITE_BASE + "static/tools/index.html#/ship/" + encodeURIComponent(place(pid).name);
  return `<iframe src="${url}" width="100%" height="1400" style="border:none;border-radius:10px;" title="${place(pid).name}"></iframe>\n\nIf her papers will not open here, they wait for you on <a href="${url}" data-router-ignore="true">their own page</a>.`;
}
function shipPage(pid, el) {
  pid = shipByName(pid);
  const pl = place(pid);
  if (!pl || pl.kind !== "ship") { el.innerHTML = `<div class="card"><p class="note">That ship isn't in the Register.</p></div>`; return; }
  const st = stats(pid), r = roundOf(pid), cb = crewAboard(pid), fx = upgradeFx(pid), acts = actors(pid);
  const hull = pl.hull != null ? pl.hull : st.hullMax;
  const { dc, parts } = sailDC(pid, r);
  const res = sailResult(pid, r);
  const cdc = ruleNum("command", "dc", 10), per = ruleNum("command", "per_success", 2);
  const cmdBonus = sum(Object.entries(r.cmd || {}).filter(([, x]) => x.on && x.out === "p"), ([k]) => per + (k.startsWith("pc:") ? cb.of(k) : 0));
  const row = (kind, a) => {
    const x = (r[kind] || {})[a.key] || {}, b = x.bonus != null ? x.bonus : actorBonus(a, kind === "sail" ? "sail" : "command");
    const wx = a.pc && kind === "sail" ? (pcWeather(a.key.slice(3)).pen || 0) : 0;
    const plus = (a.pc ? cb.of(a.key) + (kind === "sail" ? (fx.sail || 0) : 0) : (kind === "sail" ? (fx.sail || 0) : 0)) + wx;
    const out = x.out === "p" ? `<span class="chip good">passed${x.roll ? " " + x.roll : ""}</span>` : x.out === "f" ? `<span class="chip bad">failed${x.roll ? " " + x.roll : ""}</span>` : "";
    const hands = a.key === "hands" && kind === "sail" && x.outs ? `<span class="mini">${x.outs.filter(o => o === "p").length} passed, ${x.outs.filter(o => o === "f").length} failed</span>` : "";
    return `<tr data-k="${esc(a.key)}" data-kind="${kind}"><td><label class="inline"><input type="checkbox" data-on ${x.on ? "checked" : ""}> ${esc(a.name)}</label>${a.pc && cb.of(a.key) ? ` <span class="chip">Crew Bonus +${cb.of(a.key)}</span>` : ""}</td>
      <td>${a.key === "hands" ? "" : `<input type="number" data-bonus value="${b}" style="width:58px" title="their own bonus">`}${plus ? ` <span class="mini">${plus > 0 ? "+" : ""}${plus}${wx ? ` (dressed for the weather ${wx})` : ""}</span>` : ""}</td>
      <td><select data-mode><option value="auto" ${x.mode !== "table" ? "selected" : ""}>The tools roll</option><option value="table" ${x.mode === "table" ? "selected" : ""}>Rolled at the table</option></select></td>
      <td>${x.mode === "table" && a.key !== "hands" ? `<button class="sm" data-out="p">Passed</button><button class="sm" data-out="f">Failed</button>` : ""} ${out}${hands}</td></tr>`;
  };
  const tickRows = Object.entries(ruleSection("sail_dc")).map(([n, v]) => `<label class="inline"><input type="checkbox" data-tick="${esc(n)}" ${(r.ticks || {})[n] ? "checked" : ""}> ${esc(n.replace(/\s*\((weather|environment)\)/i, ""))} +${esc(v)}</label>`).join("");
  const weapons = toArr(st.weapons);
  const fired = toArr(r.fired).slice().reverse();
  el.innerHTML = `<div class="card"><div class="titlerow"><h2>${esc(pl.name)}: Ship Actions</h2><div class="row"><a class="sm" href="#/hold/${esc(pid)}">The hold</a><a class="sm" href="#/place/${esc(pid)}">The bunks</a>${peopleAt(pid).length ? `<button class="sm" id="dockBtn">${docked(pid) ? "Cast Off (all back aboard)" : "Dock (whole crew ashore)"}</button>` : ""}</div></div>
    ${st.speedUnit == null ? `<p class="warn">Her stat block isn't written down yet. ${isKeeper() ? "Use <b>Her stat block</b> below." : "The Keeper can read it in from her note."}</p>` : ""}
    <div class="stats">
      <div class="stat"><b>${st.ac != null ? (st.ac + (fx.ac || 0)) : "-"}</b><span>Armor Class</span></div>
      <div class="stat"><b>${hull != null ? fmt(hull) : "-"}${st.hullMax ? " / " + fmt(st.hullMax) : ""}</b><span>Hull Points${st.hullDice ? " (" + esc(st.hullDice) + ")" : ""}${st.threshold != null ? ", threshold " + (st.threshold + (fx.threshold || 0)) : ""}</span></div>
      <div class="stat"><b>${st.init != null ? (st.init + (fx.init || 0) >= 0 ? "+" : "") + (st.init + (fx.init || 0)) : "-"}</b><span>Initiative${cmdBonus ? `, <b>+${cmdBonus}</b> this round` : ""}</span></div>
      <div class="stat"><b>${st.speedUnit != null ? st.speedUnit + " ft" : "-"}</b><span>Speed Unit, max ${st.maxSpeed != null ? st.maxSpeed + " ft" : "-"}${st.maxSpeedNote ? " (" + esc(st.maxSpeedNote) + ")" : ""}</span></div>
      <div class="stat"><b>${cb.uneven ? "split" : "+" + cb.bonus}</b><span>Crew Bonus: ${cb.able} able crew${cb.max ? ` of ${cb.max} at most` : ""} for ${cb.pcs} PC${cb.pcs === 1 ? "" : "s"}${cb.leftover ? `, ${cb.leftover} left over` : ""}${cb.own ? `, ${cb.own} on their own` : ""}${cb.pcs ? ` <button class="linkish" id="cbSplit">${cb.uneven ? "change the split" : "split it unevenly"}</button>` : ""}</span></div>
    </div>
    <div class="row"><button class="sm" id="hullMinus">Damage</button><button class="sm" id="hullPlus">Mend by hand</button>${isKeeper() ? `<button class="sm" id="statBtn">Her stat block</button><button class="sm" id="noteBtn" title="An embed for her own note in the vault, opening straight to this page">Link for her note</button>` : ""}<button class="sm danger" id="newRound">A new round</button></div>
    <div class="row"><button class="sm" id="mountBtn">Mount a weapon...</button><button class="sm" id="refitBtn">Refit with an upgrade...</button><button class="sm" id="harvestBtn">Harvest a creature...</button></div>
    ${toArr(st.weapons).length ? `<p class="mini">Weapons: ${esc(toArr(st.weapons).map(w => w.name + (w.side ? " (" + w.side + ")" : "")).join(", "))}</p>` : ""}
    ${upgrades(pid).length ? `<p class="mini">Upgrades: ${esc(upgrades(pid).join(", "))}</p>` : ""}</div>

  <div class="card"><h3>Sail</h3>
    ${(() => { const c = crewAboard(pid), aboard = c.pcs + c.able; return (st.minCrew && aboard < st.minCrew ? `<p class="warn">She needs at least ${st.minCrew} hands to sail; ${aboard} ${aboard === 1 ? "is" : "are"} aboard and able.</p>` : "") + berthWarn(pid); })()}
    <div class="row"><span class="tag" title="The weather is set in the Keeper's Cabin">${esc(windSay(pid, r, st))}</span>${dressButton(pid)}
      ${(r.wind === "medium" || r.wind === "heavy") && windBorne(st) ? `<label class="inline">She sails <select id="facing"><option value="across" ${!r.facing || r.facing === "across" ? "selected" : ""}>across the wind</option><option value="with" ${r.facing === "with" ? "selected" : ""}>with the wind</option><option value="against" ${r.facing === "against" ? "selected" : ""}>against the wind</option></select></label>` : ""}
      <label class="inline" title="Raise or lower the DC for anything else at sea (use a minus to lower it)">Other +/- <input type="number" id="custom" min="-20" max="20" value="${+r.custom || 0}" style="width:58px"></label></div>
    <div class="choices">${tickRows}</div>
    <p><b>Sail DC ${dc}</b>${parts.length ? ` <span class="mini">(${esc(parts.join(", "))})</span>` : ""}. Strength (Water Vehicles). ${st.stations ? `${st.stations} Sail Stations.` : ""}${fx.sail ? ` Improved Sails: +${fx.sail} to every Sail check.` : ""}</p>
    ${r.wind === "dead" && windStations(st) ? `<p class="warn">A Dead Wind: ${windStations(st) >= (+st.stations || 0) ? "her sails give her nothing (Speed Unit 0)" : `her ${windStations(st)} sail stations give nothing; the other ${(+st.stations || 0) - windStations(st)} still move her`}.</p>` : ""}
    <div class="tablewrap"><table class="actions"><thead><tr><th>Who sails</th><th>Bonus</th><th>How</th><th>Result</th></tr></thead><tbody>${acts.map(a => row("sail", a)).join("") || `<tr class="empty"><td colspan="4">No one aboard can sail her.</td></tr>`}</tbody></table></div>
    <div class="row"><button class="sm" data-tickall="sail">Tick everyone</button><button class="sm" data-untick="sail">Untick everyone</button><button class="sm" data-clear="sail">Clear the results</button><button id="rollSail">Roll for the ticked</button>${fx.figurehead && res.fail > 0 && !r.figure ? `<button id="figure">Inspiring Figurehead: one failure becomes a success</button>` : ""}</div>
    <p class="${res.capped ? "warn" : ""}"><b>Movement this round: ${fmt(res.move)} ft</b> <span class="mini">(${res.succ} passed, ${res.fail} failed${res.ind ? `, ${res.ind} ft from the helm` : ""}${res.capped ? `, capped at her maximum of ${st.maxSpeed} ft` : ""}${res.wind ? `, ${res.wind > 0 ? "+" : ""}${res.wind} ft ${res.wind > 0 ? "with" : "against"} the wind` : ""})</span></p>
    ${stationsWarn(pid, r)}
    ${r.wind === "heavy" && st.props && st.props.sailPowered && res.fail > 0 ? `<p class="warn">Heavy Wind: each failed Sail check costs her one Hull Die of damage, ignoring her Damage Threshold.${(r.hullDieDone || 0) < res.fail ? ` <button class="sm danger" id="hullDie">Apply 1 Hull Die damage (${res.fail - (r.hullDieDone || 0)} owed)</button>` : " All applied."}</p>` : ""}
  </div>

  <div class="card"><h3>Command and Helm</h3>
    <p>Command: DC ${cdc} Charisma. Each success adds +${per} to her initiative this round, and a PC's adds their Crew Bonus too.</p>
    <div class="tablewrap"><table class="actions"><thead><tr><th>Who commands</th><th>Bonus</th><th>How</th><th>Result</th></tr></thead><tbody>${acts.filter(a => a.key !== "hands").map(a => row("cmd", a)).join("")}</tbody></table></div>
    <div class="row"><button class="sm" data-tickall="cmd">Tick everyone</button><button class="sm" data-untick="cmd">Untick everyone</button><button class="sm" data-clear="cmd">Clear the results</button><button id="rollCmd">Roll for the ticked</button><label class="inline">At the helm <select id="helm"><option value="">No one${st.props && st.props.helmsman ? " (she can only sail straight)" : ""}</option>${acts.filter(a => a.key !== "hands").map(a => `<option value="${esc(a.key)}" ${r.helm === a.key ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label></div>
  </div>

  <div class="card"><h3>Repair</h3>
    ${repairCard(pid, st, r, acts, cb)}
  </div>

  <div class="card"><h3>Fire</h3>
    ${weapons.length ? `<p class="mini">One card for each gun. Pick who's on it; the attack bonus is worked out for them and can be changed. A PC's Crew Bonus fires that many of the same gun with it.</p><div class="guncards">${weapons.map((w, i) => gunCard(pid, w, i, weapons, acts, cb, r)).join("")}</div>` : `<p class="note">No ship weapons are written in her stat block yet.</p>`}
    ${fired.length || Object.keys(r.gunsFired || {}).length ? `<div class="row">${fired.length ? `<button class="sm" id="fireClear" title="The shots stay in the log">Clear the results</button>` : ""}${Object.keys(r.gunsFired || {}).length && isKeeper() ? `<button class="sm" id="fireReady">Ready every gun</button>` : ""}</div>` : ""}
    ${fired.length ? `<div class="dlist">${fired.map(f => `<div class="drow">${esc(f.text)}</div>`).join("")}</div>` : ""}
  </div>`;
  // The Owlbear tracker reads the Command bonus from here
  if ((+r.cmdTotal || 0) !== cmdBonus) setRound(pid, { cmdTotal: cmdBonus || null });
  wire(pid, el, acts, st, r, fx, cb, weapons);
}
/* ---------------- Repair: DC 10 Strength or Intelligence, then a Hull Die and a unit of repair stores ---------------- */
const hdTotal = st => +(String(st.hullDice || "").match(/^(\d+)d/) || [])[1] || 0;
const hdLeft = pid => Math.max(0, hdTotal(stats(pid)) - (+(place(pid) || {}).hdSpent || 0));
/* Repair is Strength or Intelligence, their choice: the better of the two unless one was picked. */
const bestRepair = a => repairBonus(a, "int") > repairBonus(a, "str") ? "int" : "str";
function repairCard(pid, st, r, acts, cb) {
  const dc = ruleNum("repair", "dc", 10), rs = holdItem(pid, "Repair stores"), es = holdItem(pid, "Emergency stores");
  const nRs = rs ? ammoAboard(pid, rs.id) : 0, nEs = es ? ammoAboard(pid, es.id) : 0;
  const rows = acts.filter(a => a.key !== "hands").map(a => {
    const x = (r.rep || {})[keyOf(a.key)] || {}, ab = x.ab || bestRepair(a);
    return `<tr data-rep="${esc(a.key)}"><td>${esc(a.name)}</td><td><select data-rab><option value="str" ${ab !== "int" ? "selected" : ""}>Strength</option><option value="int" ${ab === "int" ? "selected" : ""}>Intelligence</option></select></td>
      <td><input type="number" data-rbonus value="${x.bonus != null ? x.bonus : repairBonus(a, ab)}" style="width:58px"></td>
      <td><button class="sm" data-rroll>Roll</button><button class="sm" data-rpass>Passed</button><button class="sm" data-rfail>Failed</button> ${x.out === "p" ? `<span class="chip good">passed${x.roll ? " " + x.roll : ""}</span>` : x.out === "f" ? `<span class="chip bad">failed${x.roll ? " " + x.roll : ""}</span>` : ""}</td></tr>`;
  }).join("");
  return `<p>DC ${dc} Strength or Intelligence (their choice). Not a Crew Action: it mends her at once. A pass spends one of her Hull Dice and 1 unit of repair stores; emergency stores can stand in for the die.</p>
    <p class="mini">Hull Dice left: <b>${hdLeft(pid)}</b> of ${hdTotal(st) || "-"}${isKeeper() ? ` <button class="linkish" id="hdSet">set</button>` : ""} &middot; Repair stores aboard: <b>${fmt(nRs)}</b> &middot; Emergency stores: <b>${fmt(nEs)}</b></p>
    <div class="tablewrap"><table class="actions"><thead><tr><th>Who mends</th><th>With</th><th>Bonus</th><th>Check</th></tr></thead><tbody>${rows || `<tr class="empty"><td colspan="4">No one aboard.</td></tr>`}</tbody></table></div>`;
}
function repairBonus(a, ab) {
  if (a.pc) { const s = sheetOf(a.key.slice(3)); return s ? mod((s.scores || {})[ab]) : 0; }
  if (a.card && a.card.scores) return mod(a.card.scores[ab]);
  return 0;
}
const keyOf = k => String(k).replace(/[.#$\[\]/]/g, "_");

/* ---------------- Fire: a card for each gun ---------------- */
function gunBonus(pid, a, w) {
  if (!a) return 0;
  const atks = toArr(w.ammo).filter(x => x.attack), melee = atks.length > 0 && atks.every(x => x.range && !/\//.test(x.range));
  if (a.pc) {
    const s = sheetOf(a.key.slice(3)); if (!s) return 0;
    const ws = lc(toArr((s.profs || {}).weapons).join(", ")), pr = /martial/.test(ws) || ws.includes(lc(w.name)) ? prof(s) : 0;
    return mod((s.scores || {})[melee ? "str" : "dex"]) + pr;
  }
  if (a.card) return +a.card.operate || 0;
  return 0;
}
function gunCard(pid, w, i, weapons, acts, cb, r) {
  const g = (r.guns || {})[i] || {}, fired = (r.gunsFired || {})[i];
  const who = acts.filter(a => a.key !== "hands"), a = who.find(x => x.key === g.who);
  const auto = gunBonus(pid, a, w), atk = g.atk != null && g.atk !== "" ? +g.atk : auto;
  const same = weapons.map((x, j) => j).filter(j => j !== i && weapons[j].name === w.name && !(r.gunsFired || {})[j]);
  const cbMax = a && a.pc ? Math.min(cb.of(a.key), same.length) : 0;
  const ammo = toArr(w.ammo).map((x, k) => { const id = ammoItem(pid, x.name), n = ammoAboard(pid, id); return `<option value="${k}" ${+(g.ammo || 0) === k ? "selected" : ""}>${esc(x.name)}${id ? ` (${fmt(n)} aboard)` : /weapon attack/i.test(x.name) ? "" : ""}</option>`; }).join("");
  return `<div class="guncard${fired ? " fired" : ""}" data-gun="${i}"><div class="row" style="justify-content:space-between"><b>${esc(w.name)}${w.side ? ` <span class="mini">(${esc(w.side)})</span>` : ""}</b>${fired ? `<span class="chip">${esc(fired)}</span>` : ""}</div>
    <div class="firegrid">
      <label>On it</label><select data-g="who"><option value="">No one</option>${who.map(x => `<option value="${esc(x.key)}" ${g.who === x.key ? "selected" : ""}>${esc(x.name)}</option>`).join("")}<option value="npc" ${g.who === "npc" ? "selected" : ""}>A gunner not listed</option></select>
      <label>Shot</label><select data-g="ammo">${ammo}</select>
      <label>Attack bonus</label><span><input type="number" data-g="atk" value="${atk}" style="width:64px"> ${g.atk != null && g.atk !== "" ? `<button class="linkish" data-g-auto>back to ${auto >= 0 ? "+" : ""}${auto}</button>` : `<span class="mini">worked out</span>`}</span>
      <label>Other +/-</label><input type="number" data-g="mod" value="${+g.mod || 0}" style="width:64px">
      <label>Who rolls</label><select data-g="mode"><option value="auto" ${g.mode !== "table" ? "selected" : ""}>The tools roll</option><option value="table" ${g.mode === "table" ? "selected" : ""}>Rolled at the table</option></select>
      ${a && a.pc ? `<label>Crew Bonus guns</label><span><input type="number" data-g="cb" min="0" max="${cbMax}" value="${Math.min(+g.cb || 0, cbMax)}" style="width:58px"> <span class="mini">up to ${cbMax}: other ${esc(w.name)}s fire with it, half their dice on a hit</span></span>` : ""}
    </div><div class="row"><button class="sm primary-sm" data-fire ${fired ? "disabled" : ""}>Fire</button>${fired && isKeeper() ? `<button class="linkish" data-reload>ready it again</button>` : ""}</div></div>`;
}
function stationsWarn(pid, r) {
  const st = stats(pid); if (!st.stations) return "";
  const n = sum(Object.entries(r.sail || {}).filter(([, x]) => x.on), ([k, x]) => k === "hands" ? (x.n || 0) : 1);
  return n > st.stations ? `<p class="warn">${n} sailing, but she has only ${st.stations} Sail Stations.</p>` : "";
}

function wire(pid, el, acts, st, r, fx, cb, weapons) {
  const R = () => roundOf(pid);
  // One tap ticks everyone who can take that action this round
  // (Sail stops at her Sail Stations: the first in the list fill them, and the hands take what's left)
  el.querySelectorAll("[data-tickall]").forEach(b => b.onclick = () => { const kind = b.dataset.tickall, u = {}; let room = kind === "sail" && st.stations ? +st.stations : Infinity, short = 0; el.querySelectorAll(`tr[data-kind="${kind}"]`).forEach(tr => { const k = tr.dataset.k, P = kind + "/" + k.replace(/[.#$\[\]/]/g, "_"); const want = k === "hands" ? crewAboard(pid).leftover : 1, take = Math.min(want, Math.max(0, room)); if (want > take) short += want - take; if (!take) { u[P + "/on"] = false; return; } u[P + "/on"] = true; if (k === "hands") u[P + "/n"] = take; room -= take; }); setRound(pid, u); if (short) toast(`She has only ${st.stations} Sail Stations: ${short} more can't sail.`); });
  el.querySelectorAll("[data-untick]").forEach(b => b.onclick = () => { const kind = b.dataset.untick, u = {}; for (const k of Object.keys(R()[kind] || {})) u[kind + "/" + k + "/on"] = false; setRound(pid, u); });
  if ($("fireClear")) $("fireClear").onclick = () => store.commit({ ["rounds/" + pid + "/fired"]: null }, { label: "clearing the shots" });
  if ($("fireReady")) $("fireReady").onclick = () => store.commit({ ["rounds/" + pid + "/gunsFired"]: null }, { label: "readying every gun" });
  el.querySelectorAll("[data-clear]").forEach(b => b.onclick = () => { const kind = b.dataset.clear, u = {}; for (const k of Object.keys(R()[kind] || {})) { u[kind + "/" + k + "/out"] = null; u[kind + "/" + k + "/outs"] = null; u[kind + "/" + k + "/roll"] = null; } if (kind === "sail") { u.figure = null; u.hullDieDone = null; } setRound(pid, u); });
  if ($("facing")) $("facing").onchange = e => setRound(pid, { facing: e.target.value });
  el.querySelectorAll("tr[data-k]").forEach(tr => {
    const k = tr.dataset.k, kind = tr.dataset.kind, P = kind + "/" + k.replace(/[.#$\[\]/]/g, "_");
    const cur = () => (R()[kind] || {})[k] || {};
    tr.querySelector("[data-on]").onchange = e => {
      const u = { [P + "/on"]: e.target.checked };
      if (kind === "sail" && e.target.checked && st.stations) {
        const used = sum(Object.entries(R().sail || {}).filter(([kk, x]) => x.on && kk !== k), ([kk, x]) => kk === "hands" ? (x.n || 0) : 1), room = +st.stations - used;
        if (room <= 0) { e.target.checked = false; return toast(`Every one of her ${st.stations} Sail Stations is taken.`); }
        if (k === "hands") u[P + "/n"] = Math.min(crewAboard(pid).leftover, room);
      } else if (k === "hands") u[P + "/n"] = crewAboard(pid).leftover;
      setRound(pid, u);
    };
    const bi = tr.querySelector("[data-bonus]"); if (bi) bi.onchange = () => setRound(pid, { [P + "/bonus"]: parseInt(bi.value) || 0 });
    tr.querySelector("[data-mode]").onchange = e => setRound(pid, { [P + "/mode"]: e.target.value, [P + "/out"]: null, [P + "/roll"]: null });
    tr.querySelectorAll("[data-out]").forEach(b => b.onclick = () => setRound(pid, { [P + "/out"]: b.dataset.out, [P + "/on"]: true }));
  });
  const keyOf = k => k.replace(/[.#$\[\]/]/g, "_");
  const rollAll = (kind, dc, bonusKind) => {
    const u = {}, cbn = crewAboard(pid);
    for (const a of acts) {
      const x = (R()[kind] || {})[keyOf(a.key)] || (R()[kind] || {})[a.key] || {};
      if (!x.on || x.mode === "table") continue;
      const own = x.bonus != null ? x.bonus : actorBonus(a, bonusKind), add = (a.pc ? cbn.of(a.key) : 0) + (kind === "sail" ? (fx.sail || 0) : 0) + (a.pc && kind === "sail" ? (pcWeather(a.key.slice(3)).pen || 0) : 0);
      const P = kind + "/" + keyOf(a.key);
      if (a.key === "hands") { const outs = []; for (let i = 0; i < (x.n || a.hands || 0); i++) outs.push(rnd(20) + add >= dc ? "p" : "f"); u[P + "/outs"] = outs; u[P + "/out"] = "set"; continue; }
      const d = rnd(20), tot = d + own + add; u[P + "/roll"] = tot; u[P + "/out"] = tot >= dc ? "p" : "f";
    }
    if (!Object.keys(u).length) return toast("Tick who's acting, with the tools rolling.");
    setRound(pid, u);
  };
  $("rollSail") && ($("rollSail").onclick = () => rollAll("sail", sailDC(pid, R()).dc, "sail"));
  $("rollCmd") && ($("rollCmd").onclick = () => rollAll("cmd", ruleNum("command", "dc", 10), "command"));
  $("custom").onchange = e => setRound(pid, { custom: Math.max(-20, Math.min(20, parseInt(e.target.value) || 0)) });
  el.querySelectorAll("[data-tick]").forEach(c => c.onchange = () => setRound(pid, { ["ticks/" + c.dataset.tick.replace(/[.#$\[\]/]/g, "_")]: c.checked }));
  $("helm").onchange = e => setRound(pid, { helm: e.target.value || null });
  if ($("figure")) $("figure").onclick = () => setRound(pid, { figure: true });
  if ($("hullDie")) $("hullDie").onclick = () => {
    const d = (st.hullDice || "1d10").replace(/^\d+/, "1"), dmg = roll(d).total;
    const hull = Math.max(-(st.hullMax || 0), (place(pid).hull != null ? place(pid).hull : st.hullMax || 0) - dmg);
    store.commit({ ["places/" + pid + "/hull"]: hull, ["rounds/" + pid + "/hullDieDone"]: (R().hullDieDone || 0) + 1 }, { label: "Heavy Wind damage", log: { kind: "ship", text: say("ship.heavyWind", { ship: place(pid).name, damage: dmg, hull }), place: pid, bad: true } });
  };
  $("newRound").onclick = () => store.commit({ ["rounds/" + pid]: { wind: R().wind || "light", ticks: R().ticks || {}, custom: R().custom || 0 } }, { undo: false, label: "a new round" });
  const hullChange = (sign) => ask(`<h2>${sign < 0 ? "Damage" : "Repair"}</h2><div class="grid"><label>Hull Points</label><input type="number" name="n" min="0" value="0"></div>${sign < 0 && st.threshold ? `<p class="note">Damage below her threshold (${st.threshold + (fx.threshold || 0)}) does nothing unless it ignores the threshold.</p><label class="inline"><input type="checkbox" name="ign"> Ignores Damage Threshold</label>` : ""}`, fd => {
    let n = Math.max(0, parseInt(fd.get("n")) || 0); const thr = (st.threshold || 0) + (fx.threshold || 0);
    if (sign < 0 && thr && !fd.get("ign") && n < thr) { toast(`Under her threshold of ${thr}: no harm done.`); return; }
    const cur = place(pid).hull != null ? place(pid).hull : (st.hullMax || 0), hull = Math.min(st.hullMax || Infinity, Math.max(-(st.hullMax || 0), cur + sign * n));
    store.commit({ ["places/" + pid + "/hull"]: hull }, { label: sign < 0 ? "hull damage" : "hull repair", log: { kind: "ship", text: say(sign < 0 ? "ship.hurt" : "ship.mended", { ship: place(pid).name, n, hull }), place: pid, bad: sign < 0 || undefined } });
  }, sign < 0 ? "Take it" : "Mend her");
  $("hullMinus").onclick = () => hullChange(-1); $("hullPlus").onclick = () => hullChange(1);
  if ($("statBtn")) $("statBtn").onclick = () => statDialog(pid);
  if ($("noteBtn")) $("noteBtn").onclick = async () => { const t = noteLink(pid); try { await navigator.clipboard.writeText(t); toast("Copied. Paste it into her note in the vault."); } catch (e) { ask(`<h2>For Her Note</h2><p class="sub">Paste this into her note in the vault.</p><textarea rows="6" readonly>${esc(t)}</textarea>`, () => { }, "Done"); } };
  $("mountBtn").onclick = () => mountDialog(pid);
  $("refitBtn").onclick = () => refitDialog(pid);
  $("harvestBtn").onclick = async () => { const H = await import("./harvest.js"); H.harvestDialog({ place: pid }); };
  // Splitting the Crew Bonus unevenly
  if ($("cbSplit")) $("cbSplit").onclick = () => splitDialog(pid);
  if ($("dockBtn")) $("dockBtn").onclick = () => dockToggle(pid);
  if ($("hdSet")) $("hdSet").onclick = () => ask(`<h2>Hull Dice</h2><div class="grid"><label>Left</label><input type="number" name="n" min="0" max="${hdTotal(st)}" value="${hdLeft(pid)}"></div><p class="note">Long-term repairs at a dock give spent dice back.</p>`, fd => store.commit({ ["places/" + pid + "/hdSpent"]: Math.max(0, hdTotal(st) - Math.max(0, Math.min(hdTotal(st), parseInt(fd.get("n")) || 0))) }, { label: "Hull Dice" }), "Set");
  // Repair
  el.querySelectorAll("tr[data-rep]").forEach(tr => {
    const k = tr.dataset.rep, P = "rep/" + keyOf(k), a = acts.find(x => x.key === k);
    tr.querySelector("[data-rab]").onchange = e => setRound(pid, { [P + "/ab"]: e.target.value, [P + "/bonus"]: null });
    tr.querySelector("[data-rbonus]").onchange = e => setRound(pid, { [P + "/bonus"]: parseInt(e.target.value) || 0 });
    const done = async (pass, tot) => {
      await setRound(pid, { [P + "/out"]: pass ? "p" : "f", [P + "/roll"]: tot || null });
      if (pass) mendDialog(pid, a ? a.name : "Someone"); else logShip(pid, `${a ? a.name : "Someone"} tried to patch her up and couldn't.`);
    };
    tr.querySelector("[data-rroll]").onclick = () => { const x = (R().rep || {})[keyOf(k)] || {}, b = x.bonus != null ? x.bonus : repairBonus(a, x.ab || bestRepair(a)), t = rnd(20) + b; done(t >= ruleNum("repair", "dc", 10), t); };
    tr.querySelector("[data-rpass]").onclick = () => done(true);
    tr.querySelector("[data-rfail]").onclick = () => done(false);
  });
  // Fire: each gun's card
  el.querySelectorAll(".guncard[data-gun]").forEach(card => {
    const i = +card.dataset.gun, P = "guns/" + i, w = weapons[i];
    card.querySelectorAll("[data-g]").forEach(inp => inp.onchange = () => {
      const k = inp.dataset.g, v = inp.value, u = { [P + "/" + k]: k === "who" || k === "mode" ? (v || null) : (v === "" ? null : +v) };
      if (k === "who") { u[P + "/atk"] = null; u[P + "/cb"] = 0; }
      setRound(pid, u);
    });
    const back = card.querySelector("[data-g-auto]"); if (back) back.onclick = () => setRound(pid, { [P + "/atk"]: null });
    const rl = card.querySelector("[data-reload]"); if (rl) rl.onclick = () => setRound(pid, { ["gunsFired/" + i]: null });
    card.querySelector("[data-fire]").onclick = () => fireGun(pid, i, weapons, acts);
  });
}
function logShip(pid, text, bad) {
  const list = toArr(roundOf(pid).fired).concat([{ text, at: Date.now() }]).slice(-12);
  return store.commit({ ["rounds/" + pid + "/fired"]: list }, { undo: false, label: "the ship's log", log: { kind: "ship", text, place: pid, bad: bad || undefined } });
}
/* A pass on Repair: spend a Hull Die and repair stores, or emergency stores in place of the die. */
function mendDialog(pid, who) {
  const st = stats(pid), rs = holdItem(pid, "Repair stores"), es = holdItem(pid, "Emergency stores");
  const nRs = rs ? ammoAboard(pid, rs.id) : 0, nEs = es ? ammoAboard(pid, es.id) : 0, left = hdLeft(pid);
  const die = (st.hullDice || "1d10").replace(/^\d+/, "1");
  ask(`<h2>${esc(who)} Mends Her</h2><p class="sub">Roll one Hull Die (${esc(die)}) and add it to her Hull Points.</p><div class="choices">
    <label class="inline"><input type="radio" name="how" value="die" ${nRs && left ? "checked" : ""} ${nRs && left ? "" : "disabled"}> Spend a Hull Die and 1 repair stores (${left} dice, ${fmt(nRs)} stores)</label>
    <label class="inline"><input type="radio" name="how" value="em" ${!(nRs && left) && nEs ? "checked" : ""} ${nEs ? "" : "disabled"}> Use 1 emergency stores; the die isn't spent (${fmt(nEs)} aboard)</label>
    <label class="inline"><input type="radio" name="how" value="free" ${!(nRs && left) && !nEs ? "checked" : ""}> Neither tracked here (the Keeper allows it)</label></div>
    <div class="grid"><label>Rolled</label><input type="number" name="n" min="1" placeholder="empty: the tools roll"></div>${!nRs && !nEs ? `<p class="warn">No repair stores aboard: by the rules, no field repairs can be made.</p>` : ""}`, async fd => {
    const how = fd.get("how") || "free", n = parseInt(fd.get("n")) || roll(die).total;
    if (how === "die" && rs) await useFromHold(pid, rs.id, 1);
    if (how === "em" && es) await useFromHold(pid, es.id, 1);
    const pl = place(pid), cur = pl.hull != null ? pl.hull : (st.hullMax || 0), hull = Math.min(st.hullMax || Infinity, cur + n);
    const u = { ["places/" + pid + "/hull"]: hull }; if (how === "die") u["places/" + pid + "/hdSpent"] = (+pl.hdSpent || 0) + 1;
    await store.commit(u, { label: "a repair" });
    logShip(pid, `${who} mends ${pl.name}: +${n} Hull Points (${fmt(hull)} now)${how === "die" ? ", a Hull Die and a unit of repair stores spent" : how === "em" ? ", a unit of emergency stores spent" : ""}.`);
  }, "Mend her");
}
/* Fire one gun (and any Crew Bonus guns of the same kind with it). */
async function fireGun(pid, i, weapons, acts) {
  const r = roundOf(pid), g = (r.guns || {})[i] || {}, w = weapons[i], a = toArr(w.ammo)[+g.ammo || 0];
  if (!g.who) return toast("Put someone on it first.");
  if (!a) return toast("She has no shot written for that gun.");
  const shooter = acts.find(x => x.key === g.who), who = shooter ? shooter.name : "A gunner";
  const cb = crewAboard(pid), same = weapons.map((x, j) => j).filter(j => j !== i && weapons[j].name === w.name && !(r.gunsFired || {})[j]);
  const extra = shooter && shooter.pc ? Math.max(0, Math.min(+g.cb || 0, cb.of(shooter.key), same.length)) : 0;
  const id = ammoItem(pid, a.name), want = 1 + extra;
  if (id && ammoAboard(pid, id) < 1) return toast(`No ${a.name} aboard.`);
  const got = id ? await fireFromHold(pid, id, want) : want, shots = got;
  const atk = (g.atk != null && g.atk !== "" ? +g.atk : gunBonus(pid, shooter, w)) + (+g.mod || 0);
  let text;
  if (g.mode === "table") text = `${who} fires the ${w.name} (${a.name}${shots > 1 ? ", " + shots + " guns" : ""}); rolled at the table${a.attack ? `, attack +${atk}` : ""}.`;
  else {
    const parts = [];
    if (a.attack) {
      const d = rnd(20), tot = d + atk, crit = d === 20, miss = d === 1;
      parts.push(`attack ${tot}${crit ? " (a natural 20)" : miss ? " (a natural 1)" : ""}`);
      if (a.dice && !miss) {
        const dmg = roll(a.dice).total + (crit ? roll(a.dice.replace(/[+-]\d+$/, "")).total : 0);
        const m = a.dice.match(/^(\d+)d(\d+)/); let add = 0;
        for (let k = 0; k < shots - 1 && m; k++) add += roll(Math.ceil(+m[1] / 2) + "d" + m[2]).total;
        parts.push(`${dmg + add} ${a.type || ""} damage on a hit${add ? ` (${add} from ${shots - 1} more gun${shots > 2 ? "s" : ""})` : ""}`);
      }
    } else if (a.dice) parts.push(`${roll(a.dice).total} ${a.type || ""} damage, DC ${a.dc} ${a.ability} save for half`);
    else parts.push(a.text);
    text = `${who} fires the ${w.name} (${a.name}${shots > 1 ? ", " + shots + " guns" : ""}): ${parts.join("; ")}.`;
  }
  if (id && got < want) text += ` Only ${got} shot${got === 1 ? " was" : "s were"} aboard.`;
  const u = { ["rounds/" + pid + "/gunsFired/" + i]: "fired" };
  same.slice(0, Math.max(0, shots - 1)).forEach(j => { u["rounds/" + pid + "/gunsFired/" + j] = "fired with " + (w.side ? w.name + " (" + w.side + ")" : w.name); });
  await store.commit(u, { undo: false, label: "firing" });
  await logShip(pid, text);
}
/* The players split the Crew Bonus as they like, so long as no more is handed out than there is. */
function splitDialog(pid) {
  const cb = crewAboard(pid), pcs = peopleAt(pid).filter(p => p.link && p.link.type === "pc");
  ask(`<h2>Split the Crew Bonus</h2><p class="sub">${cb.usable} able crew to hand out among ${cb.pcs} PC${cb.pcs === 1 ? "" : "s"}. Whoever isn't given any gets none.</p><div class="grid">${pcs.map(p => `<label>${esc((sheetOf(p.link.id) || {}).name || personName(p))}</label><input type="number" name="pc:${esc(p.link.id)}" min="0" max="${cb.usable}" value="${cb.of("pc:" + p.link.id)}">`).join("")}</div><p class="note">Even split: +${cb.bonus} each.</p>`, fd => {
    const m = {}; let tot = 0; for (const p of pcs) { const k = "pc:" + p.link.id, n = Math.max(0, parseInt(fd.get(k)) || 0); m[keyOf(k)] = n; tot += n; }
    if (tot > cb.usable) { toast(`That hands out ${tot}, but only ${cb.usable} can be folded in.`); return false; }
    return store.commit({ ["places/" + pid + "/cbSplit"]: m }, { label: "splitting the Crew Bonus" });
  }, "Split it", { extraButtons: `<button type="button" class="sm" id="cbEven">Back to even</button>` });
  const ev = $("cbEven"); if (ev) ev.onclick = () => { closeAll(); store.commit({ ["places/" + pid + "/cbSplit"]: null }, { label: "an even Crew Bonus" }); };
}

/* ---------------- The harbormaster: weapons mounted and upgrades fitted ---------------- */
/* Read from Ship Weapons and Ship Upgrades as the site shows them. Paying goes through a purse,
   and its log line says what was bought and where it went. */
async function sitePageText(re) {
  try {
    const ci = await (await fetch(SITE_BASE + "static/contentIndex.json", { cache: "no-cache" })).json();
    const e = Object.entries(ci).find(([, v]) => re.test(v.filePath || ""));
    if (e) { const pg = await fetchPage(e[0]); if (pg) return pageToText(pg.doc); }
  } catch (x) { }
  return null;
}
const SH = t => { const m = String(t || "").replace(/,/g, "").match(/(\d+)\s*SH/i); return m ? +m[1] : NaN; };
/* Every weapon: its slots, where it may go, its price, and its attacks. */
export function readArmory(text) {
  const out = []; let cur = null;
  for (const raw of String(text).split(/\n/)) {
    const line = raw.trim(), h = line.match(/^###\s+(.+)$/);
    if (h) { cur = { name: h[1].trim(), slots: 1, slotNote: "", price: NaN }; out.push(cur); continue; }
    if (/^#{1,2}\s/.test(line)) { cur = null; continue; }
    if (!cur) continue;
    let m;
    if ((m = line.match(/^Weapon Slots:\s*(\d+)\s*(?:\((.*)\))?/i))) { cur.slots = +m[1]; cur.slotNote = m[2] || ""; }
    else if ((m = line.match(/^Market (?:Price|Value):\s*(.+)$/i))) cur.price = SH(m[1]);
  }
  for (const w of out) {
    const n = lc(w.slotNote);
    w.where = /bow only/.test(n) ? ["bow"] : /port or starboard only/.test(n) ? ["port", "starboard"] : ["bow", "stern", "port", "starboard"];
    w.freeOfBow = /doesn't count as the bow's one weapon/.test(n);
    w.onePerShip = /one per ship/.test(n);
    w.replacesStation = /replaces a sail station/.test(n);
    w.rail = /railing mounted/.test(n);
    const lim = {}; for (const mm of String(w.slotNote).matchAll(/(Small|Medium|Large|Huge)(?: ships)?(?: can mount| up to)\s*(\d+)/gi)) lim[mm[1]] = +mm[2];
    w.limits = Object.keys(lim).length ? lim : null;
  }
  return out;
}
/* Every upgrade: its slot (Railing, Plating, Structural, Light Mods), price by size, small ships or not. */
export function readRefits(text) {
  const out = []; let cat = "", cur = null;
  for (const raw of String(text).split(/\n/)) {
    const line = raw.trim(); let m;
    if ((m = line.match(/^##\s+(.+)$/))) { cat = m[1].trim(); cur = null; continue; }
    if ((m = line.match(/^###\s+(.+)$/))) { cur = { name: m[1].trim(), cat, prices: {}, flat: NaN, per: "", small: false }; out.push(cur); continue; }
    if (!cur) continue;
    if ((m = line.match(/^Market (?:Value|Price):\s*(.+)$/i))) {
      const v = m[1]; cur.small = /small ship compatible/i.test(v);
      for (const mm of v.matchAll(/(Small|Medium|Large|Huge)\s+([\d,]+)\s*SH/gi)) cur.prices[mm[1]] = +mm[2].replace(/,/g, "");
      if (!Object.keys(cur.prices).length) { cur.flat = SH(v); const pm = v.match(/SH\s+per\s+([a-z ]+?)(?:\s*\*|$)/i); cur.per = pm ? pm[1].trim() : ""; }
    }
  }
  return out.filter(u => u.cat && (Object.keys(u.prices).length || !isNaN(u.flat)));
}
const sizeOf = pid => { const pl = place(pid) || {}; return pl.size || "Medium"; };
function purseSelect() {
  const pcs = store.all("sheets").filter(x => !x.archived).map(x => [`pc-${x.id}`, x.name]);
  return `<select name="purse"><option value="party">The Party Chest</option>${pcs.map(([k, n]) => `<option value="${esc(k)}">${esc(n)}'s purse</option>`).join("")}</select>`;
}
async function payThen(price, purseKey, what, done) {
  const I = await import("./inventory.js");
  I.payDialog(price, purseKey, what, done);
}
async function mountDialog(pid) {
  const text = await sitePageText(/(^|\/)sails and seas\/ship weapons\.md$/i);
  if (!text) return toast("Ship Weapons couldn't be read from the site.");
  const arm = readArmory(text), book = readWeapons(text), st = stats(pid), pl = place(pid), size = sizeOf(pid);
  const have = toArr(st.weapons), cost = n => { const a = arm.find(x => lc(x.name) === lc(n)); return a ? a.slots : 1; };
  const used = sum(have, w => cost(w.name)), max = +st.slots || 0;
  const h0 = ask(`<h2>Mount a Weapon</h2><p class="sub">Ordered through the harbormaster, who sees it mounted. ${pl.name} has ${max ? `${max - used} of ${max} weapon slots free` : "no weapon slots written down yet"}. The bow and stern take one weapon each.</p>
    <div class="grid"><label>Weapon</label><select name="w">${arm.map((a, i) => `<option value="${i}">${esc(a.name)} (${a.slots} slot${a.slots === 1 ? "" : "s"}${a.slotNote ? ", " + esc(a.slotNote) : ""}${isNaN(a.price) ? "" : ", " + fmt(a.price) + " SH"})</option>`).join("")}</select>
      <label>Mounted on</label><select name="side"><option value="bow">The bow</option><option value="stern">The stern</option><option value="port">Port</option><option value="starboard">Starboard</option></select>
      <label>Paid from</label>${purseSelect()}<label>Price paid (SH)</label><input type="number" name="p" min="0" style="min-width:9em" value="${isNaN(arm[0] && arm[0].price) ? "" : arm[0].price}" title="the market price; change it if they paid otherwise"></div>`, fd => {
    const a = arm[+fd.get("w")], side = fd.get("side"); if (!a) return;
    const onSide = have.filter(w => w.side === side && !(arm.find(x => lc(x.name) === lc(w.name)) || {}).freeOfBow);
    if (a.replacesStation && !(st.props || {}).oars) return toast(`The ${a.name} is an oar, and ${pl.name} has no oars to give it. (The Keeper can tick Oars in her stat block.)`);
    if (!a.where.includes(side)) return toast(`The ${a.name} can only go on ${a.where.length === 1 ? "the " + a.where[0] : a.where.join(" or ")}.`);
    if ((side === "bow" || side === "stern") && !a.freeOfBow && onSide.length) return toast(`The ${side} already carries ${onSide[0].name}, and it takes only one weapon.`);
    if (a.onePerShip && have.some(w => lc(w.name) === lc(a.name))) return toast(`A ship carries only one ${a.name}.`);
    if (a.limits) { const lim = a.limits[size] || 0, n = have.filter(w => lc(w.name) === lc(a.name)).length; if (n >= lim) return toast(lim ? `A ${lc(size)} ship can carry ${lim} ${a.name}${lim === 1 ? "" : "s"} at most.` : `A ${lc(size)} ship can't carry a ${a.name}.`); }
    if (max && used + a.slots > max) return toast(`She hasn't the room: the ${a.name} needs ${a.slots} slot${a.slots === 1 ? "" : "s"}, and ${max - used} ${max - used === 1 ? "is" : "are"} free.`);
    const price = fd.get("p") === "" ? a.price : +fd.get("p");
    const entry = Object.assign({ ammo: [] }, book.find(w => lc(w.name) === lc(a.name)) || {}, { name: a.name, side });
    const where = side === "bow" || side === "stern" ? `on ${pl.name}'s ${side}` : `on ${pl.name}'s ${side} side`;
    payThen(isNaN(price) ? 0 : price, fd.get("purse"), `a ${lc(a.name)} mounted ${where}`, () => {
      const ns = Object.assign({}, stats(pid), { weapons: have.concat([entry]) });
      if (a.replacesStation && ns.stations) ns.stations = ns.stations - 1;
      store.commit({ ["places/" + pid + "/stats"]: ns }, { label: "mounting a " + lc(a.name) });
      toast(`The ${a.name} is mounted ${where}.${a.replacesStation ? " It takes the place of one Sail Station." : ""}`);
    });
  }, "Pay the harbormaster");
  { const pop = h0.pop, p = pop.querySelector("[name=p]"); pop.querySelector("[name=w]").onchange = e => { const a = arm[+e.target.value]; p.value = a && !isNaN(a.price) ? a.price : ""; }; }
}
async function refitDialog(pid) {
  const text = await sitePageText(/(^|\/)sails and seas\/ship upgrades\.md$/i);
  if (!text) return toast("Ship Upgrades couldn't be read from the site.");
  const all = readRefits(text), st = stats(pid), pl = place(pid), size = sizeOf(pid), have = upgrades(pid);
  const priceOf = u => Object.keys(u.prices).length ? u.prices[size] : u.flat;
  const fits = all.filter(u => !have.some(h => lc(h) === lc(u.name)) && !(size === "Small" && !u.small) && !isNaN(priceOf(u)));
  if (!fits.length) return toast("No upgrade on the list fits her that she hasn't already got.");
  const cats = [...new Set(fits.map(u => u.cat))];
  const h0 = ask(`<h2>Refit ${esc(pl.name)}</h2><p class="sub">A ${lc(size)} ship. She carries one Railing, one Plating and one Structural upgrade at a time; Light Mods stack, but only one paint. ${have.length ? "She has: " + esc(have.join(", ")) + "." : ""}</p>
    <div class="grid"><label>Upgrade</label><select name="u">${cats.map(c => `<optgroup label="${esc(c)}">${fits.map((u, i) => u.cat === c ? `<option value="${i}">${esc(u.name)}, ${fmt(priceOf(u))} SH${u.per ? " per " + esc(u.per) : ""}</option>` : "").join("")}</optgroup>`).join("")}</select>
      <label>How many</label><input type="number" name="n" min="1" value="1" title="only for what is priced each, like life lines">
      <label>Paid from</label>${purseSelect()}<label>Price paid (SH)</label><input type="number" name="p" min="0" style="min-width:9em" value="${priceOf(fits[0])}" title="the market price; change it if they paid otherwise"></div>`, fd => {
    const u = fits[+fd.get("u")]; if (!u) return;
    const n = u.per ? Math.max(1, parseInt(fd.get("n")) || 1) : 1;
    const price = fd.get("p") === "" ? priceOf(u) * n : +fd.get("p");
    const catOf = name => (all.find(x => lc(x.name) === lc(name)) || {}).cat;
    const single = !/light/i.test(u.cat), paint = /paint/i.test(u.name);
    const off = have.filter(h => (single && catOf(h) === u.cat) || (paint && /paint/i.test(h)));
    const where = `${pl.name}'s ${/light/i.test(u.cat) ? "light mods" : lc(u.cat)}`;
    const go2 = () => payThen(price, fd.get("purse"), `${u.name}${n > 1 ? " (" + n + ")" : ""} fitted to ${where}`, () => {
      const ns = Object.assign({}, stats(pid), { upgrades: have.filter(h => !off.includes(h)).concat([u.name]) }), extra = {}, notes = [];
      // What the upgrade changes in her stat block itself (the plain numbers are added by the helpers);
      // one that comes off gives back what it changed
      for (const o of off.map(lc)) {
        if (/thickened body/.test(o)) { const m = String(ns.hullDice || "").match(/^(\d+)d(\d+)$/); if (m && +m[1] > 3) { ns.hullDice = (+m[1] - 3) + "d" + m[2]; ns.hullMax = (+m[1] - 3) * +m[2]; extra["places/" + pid + "/hull"] = Math.min(ns.hullMax, pl.hull != null ? +pl.hull : ns.hullMax); } }
        if (/added masts|added burners/.test(o) && ns.stations != null) { ns.stations -= 4; if (ns.speedUnit) ns.maxSpeed = ns.stations * ns.speedUnit; }
        if (/gun deck expansion/.test(o) && ns.gunDeck) { ns.slots = ns.gunDeck.slots; if (ns.gunDeck.tons) extra["places/" + pid + "/maxTons"] = ns.gunDeck.tons; delete ns.gunDeck; }
      }
      const nm = lc(u.name);
      if (/thickened body/.test(nm) && ns.hullDice) { const m = String(ns.hullDice).match(/^(\d+)d(\d+)$/); if (m) { ns.hullDice = (+m[1] + 3) + "d" + m[2]; ns.hullMax = (+m[1] + 3) * +m[2]; extra["places/" + pid + "/hull"] = ((pl.hull != null ? +pl.hull : (stats(pid).hullMax || 0)) + 3 * +m[2]); notes.push(`Her Hull Points rise to ${ns.hullMax}.`); } }
      if (/added masts|added burners/.test(nm) && ns.stations != null) { ns.stations += 4; if (ns.speedUnit) ns.maxSpeed = ns.stations * ns.speedUnit; notes.push(`She has ${ns.stations} Sail Stations now.`); }
      if (/gun deck expansion/.test(nm)) { ns.gunDeck = { slots: ns.slots, tons: pl.maxTons || null }; if (ns.slots != null) { ns.slots += Math.max(1, Math.floor(ns.slots / 4)); notes.push(`Weapon slots: ${ns.slots}.`); } if (pl.maxTons) { extra["places/" + pid + "/maxTons"] = Math.round(pl.maxTons / 2 * 5) / 5; notes.push(`Her hold is halved to ${fmt(extra["places/" + pid + "/maxTons"])} tons.`); } }
      if (/smuggler/.test(nm)) { extra["places/" + pid + "/smuggler"] = true; notes.push("The Larder now shows her Smuggler's Hold."); }
      if (/cold hold/.test(nm)) { extra["places/" + pid + "/cold"] = true; notes.push("The Larder now shows her Cold Hold."); }
      if (/iron straps|double reinforcement|slick sheeting/.test(nm)) notes.push("It changes her Agile and Cumbersome traits too: set those in her stat block (the Keeper's).");
      store.commit(Object.assign({ ["places/" + pid + "/stats"]: ns }, extra), { label: "refitting with " + u.name });
      toast(`${u.name} is fitted to ${where}.${off.length ? " " + off.join(", ") + " came off." : ""}${notes.length ? " " + notes.join(" ") : ""}`);
    });
    if (off.length) return confirmBox("Replace It?", `${esc(pl.name)} already has ${esc(off.join(", "))} there. It comes off when ${esc(u.name)} goes on.`, "Replace it", go2);
    go2();
  }, "Pay the harbormaster");
  { const pop = h0.pop, p = pop.querySelector("[name=p]"), sel = pop.querySelector("[name=u]"), n = pop.querySelector("[name=n]"); const upd = () => { const u = fits[+sel.value]; p.value = u ? priceOf(u) * (u.per ? Math.max(1, parseInt(n.value) || 1) : 1) : ""; }; sel.onchange = upd; n.oninput = upd; }
}

/* ---------------- Her stat block (Keeper) ---------------- */
function statDialog(pid) {
  if (!isKeeper()) return snark("papers", "Unhand Those Papers!", "I put the quill down");
  const st = stats(pid), pl = place(pid);
  const f = (k, l, v) => `<label>${l}</label><input type="text" name="${k}" value="${esc(v ?? "")}">`;
  const h = ask(`<h2>Her Stat Block</h2><p class="sub">Read it from her ship type's note on the site, or paste her own note (a draft note isn't on the site), or write it in.</p>
    <div class="row"><input type="text" name="type" placeholder="Ship type, e.g. Sloop" value="${esc(pl.type || "")}"><button class="sm" type="submit" value="x-site">Read the type's note</button></div>
    <textarea name="paste" placeholder="Or paste her note here" rows="4"></textarea><div class="row"><button class="sm" type="submit" value="x-paste">Read what's pasted</button></div>
    <div class="grid">${f("ac", "Armor Class", st.ac)}${f("hullMax", "Hull Points", st.hullMax)}${f("hullDice", "Hull Dice", st.hullDice)}${f("threshold", "Damage Threshold", st.threshold)}${f("init", "Initiative", st.init)}${f("stations", "Sail Stations", st.stations)}<label>Wind-powered stations</label><input type="number" name="windStations" min="0" value="${st.windStations ?? ""}" placeholder="from her properties (${windStations(Object.assign({}, st, { windStations: null }))})" title="how many of her stations are sails; in a Dead Wind they give nothing">${f("speedUnit", "Speed Unit (ft)", st.speedUnit)}${f("maxSpeed", "Max Speed (ft)", st.maxSpeed)}${f("minCrew", "Fewest crew to sail", st.minCrew)}${f("maxCrew", "Most crew", pl.maxCrew || st.maxCrew)}${f("passengers", "Passengers (all aboard, crew included)", pl.passengers || st.passengers)}
      <label>Properties</label><div>${[["sailPowered", "Sail Powered"], ["helmsman", "Helmsman Required"], ["cumbersome", "Cumbersome"], ["agile", "Agile"], ["mixed", "Mixed Propulsion"], ["oars", "Oars"], ["fuel", "Fuel Powered"]].map(([k, l]) => `<label class="inline"><input type="checkbox" name="p-${k}" ${(st.props || {})[k] ? "checked" : ""}> ${l}</label>`).join("")}<label class="inline">Independent Propulsion <input type="number" name="p-independent" value="${(st.props || {}).independent || 0}" style="width:60px"></label></div>
      <label>Upgrades</label><input type="text" name="upgrades" value="${esc(upgrades(pid).join(", "))}" placeholder="Improved Sails, Deck Grip">
      <label>Weapons</label><textarea name="weapons" rows="3" placeholder="one per line: Cannon, port">${esc(toArr(st.weapons).map(w => w.name + (w.side ? ", " + w.side : "")).join("\n"))}</textarea></div>`, async fd => {
    const g = k => String(fd.get(k) || "").trim(), n = k => g(k) === "" ? null : num(g(k));
    const book = await weaponBook(), old = toArr(stats(pid).weapons);
    const weapons = g("weapons").split(/\n/).map(l => l.trim()).filter(Boolean).map(l => { const [name, side] = l.split(",").map(x => x.trim()); const known = old.find(w => lc(w.name) === lc(name)) || book.find(w => lc(w.name) === lc(name)); return Object.assign({}, known || { name, ammo: [] }, { name: known ? known.name : name, side: (side || (known && known.side) || "").toLowerCase() || null }); });
    const missing = weapons.filter(w => !toArr(w.ammo).length).map(w => w.name);
    const ns = Object.assign({}, stats(pid), { ac: n("ac"), hullMax: n("hullMax"), hullDice: g("hullDice") || null, threshold: n("threshold"), init: n("init"), stations: n("stations"), speedUnit: n("speedUnit"), maxSpeed: n("maxSpeed"),
      props: { sailPowered: !!fd.get("p-sailPowered"), helmsman: !!fd.get("p-helmsman"), cumbersome: !!fd.get("p-cumbersome"), agile: !!fd.get("p-agile"), mixed: !!fd.get("p-mixed"), oars: !!fd.get("p-oars"), fuel: !!fd.get("p-fuel"), independent: parseInt(fd.get("p-independent")) || 0 }, windStations: n("windStations"),
      upgrades: g("upgrades").split(",").map(x => x.trim()).filter(Boolean), weapons, minCrew: n("minCrew") });
    const u = { ["places/" + pid + "/stats"]: ns };
    if (n("maxCrew") != null) u["places/" + pid + "/maxCrew"] = n("maxCrew");
    if (n("passengers") != null) u["places/" + pid + "/passengers"] = n("passengers");
    if (pl.hull == null && ns.hullMax) u["places/" + pid + "/hull"] = ns.hullMax;
    if (g("type")) u["places/" + pid + "/type"] = g("type");
    await store.commit(u, { label: "her stat block", log: { kind: "papers", text: say("ship.papers", { ship: pl.name }), place: pid, keeperOnly: true } });
    if (missing.length) toast(`Couldn't find stats for ${missing.join(", ")}; check the Ship Weapons note.`);
  }, "Write it in", { wide: true });
  const pop = h.pop, put = s => {
    const set = (k, v) => { const i = pop.querySelector(`[name=${k}]`); if (i && v != null) i.value = v; };
    for (const k of ["ac", "hullMax", "hullDice", "threshold", "init", "stations", "speedUnit", "maxSpeed", "minCrew", "maxCrew", "passengers"]) set(k, s[k]);
    for (const k of ["sailPowered", "helmsman", "cumbersome", "agile", "mixed", "oars", "fuel"]) { const c = pop.querySelector(`[name=p-${k}]`); if (c) c.checked = !!s.props[k]; }
    set("p-independent", s.props.independent || 0);
    if (s.upgrades) set("upgrades", s.upgrades.join(", "));
    if (s.weapons && s.weapons.length) set("weapons", s.weapons.map(w => w.name + (w.side ? ", " + w.side : "")).join("\n"));
    toast("Read. Check it over, then write it in.");
  };
  pop.querySelector("button[value=x-paste]").onclick = ev => { ev.preventDefault(); const t = pop.querySelector("[name=paste]").value; if (!t.trim()) return toast("Paste her note first."); put(readShipNote(t)); };
  pop.querySelector("button[value=x-site]").onclick = async ev => { ev.preventDefault(); const t = await shipTypeNote(pop.querySelector("[name=type]").value.trim()); if (!t) return toast("That ship type's note couldn't be read from the site."); put(readShipNote(t)); };
}

PLACE_EXTRAS.push(pid => (place(pid) || {}).kind === "ship" ? `<p><a class="sm" href="#/ship/${esc(pid)}">Ship actions: Sail, Command, Fire &rarr;</a></p>` : "");
register({
  id: "ship",
  routes: { ship: shipPage },
  placeParts: [pid => store.get("rounds/" + pid) ? ["rounds/" + pid] : []],
  start: () => { store.subscribe(() => { setTimeout(keepWindSpeeds, 300); }); },
});
