/* The Enemy Deck: the Keeper's stat blocks for foes, creatures and enemy ships.
   data/enemies/{id} { name, kind: "creature"|"ship", ac, hp, hpDice?, init, speed, saves, skills, senses,
                       attacks[{name, bonus, damage, note}], traits[{name, text}], carry[{name, n, until, text}],
                       ship?{ hullMax, hullDice, threshold, init, speedUnit, maxSpeed, weapons }, notes }
   A token in Owlbear linked to a card takes its HP, AC and initiative bonus; each token keeps its own HP.
   The deck is the Keeper's, but like everything here it sits in data anyone could read who went digging. */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, toArr, lc, fmt, rnd, roll } from "../core/util.js";
import { ask, toast, snark, confirmTwice, confirmBox, tell } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go } from "../core/app.js";
import { crewTemplates } from "../core/text.js";
import { fetchPage } from "../core/bazaar.js";
import { SITE_BASE } from "../config.js";
import { readStatBlocks } from "./statblock.js";

const sgn = n => (n >= 0 ? "+" : "") + n;
const deck = () => Object.entries(store.get("enemies") || {}).filter(([k, e]) => e && k[0] !== "_" && typeof e === "object").map(([id, e]) => Object.assign({ id }, e)).sort((a, b) => String(a.name).localeCompare(b.name));
export const enemies = deck;

