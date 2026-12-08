/* The Keeper's Screen: the whole table at a glance, opened first in the Keeper's Cabin.
   data/screen/env/{id}      an environment note read in the browser: { name, any, desc, rows[], every[], always[], dm, on }
   data/screen/counters/{id} a hand counter: { name, n }
   data/combat/round         the round of the fight (the Owlbear tracker keeps it too)
   sheets/{id}/kNote         the Keeper's own note on a character
   Hidden things here are hidden from the pages, not from someone who reads the raw data. */
import { store } from "../core/store.js";
import { $, esc, uid, fmt, rnd, roll, toArr, sum, lc } from "../core/util.js";
import { say, ruleNum, ruleSection } from "../core/text.js";
import { ask, toast, confirmBox, tell, closeAll } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import * as C from "../core/coins.js";
import { places, place, peopleAt, personName, linkedTo, crewAboard, roleOf, ROLE_CHIP } from "./people.js";
import { sheetOf, ABIL, ABIL_NAME, SKILLS, mod, prof, saveBonus, skillBonus, passive, initiative, slotMax, pact, saveDCOf, personOf, keeperRefresh, shortRestDialog, CONDITIONS } from "./sheet.js";
import { addCoins, soakPeople, clothesForAll, packFor, searchBodies, itemsAt } from "./inventory.js";
import { dawnDialog } from "./dawn.js";
import { rollWindSpeed, WIND_RANGE } from "./ship.js";
import { wxOf, wxLine, TEMPS, SKIES, LEVELS, WINDS, DIRS, ARROW } from "./weather.js";

const sgn = n => (n >= 0 ? "+" : "") + n;
/* The party in the bunks' order: place by place as the Register lists them, each in its bunk order;
   anyone in no bunk last, by name. */
const sheetsLive = () => {
  const rank = {}; let n = 0; for (const pl of places()) for (const p of peopleAt(pl.id)) if (p.link && p.link.type === "pc") rank[p.link.id] = n++;
  return store.all("sheets").filter(s => !s.archived).map(s => sheetOf(s.id)).filter(Boolean).sort((a, b) => ((rank[a.id] ?? 1e9) - (rank[b.id] ?? 1e9)) || String(a.name).localeCompare(b.name));
};
const cardsLive = () => store.all("cards").filter(c => !c.archived);
const where = id => { const p = personOf(id); return p ? place(p.place) : null; };
const cardWhere = id => { const p = linkedTo("card", id); return p ? place(p.place) : null; };
const OPEN_KEY = "oceana-tools-screen-open";
const openSet = () => { try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || "[]")); } catch (e) { return new Set(); } };
const toggleOpen = k => { const s = openSet(); s.has(k) ? s.delete(k) : s.add(k); try { localStorage.setItem(OPEN_KEY, JSON.stringify([...s])); } catch (e) { } };

/* ---------------- The page ---------------- */
export function screenPage(el) {
  const ss = sheetsLive(), cards = cardsLive(), round = +store.get("combat/round") || 0;
  const pls = places().filter(p => !p.scuttled), ships = pls.filter(p => p.kind === "ship" && !p.test);
  const peopled = pls.filter(p => peopleAt(p.id).length);
  el.innerHTML = `<div class="screen">
  <div class="card"><div class="titlerow"><h2>The Keeper's Screen</h2><div class="row"><span class="tracker">Round <button class="sm" id="rdDown">-</button><b>${round || "-"}</b><button class="sm" id="rdUp">+</button></span><button class="sm" id="rdEnd" ${round ? "" : "disabled"}>End the fight</button></div></div>
    <div class="row"><button class="primary" id="dawnAll">Dawn Breaks...</button>${peopled.map(p => `<button class="sm" data-dawn="${esc(p.id)}">Dawn at ${esc(p.name)}</button>`).join("")}</div>
    <div class="row"><button class="sm" id="hurt">Damage or heal...</button><button class="sm" id="area">An area or a save...</button><button class="sm" id="group">Group check...</button><button class="sm" id="coin">Give coin...</button><button class="sm" id="shortRest">Short rest...</button><button class="sm" id="refresh">Refresh (long rest)...</button></div></div>

  ${initHtml()}
  <div class="card"><h3>The Party</h3>${partyTable(ss)}</div>

  <div class="card"><h3 class="sub3">Crew and Companions</h3>${crewTable(cards)}</div>

  <div class="card"><h3 class="sub3">Ships</h3>${shipsTable(ships)}</div>

  <div class="card"><div class="titlerow"><h3 class="sub3">Weather and Water</h3><button class="sm" id="envAdd">Add from a note...</button></div>
    ${wxTableHtml()}
    <div class="row"><button class="sm" id="wxRain" title="Rain and spray: wet until dry">Rain and spray...</button><button class="sm" id="wxHeavy" title="Heavy rain: what would be ruined is">Heavy rain...</button><button class="sm" id="wxSoak" title="Overboard or swimming: everything not in a waterproof container">Went under...</button><button class="sm" id="wxClothes">Give everyone clothes</button></div>${weatherHtml(ships)}${envHtml(round)}${countersHtml()}</div>

  <div class="card"><div class="titlerow"><h3 class="sub3">The Encounter</h3><div class="row"><button class="sm" id="foeAdd">Add from the deck...</button><a class="sm" href="#/foes">The Enemy Deck</a></div></div>${foesHtml()}<div id="foeBlocks">${FOE_BLOCKS}</div></div>

  <div class="card"><div class="titlerow"><h3 class="sub3">Loot Piles</h3><button class="sm" id="pileNew">Make a loot pile</button></div>${pilesHtml()}</div>

  <div class="card"><h3 class="sub3">Reference</h3>${refHtml()}</div>
  </div>`;
  wire(el, ss, cards, ships);
}

