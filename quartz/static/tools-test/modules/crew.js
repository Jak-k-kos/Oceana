/* Crew cards: monster-style stat blocks for hirelings, shipmates and companions.
   data/cards/{id} { name, role, base, species?, look?, ac, acNote, hp, hpMax, temp, speed, scores{},
                     saves, skills, senses, languages, attacks[], traits[], sail, operate, command,
                     wageRow, paid, outOfAction, conditions[], notes, owner? (a PC sheet id, for companions),
                     companion?, archived? }
   A card linked to a bunk shares that bunk's exhaustion (the person record holds it). */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, lc } from "../core/util.js";
import { say, crewTemplates, ruleSection } from "../core/text.js";
import { ask, toast, snark, confirmTwice, confirmBox } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go } from "../core/app.js";
import { readSite, price, col } from "../core/bazaar.js";
import { linkedTo, places, addRow, personName, PLACE_EXTRAS, peopleAt, roleOf } from "./people.js";
import { armsFor, armorOf } from "./sheet.js";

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
  return { name, role: t.role, base: t.base, ac: t.ac, acNote: t.acNote, hp: t.hp, hpMax: t.hp, hpDice: t.hpDice, temp: 0, speed: t.speed, scores: t.scores, saves: t.saves, skills: t.skills, senses: t.senses, languages: t.languages, attacks: t.attacks, traits: t.traits, sail: t.sail, operate: t.operate, command: t.command, kit: t.kit || [], wageRow: t.wage, paid: true, outOfAction: false, conditions: [], notes: "" };
}
const mod = s => { const m = Math.floor(((+s || 10) - 10) / 2); return (m >= 0 ? "+" : "") + m; };
/* A card's starting kit: its own list, or its role's (cards made before kits were written). */
export function kitOf(c) {
  if (c && Array.isArray(c.kit)) return c.kit;
  const t = crewTemplates().find(x => x.role === (c || {}).role);
  return t ? t.kit || [] : [];
}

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
    <h3 class="sub3">Sea Bag</h3>${seaBagHtml(c, person)}
    <div class="row"><button id="editCard">Edit the card</button>${person ? "" : (c.archived ? "" : `<button id="signOn">Sign on to a bunk</button>`)}${c.archived ? "" : `<button id="archive" class="danger">Lay this card away</button>`}</div></div>`;
  const set = (k, v, label) => store.commit({ ["cards/" + id + "/" + k]: v }, { label });
  $("hp").onchange = () => set("hp", parseInt($("hp").value) || 0, "hit points");
  $("temp").onchange = () => set("temp", Math.max(0, parseInt($("temp").value) || 0), "temporary hit points");
  $("ooa").onchange = () => store.commit({ ["cards/" + id + "/outOfAction"]: $("ooa").checked }, { label: "out of action", log: { kind: "crew", text: say($("ooa").checked ? "crew.outOfAction" : "crew.backInAction", { name: c.name }), place: person && person.place } });
  if ($("paid")) $("paid").onchange = () => set("paid", $("paid").checked, "paid at dawn");
  $("conds").onchange = () => set("conditions", $("conds").value.split(",").map(s => s.trim()).filter(Boolean), "conditions");
  if ($("armBtn")) $("armBtn").onclick = () => armDialog(c);
  if ($("kitBtn")) $("kitBtn").onclick = async () => { await startingKit(Object.assign({}, person)); toast("Their starting kit is in their sea bag."); };
  el.querySelectorAll("[data-unarm]").forEach(b => b.onclick = () => unarm(c, +b.dataset.unarm));
  $("editCard").onclick = () => isKeeper() ? editCardDialog(c) : snark("papers", "Unhand Those Papers!", "I put the quill down", "Hit points, conditions and the ticks are yours to change; the rest of the card is the Keeper's.");
  if ($("signOn")) $("signOn").onclick = () => ask(`<h2>Sign On</h2><div class="grid"><label>At</label><select name="p">${places().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></div>`, fd => addRow(fd.get("p"), { name: c.name, link: { type: "card", id } }), "Sign on");
  if ($("archive")) $("archive").onclick = () => { if (!isKeeper()) return snark("papers", "Unhand Those Papers!", "I put the quill down"); confirmTwice("Lay This Card Away?", `${c.name} leaves the crew book (archived, not deleted).`, "Lay it away", () => set("archived", { way: "retire", at: Date.now() }, "laying a card away")); };
}
/* The card's sea bag: what they have on from it, and a link to all of it. A card without its starting
   kit yet keeps its old list of handed weapons until it's given. */
function seaBagHtml(c, person) {
  const bag = `<a class="sm" href="#/inv/card:${esc(c.id)}">Open their sea bag</a>`;
  if (!c.kitted) return `<p class="note">${person ? "They haven't been given their starting kit yet." : "Their starting kit comes when they sign on to a bunk."}</p>
    ${(c.gear || []).length ? `<div class="dlist">${c.gear.map((g, k) => `<div class="drow"><div class="row" style="justify-content:space-between"><span>${esc(g.name)}${g.from ? ` <span class="mini">(from ${esc(g.fromName || "")})</span>` : ""}</span><button class="sm" data-unarm="${k}">${g.from ? "Give it back" : "Take it off"}</button></div></div>`).join("")}</div>` : ""}
    <div class="row">${person ? `<button class="sm primary-sm" id="kitBtn">Give their starting kit</button>` : ""}<button class="sm" id="armBtn">Arm them...</button>${bag}</div>`;
  const on = store.all("items").filter(i => i.at === "card:" + c.id && i.worn).map(i => i.unid || i.name);
  return `<p>${on.length ? "Wearing and wielding: " + esc(on.join(", ")) + "." : "Wearing nothing from their bag."}</p><div class="row">${bag}<button class="sm" id="armBtn">Arm them...</button></div>`;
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
    if (c.kitted) {
      const at = "card:" + c.id, u = {};
      if (it) { if ((+it.qty || 1) > 1) { const n = I.splitOff(it, 1, u); Object.assign(u["items/" + n.id], { at, loc: "carried", worn: true, in: null, wk: "wield" }); } else Object.assign(u, { ["items/" + it.id + "/at"]: at, ["items/" + it.id + "/loc"]: "carried", ["items/" + it.id + "/worn"]: true, ["items/" + it.id + "/in"]: null, ["items/" + it.id + "/wk"]: "wield" }); }
      else u["items/" + uid("i")] = { name, qty: 1, at, loc: "carried", worn: true, wk: "wield" };
      return store.commit(I.foldNew(u), { label: "arming " + c.name, log: { kind: "crew", text: say("crew.takesUp", { name: c.name, item: name }) } });
    }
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
    <label>Starting kit</label><textarea name="kit" placeholder="Name | how many | worn, wielded or packed">${esc(lines(kitOf(c), k => [k.name, k.qty, k.how].join(" | ")))}</textarea>
    <label>Notes</label><textarea name="notes">${esc(c.notes || "")}</textarea></div>`, async fd => {
    const g = k => String(fd.get(k) ?? "").trim();
    const atk = g("attacks").split(/\n/).map(l => l.split("|").map(x => x.trim())).filter(a => a[0]).map(([name, b, damage, note]) => ({ name, bonus: parseInt(b) || 0, damage: damage || "", note: note || "" }));
    const trt = g("traits").split(/\n/).filter(Boolean).map(l => { const i = l.indexOf("|"); return i < 0 ? { name: l.trim(), text: "" } : { name: l.slice(0, i).trim(), text: l.slice(i + 1).trim() }; });
    const scores = {}; for (const a of ["str", "dex", "con", "int", "wis", "cha"]) scores[a] = parseInt(fd.get(a)) || 10;
    const kit = g("kit").split(/\n/).map(l => l.split("|").map(x => x.trim())).filter(k => k[0]).map(([name, q, how]) => ({ name, qty: parseInt(q) || 1, how: /wield/i.test(how || "") ? "wielded" : /worn|wear/i.test(how || "") ? "worn" : "packed" }));
    const hpMax = parseInt(g("hpMax")) || c.hpMax;
    const upd = { kit, name: g("name") || c.name, role: g("role"), species: g("species"), look: g("look"), ac: parseInt(g("ac")) || c.ac, acNote: g("acNote"), hpMax, hp: Math.min(c.hp, hpMax), speed: g("speed"), scores, saves: g("saves"), skills: g("skills"), senses: g("senses"), languages: g("languages"), attacks: atk, traits: trt, sail: parseInt(g("sail")) || 0, operate: parseInt(g("operate")) || 0, command: parseInt(g("command")) || 0, wageRow: g("wageRow"), wage: g("wage") === "" ? null : parseFloat(g("wage")), notes: g("notes") };
    const u = {}; for (const k in upd) u["cards/" + c.id + "/" + k] = upd[k];
    await store.commit(u, { label: "editing " + c.name });
  }, "Save the card", { wide: true });
}

