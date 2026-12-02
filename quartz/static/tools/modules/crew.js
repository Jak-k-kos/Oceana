/* Crew cards: monster-style stat blocks for hirelings, shipmates and companions.
   data/cards/{id} { name, role, base, species?, look?, ac, acNote, hp, hpMax, temp, speed, scores{},
                     saves, skills, senses, languages, attacks[], traits[], sail, operate, command,
                     wageRow, paid, outOfAction, conditions[], notes, owner? (a PC sheet id, for companions),
                     companion?, archived? }
   A card linked to a bunk shares that bunk's exhaustion (the person record holds it). */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid } from "../core/util.js";
import { say, crewTemplates, ruleSection } from "../core/text.js";
import { ask, toast, snark, confirmTwice } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go } from "../core/app.js";
import { readSite, price, col } from "../core/bazaar.js";
import { linkedTo, places, addRow, personName, PLACE_EXTRAS } from "./people.js";
import { armsFor } from "./sheet.js";

/* ---------------- Wages, read live from Port of Call ---------------- */
let WAGES = null;
async function loadWages() {
  try {
    const site = await readSite({ only: ["port"] });
    const pg = site.pages.port; if (!pg) return;
    for (const t of pg.tables) if (/hireling/i.test(t.h1)) { WAGES = {}; const pc = col(t.head, /^price$/); for (const r of t.rows) { const v = price(r[pc]); if (!isNaN(v)) WAGES[r[0].toLowerCase()] = v; } }
  } catch (e) { }
}
export function wageFor(rowName) {
  const k = String(rowName || "").toLowerCase();
  if (WAGES) for (const n in WAGES) if (n === k || n.startsWith(k + " ") || n.startsWith(k + " (")) return WAGES[n];
  const f = ruleSection("wages"); for (const n in f) if (n.toLowerCase() === k) return parseFloat(f[n]) || 0;
  return 0;
}
export const cardWage = c => c && c.paid && !c.archived ? (c.wage != null && c.wage !== "" ? +c.wage : wageFor(c.wageRow)) : 0;

/* ---------------- Making cards ---------------- */
export function cardFromTemplate(role, name) {
  const t = crewTemplates().find(x => x.role === role) || crewTemplates()[0];
  return { name, role: t.role, base: t.base, ac: t.ac, acNote: t.acNote, hp: t.hp, hpMax: t.hp, hpDice: t.hpDice, temp: 0, speed: t.speed, scores: t.scores, saves: t.saves, skills: t.skills, senses: t.senses, languages: t.languages, attacks: t.attacks, traits: t.traits, sail: t.sail, operate: t.operate, command: t.command, wageRow: t.wage, paid: true, outOfAction: false, conditions: [], notes: "" };
}
const mod = s => { const m = Math.floor(((+s || 10) - 10) / 2); return (m >= 0 ? "+" : "") + m; };

export function blockHtml(c, { compact = false } = {}) {
  const sc = c.scores || {};
  return `<div class="block"><div class="titlerow"><h3>${esc(c.name)}</h3><span class="tag">${esc(c.role || "")}${c.base ? " &middot; " + esc(c.base) : ""}</span></div>
    ${c.species || c.look ? `<p class="mini">${esc([c.species, c.look].filter(Boolean).join(". "))}</p>` : ""}
    <p><b>AC</b> ${esc(c.ac)}${c.acNote ? ` (${esc(c.acNote)})` : ""} &nbsp; <b>HP</b> ${esc(c.hp)}/${esc(c.hpMax)}${c.temp ? ` +${esc(c.temp)} temp` : ""} &nbsp; <b>Speed</b> ${esc(c.speed)}</p>
    <div class="scores">${["str", "dex", "con", "int", "wis", "cha"].map(a => `<div><b>${a.toUpperCase()}</b>${esc(sc[a] || 10)} (${mod(sc[a])})</div>`).join("")}</div>
    ${compact ? "" : `${c.saves ? `<p><b>Saves</b> ${esc(c.saves)}</p>` : ""}${c.skills ? `<p><b>Skills</b> ${esc(c.skills)}</p>` : ""}${c.senses ? `<p><b>Senses</b> ${esc(c.senses)}</p>` : ""}${c.languages ? `<p><b>Languages</b> ${esc(c.languages)}</p>` : ""}`}
    ${(c.traits || []).map(t => `<p><b><i>${esc(t.name)}.</i></b> ${esc(t.text)}</p>`).join("")}
    ${(c.attacks || []).length ? `<p class="sub3">Attacks</p>` + c.attacks.map(a => `<p><b><i>${esc(a.name)}.</i></b> ${a.bonus >= 0 ? "+" : ""}${esc(a.bonus)} to hit, ${esc(a.damage)}${a.note ? `, ${esc(a.note)}` : ""}</p>`).join("") : ""}
    <p class="mini">Crew actions: Sail ${c.sail >= 0 ? "+" : ""}${esc(c.sail || 0)}, ship weapons ${c.operate >= 0 ? "+" : ""}${esc(c.operate || 0)}, Command ${c.command >= 0 ? "+" : ""}${esc(c.command || 0)}</p></div>`;
}

