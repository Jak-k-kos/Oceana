/* The Enemy Deck: the Keeper's stat blocks for foes, creatures and enemy ships.
   data/enemies/{id} { name, kind: "creature"|"ship", ac, hp, hpDice?, init, speed, saves, skills, senses,
                       attacks[{name, bonus, damage, note}], traits[{name, text}], carry[{name, n, until, text}],
                       ship?{ hullMax, hullDice, threshold, init, speedUnit, maxSpeed, weapons }, notes }
   A token in Owlbear linked to a card takes its HP, AC and initiative bonus; each token keeps its own HP.
   The deck is the Keeper's, but like everything here it sits in data anyone could read who went digging. */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, toArr, lc, fmt, rnd, roll } from "../core/util.js";
import { ask, toast, snark, confirmTwice } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go } from "../core/app.js";

const sgn = n => (n >= 0 ? "+" : "") + n;
const deck = () => Object.entries(store.get("enemies") || {}).filter(([k, e]) => e && k[0] !== "_" && typeof e === "object").map(([id, e]) => Object.assign({ id }, e)).sort((a, b) => String(a.name).localeCompare(b.name));
export const enemies = deck;

function deckPage(arg, el) {
  if (!isKeeper()) { el.innerHTML = `<div class="card"><p class="note">The Keeper's deck stays face down.</p></div>`; return; }
  if (arg) return cardPage(arg, el);
  const cs = deck(), line = c => `<div class="drow"><div class="row" style="justify-content:space-between"><a class="dhead" href="#/foes/${esc(c.id)}">${esc(c.name)}</a><span class="tag">${c.kind === "ship" ? `ship &middot; hull ${esc(c.ship && c.ship.hullMax || c.hp || "-")}` : `AC ${esc(c.ac ?? "-")} &middot; HP ${esc(c.hp ?? "-")} &middot; init ${sgn(+c.init || 0)}`}${toArr(c.carry).length ? " &middot; carries " + toArr(c.carry).map(x => esc(x.name)).join(", ") : ""}</span></div></div>`;
  el.innerHTML = `<div class="card"><h2>The Enemy Deck</h2><p class="sub">Your foes, beasts and enemy ships. Link a token in Owlbear to a card and it takes the card's HP, AC and initiative bonus; each token keeps its own hit points.</p>
    <h3 class="sub3">Creatures</h3><div class="dlist">${cs.filter(c => c.kind !== "ship").map(line).join("") || `<p class="note">No creatures yet.</p>`}</div>
    <h3 class="sub3">Ships</h3><div class="dlist">${cs.filter(c => c.kind === "ship").map(line).join("") || `<p class="note">No enemy ships yet.</p>`}</div>
    <div class="row" style="margin-top:10px"><button id="newFoe">A new creature</button><button id="newShip">A new enemy ship</button></div></div>`;
  $("newFoe").onclick = () => editDialog({ kind: "creature", name: "", ac: 12, hp: 11, init: 1 }, true);
  $("newShip").onclick = () => editDialog({ kind: "ship", name: "", ac: 15, hp: 200, init: 0, ship: { hullMax: 200, hullDice: "20d10", threshold: 15, init: 0, speedUnit: 20, maxSpeed: 200, weapons: "" } }, true);
}
function blockHtml(c) {
  const sh = c.ship || {};
  return `<div class="block"><div class="titlerow"><h3>${esc(c.name)}</h3><span class="tag">${c.kind === "ship" ? "Enemy ship" : "Creature"}</span></div>
    ${c.kind === "ship" ? `<p><b>AC</b> ${esc(c.ac)} &nbsp; <b>Hull Points</b> ${esc(sh.hullMax || c.hp)}${sh.hullDice ? ` (${esc(sh.hullDice)})` : ""}${sh.threshold ? `, threshold ${esc(sh.threshold)}` : ""} &nbsp; <b>Initiative</b> ${sgn(+(sh.init ?? c.init) || 0)} &nbsp; <b>Speed Unit</b> ${esc(sh.speedUnit || "-")} ft, max ${esc(sh.maxSpeed || "-")} ft</p>${sh.weapons ? `<p><b>Weapons</b> ${esc(sh.weapons)}</p>` : ""}`
      : `<p><b>AC</b> ${esc(c.ac)} &nbsp; <b>HP</b> ${esc(c.hp)}${c.hpDice ? ` (${esc(c.hpDice)})` : ""} &nbsp; <b>Initiative</b> ${sgn(+c.init || 0)} &nbsp; <b>Speed</b> ${esc(c.speed || "30 ft")}</p>`}
    ${c.saves ? `<p><b>Saves</b> ${esc(c.saves)}</p>` : ""}${c.skills ? `<p><b>Skills</b> ${esc(c.skills)}</p>` : ""}${c.senses ? `<p><b>Senses</b> ${esc(c.senses)}</p>` : ""}
    ${toArr(c.traits).map(t => `<p><b><i>${esc(t.name)}.</i></b> ${esc(t.text)}</p>`).join("")}
    ${toArr(c.attacks).length ? `<p class="sub3">Actions</p>` + c.attacks.map(a => `<p><b><i>${esc(a.name)}.</i></b> ${a.bonus !== "" && a.bonus != null ? sgn(+a.bonus) + " to hit, " : ""}${esc(a.damage)}${a.note ? `, ${esc(a.note)}` : ""}</p>`).join("") : ""}
    ${toArr(c.carry).length ? `<p class="sub3">Carries</p>` + c.carry.map(x => `<p><b>${esc(x.name)}</b> &times;${esc(x.n || 1)}${x.until ? ` <span class="mini">(lasts ${esc(x.until)})</span>` : ""}${x.text ? `<br><span class="mini">${esc(x.text)}</span>` : ""}</p>`).join("") : ""}
    ${c.notes ? `<p class="note">${esc(c.notes)}</p>` : ""}</div>`;
}
function cardPage(id, el) {
  const c = store.get("enemies/" + id); if (!c) { el.innerHTML = `<div class="card"><p class="note">No such card.</p></div>`; return; }
  c.id = id;
  el.innerHTML = `<div class="card"><div class="titlerow"><h2>${esc(c.name)}</h2><a class="sm" href="#/foes">&larr; The Enemy Deck</a></div>${blockHtml(c)}
    <div class="row"><button id="edit">Edit the card</button><button id="copy">Copy it</button><button id="del" class="danger">Throw it out</button></div></div>`;
  $("edit").onclick = () => editDialog(c);
  $("copy").onclick = async () => { const n = uid("f"), o = JSON.parse(JSON.stringify(c)); delete o.id; delete o._rev; o.name = c.name + " (copy)"; await store.commit({ ["enemies/" + n]: o }, { label: "copying a card" }); go("foes", n); };
  $("del").onclick = () => confirmTwice("Throw This Card Out?", `${c.name} leaves the deck. Tokens linked to it keep what they have.`, "Throw it out", async () => { await store.commit({ ["enemies/" + id]: null }, { label: "throwing out a card" }); go("foes"); });
}
const lines = (arr, f) => toArr(arr).map(f).join("\n");
async function editDialog(c, fresh) {
  let remedies = [];
  try { const I = await import("./inventory.js"); await (I.catalog().length ? null : I.loadCatalog()); remedies = I.catalog().filter(x => I.useEffect(x)).map(x => ({ name: x.name, fx: I.useEffect(x) })); } catch (e) { }
  const sh = c.ship || {}, ship = c.kind === "ship";
  ask(`<h2>${fresh ? (ship ? "A New Enemy Ship" : "A New Creature") : "Edit " + esc(c.name)}</h2><div class="grid">
    <label>Name</label><input type="text" name="name" value="${esc(c.name || "")}" required>
    <label>AC</label><input type="number" name="ac" value="${esc(c.ac ?? "")}">
    ${ship ? `<label>Hull Points</label><span class="row"><input type="number" name="hullMax" value="${esc(sh.hullMax ?? "")}" style="width:90px"><input type="text" name="hullDice" value="${esc(sh.hullDice || "")}" placeholder="20d10" style="width:90px"> threshold <input type="number" name="threshold" value="${esc(sh.threshold ?? "")}" style="width:64px"></span>
      <label>Initiative</label><input type="number" name="init" value="${esc(sh.init ?? c.init ?? 0)}">
      <label>Speed Unit / max</label><span class="row"><input type="number" name="speedUnit" value="${esc(sh.speedUnit ?? "")}" style="width:80px"> ft, max <input type="number" name="maxSpeed" value="${esc(sh.maxSpeed ?? "")}" style="width:80px"> ft</span>
      <label>Weapons</label><textarea name="weapons" placeholder="2 cannons (port), long gun (bow)">${esc(sh.weapons || "")}</textarea>`
    : `<label>HP</label><span class="row"><input type="number" name="hp" value="${esc(c.hp ?? "")}" style="width:90px"><input type="text" name="hpDice" value="${esc(c.hpDice || "")}" placeholder="2d8+2" style="width:100px"></span>
      <label>Initiative bonus</label><input type="number" name="init" value="${esc(c.init ?? 0)}">
      <label>Speed</label><input type="text" name="speed" value="${esc(c.speed || "")}" placeholder="30 ft, swim 30 ft">`}
    <label>Saves</label><input type="text" name="saves" value="${esc(c.saves || "")}" placeholder="Dex +4, Wis +2"><label>Skills</label><input type="text" name="skills" value="${esc(c.skills || "")}">
    <label>Senses</label><input type="text" name="senses" value="${esc(c.senses || "")}">
    <label>Actions</label><textarea name="attacks" rows="4" placeholder="Name | +5 | 1d8+3 slashing | note">${esc(lines(c.attacks, a => [a.name, a.bonus !== "" && a.bonus != null ? sgn(+a.bonus) : "", a.damage, a.note].filter((x, i) => i < 3 || x).join(" | ")))}</textarea>
    <label>Traits</label><textarea name="traits" rows="3" placeholder="Name | what it does">${esc(lines(c.traits, t => t.name + " | " + t.text))}</textarea>
    <label>Carries</label><span><textarea name="carry" rows="2" placeholder="Deadman's draught | 1">${esc(lines(c.carry, x => x.name + " | " + (x.n || 1)))}</textarea>${remedies.length ? `<span class="mini">From the Apothecary: ${remedies.slice(0, 40).map(r => esc(r.name)).join(", ")}</span>` : ""}</span>
    <label>Notes</label><textarea name="notes">${esc(c.notes || "")}</textarea></div>`, async fd => {
    const g = k => String(fd.get(k) ?? "").trim(), num = k => g(k) === "" ? null : +g(k);
    const atk = g("attacks").split(/\n/).map(l => l.split("|").map(x => x.trim())).filter(a => a[0]).map(([name, b, damage, note]) => ({ name, bonus: b === "" || b == null ? "" : parseInt(b) || 0, damage: damage || "", note: note || "" }));
    const trt = g("traits").split(/\n/).filter(Boolean).map(l => { const i = l.indexOf("|"); return i < 0 ? { name: l.trim(), text: "" } : { name: l.slice(0, i).trim(), text: l.slice(i + 1).trim() }; });
    const carry = g("carry").split(/\n/).map(l => l.split("|").map(x => x.trim())).filter(a => a[0]).map(([name, n]) => {
      const r = remedies.find(x => lc(x.name) === lc(name)) || remedies.find(x => lc(x.name).startsWith(lc(name)));
      return { name: r ? r.name : name, n: Math.max(1, parseInt(n) || 1), until: r && r.fx ? r.fx.until || "" : "", text: r && r.fx ? String(r.fx.text || "").slice(0, 600) : "" };
    });
    const o = { name: g("name") || "Foe", kind: c.kind || "creature", ac: num("ac") ?? 10, saves: g("saves"), skills: g("skills"), senses: g("senses"), attacks: atk, traits: trt, carry, notes: g("notes") };
    if (o.kind === "ship") { o.ship = { hullMax: num("hullMax") ?? 100, hullDice: g("hullDice"), threshold: num("threshold") ?? 0, init: num("init") ?? 0, speedUnit: num("speedUnit"), maxSpeed: num("maxSpeed"), weapons: g("weapons") }; o.hp = o.ship.hullMax; o.init = o.ship.init; }
    else { o.hp = num("hp") ?? 10; o.hpDice = g("hpDice"); o.init = num("init") ?? 0; o.speed = g("speed"); }
    const id = c.id || uid("f");
    await store.commit({ ["enemies/" + id]: o }, { label: fresh ? "a new card for the deck" : "editing " + o.name });
    if (fresh) go("foes", id);
  }, "Keep the card", { wide: true });
}

/* The Deadman's Draught and its kin, for the Owlbear tracker: what a draught does to a foe who drinks it. */
export const isDeadman = name => /dead\s*man'?s draught/i.test(String(name || ""));

register({
  id: "enemies",
  home: [{ label: "The Enemy Deck", route: "foes", note: "The Keeper's foes and enemy ships", order: 45, keeper: true }],
  routes: { foes: deckPage },
});