/* ---------------- Sea bags and starting kits ---------------- */
/* A crew member's free starting kit, into their sea bag: a card's own list (its role's if it has none),
   a hired hand's from their row's role. A card's weapons then come from what it wields: weapons it was
   handed with "Arm them" go into the bag, and attacks that came from a weapon go (the rest, fists and
   bites, stay). No log line. */
export async function startingKit(p) {
  if (!p || (p.link && p.link.type === "pc")) return;
  const I = await import("./inventory.js"), at = I.bagOf(p), u = {};
  try { await I.loadCatalog(); } catch (e) { }   // the Bazaar first, so each thing is known for what it is
  if (p.link && p.link.type === "card") {
    const c = Object.assign({ id: p.link.id }, store.get("cards/" + p.link.id) || {}); if (c.kitted || !c.name) return;
    const kit = kitOf(c); I.kitUpdate(at, kit, c, u);
    for (const g of c.gear || []) { const a = (c.attacks || []).find(x => x.gear && x.name === g.name); u["items/" + uid("i")] = { name: g.name, qty: 1, at, loc: "carried", worn: true, bazaar: g.bazaar || null, notes: g.notes || "", wk: "wield", atk: a ? { bonus: a.bonus, damage: a.damage || "", note: a.note || "" } : null }; }
    const weapons = new Set([...kit.filter(k => k.how === "wielded").map(k => lc(k.name)), ...(c.gear || []).map(g => lc(g.name))]);
    u["cards/" + c.id + "/attacks"] = (c.attacks || []).filter(a => !a.gear && !weapons.has(lc(a.name))).map(a => Object.assign({}, a, { natural: true }));
    u["cards/" + c.id + "/gear"] = null; u["cards/" + c.id + "/kitted"] = true;
  } else {
    if (p.kitted) return;
    const row = store.get("rows/" + p.row) || {}, t = crewTemplates().find(x => x.role === row.template); if (!t) return;
    I.kitUpdate(at, t.kit, { attacks: t.attacks }, u); u["people/" + p.id + "/kitted"] = true;
  }
  await store.commit(u, { undo: false, label: "a starting kit" });
}
/* A card's attacks and AC from what it wields and wears out of its sea bag, kept written on the card (so
   Owlbear and everyone see the same). Worked the same in every window, so they agree. */