/* ---------------- Pages ---------------- */
function crewPage(arg, el) {
  const cards = store.all("cards").filter(c => !c.archived);
  const where = c => { const p = linkedTo("card", c.id); return p ? (store.get("places/" + p.place) || {}).name || "" : "not in a bunk"; };
  const crew = cards.filter(c => !c.companion), comps = cards.filter(c => c.companion);
  const line = c => `<div class="drow"><div class="row" style="justify-content:space-between"><a class="dhead" href="#/card/${esc(c.id)}">${esc(c.name)}</a><span class="tag">${esc(c.role || "")} &middot; ${esc(where(c))}${c.outOfAction ? ' &middot; <span class="warn">out of action</span>' : ""}</span></div></div>`;
  el.innerHTML = `<div class="card"><h2>The Crew Book</h2><p class="sub">Hirelings, shipmates and companions, each with their own stat block.</p>
    <div class="dlist">${crew.map(line).join("") || `<p class="note">No crew cards yet.</p>`}</div>
    <h3 class="sub3">Companions</h3><div class="dlist">${comps.map(line).join("") || `<p class="note">No companions yet.</p>`}</div>
    <div class="row" style="margin-top:12px"><button id="newCard">Draw up a new card</button></div>
    <h3 class="sub3">Archived</h3><div class="dlist">${store.all("cards").filter(c => c.archived).map(c => `<div class="drow"><a href="#/card/${esc(c.id)}">${esc(c.name)}</a> <span class="tag">${esc(c.archived.way === "died" ? "died" : "retired")}</span></div>`).join("") || `<p class="note">None.</p>`}</div></div>`;
  $("newCard").onclick = newCardDialog;
}
export function newCardDialog({ owner = null } = {}) {
  if (!isKeeper()) return snark("papers", "Unhand Those Papers!", "I put the quill down");
  const tpl = crewTemplates();
  ask(`<h2>${owner ? "A New Companion" : "A New Crew Card"}</h2><div class="grid"><label>Name</label><input type="text" name="n" required>
    <label>Start from</label><select name="t">${tpl.map(t => `<option>${esc(t.role)}</option>`).join("")}</select>
    <label>Sign on at</label><select name="p"><option value="">Not in a bunk</option>${places().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select>
    ${owner ? "" : `<label>Paid at dawn</label><input type="checkbox" name="paid" checked>`}</div>`, async fd => {
    const id = uid("c"), name = String(fd.get("n")).trim(), card = cardFromTemplate(fd.get("t"), name);
    card.paid = !owner && !!fd.get("paid");
    if (owner) { card.owner = owner; card.companion = true; card.crew = false; card.paid = false; }
    await store.commit({ ["cards/" + id]: card }, { label: "drawing up " + name, log: { kind: "card", text: say("crew.card", { name, role: card.role }) } });
    if (fd.get("p")) await addRow(fd.get("p"), { name, link: { type: "card", id } });
    go("card", id);
  }, "Draw it up");
}
function cardPage(id, el) {
  const c = store.get("cards/" + id);
  if (!c) { el.innerHTML = `<div class="card"><p class="note">No such card.</p></div>`; return; }
  c.id = id;
  const person = linkedTo("card", id), wage = cardWage(c);
  const owner = c.owner ? store.get("sheets/" + c.owner) : null;
  el.innerHTML = `<div class="card"><div class="titlerow"><h2>${esc(c.name)}</h2><span class="tag">${c.archived ? (c.archived.way === "died" ? "Died" : "Retired") : esc(person ? (store.get("places/" + person.place) || {}).name || "" : "Not in a bunk")}</span></div>
    ${owner ? `<p class="mini">Companion of <a href="#/sheet/${esc(c.owner)}">${esc(owner.name)}</a></p>` : ""}
    <div class="row">
      <span class="tracker">HP <input type="number" id="hp" value="${esc(c.hp)}"> / ${esc(c.hpMax)}</span>
      <span class="tracker">Temp <input type="number" id="temp" min="0" value="${esc(c.temp || 0)}"></span>
      ${person ? `<span class="tracker">Exhaustion <b>${person.ex || 0}</b></span>` : ""}
      <label class="inline"><input type="checkbox" id="ooa" ${c.outOfAction ? "checked" : ""}> Out of action</label>
      ${c.companion ? "" : `<label class="inline"><input type="checkbox" id="paid" ${c.paid ? "checked" : ""}> Paid at dawn${c.paid ? ` (${wage} SH a day)` : ""}</label>`}
    </div>
    <div class="row" style="margin-top:6px"><span class="mini">Conditions:</span> <input type="text" id="conds" value="${esc((c.conditions || []).join(", "))}" placeholder="poisoned, prone..."></div>
    ${blockHtml(c)}
    ${c.notes ? `<p class="note">${esc(c.notes)}</p>` : ""}
    <h3 class="sub3">Arms</h3>${(c.gear || []).length ? `<div class="dlist">${c.gear.map((g, k) => `<div class="drow"><div class="row" style="justify-content:space-between"><span>${esc(g.name)}${g.from ? ` <span class="mini">(from ${esc(g.fromName || "")})</span>` : ""}</span><button class="sm" data-unarm="${k}">${g.from ? "Give it back" : "Take it off"}</button></div></div>`).join("")}</div>` : `<p class="note">Nothing handed to them yet.</p>`}
    <div class="row"><button class="sm" id="armBtn">Arm them...</button></div>
    <div class="row"><button id="editCard">Edit the card</button>${person ? "" : (c.archived ? "" : `<button id="signOn">Sign on to a bunk</button>`)}${c.archived ? "" : `<button id="archive" class="danger">Lay this card away</button>`}</div></div>`;
  const set = (k, v, label) => store.commit({ ["cards/" + id + "/" + k]: v }, { label });
  $("hp").onchange = () => set("hp", parseInt($("hp").value) || 0, "hit points");
  $("temp").onchange = () => set("temp", Math.max(0, parseInt($("temp").value) || 0), "temporary hit points");
  $("ooa").onchange = () => store.commit({ ["cards/" + id + "/outOfAction"]: $("ooa").checked }, { label: "out of action", log: { kind: "crew", text: say($("ooa").checked ? "crew.outOfAction" : "crew.backInAction", { name: c.name }), place: person && person.place } });
  if ($("paid")) $("paid").onchange = () => set("paid", $("paid").checked, "paid at dawn");
  $("conds").onchange = () => set("conditions", $("conds").value.split(",").map(s => s.trim()).filter(Boolean), "conditions");
  $("armBtn").onclick = () => armDialog(c);
  el.querySelectorAll("[data-unarm]").forEach(b => b.onclick = () => unarm(c, +b.dataset.unarm));
  $("editCard").onclick = () => isKeeper() ? editCardDialog(c) : snark("papers", "Unhand Those Papers!", "I put the quill down", "Hit points, conditions and the ticks are yours to change; the rest of the card is the Keeper's.");
  if ($("signOn")) $("signOn").onclick = () => ask(`<h2>Sign On</h2><div class="grid"><label>At</label><select name="p">${places().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></div>`, fd => addRow(fd.get("p"), { name: c.name, link: { type: "card", id } }), "Sign on");
  if ($("archive")) $("archive").onclick = () => { if (!isKeeper()) return snark("papers", "Unhand Those Papers!", "I put the quill down"); confirmTwice("Lay This Card Away?", `${c.name} leaves the crew book (archived, not deleted).`, "Lay it away", () => set("archived", { way: "retire", at: Date.now() }, "laying a card away")); };
}
/* Handing a weapon to a card: from someone's inventory (the item moves to them) or just written on.
   The attack is worked out from their scores: the better of Str and Dex for finesse, Dex for ranged
   and guns, plus their proficiency (+2 unless the card says otherwise). */