/* ---------------- The party ---------------- */
function slotsText(s) {
  const mx = slotMax(s), used = s.slots || {}, out = [];
  mx.forEach((n, i) => { if (n) out.push(`${i + 1}: ${n - (+used[i + 1] || 0)}/${n}`); });
  const pc = pact(s); if (pc) out.push(`pact ${pc.n - (+s.pact || 0)}/${pc.n} (lv ${pc.lv})`);
  return out.join(" &middot; ");
}
const usesText = s => toArr(s.features).filter(f => f.max).map(f => `${esc(f.name)} ${Math.max(0, f.max - (+f.used || 0))}/${f.max}`).join(" &middot; ");
function partyTable(ss) {
  if (!ss.length) return `<p class="note">No characters yet.</p>`;
  const rows = ss.map(s => {
    const p = personOf(s.id), pl = p ? place(p.place) : null, ex = p ? p.ex || 0 : 0, dc = saveDCOf(s);
    const fx = Object.values(s.effects || {}).filter(Boolean).map(e => `<span class="chip">${esc(e.name)}${e.until ? ` <span class="mini">(${esc(e.until)})</span>` : ""}</span>`).join("");
    const conds = toArr(s.conditions).map(c => `<span class="chip bad">${esc(c)}</span>`).join("");
    const down = (+s.hp || 0) <= 0 && (+s.hpMax || 0) > 0;
    const ds = s.death || {};
    return `<tr data-sid="${esc(s.id)}">
      <td><input type="checkbox" class="pick" value="${esc(s.id)}"></td>
      <td><a href="#/sheet/${esc(s.id)}"><b>${esc(s.name)}</b></a><div class="mini">${pl ? esc(pl.name) : "not anywhere"}</div></td>
      <td class="${down ? "warn" : ""}"><b>${fmt(+s.hp || 0)}</b>/${fmt(+s.hpMax || 0)}${+s.temp ? ` <span class="chip good">+${s.temp}</span>` : ""}${down ? `<div class="mini">saves: ${+ds.s || 0} pass, ${+ds.f || 0} fail</div>` : ""}</td>
      <td><b>${s.ac ?? "-"}</b></td>
      <td class="mini">Perc ${passive(s, "perception")}<br>Ins ${passive(s, "insight")}<br>Inv ${passive(s, "investigation")}</td>
      <td>${dc != null ? `<b>${dc}</b>` : "-"}<div class="mini">init ${sgn(initiative(s))}</div></td>
      <td class="mini">${ABIL.map(a => `${a.toUpperCase()} ${sgn(saveBonus(s, a))}`).join("<br>")}</td>
      <td class="mini">${esc(s.speed && s.speed.walk ? s.speed.walk + " ft" : "30 ft")}${s.senses ? `<br>${esc(s.senses)}` : ""}</td>
      <td>${conds}${s.conc ? `<span class="chip warnchip">Concentrating: ${esc(s.conc)}</span>` : ""}${ex ? `<span class="chip bad">Exhaustion ${ex}</span>` : ""}${fx}</td>
      <td class="mini">${slotsText(s) || ""}${usesText(s) ? `<div>${usesText(s)}</div>` : ""}</td>
      <td><span class="tracker"><button class="sm" data-insp="${esc(s.id)}" data-n="-1">-</button><b>${+s.insp || 0}</b><button class="sm" data-insp="${esc(s.id)}" data-n="1">+</button></span></td>
      <td><textarea class="knote" data-knote="${esc(s.id)}" rows="2" placeholder="Keeper's note">${esc(s.kNote || "")}</textarea></td></tr>`;
  }).join("");
  return `<div class="tablewrap"><table class="screen-party"><thead><tr><th><input type="checkbox" id="pickAll" title="Tick everyone"></th><th>Who</th><th>HP</th><th>AC</th><th>Passives</th><th>Save DC</th><th>Saves</th><th>Speed</th><th>Effects</th><th>Slots and uses</th><th>Insp.</th><th>Note</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/* ---------------- Crew and companions ---------------- */
function crewTable(cards) {
  if (!cards.length) return `<p class="note">No crew cards.</p>`;
  const rows = cards.map(c => {
    const pl = cardWhere(c.id), p = linkedTo("card", c.id), r = p ? roleOf(p) : (c.companion ? "passenger" : null);
    return `<tr><td><input type="checkbox" class="cpick" value="${esc(c.id)}"></td><td><a href="#/card/${esc(c.id)}">${esc(c.name)}</a><div class="mini">${esc(c.role || "")}${c.companion ? " (companion)" : ""}${pl ? " &middot; " + esc(pl.name) : ""}</div></td>
      <td><b>${fmt(+c.hp || 0)}</b>/${fmt(+c.hpMax || 0)}${+c.temp ? ` +${c.temp}` : ""}</td><td>${esc(c.ac ?? "-")}</td>
      <td>${r ? `<span class="chip role-${r}">${esc(ROLE_CHIP[r] || r)}</span>` : ""}${toArr(c.conditions).map(x => `<span class="chip bad">${esc(x)}</span>`).join("")}${c.outOfAction ? `<span class="chip bad">out of action</span>` : ""}</td></tr>`;
  }).join("");
  return `<div class="tablewrap"><table class="screen-crew"><thead><tr><th><input type="checkbox" id="cpickAll"></th><th>Who</th><th>HP</th><th>AC</th><th>State</th></tr></thead><tbody>${rows}</tbody></table></div><p class="mini">Ticked crew are hit along with the ticked party by Damage and An area.</p>`;
}

/* ---------------- Ships ---------------- */
let DAYS = {};
function shipsTable(ships) {
  if (!ships.length) return `<p class="note">No ships on the register.</p>`;
  return `<div class="tablewrap"><table><thead><tr><th>Ship</th><th>Hull</th><th>Crew</th><th>Food</th><th>Water</th></tr></thead><tbody>${ships.map(pl => {
    const st = pl.stats || {}, hull = pl.hull != null ? pl.hull : st.hullMax, cb = crewAboard(pl.id), aboard = cb.pcs + cb.able + cb.own, d = DAYS[pl.id];
    const low = st.minCrew && aboard < st.minCrew;
    return `<tr><td><a href="#/ship/${esc(pl.id)}"><b>${esc(pl.name)}</b></a></td><td>${hull != null ? fmt(hull) : "-"}${st.hullMax ? " / " + fmt(st.hullMax) : ""}${st.hullMax && hull != null && hull < st.hullMax / 2 ? ` <span class="chip bad">below half: max speed halved</span>` : ""}</td>
      <td class="${low ? "warn" : ""}">${aboard} aboard${pl.maxCrew ? " of " + pl.maxCrew : ""}${low ? `<div class="mini">needs ${st.minCrew} able to sail</div>` : ""}<div class="mini">${cb.pcs} PC${cb.pcs === 1 ? "" : "s"}, ${cb.able} in the bonus, ${cb.own} on their own</div></td>
      <td>${d ? (d.foodDays != null ? `${d.foodDays} day${d.foodDays === 1 ? "" : "s"}` : "no one eating") : "-"}</td><td>${d ? (d.waterDays != null ? `${d.waterDays} day${d.waterDays === 1 ? "" : "s"}` : "no one drinking") : "-"}</td></tr>`;
  }).join("")}</tbody></table></div>`;
}
async function loadDays(ships, el) {
  try { const L = await import("./larder.js"); let changed = false; for (const pl of ships) { const d = L.storeDays(pl.id); if (JSON.stringify(d) !== JSON.stringify(DAYS[pl.id])) { DAYS[pl.id] = d; changed = true; } } if (changed && el.isConnected) screenPage(el); } catch (e) { }
}

/* ---------------- Weather ---------------- */
/* Every ship and port: its temperature, sky, wind and direction, and what happens to its chests. */
let rainAsking = false;
function wxTableHtml() {
  const ps = places(); if (!ps.length) return "";
  const opt = (list, v) => list.map(x => `<option value="${esc(x)}" ${v === x ? "selected" : ""}>${esc(x[0].toUpperCase() + x.slice(1))}</option>`).join("");
  // Everywhere at once: each box sets that part of the weather for every ship and port
  const all = `<tr class="wxall" data-wxall="1"><td><b>Everywhere</b><div class="mini">Set one part for every ship and port at once</div></td>
      <td data-l="Temperature"><select data-wa="temp"><option value="">-</option>${opt(TEMPS, "")}</select></td>
      <td data-l="Sky"><select data-wa="sky"><option value="">-</option>${opt(SKIES, "")}</select> <select data-wa="lvl"><option value="">-</option>${opt(LEVELS, "")}</select></td>
      <td data-l="Wind"><select data-wa="wind"><option value="">-</option>${opt(WINDS, "")}</select> <select data-wa="dir"><option value="">-</option>${DIRS.map(d => `<option value="${d}">${ARROW[d]} ${d}</option>`).join("")}</select></td><td></td></tr>`;
  return `<div class="tablewrap"><table class="wxt"><thead><tr><th>Where</th><th>Temperature</th><th>Sky</th><th>Wind</th><th>Chests</th></tr></thead><tbody>${ps.length > 1 ? all : ""}${ps.map(p => {
    const w = wxOf(p.id), ship = p.kind === "ship";
    return `<tr data-wxp="${esc(p.id)}"><td><b>${esc(p.name)}</b><div class="mini">${esc(wxLine(p.id))}</div></td>
      <td data-l="Temperature"><select data-w="temp">${opt(TEMPS, w.temp)}</select></td>
      <td data-l="Sky"><select data-w="sky">${opt(SKIES, w.sky)}</select>${w.sky !== "clear" ? ` <select data-w="lvl">${opt(LEVELS, w.lvl)}</select>` : ""}</td>
      <td data-l="Wind"><select data-w="wind">${opt(WINDS, w.wind)}</select>${w.wind !== "dead" ? ` <select data-w="dir" title="The way it blows, as Owlbear shows it">${DIRS.map(d => `<option value="${d}" ${w.dir === d ? "selected" : ""}>${ARROW[d]} ${d}</option>`).join("")}</select>` : ""}${ship && (w.wind === "medium" || w.wind === "heavy") ? `<div class="mini">${WIND_RANGE[w.wind]}</div><div class="row mini">speed <input type="number" data-wft min="0" max="110" step="10" value="${+(store.get("rounds/" + p.id + "/windFt")) || 0}" style="width:58px"> ft <button class="sm" data-wroll title="2d6 on the Environment table">Roll</button></div>` : ""}</td>
      <td data-l="Chests"><div class="row">${ship ? `<button class="sm" data-chest="struck" title="The hull is struck: the hold's stores step down, and stowed gear aboard counts as caught in spray">Struck hull</button><button class="sm danger" data-chest="swamped" title="The hold floods or she capsizes: stowed gear aboard goes under">Swamped</button>` : `<button class="sm" data-chest="flooded" title="Storm surge or a leaking roof: stowed gear here counts as caught in spray">Flooded</button><button class="sm danger" data-chest="swept" title="A great wave: stowed gear here goes under">Swept away</button>`}</div>
        <label class="inline mini"><input type="checkbox" data-w="night" ${w.night ? "checked" : ""}> soaked all night (nothing dries at dawn)</label></td></tr>`;
  }).join("")}</tbody></table></div><p class="mini">The players see each place's weather by the date. Penalties follow House Rules' Weather table, by what each character wears.</p>`;
}
/* The characters at a place: aboard if it's a ship (not those ashore while she's docked), all of them on land. */
const pcsAt = pid => peopleAt(pid).filter(p => p.link && p.link.type === "pc" && !((place(pid) || {}).kind === "ship" && p.ash)).map(p => p.link.id);
function weatherHtml(ships) {
  if (!ships.length) return "";
  const r0 = store.get("rounds/" + ships[0].id) || {}, ticks = Object.entries(ruleSection("sail_dc"));
  return `<div class="choices">${ticks.map(([n, v]) => `<label class="inline"><input type="checkbox" data-wx="${esc(n)}" ${(r0.ticks || {})[n.replace(/[.#$\[\]/]/g, "_")] || (r0.ticks || {})[n] ? "checked" : ""}> ${esc(n.replace(/\s*\((weather|environment)\)/i, ""))} ${+v >= 0 ? "+" : ""}${esc(v)}</label>`).join("")}</div>
    <p class="mini">These set the Sail DC on every ship's Ship Actions page at once.</p>`;
}