let syncing = false;
/* The same however the database orders a record's fields, and with empty fields left out. */
const canon = v => Array.isArray(v) ? "[" + v.map(canon).join(",") + "]" : v && typeof v === "object" ? "{" + Object.keys(v).filter(k => v[k] != null && v[k] !== "").sort().map(k => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}" : JSON.stringify(v ?? null);
async function syncCards() {
  if (syncing) return; syncing = true;
  try {
    const I = await import("./inventory.js"), u = {};
    for (const c of store.all("cards").filter(c => c.kitted && !c.archived)) {
      const worn = I.itemsAt("card:" + c.id).filter(i => i.worn && !i.ruined), sc = c.scores || {}, m = a => Math.floor(((+sc[a] || 10) - 10) / 2);
      const attacks = (c.attacks || []).filter(a => a.natural);
      for (const i of worn) {
        if (I.isArmor(i) || I._inv.wearKind(i) !== "wield") continue;
        const a = i.atk ? { name: I.shownName(i), bonus: +i.atk.bonus || 0, damage: i.atk.damage || "", note: i.atk.note || "" } : weaponAttack(c, i.name);
        a.name = I.shownName(i); a.gear = true; a.item = i.id;
        if (i.wet && I.gunOf(i)) a.note = (a.note ? a.note + "; " : "") + "wet: it won't fire until it dries";
        attacks.push(a);
      }
      const arm = worn.filter(i => I.isArmor(i)), known = arm.map(i => [i, armorOf(i)]);
      let ac = c.ac, note = c.acNote;
      if (!known.some(([, a]) => !a)) {
        const body = known.find(([, a]) => !a.shield), sh = known.find(([, a]) => a.shield), dex = m("dex");
        ac = body ? body[1].base + (body[1].dex ? (body[1].max != null ? Math.min(dex, body[1].max) : dex) : 0) : 10 + dex;
        if (sh) ac += sh[1].base;
        note = [body ? body[0].name : "no armor", sh ? sh[0].name : ""].filter(Boolean).join(", ").toLowerCase();
      }
      const P = "cards/" + c.id + "/";
      if (canon(attacks) !== canon(c.attacks || [])) u[P + "attacks"] = attacks;
      if (ac !== c.ac) u[P + "ac"] = ac;
      if (note !== c.acNote) u[P + "acNote"] = note;
    }
    if (Object.keys(u).length) await store.commit(u, { undo: false, label: "the crew's arms" });
  } catch (e) { console.error(e); } finally { syncing = false; }
}
/* When crew leave: what they were handed that isn't part of their kit can be taken back into the
   chest here. A hired hand's kit goes with them; a card's stays in its bag. When crew die, their sea
   bag is left where they fell, a loot pile there for the taking. */