function weaponAttack(c, name) {
  const w = armsFor(name) || {}, props = String(w.props || ""), sc = c.scores || {};
  const m = a => Math.floor(((+sc[a] || 10) - 10) / 2);
  const ranged = /ammunition|range|firearm|gun|pistol|musket|bow|sling/i.test(props + " " + (w.cat || "") + " " + name) && !/thrown/i.test(props);
  const ab = ranged ? m("dex") : /finesse/i.test(props) ? Math.max(m("str"), m("dex")) : m("str"), pb = +c.prof || 2;
  const magic = +(String(name).match(/\+(\d)\b/) || [])[1] || 0;
  return { name, bonus: ab + pb + magic, damage: w.dice ? `${w.dice}${ab + magic ? (ab + magic > 0 ? "+" : "") + (ab + magic) : ""} ${w.type || ""}`.trim() : "", note: props, gear: true };
}
async function armDialog(c) {
  const I = await import("./inventory.js");
  const sources = [...store.all("sheets").filter(s => !s.archived).map(s => ["pc:" + s.id, s.name]), ["chest:party", "the Party Chest"], ...places().filter(p => p.kind !== "ashore").map(p => ["chest:" + p.id, "the chest at " + p.name])];
  const opts = [];
  for (const [at, nm] of sources) for (const i of I.itemsAt(at)) if (armsFor(i.name) || /pistol|musket|blunderbuss|gun|bow|sword|axe|dagger|spear|club|mace|hammer|cutlass|rapier/i.test(i.name)) opts.push([i.id, `${i.name}${(+i.qty || 1) > 1 ? " (one of " + i.qty + ")" : ""}, from ${nm}`]);
  ask(`<h2>Arm ${esc(c.name)}</h2><div class="grid"><label>Hand them</label><select name="src"><option value="">Just write one on</option>${opts.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")}</select>
    <label>Or name it</label><input type="text" name="n" placeholder="Pistol, Cutlass..."></div><p class="note">The attack is worked out from their scores. A weapon from someone's inventory leaves it until it's given back.</p>`, async fd => {
    const src = fd.get("src"), it = src ? Object.assign({ id: src }, store.get("items/" + src)) : null, name = it ? it.name : String(fd.get("n") || "").trim();
    if (!name) return toast("Pick a weapon or name one.");
    const gear = (c.gear || []).concat([{ name, bazaar: it ? it.bazaar || null : null, from: it ? it.at : null, fromName: it ? I.ownerName(it.at) : null, notes: it ? it.notes || "" : "" }]);
    const atk = (c.attacks || []).concat([weaponAttack(c, name)]);
    const u = { ["cards/" + c.id + "/gear"]: gear, ["cards/" + c.id + "/attacks"]: atk };
    if (it) { if ((+it.qty || 1) > 1) u["items/" + it.id + "/qty"] = (+it.qty || 1) - 1; else u["items/" + it.id] = null; }
    await store.commit(u, { label: "arming " + c.name, log: { kind: "crew", text: it ? `${c.name} takes ${name} from ${I.ownerName(it.at)}.` : `${c.name} is armed with ${name}.` } });
  }, "Hand it over");
}
async function unarm(c, k) {
  const I = await import("./inventory.js"), g = (c.gear || [])[k]; if (!g) return;
  const gear = c.gear.filter((x, j) => j !== k), ai = (c.attacks || []).findIndex(a => a.gear && a.name === g.name);
  const attacks = (c.attacks || []).filter((a, j) => j !== ai);
  const u = { ["cards/" + c.id + "/gear"]: gear, ["cards/" + c.id + "/attacks"]: attacks };
  if (g.from) u["items/" + uid("i")] = { name: g.name, qty: 1, at: g.from, loc: "carried", notes: g.notes || "", bazaar: g.bazaar || null };
  await store.commit(u, { label: "taking back " + g.name, log: { kind: "crew", text: g.from ? `${c.name} gives ${g.name} back to ${I.ownerName(g.from)}.` : `${c.name} puts down ${g.name}.` } });
}
function editCardDialog(c) {
  const sc = c.scores || {};
  const lines = (arr, f) => (arr || []).map(f).join("\n");
  ask(`<h2>Edit ${esc(c.name)}</h2><div class="grid">
    <label>Name</label><input type="text" name="name" value="${esc(c.name)}"><label>Role</label><input type="text" name="role" value="${esc(c.role || "")}">
    <label>Species</label><input type="text" name="species" value="${esc(c.species || "")}"><label>Look</label><input type="text" name="look" value="${esc(c.look || "")}">
    <label>AC</label><span class="row"><input type="number" name="ac" value="${esc(c.ac)}"><input type="text" name="acNote" value="${esc(c.acNote || "")}" placeholder="armor"></span>
    <label>Max HP</label><input type="number" name="hpMax" value="${esc(c.hpMax)}"><label>Speed</label><input type="text" name="speed" value="${esc(c.speed || "")}">
    <label>Scores</label><span class="row">${["str", "dex", "con", "int", "wis", "cha"].map(a => `<input type="number" name="${a}" value="${esc(sc[a] || 10)}" title="${a.toUpperCase()}" style="width:58px">`).join("")}</span>
    <label>Saves</label><input type="text" name="saves" value="${esc(c.saves || "")}"><label>Skills</label><input type="text" name="skills" value="${esc(c.skills || "")}">
    <label>Senses</label><input type="text" name="senses" value="${esc(c.senses || "")}"><label>Languages</label><input type="text" name="languages" value="${esc(c.languages || "")}">
    <label>Attacks</label><textarea name="attacks" placeholder="Name | +3 | 1d6+1 slashing | note">${esc(lines(c.attacks, a => [a.name, (a.bonus >= 0 ? "+" : "") + a.bonus, a.damage, a.note].filter(x => x !== "" && x != null).join(" | ")))}</textarea>
    <label>Traits</label><textarea name="traits" placeholder="Name | what it does">${esc(lines(c.traits, t => t.name + " | " + t.text))}</textarea>
    <label>Crew bonuses</label><span class="row">Sail <input type="number" name="sail" value="${esc(c.sail || 0)}" style="width:58px"> Guns <input type="number" name="operate" value="${esc(c.operate || 0)}" style="width:58px"> Command <input type="number" name="command" value="${esc(c.command || 0)}" style="width:58px"></span>
    <label>Wage</label><span class="row"><input type="text" name="wageRow" value="${esc(c.wageRow || "")}" placeholder="Port of Call row"><input type="number" name="wage" value="${esc(c.wage ?? "")}" placeholder="or SH a day"></span>
    <label>Notes</label><textarea name="notes">${esc(c.notes || "")}</textarea></div>`, async fd => {
    const g = k => String(fd.get(k) ?? "").trim();
    const atk = g("attacks").split(/\n/).map(l => l.split("|").map(x => x.trim())).filter(a => a[0]).map(([name, b, damage, note]) => ({ name, bonus: parseInt(b) || 0, damage: damage || "", note: note || "" }));
    const trt = g("traits").split(/\n/).filter(Boolean).map(l => { const i = l.indexOf("|"); return i < 0 ? { name: l.trim(), text: "" } : { name: l.slice(0, i).trim(), text: l.slice(i + 1).trim() }; });
    const scores = {}; for (const a of ["str", "dex", "con", "int", "wis", "cha"]) scores[a] = parseInt(fd.get(a)) || 10;
    const hpMax = parseInt(g("hpMax")) || c.hpMax;
    const upd = { name: g("name") || c.name, role: g("role"), species: g("species"), look: g("look"), ac: parseInt(g("ac")) || c.ac, acNote: g("acNote"), hpMax, hp: Math.min(c.hp, hpMax), speed: g("speed"), scores, saves: g("saves"), skills: g("skills"), senses: g("senses"), languages: g("languages"), attacks: atk, traits: trt, sail: parseInt(g("sail")) || 0, operate: parseInt(g("operate")) || 0, command: parseInt(g("command")) || 0, wageRow: g("wageRow"), wage: g("wage") === "" ? null : parseFloat(g("wage")), notes: g("notes") };
    const u = {}; for (const k in upd) u["cards/" + c.id + "/" + k] = upd[k];
    await store.commit(u, { label: "editing " + c.name });
  }, "Save the card", { wide: true });
}