/* Environment notes: read from the vault file in the browser, kept as a short rundown by initiative count. */
const WORDN = { second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, other: 2 };
const short = (t, n = 170) => { t = String(t || "").replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/\*\*/g, "").replace(/\s+/g, " ").trim(); if (t.length <= n) return t; const cut = t.slice(0, n); const dot = cut.lastIndexOf(". "); return (dot > 60 ? cut.slice(0, dot + 1) : cut.replace(/\s+\S*$/, "") + "..."); };
export function parseEnvNote(md, fileName) {
  const text = String(md || "").replace(/\r/g, "");
  const fm = text.match(/^---\n([\s\S]*?)\n---/), title = fm && (fm[1].match(/^title:\s*(.+)$/m) || [])[1];
  const dmParts = []; const body = text.replace(/^---\n[\s\S]*?\n---\n?/, "").replace(/%%([\s\S]*?)%%/g, (m, x) => { dmParts.push(x.trim()); return ""; });
  const name = (title || (body.match(/^#\s+(.+)$/m) || [])[1] || String(fileName || "Weather").replace(/\.md$/i, "")).trim();
  const any = (body.match(/^\*\(([^)]*)\)\*\s*$/m) || [])[1] || "";
  const desc = short((body.match(/\*\*Description:\*\*\s*(.+)/) || [])[1] || "", 150);
  const section = h => { const m = body.split(new RegExp("^#\\s+" + h + "[^\\n]*$", "mi"))[1]; return m ? m.split(/^#\s+/m)[0] : ""; };
  const bullets = t => t.split(/\n/).filter(l => /^\s*-\s+\*\*/.test(l) && !/^\s{2,}|\t/.test(l.replace(/^(\s*)-/, "$1"))).map(l => { const m = l.match(/^\s*-\s+\*\*(.+?)\*\*\s*(.*)$/); return m ? { head: m[1].replace(/:$/, "").trim(), text: m[2].trim() } : null; }).filter(Boolean);
  const subs = t => { const out = {}; let cur = null; for (const l of t.split(/\n/)) { const top = l.match(/^-\s+\*\*(.+?)\*\*/); if (top) { cur = top[1].replace(/:$/, "").trim(); continue; } const sb = l.match(/^\s+[-*]\s+(.*)$/); if (cur && sb) (out[cur] = out[cur] || []).push(short(sb[1], 110)); } return out; };
  const rows = [], every = [], always = [];
  const act = section("Active Elements"), actSubs = subs(act);
  for (const b of bullets(act)) {
    const m = b.head.match(/^(.*?)\s*\((?:(Ship|Character)\s+)?Initiative\s+(\d+)([^)]*)\)\s*$/i);
    const nm = m ? m[1].trim() : b.head, count = m ? +m[3] : null, phase = m && m[2] ? lc(m[2]) : "ship", extra = m && m[4] ? m[4].replace(/^,\s*/, "").trim() : "";
    rows.push({ name: nm, count, phase, when: extra, text: short(b.text), subs: actSubs[b.head] || [] });
  }
  for (const b of bullets(section("Dynamic Elements"))) {
    const e = (b.text + " " + b.head).match(/every\s+(\d+)(?:st|nd|rd|th)?\s+rounds?|every\s+(second|third|fourth|fifth|sixth|other)\s+round/i);
    every.push({ name: b.head, n: e ? (+e[1] || WORDN[lc(e[2])]) : null, text: short(b.text) });
  }
  for (const b of bullets(section("Constant Elements"))) always.push({ name: b.head, text: short(b.text, 140) });
  rows.sort((a, b) => (b.count ?? -1) - (a.count ?? -1));
  return { name, any, desc, rows, every, always, dm: dmParts.join("\n\n").slice(0, 3000) };
}
function envHtml(round) {
  const envs = Object.entries(store.get("screen/env") || {}).filter(([k, e]) => e && k[0] !== "_" && typeof e === "object");
  if (!envs.length) return `<p class="note">No environment notes yet. Add one from your DM Notes to see its rundown here.</p>`;
  const open = openSet();
  return envs.map(([id, e]) => {
    const on = !!e.on, cnt = (store.get("screen/envCount/" + id) || {});
    const ev = toArr(e.every).map((x, k) => {
      const n = x.n, auto = n && round ? (round % n === 0 ? 0 : n - (round % n)) : null, hand = cnt[k];
      return `<li><b>${esc(x.name)}</b>${n ? ` <span class="chip ${auto === 0 ? "warnchip" : ""}">${auto === 0 ? "this round" : auto != null ? `in ${auto} round${auto === 1 ? "" : "s"}` : `every ${n} rounds`}</span>` : ""} <span class="tracker mini">count <button class="sm" data-ec="${esc(id)}" data-k="${k}" data-n="-1">-</button><b>${hand || 0}</b><button class="sm" data-ec="${esc(id)}" data-k="${k}" data-n="1">+</button></span> ${esc(x.text)}</li>`;
    }).join("");
    return `<div class="block env${on ? " on" : ""}"><div class="titlerow"><h3>${esc(e.name)}${e.any ? ` <span class="mini">(${esc(e.any)})</span>` : ""}</h3><div class="row"><label class="inline"><input type="checkbox" data-envon="${esc(id)}" ${on ? "checked" : ""}> In play</label><button class="linkish" data-envopen="${esc(id)}">${open.has("env" + id) || on ? "hide" : "show"}</button><button class="sm danger" data-envdel="${esc(id)}">Remove</button></div></div>
      ${open.has("env" + id) || on ? `${e.desc ? `<p class="mini"><i>${esc(e.desc)}</i></p>` : ""}
      <ul class="envlist">${toArr(e.rows).map(r => `<li><span class="chip">${r.count != null ? `${r.phase === "character" ? "" : "Ship "}${r.count}` : "?"}</span> <b>${esc(r.name)}</b>${r.when ? ` <span class="mini">(${esc(r.when)})</span>` : ""}: ${esc(r.text)}${toArr(r.subs).length ? `<ul>${r.subs.map(x => `<li class="mini">${esc(x)}</li>`).join("")}</ul>` : ""}</li>`).join("")}</ul>
      ${ev ? `<p class="sub3">Now and then</p><ul class="envlist">${ev}</ul>` : ""}
      ${toArr(e.always).length ? `<p class="sub3">Always</p><ul class="envlist">${e.always.map(x => `<li><b>${esc(x.name)}:</b> ${esc(x.text)}</li>`).join("")}</ul>` : ""}
      ${e.dm ? `<details><summary class="mini">Your hidden notes</summary><p class="mini" style="white-space:pre-wrap">${esc(e.dm)}</p></details>` : ""}` : ""}</div>`;
  }).join("");
}
function countersHtml() {
  const cs = Object.entries(store.get("screen/counters") || {}).filter(([k, c]) => c && k[0] !== "_" && typeof c === "object");
  return `<div class="row" style="margin-top:8px">${cs.map(([id, c]) => `<span class="tracker">${esc(c.name)} <button class="sm" data-ct="${esc(id)}" data-n="-1">-</button><b>${+c.n || 0}</b><button class="sm" data-ct="${esc(id)}" data-n="1">+</button><button class="linkish" data-ctdel="${esc(id)}" title="Remove">x</button></span>`).join("")}<button class="sm" id="ctAdd">A counter...</button></div>`;
}

/* ---------------- Initiative, as the Owlbear tracker keeps it ---------------- */
function initHtml() {
  const c = store.get("combat") || {}, order = toArr(c.order);
  if (!c.on || !order.length) return "";
  const row = o => `<li class="${o.cur ? "cur" : ""}${o.held ? " held" : ""}"><span class="chip">${o.i ?? "?"}</span> ${o.k === "wx" ? "&#9729; " : o.k === "ship" ? "&#9875; " : ""}${esc(o.n)}${o.held ? " <span class=\"mini\">(holding)</span>" : ""}${o.down ? " <span class=\"mini\">(down)</span>" : ""}</li>`;
  return `<div class="card"><div class="titlerow"><h3 class="sub3">Initiative: round ${+c.round || 1}, ${c.phase === "s" ? "the Ship Phase" : "the Character Phase"}</h3><button class="sm primary-sm" id="initNext">Next</button></div>
    <div class="initcols"><div><p class="mini">Characters</p><ol class="initlist">${order.filter(o => o.p !== "s").map(row).join("")}</ol></div><div><p class="mini">Ships</p><ol class="initlist">${order.filter(o => o.p === "s").map(row).join("") || `<li class="mini">No ships in the fight.</li>`}</ol></div></div>
    <p class="mini">Kept by the tracker in Owlbear; Next here moves it there too (the Keeper's Owlbear window must be open).</p></div>`;
}
/* Their stat blocks, right here: every card set out in the encounter or dealt to a token in the fight. */
let FOE_BLOCKS = "";
async function loadFoeBlocks(el) {
  try {
    const E = await import("./enemies.js"), deck = Object.fromEntries(E.enemies().map(c => [c.id, c]));
    const foes = Object.entries(store.get("screen/foes") || {}).filter(([k, f]) => f && k[0] !== "_" && typeof f === "object").map(([, f]) => f);
    const order = toArr((store.get("combat") || {}).on ? store.get("combat/order") : []).filter(o => o && o.card);
    const ids = [...new Set(foes.map(f => f.card).concat(order.map(o => o.card)))].filter(id => deck[id]);
    const open = openSet();
    const html = ids.map(id => { const c = deck[id], mine = foes.filter(f => f.card === id).map(f => `${esc(f.name)} ${+f.hp || 0}/${+f.max || 0}`).concat(order.filter(o => o.card === id).map(o => `${esc(o.n)}${o.hp != null ? ` ${o.hp}/${o.max}` : ""} (on the map)`));
      return `<details class="foeblock" data-fb="${esc(id)}" ${open.has("fb" + id) ? "" : "open"}><summary><b>${esc(c.name)}</b> <span class="mini">${mine.join(" &middot; ")}</span></summary>${E.blockHtml(c)}</details>`; }).join("");
    const out = html ? `<p class="sub3" style="margin-top:10px">Their stat blocks</p>${html}` : "";
    if (out !== FOE_BLOCKS) { FOE_BLOCKS = out; const box = el.querySelector("#foeBlocks"); if (box) { box.innerHTML = out; wireBlocks(box); } }
  } catch (e) { console.error(e); }
}
function wireBlocks(box) { box.querySelectorAll("details[data-fb]").forEach(d => d.addEventListener("toggle", () => { const s = openSet(), k = "fb" + d.dataset.fb; if (d.open) s.delete(k); else s.add(k); try { localStorage.setItem(OPEN_KEY, JSON.stringify([...s])); } catch (e) { } })); }
/* ---------------- The encounter: foes from the deck, for a fight without tokens ---------------- */
function foesHtml() {
  const fs = Object.entries(store.get("screen/foes") || {}).filter(([k, f]) => f && k[0] !== "_" && typeof f === "object");
  if (!fs.length) return `<p class="note">No foes set out. Add some from the deck, or link tokens to the deck in Owlbear.</p>`;
  const goneSay = { escaped: "escaped", lost: "body lost" };
  return `<div class="tablewrap"><table><thead><tr><th>Foe</th><th>HP</th><th>AC</th><th>Init</th><th>Pack</th><th></th></tr></thead><tbody>${fs.map(([id, f]) => `<tr class="${(+f.hp || 0) <= 0 || f.gone ? "down" : ""}"><td><input type="text" data-fname="${esc(id)}" value="${esc(f.name)}" style="width:12em" title="Rename"> <a class="mini" href="#/foes/${esc(f.card)}">card</a>${f.gone ? ` <span class="chip">${goneSay[f.gone] || f.gone}</span>` : f.searched ? ` <span class="chip">searched</span>` : ""}</td><td><span class="tracker"><input type="number" data-fhp="${esc(id)}" value="${+f.hp || 0}" style="width:64px"> / ${+f.max || 0}</span></td><td>${esc(f.ac ?? "-")}</td><td>${f.init != null ? f.init : "-"}</td>
    <td><a class="sm" href="#/inv/foe:${esc(id)}">${itemsAt("foe:" + id).length} thing${itemsAt("foe:" + id).length === 1 ? "" : "s"}</a></td>
    <td><div class="row">${f.gone ? "" : `<button class="sm" data-fgone="escaped" data-f="${esc(id)}" title="They got away, with whatever they carried">Escaped</button><button class="sm" data-fgone="lost" data-f="${esc(id)}" title="Over the side or burned: what they carried is lost">Body lost</button>`}<button class="sm danger" data-fdel="${esc(id)}">x</button></div></td></tr>`).join("")}</tbody></table></div>
    <div class="row"><a class="sm" href="#/inv/enc:pool">The encounter's spoils (${itemsAt("enc:pool").length})</a><button class="sm primary-sm" id="foeSearch" title="Everything the fallen carried, and the spoils, into one loot pile the players can see">Search the bodies...</button></div>
    <div class="row"><button class="sm" id="foeRoll">Roll their initiative</button><button class="sm danger" id="foeClear">Clear the encounter</button></div>`;
}
/* ---------------- Loot piles ---------------- */
function pilesHtml() {
  const ps = Object.entries(store.get("piles") || {}).filter(([k, p]) => p && k[0] !== "_" && typeof p === "object" && !p.gone);
  if (!ps.length) return `<p class="note">No loot piles.</p>`;
  return `<div class="dlist">${ps.map(([id, p]) => { const n = store.all("items").filter(i => i.at === "pile:" + id).length; return `<div class="drow"><div class="row" style="justify-content:space-between"><span><a href="#/inv/pile:${esc(id)}"><b>${esc(p.name)}</b></a> <span class="tag">${n} item${n === 1 ? "" : "s"}${p.place ? " &middot; " + esc((place(p.place) || {}).name || "") : ""}</span></span><span class="row"><label class="inline"><input type="checkbox" data-reveal="${esc(id)}" ${p.revealed ? "checked" : ""}> Revealed</label><a class="sm" href="#/inv/pile:${esc(id)}">Fill or hand out</a></span></div></div>`; }).join("")}</div>`;
}

/* ---------------- Reference ---------------- */
const REF = [
  ["Conditions", [
    ["Blinded", "Can't see; fails checks that need sight. Attacks against it have advantage, its attacks have disadvantage."],
    ["Charmed", "Can't attack the charmer or target them with harmful effects. The charmer has advantage on social checks with it."],
    ["Deafened", "Can't hear; fails checks that need hearing."],
    ["Frightened", "Disadvantage on checks and attacks while the source is in sight. Can't willingly move closer to it."],
    ["Grappled", "Speed 0. Ends if the grappler is incapacitated or it's moved out of reach."],
    ["Incapacitated", "No actions or reactions."],
    ["Invisible", "Can't be seen without magic or a special sense; heavily obscured for hiding. Its attacks have advantage, attacks against it disadvantage."],
    ["Paralyzed", "Incapacitated, can't move or speak. Fails Str and Dex saves. Attacks against it have advantage; a hit from within 5 ft is a critical hit."],
    ["Petrified", "Turned to stone: incapacitated, unaware, resists all damage, immune to poison and disease. Fails Str and Dex saves; attacks against it have advantage."],
    ["Poisoned", "Disadvantage on attack rolls and ability checks."],
    ["Prone", "Can only crawl; standing costs half its speed. Disadvantage on its attacks. Attacks from within 5 ft have advantage, from farther disadvantage."],
    ["Restrained", "Speed 0. Its attacks have disadvantage, attacks against it advantage. Disadvantage on Dex saves."],
    ["Stunned", "Incapacitated, can't move, speaks falteringly. Fails Str and Dex saves; attacks against it have advantage."],
    ["Unconscious", "Incapacitated, drops what it holds, falls prone. Fails Str and Dex saves. Attacks have advantage; a hit from within 5 ft is a critical hit."]]],
  ["Exhaustion", [["1", "Disadvantage on ability checks."], ["2", "Speed halved."], ["3", "Disadvantage on attack rolls and saving throws."], ["4", "Hit point maximum halved."], ["5", "Speed reduced to 0."], ["6", "Death."], ["", "The effects stack. A long rest with food and drink removes one level."]]],
  ["Cover", [["Half", "+2 to AC and Dex saves (a low wall, a creature, a ship's rail)."], ["Three-quarters", "+5 to AC and Dex saves (a portcullis, an arrow slit, a thick mast)."], ["Total", "Can't be targeted directly."]]],
  ["Typical DCs", [["Very easy", "5"], ["Easy", "10"], ["Medium", "15"], ["Hard", "20"], ["Very hard", "25"], ["Nearly impossible", "30"]]],
  ["Objects", [["AC by material", "Cloth, paper, rope 11; crystal, glass, ice 13; wood, bone 15; stone 17; iron, steel 19; mithral 21; adamantine 23."], ["HP (fragile / resilient)", "Tiny 2 (1d4) / 5 (2d4); Small 3 (1d6) / 10 (3d6); Medium 4 (1d8) / 18 (4d8); Large 5 (1d10) / 27 (5d10)."]]],
  ["Improvised Damage", [["1d10", "Burned by coals, hit by a falling bookcase, pricked by a poison needle."], ["2d10", "Struck by lightning, stumbling into a fire pit."], ["4d10", "Hit by falling rubble in a collapsing tunnel, a vat of acid."], ["10d10", "Crushed by walls, whirling steel blades, wading through lava."], ["18d10", "Submerged in lava, hit by a crashing flying fortress."], ["24d10", "Tumbling into a vortex of fire, crushed by a godlike creature."]]],
  ["Falling and Breath", [["Falling", "1d6 bludgeoning per 10 ft fallen, to 20d6. Lands prone unless it avoids the damage."], ["Holding breath", "1 + Con modifier minutes (at least 30 seconds)."], ["Suffocating", "Then Con modifier rounds (at least 1); at the start of the next turn it drops to 0 HP and is dying."]]],
  ["Travel Pace", [["Fast", "400 ft a minute, 4 miles an hour, 30 miles a day. -5 to passive Perception."], ["Normal", "300 ft a minute, 3 miles an hour, 24 miles a day."], ["Slow", "200 ft a minute, 2 miles an hour, 18 miles a day. Able to use Stealth."], ["Forced march", "Past 8 hours, each extra hour: Con save DC 10 + 1 per extra hour, or a level of exhaustion."]]],
  ["Light and Vision", [["Bright light", "Normal sight."], ["Dim light", "Lightly obscured: disadvantage on Wisdom (Perception) checks that rely on sight."], ["Darkness", "Heavily obscured: effectively blinded. Darkvision sees darkness as dim light, in shades of grey."]]],
  ["Ship Rules", [
    ["The round", "Character Phase first (everyone takes a turn, mostly Crew Actions), then the Ship Phase (ships act by their initiative)."],
    ["Sail", "DC 10 Str (Water Vehicles). A pass gives a Speed Unit of movement, a fail half of one. Crew Bonus: +1 to the check and +1 Speed Unit (+1/2 on a fail) per point."],
    ["Helm", "Needed for a Helmsman Required ship to turn. Independent Propulsion gives its base speed with someone at the helm."],
    ["Operate", "Adds one attack with a loaded ship weapon to the Ship Phase pool. Crew Bonus fires that many identical weapons, half their dice added on a hit."],
    ["Command", "DC 10 Cha: +2 to the ship's initiative this round (+1 per Crew Bonus point). Successes stack; resets each round."],
    ["Repair", "Not a Crew Action. DC 10 Str or Int: spend a Hull Die and 1 repair stores, roll it, add to Hull Points."],
    ["Hull Points", "Below half: max speed halved. At 0 the ship is sinking: Speed Unit 0, Crew Actions at disadvantage, attacks against it at advantage, 1/10 of max HP each turn. At negative half it goes under."],
    ["Crew Bonus", "NPC crew folded in, divided by the PCs; leftovers act on their own. Only PCs gain it; crew over the ship's maximum and incapacitated crew don't count."]]],
];
function refHtml() {
  const open = openSet();
  return REF.map(([h, rows], i) => `<details class="ref" ${open.has("ref" + i) ? "open" : ""} data-ref="${i}"><summary><b>${esc(h)}</b></summary><table class="reftable">${rows.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}</table></details>`).join("");
}

/* ---------------- Damage, healing, areas and saves ---------------- */
const pickedSheets = el => [...el.querySelectorAll(".pick:checked")].map(c => c.value);
const pickedCards = el => [...el.querySelectorAll(".cpick:checked")].map(c => c.value);
function targetsHtml(ss, cards, sel) {
  return `<div class="choices">${ss.map(s => `<label class="inline"><input type="checkbox" name="t" value="pc:${esc(s.id)}" ${sel.includes("pc:" + s.id) ? "checked" : ""}> ${esc(s.name)}</label>`).join("")}${cards.map(c => `<label class="inline"><input type="checkbox" name="t" value="card:${esc(c.id)}" ${sel.includes("card:" + c.id) ? "checked" : ""}> ${esc(c.name)}</label>`).join("")}</div>`;
}
const amountOf = v => { const t = String(v || "").trim(); if (/^\d+$/.test(t)) return +t; if (/^\d*d\d+([+-]\d+)?$/i.test(t)) return roll(t).total; return 0; };
/* Damage (temp hit points first) to sheets and cards; a concentrating PC gets the alert. */
async function applyHp(list, sign, why) {
  const u = {}, lines = [];
  for (const { key, n } of list) {
    if (!n) continue;
    const [t, id] = key.split(":");
    if (t === "pc") {
      const s = sheetOf(id); if (!s) continue;
      if (sign > 0) { u["sheets/" + id + "/hp"] = Math.min(+s.hpMax || 0, (+s.hp || 0) + n); if ((+s.hp || 0) <= 0) u["sheets/" + id + "/death"] = null; lines.push(`${s.name} +${n}`); continue; }
      let a = n, tmp = +s.temp || 0; const ft = Math.min(tmp, a); tmp -= ft; a -= ft;
      const hp = Math.max(0, (+s.hp || 0) - a); u["sheets/" + id + "/temp"] = tmp; u["sheets/" + id + "/hp"] = hp;
      if (s.conc) u["sheets/" + id + "/concAlert"] = { dc: Math.max(10, Math.floor(n / 2)), spell: s.conc, dmg: n, at: Date.now() };
      lines.push(`${s.name} -${n}${hp === 0 && (+s.hp || 0) > 0 ? " (down)" : ""}${s.conc ? ` (concentration DC ${Math.max(10, Math.floor(n / 2))})` : ""}`);
    } else {
      const c = store.get("cards/" + id); if (!c) continue;
      if (sign > 0) { u["cards/" + id + "/hp"] = Math.min(+c.hpMax || 0, (+c.hp || 0) + n); lines.push(`${c.name} +${n}`); continue; }
      let a = n, tmp = +c.temp || 0; const ft = Math.min(tmp, a); tmp -= ft; a -= ft;
      const hp = Math.max(0, (+c.hp || 0) - a); u["cards/" + id + "/temp"] = tmp; u["cards/" + id + "/hp"] = hp;
      lines.push(`${c.name} -${n}${hp === 0 && (+c.hp || 0) > 0 ? " (down)" : ""}`);
    }
  }
  if (!Object.keys(u).length) return;
  await store.commit(u, { label: sign > 0 ? "healing" : "damage", log: { kind: "hp", text: `${why ? why + ": " : ""}${lines.join(", ")}.`, bad: sign < 0 || undefined } });
  const conc = lines.filter(l => /concentration DC/.test(l));
  if (conc.length) tell("Concentration", `<p>${conc.map(esc).join("<br>")}</p><p class="mini">The pop-up also shows on their sheets and on any device logging as them.</p>`, "Noted");
}
function hurtDialog(el, ss, cards) {
  const sel = pickedSheets(el).map(i => "pc:" + i).concat(pickedCards(el).map(i => "card:" + i));
  ask(`<h2>Damage or Heal</h2>${targetsHtml(ss, cards, sel)}<div class="grid"><label>Amount</label><input type="text" name="n" placeholder="12 or 3d6" required><label>Which</label><select name="w"><option value="-1">Damage</option><option value="1">Healing</option></select><label>What did it</label><input type="text" name="why" placeholder="optional"></div>`, fd => {
    const ts = fd.getAll("t"); if (!ts.length) return toast("Tick who's hit.");
    const n = amountOf(fd.get("n")); if (!n) return toast("An amount, like 12 or 3d6.");
    applyHp(ts.map(key => ({ key, n })), +fd.get("w"), String(fd.get("why") || "").trim());
  }, "Apply");
}
/* An area or a save: one amount, then pass, fail or roll for each. Half on a pass if it says so. */
function cardSave(c, a) {
  const m = String(c.saves || "").match(new RegExp("\\b" + a + "[a-z]*\\s*([+-]\\d+)", "i"));
  return m ? +m[1] : Math.floor(((+(c.scores || {})[a] || 10) - 10) / 2);
}
function areaDialog(el, ss, cards) {
  const sel = pickedSheets(el).map(i => "pc:" + i).concat(pickedCards(el).map(i => "card:" + i));
  ask(`<h2>An Area or a Save</h2>${targetsHtml(ss, cards, sel)}<div class="grid">
    <label>Damage</label><input type="text" name="n" placeholder="28 or 8d6 (empty: a save only)"><label>Type</label><input type="text" name="type" placeholder="fire">
    <label>Needs a save</label><span class="row"><input type="checkbox" name="sv" checked><select name="ab">${ABIL.map(a => `<option value="${a}" ${a === "dex" ? "selected" : ""}>${ABIL_NAME[a]}</option>`).join("")}</select> DC <input type="number" name="dc" value="15" style="width:64px"></span>
    <label>On a pass</label><select name="half"><option value="half">Half damage</option><option value="none">No damage</option><option value="full">Full damage (a rider only)</option></select>
    <label>What did it</label><input type="text" name="why" placeholder="the fire bomb"></div>`, fd => {
    const ts = fd.getAll("t"); if (!ts.length) return toast("Tick who's caught in it.");
    const n = amountOf(fd.get("n")), why = String(fd.get("why") || "").trim() || "an area", type = String(fd.get("type") || "").trim();
    if (!fd.get("sv")) return applyHp(ts.map(key => ({ key, n })), -1, why);
    saveRound(ts, { n, ab: fd.get("ab"), dc: +fd.get("dc") || 10, half: fd.get("half"), why: why + (type ? ` (${type})` : "") });
  }, "Next");
}
function saveRound(ts, o) {
  const st = {}; // key -> "p" | "f" | roll
  const nameOf = k => { const [t, id] = k.split(":"); return t === "pc" ? (sheetOf(id) || {}).name : (store.get("cards/" + id) || {}).name; };
  const bonusOf = k => { const [t, id] = k.split(":"); return t === "pc" ? saveBonus(sheetOf(id), o.ab) : cardSave(store.get("cards/" + id) || {}, o.ab); };
  const draw = () => `<h2>${esc(ABIL_NAME[o.ab])} Save, DC ${o.dc}</h2><p class="sub">${esc(o.why)}${o.n ? `: ${o.n} damage, ${o.half === "half" ? "half" : o.half === "none" ? "none" : "all of it"} on a pass` : ""}.</p>
    <div class="dlist">${ts.map(k => { const x = st[k]; return `<div class="drow"><div class="row" style="justify-content:space-between"><span><b>${esc(nameOf(k))}</b> <span class="mini">${sgn(bonusOf(k))}</span> ${x ? `<span class="chip ${x.pass ? "good" : "bad"}">${x.pass ? "passed" : "failed"}${x.roll ? " " + x.roll : ""}</span>` : ""}</span><span class="row"><button type="submit" class="sm" value="x-p-${esc(k)}">Pass</button><button type="submit" class="sm" value="x-f-${esc(k)}">Fail</button><button type="submit" class="sm" value="x-r-${esc(k)}">Roll</button></span></div></div>`; }).join("")}</div>
    <div class="row"><button type="submit" class="sm" value="x-rall">Roll for everyone not marked</button></div>`;
  const open = () => {
    const h = ask(draw(), () => {
      const left = ts.filter(k => !st[k]); if (left.length) { toast(`${left.length} not marked yet.`); return setTimeout(open, 10); }
      const list = ts.map(k => ({ key: k, n: st[k].pass ? (o.half === "half" ? Math.floor(o.n / 2) : o.half === "none" ? 0 : o.n) : o.n }));
      const summary = ts.map(k => `${nameOf(k)} ${st[k].pass ? "passed" : "failed"}${st[k].roll ? " (" + st[k].roll + ")" : ""}`).join(", ");
      if (o.n) applyHp(list, -1, `${o.why}, ${ABIL_NAME[o.ab]} DC ${o.dc}: ${summary}`);
      else store.commit({}, { label: "a save", log: { kind: "save", text: `${o.why}, ${ABIL_NAME[o.ab]} save DC ${o.dc}: ${summary}.` } });
    }, "Apply", { wide: true });
    h.pop.addEventListener("click", ev => {
      const b = ev.target.closest("button[value^='x-']"); if (!b) return; ev.preventDefault();
      const v = b.value.slice(2);
      const rollOne = k => { const r = rnd(20) + bonusOf(k); st[k] = { pass: r >= o.dc, roll: r }; };
      if (v === "rall") ts.filter(k => !st[k]).forEach(rollOne);
      else { const kind = v[0], k = v.slice(2); if (kind === "p") st[k] = { pass: true }; else if (kind === "f") st[k] = { pass: false }; else rollOne(k); }
      h.close(); open();
    });
  };
  open();
}

/* ---------------- Group checks, coin, rests ---------------- */
function groupDialog(ss) {
  ask(`<h2>Group Check</h2><div class="grid"><label>Check</label><select name="k"><optgroup label="Skills">${SKILLS.map(([k, , n]) => `<option value="sk:${k}">${esc(n)}</option>`).join("")}</optgroup><optgroup label="Saves">${ABIL.map(a => `<option value="sv:${a}">${ABIL_NAME[a]} save</option>`).join("")}</optgroup><optgroup label="Abilities">${ABIL.map(a => `<option value="ab:${a}">${ABIL_NAME[a]}</option>`).join("")}</optgroup><option value="init">Initiative</option></select></div>`, fd => {
    const [t, k] = String(fd.get("k")).split(":");
    const rows = ss.map(s => { const b = t === "sk" ? skillBonus(s, k) : t === "sv" ? saveBonus(s, k) : t === "ab" ? mod((s.scores || {})[k]) : initiative(s); return [s, b, t === "sk" && /perception|insight|investigation/.test(k) ? passive(s, k) : null]; }).sort((a, b) => b[1] - a[1]);
    const nm = t === "sk" ? (SKILLS.find(x => x[0] === k) || [])[2] : t === "sv" ? ABIL_NAME[k] + " save" : t === "ab" ? ABIL_NAME[k] : "Initiative";
    tell(nm, `<table class="reftable">${rows.map(([s, b, p]) => `<tr><td><b>${esc(s.name)}</b></td><td>${sgn(b)}</td><td class="mini">${p != null ? "passive " + p : ""}</td></tr>`).join("")}</table><p class="mini">Highest first. Half or more passing makes a group check pass.</p>`, "Done");
  }, "Show");
}
function coinDialog(ss) {
  ask(`<h2>Give Coin</h2><p class="sub">New coin into their purses (loot, pay, a reward).</p><div class="grid"><label>How</label><select name="how"><option value="even">Split a total evenly</option><option value="each">The same to each</option><option value="custom">Custom amounts</option></select><label>Amount (SH)</label><input type="number" name="a" min="0" value="0"><label>Why</label><input type="text" name="why" placeholder="the captain's strongbox"></div>
    <div class="choices">${ss.map(s => `<label class="inline"><input type="checkbox" name="who" value="${esc(s.id)}" checked> ${esc(s.name)} <input type="number" name="c-${esc(s.id)}" placeholder="custom" style="width:90px"></label>`).join("")}</div><p class="note">Anything an even split can't divide goes to the Party Chest.</p>`, async fd => {
    const who = fd.getAll("who"), how = fd.get("how"), a = Math.max(0, parseInt(fd.get("a")) || 0), why = String(fd.get("why") || "").trim() || "from the Keeper";
    if (!who.length) return toast("Tick who gets it.");
    let shares = {}, left = 0;
    if (how === "custom") for (const id of who) shares[id] = Math.max(0, parseInt(fd.get("c-" + id)) || 0);
    else if (how === "each") for (const id of who) shares[id] = a;
    else { const s = C.splitEven(a, who.length); for (const id of who) shares[id] = s.each; left = s.left; }
    for (const id of who) if (shares[id]) await addCoins("pc-" + id, C.standard(shares[id]), why);
    if (left) await addCoins("party", C.standard(left), why + " (what didn't split)");
  }, "Give");
}
function shortRestPick(ss) {
  const pls = places().filter(p => peopleAt(p.id).some(x => x.link && x.link.type === "pc"));
  if (!pls.length) return toast("No one is anywhere to rest.");
  ask(`<h2>Short Rest</h2><div class="grid"><label>Where</label><select name="p">${pls.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></div><p class="note">Dawn already gives the night's short rest. This one is for a rest in the middle of the day.</p>`, fd => {
    const pid = fd.get("p"), rows = peopleAt(pid).filter(p => p.link && p.link.type === "pc").map(p => ({ p, s: sheetOf(p.link.id) })).filter(x => x.s);
    shortRestDialog(rows, (place(pid) || {}).name || "");
  }, "Rest");
}

/* ---------------- Wiring ---------------- */
function wire(el, ss, cards, ships) {
  // Water: rain on the guns, a soaking for those who went in, a struck hold, and clothes for all
  const pickPcs = (title, note, go, only) => ask(`<h2>${esc(title)}</h2><p class="sub">${esc(note)}</p><div class="choices">${ss.map(x => `<label class="inline"><input type="checkbox" name="who" value="${esc(x.id)}" ${!only || only.includes(x.id) ? "checked" : ""}> ${esc(x.name)}</label>`).join("")}</div>`, fd => { const who = fd.getAll("who"); if (!who.length) return toast("Pick who."); go(who); }, title.replace(/\.+$/, ""));
  $("wxRain").onclick = () => pickPcs("Rain and Spray", "What they wear and carry gets wet until it dries, unless their outermost layer is waterproof; the backpack too, unless things are in a water-resistant or waterproof container. Guns without sure-fire can't fire. Nothing is ruined.", who => soakPeople(who, "spray"));
  $("wxHeavy").onclick = () => pickPcs("Heavy Rain", "As rain and spray, but it soaks through: anything that would be ruined is.", who => soakPeople(who, "heavy"));
  $("wxSoak").onclick = () => pickPcs("Went Under", "Overboard or swimming: everything they carry that isn't in a waterproof container takes what a soaking does to it. Waterproof clothing doesn't help.", who => soakPeople(who, "under"));
  // The weather for each ship and port; rain asks whether to soak those on deck
  // Everywhere at once
  el.querySelectorAll("[data-wa]").forEach(c => c.onchange = async () => {
    const k = c.dataset.wa, v = c.value; if (!v) return;
    const u = {}; for (const p of places()) { u["places/" + p.id + "/wx/" + k] = v; if (k === "wind" && p.kind === "ship") u["rounds/" + p.id + "/wind"] = v; }
    await store.commit(u, { undo: false, label: "the weather everywhere" });
    if ((k === "sky" && v === "rain") || (k === "lvl" && places().some(p => wxOf(p.id).sky === "rain"))) {
      const who = [...new Set(places().filter(p => wxOf(p.id).sky === "rain").flatMap(p => pcsAt(p.id)))]; if (!who.length) return;
      const heavy = places().some(p => wxOf(p.id).sky === "rain" && wxOf(p.id).lvl === "heavy");
      if (rainAsking) closeAll(); rainAsking = true;
      confirmBox(heavy ? "Heavy Rain Everywhere" : "Rain Everywhere", `Soak everyone out in it? ${heavy ? "Heavy rain ruins what would be ruined." : "Rain only makes things wet until they dry."} You can untick anyone sheltering below on the next step.`, "Soak them",
        () => { rainAsking = false; pickPcs(heavy ? "Heavy Rain" : "Rain and Spray", "Those out in it.", ids => soakPeople(ids, heavy ? "heavy" : "spray"), who); }, { onCancel: () => { rainAsking = false; } });
    }
  });
  el.querySelectorAll("[data-wxp]").forEach(tr => {
    const pid = tr.dataset.wxp;
    const ft = tr.querySelector("[data-wft]"), wr = tr.querySelector("[data-wroll]");
    if (ft) ft.onchange = () => store.commit({ ["rounds/" + pid + "/windFt"]: Math.max(0, parseInt(ft.value) || 0), ["rounds/" + pid + "/windFor"]: wxOf(pid).wind }, { undo: false, label: "the wind's speed" });
    if (wr) wr.onclick = () => { const w = wxOf(pid).wind, n = rollWindSpeed(w); store.commit({ ["rounds/" + pid + "/windFt"]: n, ["rounds/" + pid + "/windFor"]: w }, { undo: false, label: "the wind's speed" }); toast(`The wind blows at ${n} ft.`); };
    tr.querySelectorAll("[data-w]").forEach(c => c.onchange = async () => {
      const k = c.dataset.w, v = c.type === "checkbox" ? (c.checked || null) : c.value, u = { ["places/" + pid + "/wx/" + k]: v };
      if (k === "wind" && (place(pid) || {}).kind === "ship") u["rounds/" + pid + "/wind"] = v;
      await store.commit(u, { undo: false, label: "the weather" });
      const w = wxOf(pid);
      if ((k === "sky" || k === "lvl") && w.sky === "rain") {
        const who = pcsAt(pid); if (!who.length) return;
        const heavy = w.lvl === "heavy";
        if (rainAsking) closeAll();   // one question at a time: the latest weather's
        rainAsking = true;
        confirmBox(`${heavy ? "Heavy Rain" : "Rain"} at ${(place(pid) || {}).name || ""}`, `Soak everyone out in it? ${heavy ? "Heavy rain ruins what would be ruined." : "Rain only makes things wet until they dry."} You can untick anyone sheltering below on the next step.`, "Soak them",
          () => { rainAsking = false; pickPcs(heavy ? "Heavy Rain" : "Rain and Spray", "Those out in it.", ids => soakPeople(ids, heavy ? "heavy" : "spray"), who); }, { onCancel: () => { rainAsking = false; } });
      }
    });
    tr.querySelectorAll("[data-chest]").forEach(b => b.onclick = () => {
      const kind = b.dataset.chest, who = pcsAt(pid), name = (place(pid) || {}).name || "";
      const level = kind === "swamped" || kind === "swept" ? "under" : "spray";
      const say2 = { struck: `The hull of ${name} is struck: every lot of provisions steps down one die, and stowed gear aboard counts as caught in rain and spray.`, swamped: `${name} is swamped: stowed gear aboard goes under. Only waterproof containers keep things dry.`, flooded: `Water gets in at ${name}: stowed gear here counts as caught in rain and spray.`, swept: `A great wave sweeps through ${name}: stowed gear here goes under.` }[kind];
      confirmBox({ struck: "The Hull Is Struck", swamped: "Swamped", flooded: "Flooded", swept: "Swept Away" }[kind], say2, "So it is", async () => {
        if (kind === "struck" && store.get("holds/" + pid)) { const L = await import("./larder.js"); await L.strikeHold(pid); }
        if (who.length) await soakPeople(who, level, true); else toast("No one has gear stowed there.");
      });
    });
  });
  $("wxClothes").onclick = () => confirmBox("Clothes for Everyone?", "Every character wearing no clothes gets a set of common clothes, put on.", "Dress them", () => clothesForAll());
  if ($("wxStruck")) $("wxStruck").onclick = () => { const hs = places().filter(p => (p.kind === "ship" || p.kind === "store") && store.get("holds/" + p.id)); if (!hs.length) return toast("No ship or storehouse keeps a hold."); ask(`<h2>The Hold Is Struck</h2><p class="sub">Every lot of provisions steps down one die, and charcoal not wrapped in oilskin is soaked.</p><div class="grid"><label>Which hold</label><select name="p">${hs.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></div>`, async fd => { const L = await import("./larder.js"); const r = await L.strikeHold(fd.get("p")); toast(r && r.committed ? "The hold is struck." : "Nothing there to spoil."); }, "Alas, it is"); };
  const R = k => $(k);
  R("dawnAll").onclick = () => dawnDialog();
  el.querySelectorAll("[data-dawn]").forEach(b => b.onclick = () => dawnDialog(b.dataset.dawn));
  R("rdUp").onclick = () => store.commit({ "combat/round": (+store.get("combat/round") || 0) + 1 }, { undo: false, label: "the round" });
  R("rdDown").onclick = () => store.commit({ "combat/round": Math.max(0, (+store.get("combat/round") || 0) - 1) }, { undo: false, label: "the round" });
  R("rdEnd").onclick = () => confirmBox("End the Fight?", "The round count goes back to nothing.", "End it", () => store.commit({ "combat/round": null, "combat/on": null, "combat/order": null, "screen/envCount": null }, { label: "the fight ends", log: { kind: "fight", text: `The fight is over after ${+store.get("combat/round") || 0} round${(+store.get("combat/round") || 0) === 1 ? "" : "s"}.` } }));
  R("hurt").onclick = () => hurtDialog(el, ss, cards);
  R("area").onclick = () => areaDialog(el, ss, cards);
  R("group").onclick = () => groupDialog(ss);
  R("coin").onclick = () => coinDialog(ss);
  R("shortRest").onclick = () => shortRestPick(ss);
  R("refresh").onclick = () => { const ids = pickedSheets(el); if (!ids.length) return toast("Tick who's refreshed in the party table."); keeperRefresh(ids); };
  if (R("pickAll")) R("pickAll").onchange = e => el.querySelectorAll(".pick").forEach(c => c.checked = e.target.checked);
  if (R("cpickAll")) R("cpickAll").onchange = e => el.querySelectorAll(".cpick").forEach(c => c.checked = e.target.checked);
  el.querySelectorAll("[data-insp]").forEach(b => b.onclick = () => {
    const s = sheetOf(b.dataset.insp), n = +b.dataset.n, mx = ruleNum("inspiration", "max", 5), v = Math.max(0, Math.min(mx, (+s.insp || 0) + n));
    if (v === (+s.insp || 0)) return toast(n > 0 ? `${s.name} holds the most already.` : "None to spend.");
    store.commit({ ["sheets/" + s.id + "/insp"]: v }, { label: n > 0 ? "awarding Inspiration" : "spending Inspiration", log: n > 0 ? { kind: "insp", text: say("sheet.inspAward", { name: s.name }) } : null });
  });
  el.querySelectorAll("[data-knote]").forEach(t => t.onchange = () => store.commit({ ["sheets/" + t.dataset.knote + "/kNote"]: t.value.trim() || null }, { undo: false, label: "a Keeper's note" }));
  // weather for every ship
  if (R("wxWind")) R("wxWind").onchange = e => { const u = {}; for (const s of ships) { u["rounds/" + s.id + "/wind"] = e.target.value; u["places/" + s.id + "/wx/wind"] = e.target.value; } store.commit(u, { undo: false, label: "the wind" }); };
  el.querySelectorAll("[data-wx]").forEach(c => c.onchange = () => { const u = {}, k = c.dataset.wx.replace(/[.#$\[\]/]/g, "_"); for (const s of ships) u["rounds/" + s.id + "/ticks/" + k] = c.checked; store.commit(u, { undo: false, label: "the weather" }); });
  // environment notes
  R("envAdd").onclick = () => { const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".md,text/markdown,text/plain"; inp.onchange = async () => { const f = inp.files[0]; if (!f) return; const e = parseEnvNote(await f.text(), f.name); if (!e.rows.length && !e.always.length && !e.every.length) return toast("That note has no Active, Dynamic or Constant elements to read."); await store.commit({ ["screen/env/" + uid("w")]: e }, { label: "an environment note" }); toast(`${e.name}: ${e.rows.length} on the clock, ${e.every.length} now and then, ${e.always.length} always.`); }; inp.click(); };
  el.querySelectorAll("[data-envon]").forEach(c => c.onchange = () => store.commit({ ["screen/env/" + c.dataset.envon + "/on"]: c.checked }, { undo: false, label: "weather in play" }));
  el.querySelectorAll("[data-envopen]").forEach(b => b.onclick = () => { toggleOpen("env" + b.dataset.envopen); screenPage(el); });
  el.querySelectorAll("[data-envdel]").forEach(b => b.onclick = () => confirmBox("Remove This Note?", "Its rundown leaves the screen. The note in your vault is untouched.", "Remove", () => store.commit({ ["screen/env/" + b.dataset.envdel]: null, ["screen/envCount/" + b.dataset.envdel]: null }, { label: "removing an environment note" })));
  el.querySelectorAll("[data-ec]").forEach(b => b.onclick = () => { const P = "screen/envCount/" + b.dataset.ec + "/" + b.dataset.k; store.commit({ [P]: Math.max(0, (+store.get(P) || 0) + +b.dataset.n) }, { undo: false, label: "a count" }); });
  R("ctAdd").onclick = () => ask(`<h2>A Counter</h2><div class="grid"><label>For</label><input type="text" name="n" placeholder="Kraken surfaces" required><label>Starts at</label><input type="number" name="v" value="0"></div>`, fd => store.commit({ ["screen/counters/" + uid("k")]: { name: String(fd.get("n")).trim(), n: parseInt(fd.get("v")) || 0 } }, { undo: false, label: "a counter" }), "Add");
  el.querySelectorAll("[data-ct]").forEach(b => b.onclick = () => { const P = "screen/counters/" + b.dataset.ct + "/n"; store.commit({ [P]: (+store.get(P) || 0) + +b.dataset.n }, { undo: false, label: "a count" }); });
  el.querySelectorAll("[data-ctdel]").forEach(b => b.onclick = () => store.commit({ ["screen/counters/" + b.dataset.ctdel]: null }, { undo: false, label: "removing a counter" }));
  // loot piles
  R("pileNew").onclick = () => ask(`<h2>A Loot Pile</h2><p class="sub">Hidden from the players until you tick Revealed.</p><div class="grid"><label>Name</label><input type="text" name="n" placeholder="Captain's cabin" required><label>At</label><select name="p">${places().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}<option value="">Somewhere else</option></select></div>`, async fd => {
    const id = uid("l"); await store.commit({ ["piles/" + id]: { name: String(fd.get("n")).trim(), place: fd.get("p") || null, revealed: false } }, { label: "making a loot pile", log: { kind: "pile", keeperOnly: true, text: say("inv.pileMade", { pile: fd.get("n") }) } });
  }, "Make it");
  el.querySelectorAll("[data-reveal]").forEach(c => c.onchange = () => { const p = store.get("piles/" + c.dataset.reveal) || {}; store.commit({ ["piles/" + c.dataset.reveal + "/revealed"]: c.checked }, { label: "revealing loot", log: c.checked ? { kind: "pile", text: say("inv.pileOpen", { pile: p.name }), place: p.place } : null }); });
  el.querySelectorAll("details[data-ref]").forEach(d => d.addEventListener("toggle", () => { const s = openSet(), k = "ref" + d.dataset.ref; if (d.open) s.add(k); else s.delete(k); try { localStorage.setItem(OPEN_KEY, JSON.stringify([...s])); } catch (e) { } }));
  // initiative mirror and the encounter
  if (R("initNext")) R("initNext").onclick = () => store.commit({ "combat/req": { next: Date.now() } }, { undo: false, label: "next in the order" });
  R("foeAdd").onclick = async () => {
    const E = await import("./enemies.js"), cs = E.enemies(); if (!cs.length) return toast("The deck is empty. Draw up a card first.");
    ask(`<h2>Set Out Foes</h2><div class="grid"><label>Card</label><select name="c">${cs.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select><label>How many</label><input type="number" name="n" min="1" max="30" value="1"><label>Hit points</label><select name="hp"><option value="fixed">The card's</option><option value="roll">Rolled from its dice</option></select></div>`, fd => {
      const c = cs.find(x => x.id === fd.get("c")), n = Math.max(1, Math.min(30, parseInt(fd.get("n")) || 1)), have = Object.values(store.get("screen/foes") || {}).filter(f => f && f.card === c.id).length, u = {};
      for (let i = 0; i < n; i++) { const hp = fd.get("hp") === "roll" && c.hpDice ? roll(c.hpDice).total : (+c.hp || 1); const fid = uid("e"); u["screen/foes/" + fid] = { card: c.id, name: `${c.name} ${have + i + 1}`, hp, max: hp, ac: c.ac ?? null, bonus: +c.init || 0 }; packFor(fid, c, u); }
      store.commit(u, { label: "setting out foes" });
    }, "Set them out");
  };
  el.querySelectorAll("[data-fhp]").forEach(i => i.onchange = () => store.commit({ ["screen/foes/" + i.dataset.fhp + "/hp"]: parseInt(i.value) || 0 }, { undo: false, label: "a foe's hit points" }));
  const dropPack = (fid, u) => { for (const i of itemsAt("foe:" + fid)) u["items/" + i.id] = null; return u; };
  el.querySelectorAll("[data-fdel]").forEach(b => b.onclick = () => store.commit(dropPack(b.dataset.fdel, { ["screen/foes/" + b.dataset.fdel]: null }), { label: "a foe gone" }));
  el.querySelectorAll("[data-fname]").forEach(i => i.onchange = () => store.commit({ ["screen/foes/" + i.dataset.fname + "/name"]: i.value.trim() || "Foe" }, { undo: false, label: "renaming a foe" }));
  el.querySelectorAll("[data-fgone]").forEach(b => b.onclick = () => { const fid = b.dataset.f, f = store.get("screen/foes/" + fid) || {}; confirmBox(b.dataset.fgone === "escaped" ? "Escaped?" : "Body Lost?", `${f.name}${b.dataset.fgone === "escaped" ? " gets away" : "'s body is lost"}, and what ${b.dataset.fgone === "escaped" ? "they" : "it"} carried goes too.`, "So it is", () => store.commit(dropPack(fid, { ["screen/foes/" + fid + "/gone"]: b.dataset.fgone }), { label: "a foe gone" })); });
  if (R("foeSearch")) R("foeSearch").onclick = () => ask(`<h2>Search the Bodies</h2><p class="sub">What the fallen carried (not those who escaped or were lost), and the encounter's spoils, go into one loot pile the players can see. Worn clothes come off bloodied.</p><div class="grid"><label>Called</label><input type="text" name="n" value="The fallen"><label>At</label><select name="p">${places().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></div>`, async fd => { const id = await searchBodies(fd.get("p"), String(fd.get("n") || "").trim()); if (id) toast("The loot is laid out."); }, "Search them");
  if (R("foeRoll")) R("foeRoll").onclick = () => { const u = {}; for (const [id, f] of Object.entries(store.get("screen/foes") || {})) if (f && id[0] !== "_" && typeof f === "object") u["screen/foes/" + id + "/init"] = rnd(20) + (+f.bonus || 0); store.commit(u, { undo: false, label: "foes' initiative" }); };
  if (R("foeClear")) R("foeClear").onclick = () => confirmBox("Clear the Encounter?", "Every foe set out here goes, with their packs and the encounter's spoils (anything already searched is in its loot pile).", "Clear it", () => { const u = { "screen/foes": null }; for (const i of store.all("items").filter(i => /^(foe|enc):/.test(i.at || ""))) u["items/" + i.id] = null; store.commit(u, { label: "clearing the encounter" }); });
  loadDays(ships, el);
  if ($("foeBlocks")) wireBlocks($("foeBlocks"));
  loadFoeBlocks(el);
}