/* A death: each one's sea bag becomes a loot pile where they fell, in the same step as the death (so
   one Undo brings both back). Adds to the update and returns the log lines. */
export async function bagsOfTheDead(ps, pid, u) {
  const I = await import("./inventory.js"), lines = [];
  for (const p of ps) {
    const at = I.bagOf(p); if (!at) continue;
    const its = I.itemsAt(at), name = I.ownerName(at); if (!its.length) continue;
    const lid = uid("l"); u["piles/" + lid] = { name: `${name}'s sea bag`, place: pid, revealed: true };
    for (const i of its) { u["items/" + i.id + "/at"] = "pile:" + lid; u["items/" + i.id + "/worn"] = false; }
    lines.push({ kind: "pile", text: say("crew.bagLeft", { name }), place: pid });
  }
  return lines;
}
export async function afterLeaving(ps, way, pid) {
  if (way === "died") return;   // done with the death itself
  const I = await import("./inventory.js");
  for (const p of ps) {
    const at = I.bagOf(p); if (!at) continue;
    const its = I.itemsAt(at), name = p.shownAs || I.ownerName(at); if (!its.length) continue;
    const extra = its.filter(i => !i.kit), gone = () => p.link && p.link.type === "card" ? null : store.commit(Object.fromEntries(I.itemsAt(at).map(i => ["items/" + i.id, null])), { undo: false, label: "a sea bag goes ashore" });
    if (!extra.length) { await gone(); continue; }
    await new Promise(res => ask(`<h2>Take Back What Was Given?</h2><p class="sub">${esc(name)} is going. These were handed to them and aren't part of their starting kit.</p><div class="dlist">${extra.map(i => `<label class="drow inline"><input type="checkbox" name="b-${esc(i.id)}" checked> ${esc(I.shownName(i))}${(+i.qty || 1) > 1 ? " x" + i.qty : ""}</label>`).join("")}</div><p class="note">What's ticked goes into the chest here; the rest goes with them.</p>`, async fd => {
      const back = extra.filter(i => fd.get("b-" + i.id)), u = {};
      for (const i of back) { u["items/" + i.id + "/at"] = "chest:" + pid; u["items/" + i.id + "/worn"] = false; u["items/" + i.id + "/loc"] = null; u["items/" + i.id + "/in"] = null; }
      if (back.length) await store.commit(u, { label: "taking things back", log: { kind: "give", text: say("crew.handBack", { name, items: back.map(I.shownName).join(", ") }), place: pid } });
      await gone(); res();
    }, "Take them back", { onCancel: async () => { await gone(); res(); } }));
  }
}
/* Dress the crew: open to everyone, from the bunks or Ship Actions. */
export function dressDialog(pid) {
  const h = ask(`<h2>Dress the Crew</h2><p class="sub">Each of the crew changes into what in their own sea bag gives this warmth.</p><div class="choices"><button type="submit" class="choice" value="x-none">Nothing warm</button><button type="submit" class="choice" value="x-warm">Warm</button><button type="submit" class="choice" value="x-cold">Cold-weather gear</button></div>`, () => { }, "Never mind");
  h.pop.querySelectorAll(".choices button").forEach(b => b.onclick = async ev => { ev.preventDefault(); h.close(); const I = await import("./inventory.js"); await I.dressCrew(pid, b.value.slice(2)); });
}
export const dressButton = pid => peopleAt(pid).some(p => roleOf(p) !== "pc") ? `<button class="sm" data-dresscrew="${esc(pid)}" title="Everyone in the crew changes into what in their sea bag gives the warmth you pick">Dress the crew...</button>` : "";
PLACE_EXTRAS.push(pid => dressButton(pid));
PLACE_EXTRAS.push(pid => { const w = wagesAt(pid); return w.total ? `<p class="mini">Wages each dawn: <b>${w.total} SH</b> (${w.lines.map(l => esc(l.name) + " " + l.wage).join(", ")})</p>` : ""; });

register({
  id: "crew",
  home: [{ label: "The Crew Book", route: "crew", note: "Hirelings, shipmates, companions", order: 40 }],
  routes: { crew: crewPage, card: cardPage },
  start: () => {
    loadWages();
    let t = 0; store.subscribe(() => { clearTimeout(t); t = setTimeout(syncCards, 400); });
    document.addEventListener("click", e => { const b = e.target.closest && e.target.closest("[data-dresscrew]"); if (b) { e.preventDefault(); dressDialog(b.dataset.dresscrew); } });
  },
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