PLACE_EXTRAS.push(pid => { const w = wagesAt(pid); return w.total ? `<p class="mini">Wages each dawn: <b>${w.total} SH</b> (${w.lines.map(l => esc(l.name) + " " + l.wage).join(", ")})</p>` : ""; });

register({
  id: "crew",
  home: [{ label: "The Crew Book", route: "crew", note: "Hirelings, shipmates, companions", order: 40 }],
  routes: { crew: crewPage, card: cardPage },
  start: loadWages,
});
/* Wages a place pays each dawn: paid crew cards in its bunks, plus paid crowds by role. */
export function wagesAt(pid) {
  let total = 0; const lines = [];
  for (const p of store.all("people").filter(p => p.place === pid)) {
    if (p.link && p.link.type === "card") { const c = store.get("cards/" + p.link.id); const w = cardWage(c); if (w) { total += w; lines.push({ name: c.name, wage: w }); } }
  }
  for (const r of store.all("rows").filter(r => r.place === pid && r.paid && r.template)) {
    const t = crewTemplates().find(x => x.role === r.template); const n = store.all("people").filter(p => p.row === r.id && !p.link).length;
    const w = t ? wageFor(t.wage) * n : 0; if (w) { total += w; lines.push({ name: `${r.name} (${n})`, wage: w }); }
  }
  return { total, lines };
}
export { personName };