/* Whether a new card opens once it's made, or the deck stays put for the next one (remembered on this device). */
const OPEN_AFTER = "oceana-tools-deck-open";
const openAfter = () => { try { return localStorage.getItem(OPEN_AFTER) !== "0"; } catch (e) { return true; } };
/* Cards that are the same: the same kind and name, AC and hit points. */
const sameKey = c => [c.kind || "creature", lc(String(c.name || "").trim()), +c.ac || 0, +c.hp || 0].join("|");
/* Tidy the deck: in each set of matching cards, keep the one set out in the encounter, else the oldest. */
function tidyDeck() {
  const groups = {}; for (const c of deck()) (groups[sameKey(c)] = groups[sameKey(c)] || []).push(c);
  const inUse = new Set(Object.values(store.get("screen/foes") || {}).map(f => f && f.card).filter(Boolean));
  const extra = [];
  for (const g of Object.values(groups)) { if (g.length < 2) continue; g.sort((a, b) => (inUse.has(b.id) - inUse.has(a.id)) || String(a.id).localeCompare(String(b.id))); extra.push(...g.slice(1)); }
  if (!extra.length) return toast("No two cards in the deck are the same.");
  const names = {}; for (const c of extra) names[c.name] = (names[c.name] || 0) + 1;
  confirmTwice("Tidy the Deck?", `${extra.length} extra card${extra.length === 1 ? "" : "s"}: ${Object.entries(names).map(([n, k]) => `${n}${k > 1 ? " x" + k : ""}`).join(", ")}. One of each stays (the one set out in the encounter, or the oldest).`, "Throw out the extras", async () => {
    await store.commit(Object.fromEntries(extra.map(c => ["enemies/" + c.id, null])), { label: "tidying the deck" });
    toast(`${extra.length} extra card${extra.length === 1 ? "" : "s"} thrown out.`);
  });
}
/* Before cards go in, a word if their names are already in the deck. */
function warnDupes(cards, go2) {
  const have = new Set(deck().map(c => lc(c.name))), dup = cards.filter(c => have.has(lc(c.name)));
  if (!dup.length) return go2();
  confirmBox("Already in the Deck", `${dup.map(c => c.name).join(", ")} ${dup.length === 1 ? "is" : "are"} in the deck already. Add ${dup.length === 1 ? "another" : "them again"} anyway?`, "Add anyway", go2);
}
function deckPage(arg, el) {
  if (!isKeeper()) { el.innerHTML = `<div class="card"><p class="note">The Keeper's deck stays face down.</p></div>`; return; }
  if (arg) return cardPage(arg, el);
  const cs = deck(), line = c => `<div class="drow"><div class="row" style="justify-content:space-between"><a class="dhead" href="#/foes/${esc(c.id)}">${esc(c.name)}</a><span class="tag">${c.kind === "ship" ? `ship &middot; hull ${esc(c.ship && c.ship.hullMax || c.hp || "-")}` : `AC ${esc(c.ac ?? "-")} &middot; HP ${esc(c.hp ?? "-")} &middot; init ${sgn(+c.init || 0)}`}${toArr(c.carry).length ? " &middot; carries " + toArr(c.carry).map(x => esc(x.name)).join(", ") : ""}</span></div></div>`;
  el.innerHTML = `<div class="card"><h2>The Enemy Deck</h2><p class="sub">Your foes, beasts and enemy ships. Link a token in Owlbear to a card and it takes the card's HP, AC and initiative bonus; each token keeps its own hit points.</p>
    <h3 class="sub3">Add to the deck</h3>
    <div class="row"><button class="primary" id="bringAll">Bring in the Monster Parts creatures</button></div>
    <div class="row"><button class="primary" id="fromNotes">From the Creatures notes</button><button id="fromShips">From a Ship Types note</button><button id="paste">Paste a stat block</button><button id="fromCrew">From a crew template</button><button id="quick">Quick add</button></div>
    <div class="row" style="margin-top:6px"><button class="sm" id="newFoe">A blank creature</button><button class="sm" id="newShip">A blank enemy ship</button></div>
    <div class="row"><label class="inline"><input type="checkbox" id="openAfter" ${openAfter() ? "checked" : ""}> Open a new card when it's made</label><button class="sm" id="tidy" title="Find cards that are the same and throw out the extras">Tidy the deck</button></div>
    <h3 class="sub3">Creatures</h3><div class="dlist">${cs.filter(c => c.kind !== "ship").map(line).join("") || `<p class="note">No creatures yet.</p>`}</div>
    <h3 class="sub3">Ships</h3><div class="dlist">${cs.filter(c => c.kind === "ship").map(line).join("") || `<p class="note">No enemy ships yet.</p>`}</div>
    <p class="mini">Cards read from a note keep a link to it: "Read it again" on the card brings in what you've changed in the note, and keeps the card's draughts and notes. In Owlbear, a token's right-click menu can also save it to the deck.</p></div>`;
  $("bringAll").onclick = bringAll;
  $("openAfter").onchange = e => { try { localStorage.setItem(OPEN_AFTER, e.target.checked ? "1" : "0"); } catch (x) { } };
  $("tidy").onclick = tidyDeck;
  $("fromNotes").onclick = () => notesDialog("creature");
  $("fromShips").onclick = () => notesDialog("ship");
  $("paste").onclick = pasteDialog;
  $("fromCrew").onclick = crewDialog;
  $("quick").onclick = quickDialog;
  $("newFoe").onclick = () => editDialog({ kind: "creature", name: "", ac: 12, hp: 11, init: 1 }, true);
  $("newShip").onclick = () => editDialog({ kind: "ship", name: "", ac: 15, hp: 200, init: 0, ship: { hullMax: 200, hullDice: "20d10", threshold: 15, init: 0, speedUnit: 20, maxSpeed: 200, weapons: "" } }, true);
}
export function blockHtml(c) {
  const sh = c.ship || {};
  return `<div class="block"><div class="titlerow"><h3>${esc(c.name)}</h3><span class="tag">${c.kind === "ship" ? "Enemy ship" : "Creature"}</span></div>
    ${c.kind !== "ship" && (c.cr || c.size) ? `<p class="mini">${[c.size, c.type, c.cr ? "CR " + c.cr : ""].filter(Boolean).map(esc).join(" &middot; ")}</p>` : ""}
    ${c.kind === "ship" ? `<p><b>AC</b> ${esc(c.ac)} &nbsp; <b>Hull Points</b> ${esc(sh.hullMax || c.hp)}${sh.hullDice ? ` (${esc(sh.hullDice)})` : ""}${sh.threshold ? `, threshold ${esc(sh.threshold)}` : ""} &nbsp; <b>Initiative</b> ${sgn(+(sh.init ?? c.init) || 0)} &nbsp; <b>Speed Unit</b> ${esc(sh.speedUnit || "-")} ft, max ${esc(sh.maxSpeed || "-")} ft</p>${toArr(sh.guns).length ? `<p class="sub3">Guns <span class="mini">(gunners ${sgn(+(sh.gunner ?? 4))} to hit)</span></p>` + sh.guns.map(w => `<p><b><i>${esc(w.name)}${w.side ? ` (${esc(w.side)})` : ""}.</i></b> ${toArr(w.ammo).map(a => `${esc(a.name)}: ${a.attack ? `${sgn(+(sh.gunner ?? 4))} to hit${a.range ? ", " + esc(a.range) + " ft" : ""}, ${a.dice ? esc(a.dice) + " " + esc(a.type || "") : esc(a.text)}` : a.save ? `DC ${esc(a.dc)} ${esc(a.ability)} save, ${esc(a.dice || "")} ${esc(a.type || "")}` : esc(a.text)}`).join("; ") || "<span class=\"mini\">no rounds known</span>"}</p>`).join("") : sh.weapons ? `<p><b>Weapons</b> ${esc(sh.weapons)}</p>` : `<p class="mini">No guns mounted. Edit the card to give her some.</p>`}`
      : `<p><b>AC</b> ${esc(c.ac)} &nbsp; <b>HP</b> ${esc(c.hp)}${c.hpDice ? ` (${esc(c.hpDice)})` : ""} &nbsp; <b>Initiative</b> ${sgn(+c.init || 0)} &nbsp; <b>Speed</b> ${esc(c.speed || "30 ft")}</p>`}
    ${c.saves ? `<p><b>Saves</b> ${esc(c.saves)}</p>` : ""}${c.skills ? `<p><b>Skills</b> ${esc(c.skills)}</p>` : ""}${c.senses ? `<p><b>Senses</b> ${esc(c.senses)}</p>` : ""}
    ${c.defenses ? `<p><b>Defenses</b> ${esc(c.defenses)}</p>` : ""}${c.languages ? `<p><b>Languages</b> ${esc(c.languages)}</p>` : ""}
    ${toArr(c.traits).map(t => `<p><b><i>${esc(t.name)}.</i></b> ${esc(t.text)}</p>`).join("")}
    ${toArr(c.attacks).length ? `<p class="sub3">Actions</p>` + c.attacks.map(a => `<p><b><i>${esc(a.name)}.</i></b> ${a.text ? esc(a.text) : `${a.bonus !== "" && a.bonus != null ? sgn(+a.bonus) + " to hit, " : ""}${esc(a.damage)}${a.note ? `, ${esc(a.note)}` : ""}`}</p>`).join("") : ""}
    ${[["bonus", "Bonus Actions"], ["reactions", "Reactions"], ["legendary", "Legendary Actions"]].map(([k, h]) => toArr(c[k]).length ? `<p class="sub3">${h}</p>` + c[k].map(t => `<p><b><i>${esc(t.name)}.</i></b> ${esc(t.text)}</p>`).join("") : "").join("")}
    ${toArr(c.carry).length ? `<p class="sub3">Carries</p>` + c.carry.map(x => `<p><b>${esc(x.name)}</b> &times;${esc(x.n || 1)}${x.until ? ` <span class="mini">(lasts ${esc(x.until)})</span>` : ""}${x.text ? `<br><span class="mini">${esc(x.text)}</span>` : ""}</p>`).join("") : ""}
    ${toArr(c.wears).length || toArr(c.gear).length ? `<p class="sub3">Wears and Gear</p><p>${esc([...toArr(c.wears), ...toArr(c.gear).map(x => x.name + ((x.n || 1) > 1 ? " x" + x.n : ""))].join(", "))}</p>` : ""}
    ${toArr(c.loot).length ? `<p class="sub3">Loot</p><p>${esc(toArr(c.loot).map(x => x.name + (x.n ? " (" + x.n + ")" : "")).join(", "))}</p>` : ""}
    ${c.notes ? `<p class="note">${esc(c.notes)}</p>` : ""}</div>`;
}
function cardPage(id, el) {
  const c = store.get("enemies/" + id); if (!c) { el.innerHTML = `<div class="card"><p class="note">No such card.</p></div>`; return; }
  c.id = id;
  el.innerHTML = `<div class="card"><div class="titlerow"><h2>${esc(c.name)}</h2><a class="sm" href="#/foes">&larr; The Enemy Deck</a></div>${blockHtml(c)}
    ${c.src ? `<p class="mini">From the note <b>${esc(c.src.title || c.src.slug)}</b>${c.src.at ? ", read " + new Date(c.src.at).toLocaleDateString() : ""}.</p>` : ""}
    <div class="row"><button id="edit">Edit the card</button>${c.src ? `<button id="reread">Read it again</button>` : ""}<button id="copy">Copy it</button><button id="del" class="danger">Throw it out</button></div></div>`;
  if ($("reread")) $("reread").onclick = () => reread(c);
  $("edit").onclick = () => editDialog(c);
  $("copy").onclick = async () => { const n = uid("f"), o = JSON.parse(JSON.stringify(c)); delete o.id; delete o._rev; o.name = c.name + " (copy)"; await store.commit({ ["enemies/" + n]: o }, { label: "copying a card" }); go("foes", n); };
  $("del").onclick = () => confirmTwice("Throw This Card Out?", `${c.name} leaves the deck. Tokens linked to it keep what they have.`, "Throw it out", async () => { await store.commit({ ["enemies/" + id]: null }, { label: "throwing out a card" }); go("foes"); });
}
const lines = (arr, f) => toArr(arr).map(f).join("\n");
/* What a card keeps that the edit form doesn't show: where it came from, its scores and the like. */
const keepOf = c => { const o = {}; for (const k of ["src", "scores", "acNote", "size", "type", "cr", "languages", "defenses"]) if (c[k] != null) o[k] = c[k]; return o; };
async function editDialog(c, fresh) {
  let remedies = [];
  try { const I = await import("./inventory.js"); await (I.catalog().length ? null : I.loadCatalog()); remedies = I.catalog().filter(x => I.useEffect(x)).map(x => ({ name: x.name, fx: I.useEffect(x) })); } catch (e) { }
  const sh = c.ship || {}, ship = c.kind === "ship";
  let book = [];
  if (ship) try { const S = await import("./ship.js"); book = await S.weaponBook(); } catch (e) { }
  ask(`<h2>${fresh ? (ship ? "A New Enemy Ship" : "A New Creature") : "Edit " + esc(c.name)}</h2><div class="grid">
    <label>Name</label><input type="text" name="name" value="${esc(c.name || "")}" required>
    <label>AC</label><input type="number" name="ac" value="${esc(c.ac ?? "")}">
    ${ship ? `<label>Hull Points</label><span class="row"><input type="number" name="hullMax" value="${esc(sh.hullMax ?? "")}" style="width:90px"><input type="text" name="hullDice" value="${esc(sh.hullDice || "")}" placeholder="20d10" style="width:90px"> threshold <input type="number" name="threshold" value="${esc(sh.threshold ?? "")}" style="width:64px"></span>
      <label>Initiative</label><input type="number" name="init" value="${esc(sh.init ?? c.init ?? 0)}">
      <label>Speed Unit / max</label><span class="row"><input type="number" name="speedUnit" value="${esc(sh.speedUnit ?? "")}" style="width:80px"> ft, max <input type="number" name="maxSpeed" value="${esc(sh.maxSpeed ?? "")}" style="width:80px"> ft</span>
      <label>Weapons</label><span><textarea name="weapons" rows="4" placeholder="Cannon, port&#10;Cannon, starboard&#10;Long Gun, bow">${esc(toArr(sh.guns).length ? sh.guns.map(w => w.name + (w.side ? ", " + w.side : "")).join("\n") : String(sh.weapons || "").split(/,\s*/).filter(Boolean).join("\n"))}</textarea>${book.length ? `<span class="mini">One a line, with its side. From Ship Weapons: ${book.map(w => esc(w.name)).join(", ")}</span>` : ""}</span>
      <label>Gunners' attack bonus</label><input type="number" name="gunner" value="${esc(sh.gunner ?? 4)}" title="for her guns' attack rolls">`
    : `<label>HP</label><span class="row"><input type="number" name="hp" value="${esc(c.hp ?? "")}" style="width:90px"><input type="text" name="hpDice" value="${esc(c.hpDice || "")}" placeholder="2d8+2" style="width:100px"></span>
      <label>Initiative bonus</label><input type="number" name="init" value="${esc(c.init ?? 0)}">
      <label>Speed</label><input type="text" name="speed" value="${esc(c.speed || "")}" placeholder="30 ft, swim 30 ft">`}
    <label>Saves</label><input type="text" name="saves" value="${esc(c.saves || "")}" placeholder="Dex +4, Wis +2"><label>Skills</label><input type="text" name="skills" value="${esc(c.skills || "")}">
    <label>Senses</label><input type="text" name="senses" value="${esc(c.senses || "")}">
    <label>Actions</label><textarea name="attacks" rows="4" placeholder="Name | +5 | 1d8+3 slashing | note">${esc(lines(c.attacks, a => [a.name, a.bonus !== "" && a.bonus != null ? sgn(+a.bonus) : "", a.damage, a.note].filter((x, i) => i < 3 || x).join(" | ")))}</textarea>
    <label>Traits</label><textarea name="traits" rows="3" placeholder="Name | what it does">${esc(lines(c.traits, t => t.name + " | " + t.text))}</textarea>
    <label>Bonus actions</label><textarea name="bonus" rows="2" placeholder="Name | what it does">${esc(lines(c.bonus, t => t.name + " | " + t.text))}</textarea>
    <label>Reactions</label><textarea name="reactions" rows="2" placeholder="Name | what it does">${esc(lines(c.reactions, t => t.name + " | " + t.text))}</textarea>
    <label>Legendary</label><textarea name="legendary" rows="2" placeholder="Name | what it does">${esc(lines(c.legendary, t => t.name + " | " + t.text))}</textarea>
    <label>Carries</label><span><textarea name="carry" rows="2" placeholder="Deadman's draught | 1">${esc(lines(c.carry, x => x.name + " | " + (x.n || 1)))}</textarea>${remedies.length ? `<span class="mini">From the Apothecary: ${remedies.slice(0, 40).map(r => esc(r.name)).join(", ")}</span>` : ""}</span>
    <label>Wears</label><textarea name="wears" rows="2" placeholder="Sailor's slops&#10;Wool cloak">${esc(toArr(c.wears).join("\n"))}</textarea>
    <label>Gear</label><textarea name="gear" rows="2" placeholder="Cutlass | 1&#10;Pouch | 1">${esc(lines(c.gear, x => x.name + " | " + (x.n || 1)))}</textarea>
    <label>Loot</label><span><textarea name="loot" rows="2" placeholder="2d6 x 10 SH&#10;Pearl | 1d4&#10;Map of the reef | 25%">${esc(lines(c.loot, x => x.name + (x.n ? " | " + x.n : "")))}</textarea><span class="mini">One line each: coin ("2d6 x 10 SH"), or a thing and how many ("1d4"), or its chance ("25%"). Each copy set out rolls its own.</span></span>
    <label>Notes</label><textarea name="notes">${esc(c.notes || "")}</textarea></div>`, async fd => {
    const g = k => String(fd.get(k) ?? "").trim(), num = k => g(k) === "" ? null : +g(k);
    const atk = g("attacks").split(/\n/).map(l => l.split("|").map(x => x.trim())).filter(a => a[0]).map(([name, b, damage, note]) => ({ name, bonus: b === "" || b == null ? "" : parseInt(b) || 0, damage: damage || "", note: note || "" }));
    const named = k => g(k).split(/\n/).filter(Boolean).map(l => { const i = l.indexOf("|"); return i < 0 ? { name: l.trim(), text: "" } : { name: l.slice(0, i).trim(), text: l.slice(i + 1).trim() }; });
    const trt = named("traits");
    for (const a of atk) { const old = toArr(c.attacks).find(x => x.name === a.name); if (old && old.text) a.text = old.text; }
    const carry = g("carry").split(/\n/).map(l => l.split("|").map(x => x.trim())).filter(a => a[0]).map(([name, n]) => {
      const r = remedies.find(x => lc(x.name) === lc(name)) || remedies.find(x => lc(x.name).startsWith(lc(name)));
      return { name: r ? r.name : name, n: Math.max(1, parseInt(n) || 1), until: r && r.fx ? r.fx.until || "" : "", text: r && r.fx ? String(r.fx.text || "").slice(0, 600) : "" };
    });
    const o = Object.assign({}, keepOf(c), { name: g("name") || "Foe", kind: c.kind || "creature", ac: num("ac") ?? 10, saves: g("saves"), skills: g("skills"), senses: g("senses"), attacks: atk, traits: trt, bonus: named("bonus"), reactions: named("reactions"), legendary: named("legendary"), carry, notes: g("notes"),
      wears: g("wears").split(/\n/).map(x => x.trim()).filter(Boolean),
      gear: g("gear").split(/\n/).map(l => l.split("|").map(x => x.trim())).filter(a => a[0]).map(([name, n]) => ({ name, n: Math.max(1, parseInt(n) || 1) })),
      loot: g("loot").split(/\n/).map(l => l.split("|").map(x => x.trim())).filter(a => a[0]).map(([name, n]) => ({ name, n: n || "" })) });
    if (o.kind === "ship") {
      // each line a weapon and its side; its rounds come from the Ship Weapons note
      const guns = g("weapons").split(/\n/).map(l => l.trim()).filter(Boolean).map(l => { const [name, side] = l.split(",").map(x => x.trim()); const w = book.find(b => lc(b.name) === lc(name)) || book.find(b => lc(name).startsWith(lc(b.name))); return { name: w ? w.name : name, side: (side || "").toLowerCase() || null, ammo: w ? w.ammo : [] }; });
      o.ship = { hullMax: num("hullMax") ?? 100, hullDice: g("hullDice"), threshold: num("threshold") ?? 0, init: num("init") ?? 0, speedUnit: num("speedUnit"), maxSpeed: num("maxSpeed"), guns, weapons: guns.map(w => w.name + (w.side ? " (" + w.side + ")" : "")).join(", "), gunner: num("gunner") ?? 4 };
      o.hp = o.ship.hullMax; o.init = o.ship.init;
      const unknown = guns.filter(w => !w.ammo.length).map(w => w.name); if (unknown.length) toast(`Not in Ship Weapons, so no rounds written: ${unknown.join(", ")}.`);
    }
    else { o.hp = num("hp") ?? 10; o.hpDice = g("hpDice"); o.init = num("init") ?? 0; o.speed = g("speed"); }
    const id = c.id || uid("f");
    await store.commit({ ["enemies/" + id]: o }, { label: fresh ? "a new card for the deck" : "editing " + o.name });
    if (fresh && openAfter()) go("foes", id); else if (fresh) toast(`${o.name} is in the deck.`);
  }, "Keep the card", { wide: true });
}

/* ---------------- Easier ways in ---------------- */
/* Everything on the Monster Parts list that has a free stat block: the System Reference Document's
   (bundled with the tools) and Oceana's own Creatures notes. Cards already in the deck by name are skipped. */
const NOT_FREE = "Hulking Crab, Huge Giant Crab, Giant Spiny Lobster, Hippocamp, Shell Shark, Giant Sea Eel, Giant White Moray Eel, Giant Snapping Turtle, Dolphin, Thousand Teeth, Sperm Whale, Giant Squid, Giant Lightning Eel, Storm Crab, Sea Swan, Lionfin, Seal, Sea Lion, Walrus, Giant Walrus, Two-Headed Plesiosaurus, the young, juvenile and malformed krakens, the sea serpents, the young and ancient dragon turtles, Froghemoth, Guard Drake, greatwyrm dragons, and the sea folk and pirates outside the SRD (kuo-toa, sahuagin priest and baron, locathah, tritons, sea elves, cecaelia, selkies, the kraken cult, merfolk wavebender, pirate admiral, the Ghosts of Saltmarsh crew, swashbuckler)";
async function bringAll() {
  const have = new Set(deck().map(c => lc(c.name)));
  confirmTwice("Bring In the Monster Parts Creatures?", `Every creature on the Monster Parts list with a free stat block goes into the deck: the ones the D&D System Reference Document covers (sharks, crabs, krakens, the chromatic and metallic dragons, sahuagin warriors, pirates and more), and your own Creatures notes. ${have.size ? "Cards already in the deck under the same name are left alone." : ""}`, "Bring them in", async () => {
    toast("Gathering the creatures...");
    const { SRD_FOES } = await import("./foes-srd.js"), u = {}, added = [];
    for (const c of SRD_FOES) { if (have.has(lc(c.name))) continue; const o = JSON.parse(JSON.stringify(c)); delete o.srd; u["enemies/" + uid("f")] = o; have.add(lc(c.name)); added.push(c.name); }
    const ci = await siteIndex();
    for (const n of creatureNotes(ci)) {
      try { readStatBlocks(await pageText(n.slug), n.title).forEach((b, i) => { if (have.has(lc(b.name))) return; u["enemies/" + uid("f")] = cardFrom(b, { slug: n.slug, title: n.title, name: b.name, i, at: Date.now() }); have.add(lc(b.name)); added.push(b.name); }); } catch (e) { }
    }
    if (!added.length) return tell("Nothing New", `<p>Every creature with a free stat block is in the deck already.</p>`);
    await store.commit(u, { label: "bringing in the Monster Parts creatures" });
    tell(`${added.length} Cards Added`, `<p>${esc(added.join(", "))}.</p><p class="mini">Not brought in, because no free stat block exists for them (they're from other books or the 5e Wiki): ${esc(NOT_FREE)}. Paste their stat blocks with Paste a stat block.</p>`, "Good");
  });
}
async function siteIndex() { try { return await (await fetch(SITE_BASE + "static/contentIndex.json", { cache: "no-cache" })).json(); } catch (e) { return {}; } }
async function pageText(slug) { const S = await import("./ship.js"), pg = await fetchPage(slug); return pg ? S.pageToText(pg.doc) : ""; }
const creatureNotes = ci => Object.entries(ci).filter(([, v]) => /(^|\/)creatures\//i.test(v.filePath || "") && !/\/index\.md$/i.test(v.filePath || "")).map(([slug, v]) => ({ slug, title: v.title || slug.split("/").pop() })).sort((a, b) => a.title.localeCompare(b.title));
const shipNotes = ci => Object.entries(ci).filter(([, v]) => /ship types\//i.test(v.filePath || "") && !/\/index\.md$/i.test(v.filePath || "")).map(([slug, v]) => ({ slug, title: v.title || slug.split("/").pop() })).sort((a, b) => a.title.localeCompare(b.title));
/* A creature read from a stat block, as a card. */
const cardFrom = (b, src) => ({ name: b.name, kind: "creature", ac: b.ac, acNote: b.acNote || "", hp: b.hp, hpDice: b.hpDice || "", init: b.init || 0, speed: b.speed || "", saves: b.saves || "", skills: b.skills || "", senses: b.senses || "", languages: b.languages || "", defenses: b.defenses || "", size: b.size || "", type: b.type || "", cr: b.cr || "", scores: b.scores || {}, traits: b.traits || [], attacks: b.attacks || [], bonus: b.bonus || [], reactions: b.reactions || [], legendary: b.legendary || [], carry: [], notes: "", src: src || null });
async function shipCard(n) {
  const S = await import("./ship.js"), st = S.readShipNote(await pageText(n.slug));
  if (st.hullMax == null && st.ac == null) return null;
  return { name: n.title, kind: "ship", ac: st.ac ?? 10, hp: st.hullMax ?? 100, init: st.init || 0, ship: { hullMax: st.hullMax ?? 100, hullDice: st.hullDice || "", threshold: st.threshold || 0, init: st.init || 0, speedUnit: st.speedUnit ?? null, maxSpeed: st.maxSpeed ?? null, weapons: toArr(st.weapons).map(w => w.name + (w.side ? " (" + w.side + ")" : "")).join(", ") }, traits: [], attacks: [], carry: [], notes: "", src: { slug: n.slug, title: n.title, ship: true, at: Date.now() } };
}
async function notesDialog(kind) {
  const ci = await siteIndex(), list = kind === "ship" ? shipNotes(ci) : creatureNotes(ci);
  if (!list.length) return toast(kind === "ship" ? "No Ship Types notes were found on the site." : "No Creatures notes were found on the site. Notes in a draft aren't published, so the tools can't see them.");
  ask(`<h2>${kind === "ship" ? "From a Ship Types Note" : "From the Creatures Notes"}</h2><p class="sub">Tick one or more. ${kind === "ship" ? "Her stat block becomes an enemy ship." : "A note with more than one stat block (a beast and its young) gives a card for each."}</p>
    <div class="choices" style="max-height:340px;overflow:auto">${list.map(n => `<label class="inline"><input type="checkbox" name="n" value="${esc(n.slug)}"> ${esc(n.title)}</label>`).join("")}</div>`, async fd => {
    const picks = fd.getAll("n").map(s => list.find(n => n.slug === s)).filter(Boolean); if (!picks.length) return toast("Tick a note.");
    toast("Reading the notes...");
    const cards = [];
    for (const n of picks) {
      if (kind === "ship") { const c = await shipCard(n); if (c) cards.push(c); continue; }
      readStatBlocks(await pageText(n.slug), n.title).forEach((b, i) => cards.push(cardFrom(b, { slug: n.slug, title: n.title, name: b.name, i, at: Date.now() })));
    }
    if (kind === "ship" && cards.length === 1) { toast("Ship Types notes carry no guns: add hers below."); return editDialog(cards[0], true); }
    review(cards, picks.map(n => n.title).join(", "));
  }, "Read them", { wide: true });
}
function pasteDialog() {
  ask(`<h2>Paste a Stat Block</h2><p class="sub">From a book, a PDF, a website or your own notes. The usual 5e layout reads best: name, Armor Class, Hit Points, Speed, the six scores, then traits and actions.</p><textarea name="t" rows="14" style="width:100%" placeholder="Sailor&#10;Medium humanoid, unaligned&#10;Armor Class 12 (leather armor)&#10;Hit Points 14 (3d8)&#10;..."></textarea>`, fd => {
    const bs = readStatBlocks(String(fd.get("t") || ""), "Pasted creature");
    if (!bs.length) return toast("No stat block found: it needs at least an Armor Class line.");
    review(bs.map(b => cardFrom(b, null)), "the paste");
  }, "Read it", { wide: true });
}
/* What was read, to look over before it goes in the deck. One card opens in full; several are ticked. */
function review(cards, from) {
  if (!cards.length) return toast(`No stat block could be read from ${from}.`);
  if (cards.length === 1) return warnDupes(cards, () => editDialog(cards[0], true));
  ask(`<h2>${cards.length} Stat Blocks Read</h2><p class="sub">From ${esc(from)}. Tick the ones to keep; open any card afterwards to look it over.</p><div class="dlist">${cards.map((c, i) => `<div class="drow"><label class="inline"><input type="checkbox" name="k" value="${i}" checked> <b>${esc(c.name)}</b></label> <span class="tag">${c.kind === "ship" ? `hull ${esc(c.hp)}, AC ${esc(c.ac)}` : `AC ${esc(c.ac)}, HP ${esc(c.hp)}${c.hpDice ? " (" + esc(c.hpDice) + ")" : ""}, init ${sgn(+c.init || 0)}, ${toArr(c.attacks).length} actions`}</span></div>`).join("")}</div>`, async fd => {
    const keep = fd.getAll("k").map(Number), u = {};
    for (const i of keep) u["enemies/" + uid("f")] = cards[i];
    if (!keep.length) return;
    warnDupes(keep.map(i => cards[i]), async () => { await store.commit(u, { label: "adding to the deck" }); toast(`${keep.length} card${keep.length === 1 ? "" : "s"} added to the deck.`); go("foes"); });
  }, "Add them", { wide: true });
}
async function reread(c) {
  if (!c.src) return;
  toast("Reading the note again...");
  let fresh = null;
  if (c.src.ship) fresh = await shipCard({ slug: c.src.slug, title: c.src.title });
  else { const bs = readStatBlocks(await pageText(c.src.slug), c.src.title); const b = bs.find(x => lc(x.name) === lc(c.src.name || "")) || bs[c.src.i || 0]; fresh = b ? cardFrom(b, Object.assign({}, c.src, { at: Date.now() })) : null; }
  if (!fresh) return toast("The note couldn't be read, or its stat block is gone. The card is unchanged.");
  const keep = { name: c.name, carry: c.carry || [], notes: c.notes || "", wears: c.wears || [], gear: c.gear || [], loot: c.loot || [] };
  const o = Object.assign({}, fresh, keep); o.src = Object.assign({}, fresh.src || c.src, { at: Date.now() });
  await store.commit({ ["enemies/" + c.id]: o }, { label: "reading " + c.name + " again" });
  toast(`${c.name} read again from ${c.src.title}.`);
}
function crewDialog() {
  const tpl = crewTemplates(); if (!tpl.length) return toast("No crew templates are loaded.");
  ask(`<h2>From a Crew Template</h2><div class="grid"><label>Template</label><select name="t">${tpl.map(t => `<option>${esc(t.role)}</option>`).join("")}</select><label>Name</label><input type="text" name="n" placeholder="Pirate"></div>`, fd => {
    const t = tpl.find(x => x.role === fd.get("t")) || tpl[0], sc = t.scores || {};
    editDialog({ name: String(fd.get("n") || "").trim() || t.role, kind: "creature", ac: t.ac, acNote: t.acNote || "", hp: t.hp, hpDice: t.hpDice || "", init: Math.floor(((+sc.dex || 10) - 10) / 2), speed: t.speed || "", scores: sc, saves: t.saves || "", skills: t.skills || "", senses: t.senses || "", languages: t.languages || "", attacks: toArr(t.attacks), traits: toArr(t.traits), carry: [] }, true);
  }, "Next");
}
function quickDialog() {
  ask(`<h2>Quick Add</h2><div class="grid"><label>Name</label><input type="text" name="n" required><label>HP</label><input type="number" name="hp" min="1" value="11"><label>AC</label><input type="number" name="ac" value="12"><label>Initiative bonus</label><input type="number" name="i" value="0"><label>Another after</label><input type="checkbox" name="more"></div>`, async fd => {
    const o = { name: String(fd.get("n")).trim(), kind: "creature", hp: Math.max(1, parseInt(fd.get("hp")) || 1), ac: parseInt(fd.get("ac")) || 10, init: parseInt(fd.get("i")) || 0, attacks: [], traits: [], carry: [], notes: "" };
    await store.commit({ ["enemies/" + uid("f")]: o }, { label: "adding to the deck" }); toast(`${o.name} is in the deck.`);
    if (fd.get("more")) setTimeout(quickDialog, 50);
  }, "Add");
}

/* The Deadman's Draught and its kin, for the Owlbear tracker: what a draught does to a foe who drinks it. */
export const isDeadman = name => /dead\s*man'?s draught/i.test(String(name || ""));

register({
  id: "enemies",
  home: [{ label: "The Enemy Deck", route: "foes", note: "The Keeper's foes and enemy ships", order: 45, keeper: true }],
  routes: { foes: deckPage },
});
