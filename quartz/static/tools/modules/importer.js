/* Bringing a character in from a PDF: the Aurora sheet or the official fillable one.
   The PDF is read here in the browser and never stored. Everything is shown for review first;
   on an update, whatever was changed in play asks Keep mine or Take the PDF's. */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, toArr, lc } from "../core/util.js";
import { ask, toast, tell, fitFrame, formSnap, formRestore } from "../core/ui.js";
import { go } from "../core/app.js";
import { readPdf } from "./import/pdftext.js";
import { readAurora, isAurora } from "./import/read-aurora.js";
import { readForm, isFormSheet } from "./import/read-form.js";
import * as IX from "./index/index.js";
import { loadCatalog, catalogMatch, CONTAINERS, capOf, ammoKind, itemsAt, contsFor, SPARE_NAMES, startingClothes, CLOTHES_RE } from "./inventory.js";
import { sheetOf, ABIL, ABIL_NAME, SKILLS, armorClass } from "./sheet.js";

const FEATURE_TYPES = ["Class Feature", "Archetype Feature", "Racial Trait", "Feat", "Feat Feature", "Background Feature", "Sub Race"];
const DEFAULT_ABIL = { bard: "cha", cleric: "wis", druid: "wis", paladin: "cha", ranger: "wis", sorcerer: "cha", warlock: "cha", wizard: "int", artificer: "int", fighter: "int", rogue: "int", "blood hunter": "int" };
const ABL = { strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha" };

/* ---------- From raw reading to a proposed sheet ---------- */
export function readCharacter(pdf) {
  if (isAurora(pdf)) return readAurora(pdf);
  if (isFormSheet(pdf)) return readForm(pdf);
  return null;
}

async function tryIndex(f, fallback) { try { return await f(); } catch (e) { return fallback; } }

export async function enrich(raw) {
  const warn = [];
  const core = await tryIndex(() => IX.coreAll(), null);
  if (!core) warn.push("The rules index couldn't be opened, so nothing was matched to it. Everything printed is still brought in.");
  const levels = {}; for (const c of toArr(raw.classes)) levels[lc(c.name)] = +c.level || 0;
  const total = Object.values(levels).reduce((a, b) => a + b, 0) || raw.level || 1;
  const sheet = {
    name: raw.name || "", player: raw.player || "", species: raw.species || "", background: raw.background || "", alignment: raw.alignment || "",
    xp: raw.xp || null,
    classes: toArr(raw.classes).map(c => ({ name: c.name, sub: c.sub || "", level: +c.level || 0 })),
    scores: Object.assign({ str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, raw.scores || {}),
    saves: raw.saves || {}, skills: raw.skills || {},
    ac: raw.ac != null ? raw.ac : null, acNote: raw.acNote || "", hpMax: raw.hpMax || null,
    speed: Object.assign({ walk: 30 }, raw.speed || {}),
    senses: raw.senses || "", resist: raw.resist || "",
    languages: toArr(raw.languages), profs: Object.assign({ armor: [], weapons: [], tools: [] }, raw.profs || {}),
  };
  // senses written only as a feature ("Darkvision (60 feet)") still belong in Senses
  if (!sheet.senses) {
    const sv = toArr(raw.features).map(f => (f.name + " " + (f.text || "")).match(/\b(darkvision|superior darkvision|blindsight|tremorsense|truesight)\b[^0-9]{0,30}(\d+)\s*(feet|ft)/i)).filter(Boolean);
    if (sv.length) sheet.senses = [...new Set(sv.map(m => m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() + " " + m[2] + " ft."))].join(", ");
  }
  // the class's hit die and spellcasting, from the index where it can
  const casting = [];
  for (const c of sheet.classes) {
    const cr = core ? await tryIndex(() => IX.classByName(c.name), null) : null;
    if (cr && cr.set && cr.set.hd) c.die = cr.set.hd;
    const ab = cr && cr.sc && cr.sc.ab ? ABL[lc(cr.sc.ab)] : null;
    if (ab || DEFAULT_ABIL[lc(c.name)]) {
      const half = ["fighter", "rogue"].includes(lc(c.name));
      if (!half || /eldritch knight|arcane trickster/i.test(c.sub || "")) casting.push({ cls: c.name, ability: ab || DEFAULT_ABIL[lc(c.name)] });
    }
  }
  if (casting.length) sheet.casting = casting;
  // initiative beyond Dexterity (Alert, Jack of all Trades...) kept as a modifier
  const dexMod = Math.floor((sheet.scores.dex - 10) / 2);
  if (raw.init != null && raw.init !== dexMod) sheet.misc = { init: raw.init - dexMod };

  // features: matched to the index by name, uses as printed or worked out
  const owned = new Set(), featureRows = [];
  for (const f of toArr(raw.features)) {
    let hit = null;
    if (core) {
      const k = IX.norm(f.name);
      for (const [id, r] of Object.entries(core)) if (FEATURE_TYPES.includes(r.t) && IX.norm(r.n) === k) { hit = [id, r]; if (r.t !== "Sub Race") break; }
    }
    if (hit) owned.add(hit[0]);
    featureRows.push({ f, hit });
  }
  const ctx = { core: core || {}, owned, levels, level: total, scores: sheet.scores };
  // names that exist only in the 2024 rules, which this table doesn't use
  const only2024 = new Set(core ? toArr((await tryIndex(() => IX.loadPart("core"), {})).only2024).map(IX.norm) : []);
  const features = featureRows.map(({ f, hit }) => {
    const out = { id: uid("f"), name: f.name, text: f.text || "", group: f.group || "class", pick: true };
    if (f.how) out.text = (out.text ? out.text + "\n" : "") + "(" + f.how + ")";
    if (hit) out.src = hit[0];
    else if (only2024.has(IX.norm(f.name))) out.r2024 = true;
    if (f.max) { out.max = f.max; out.refresh = f.refresh || "long"; out.used = 0; }
    else if (hit) { const u = IX.usesOf(hit[1], ctx); if (u.max) { out.max = u.max; out.refresh = u.refresh; out.used = 0; out.worked = true; } }
    if (!out.text && hit) out.text = IX.featureForSheet(hit[0], hit[1], ctx).text;
    return out;
  });

  // spells: the index's card where it knows the spell, the printed one otherwise
  const spells = [];
  for (const sp of toArr(raw.spells)) {
    const hit = core ? await tryIndex(() => IX.findSpell(sp.name), null) : null;
    const cls = sp.cls && sheet.classes.some(c => lc(c.name) === lc(sp.cls)) ? sp.cls : (sp.cls || (casting[0] || {}).cls || "");
    if (hit) { const s = IX.spellForSheet(hit, cls); s.id = uid("s"); s.pick = true; s.matched = true; spells.push(s); }
    else spells.push({ id: uid("s"), name: sp.name, level: sp.level != null ? sp.level : 0, cls, ritual: /ritual/i.test(sp.school || ""), conc: /concentration/i.test(sp.duration || ""), prepared: false, pick: true, levelUnknown: sp.level == null,
      text: [sp.school, sp.time && "Casting time: " + sp.time, sp.range && "Range: " + sp.range, sp.components && "Components: " + sp.components, sp.duration && "Duration: " + sp.duration, "", sp.text].filter(x => x != null && x !== false).join("\n").trim() });
  }

  // gear: the Bazaar first, then Aurora, then as typed; packs opened up
  await tryIndex(() => loadCatalog(), null);
  const items = [];
  const wornNames = new Set(toArr(raw.attacks).map(a => IX.norm(a.name)));
  const addItem = async (it, parent) => {
    const name = it.name, qty = +it.qty || 1;
    const base = String(name).replace(/\s*\+\d+\s*$/, "").replace(/^\+\d+\s+/, "").trim(); // a magic weapon weighs what the plain one does
    const aur = core ? (await tryIndex(() => IX.findItem(name), null)) || (base !== name ? await tryIndex(() => IX.findItem(base), null) : null) : null;
    if (aur && aur.pack && !parent) {
      const all = await tryIndex(() => IX.itemsAll(), {});
      for (const [pid, n] of aur.pack) { const r = all[pid]; if (r) await addItem({ name: r.n, qty: n * qty }, aur.n); }
      return;
    }
    const baz = catalogMatch(name) || (aur ? catalogMatch(aur.n) : null), bazBase = !baz && base !== name ? catalogMatch(base) : null;
    const note = (raw.itemNotes || {})[name] || ((raw.itemCards || {})[name] || {}).text || it.note || "";
    const cardWt = ((raw.itemCards || {})[name] || {}).wt;
    const row = { name: baz ? baz.name.replace(/\s*\(\d+\)\s*$/, "") : parent && aur ? aur.n : name.charAt(0).toUpperCase() + name.slice(1), printed: name, qty, pick: !it.dupe, magic: !!it.magic, worn: !!it.equipped || wornNames.has(IX.norm(name)),
      weight: baz && baz.wt != null ? baz.wt : aur && aur.wt != null ? +aur.wt : it.wt != null ? (it.wt / (/^Crossbow Bolt|Arrow|Bullet|Needle/i.test(name) && it.wt > 0 && qty > 1 ? qty : 1)) : cardWt != null ? cardWt : null,
      status: baz ? "bazaar" : aur ? "aurora" : bazBase ? "base" : "typed", bazaar: baz ? baz.name : bazBase ? bazBase.name : null, note, from: parent || null, stored: it.stored || null };
    if (raw.kind === "aurora" && it.wt != null && qty > 1 && row.status === "typed") row.weight = Math.round(it.wt / qty * 100) / 100;
    items.push(row);
  };
  for (const it of toArr(raw.items)) await addItem(it);
  // an item listed twice on the paper sheet (the same name and count) is probably the same thing
  const seen = new Set();
  for (const it of items) { const k = IX.norm(it.name) + "|" + it.qty; if (seen.has(k) && !it.from) { it.pick = false; it.twice = true; } seen.add(k); }
  // A character's only suit of armor, and only shield, are on them (a fillable sheet doesn't say what's worn)
  const armorRow = it => { const c = catalogMatch(it.bazaar || it.name); return c && /^armou?r$/i.test(c.section || "") ? (/shield/i.test(c.name) ? "shield" : "body") : null; };
  for (const k of ["body", "shield"]) { const rs = items.filter(it => it.pick && armorRow(it) === k); if (rs.length === 1 && !rs[0].worn) { rs[0].worn = true; rs[0].autoWorn = true; } }

  const attacks = toArr(raw.attacks).map(a => ({ name: a.name, hit: a.hit, damage: a.damage, note: [a.range, a.note].filter(Boolean).join(" · "), pick: !items.some(i => IX.norm(i.printed) === IX.norm(a.name) || IX.norm(i.name) === IX.norm(a.name)) }));
  if (raw.coins && Object.values(raw.coins).some(v => v)) warn.push("Aurora's money is left behind: purses are set by hand in shells.");
  if (raw.hpMax && sheet.classes.length) {
    let exp = 0; sheet.classes.forEach(c => { const d = parseInt(String(c.die || "").replace(/\D/g, "")) || ({ barbarian: 12, fighter: 10, paladin: 10, ranger: 10, "blood hunter": 10, sorcerer: 6, wizard: 6 }[lc(c.name)] || 8); exp += d * (+c.level || 0); });
    exp += Math.floor((sheet.scores.con - 10) / 2) * total;
    if (exp > raw.hpMax) warn.push(`The PDF's hit point maximum is ${raw.hpMax}; the full hit die at every level makes it ${exp}. The sheet will offer to fix it.`);
  }
  return { kind: raw.kind, sheet, features, spells, items, attacks, warn, personal: raw.personal || {} };
}

/* ---------- Comparing with a sheet already here ---------- */
const SCALARS = [["species", "Species"], ["background", "Background"], ["alignment", "Alignment"], ["ac", "Armor Class"], ["acNote", "Armor"], ["hpMax", "Hit point maximum"], ["senses", "Senses"], ["resist", "Resistances"]];
const classText = cs => toArr(cs).map(c => `${c.name}${c.sub ? " (" + c.sub + ")" : ""} ${c.level}`).join(", ");
const same = (a, b) => JSON.stringify(a == null ? "" : a) === JSON.stringify(b == null ? "" : b);
/* What the last import wrote, field by field, so anything changed since counts as changed in play
   (however it was changed: Edit, a level-up, a rest...). */
export function importBase(sh, features, spells) {
  const b = { classes: classText(sh.classes), languages: toArr(sh.languages).join(", ") };
  for (const [k] of SCALARS) b[k] = sh[k] == null ? "" : sh[k];
  for (const a of ABIL) { b["scores/" + a] = +((sh.scores || {})[a] || 10); b["saves/" + a] = !!(sh.saves || {})[a]; }
  for (const [k] of SKILLS) b["skills/" + k] = +((sh.skills || {})[k] || 0);
  for (const k of ["walk", "fly", "swim", "climb"]) b["speed/" + k] = +((sh.speed || {})[k] || 0);
  for (const k of ["armor", "weapons", "tools"]) b["profs/" + k] = toArr((sh.profs || {})[k]).slice().sort().join(", ");
  b.features = toArr(features).map(f => IX.norm(f.name)); b.spells = toArr(spells).map(x => IX.norm(x.name));
  return b;
}
/* Firebase keys can't hold "/", so the base is kept with "~" in its keys */
const baseOut = b => Object.fromEntries(Object.entries(b).map(([k, v]) => [k.replace(/\//g, "~"), v]));
const baseIn = b => b ? Object.fromEntries(Object.entries(b).map(([k, v]) => [k.replace(/~/g, "/"), v])) : null;
export function diffSheet(mine, d) {
  const rows = [], inPlay = mine.inPlay || {}, base = baseIn((mine.imported || {}).base);
  const add = (path, label, a, b, played) => {
    if (same(a, b)) return;
    const moved = base && path in base && !same(base[path] == null ? "" : base[path], a == null ? "" : a);
    rows.push({ path, label, mine: a, theirs: b, played: !!(played || moved) });
  };
  // An AC the tools work out from worn armor isn't the PDF's to change, nor a change made in play
  const acAuto = !!armorClass(mine);
  for (const [k, l] of SCALARS) { if (acAuto && (k === "ac" || k === "acNote")) continue; add(k, l, mine[k], d.sheet[k], inPlay[k]); }
  add("classes", "Classes and levels", classText(mine.classes), classText(d.sheet.classes), inPlay.classes);
  for (const a of ABIL) add("scores/" + a, ABIL_NAME[a], +(mine.scores || {})[a] || 10, +(d.sheet.scores[a] || 10), inPlay["scores/" + a] || inPlay.scores);
  for (const a of ABIL) add("saves/" + a, ABIL_NAME[a] + " save proficiency", !!(mine.saves || {})[a], !!d.sheet.saves[a], inPlay.saves);
  for (const [k, , n] of SKILLS) add("skills/" + k, n, +((mine.skills || {})[k] || 0), +(d.sheet.skills[k] || 0), inPlay.skills || inPlay["skills/" + k]);
  for (const k of ["walk", "fly", "swim", "climb"]) add("speed/" + k, "Speed (" + k + ")", +((mine.speed || {})[k] || 0), +(d.sheet.speed[k] || 0), inPlay.speed);
  add("languages", "Languages", toArr(mine.languages).join(", "), d.sheet.languages.join(", "), inPlay.languages);
  for (const k of ["armor", "weapons", "tools"]) add("profs/" + k, "Proficiencies (" + k + ")", toArr((mine.profs || {})[k]).slice().sort().join(", "), toArr(d.sheet.profs[k]).slice().sort().join(", "), inPlay.profs || inPlay["profs/" + k]);
  // features and spells by name
  const byName = l => Object.fromEntries(toArr(l).map((x, i) => [IX.norm(x.name), [x, i]]));
  const lists = [];
  for (const [key, label, list] of [["features", "Feature", d.features.filter(f => !(f.r2024 && f.pick === false))], ["spells", "Spell", d.spells]]) {
    const have = byName(mine[key]), theirs = byName(list);
    for (const [k, [x]] of Object.entries(theirs)) {
      if (!have[k]) lists.push({ key, label, kind: "new", theirs: x, played: !!(base && toArr(base[key]).includes(k)), removedInPlay: !!(base && toArr(base[key]).includes(k)) });
      else {
        const m = have[k][0];
        const changed = key === "features" ? (!same(m.text || "", x.text || "") || !same(+m.max || 0, +x.max || 0)) : !same(+m.level || 0, +x.level || 0);
        if (changed) lists.push({ key, label, kind: "changed", mine: m, theirs: x, played: !!(m.inPlay || inPlay[key]) });
      }
    }
    for (const [k, [m]] of Object.entries(have)) if (!theirs[k]) lists.push({ key, label, kind: "gone", mine: m, played: !!(m.inPlay || inPlay[key]) });
  }
  return { rows, lists };
}

/* ---------- The page ---------- */
let IMP = null;
function importPage(arg, el) {
  const target = arg ? sheetOf(arg) : null;
  if (IMP && IMP.for !== (arg || null)) IMP = null;
  if (!IMP) {
    el.innerHTML = `<div class="card"><h2>${target ? "Update " + esc(target.name) + " from a PDF" : "Bring a Character in from a PDF"}</h2>
      <p class="sub">An Aurora character sheet, or the official fillable sheet. The PDF is read here and never stored; keep the PDFs in a vault folder the site doesn't publish.</p>
      <div class="row"><input type="file" id="pdfIn" accept="application/pdf,.pdf"></div><div id="impMsg"></div></div>`;
    $("pdfIn").onchange = async ev => {
      const f = ev.target.files[0]; if (!f) return;
      $("impMsg").innerHTML = `<p class="note">Reading ${esc(f.name)}...</p>`;
      try {
        const pdf = await readPdf(new Uint8Array(await f.arrayBuffer()));
        const raw = readCharacter(pdf);
        if (!raw) { $("impMsg").innerHTML = `<p class="warn">That doesn't look like an Aurora sheet or the official fillable sheet. If it's a scan or a picture, it can't be read; the sheet can be filled in by hand instead.</p>`; return; }
        const d = await enrich(raw);
        IMP = { for: arg || null, file: f.name, d, target: target ? target.id : null };
        if (!target) { const ex = store.all("sheets").find(s => lc(s.name) === lc(d.sheet.name) && !s.archived); if (ex) IMP.maybe = ex.id; }
        importPage(arg, el); fitFrame();
      } catch (e) {
        const why = /password/i.test(e.message) ? "it's locked with a password" : /invalid pdf|unexpected|structure|xref|header/i.test(e.message) ? "it's damaged, or isn't really a PDF" : e.message;
        $("impMsg").innerHTML = `<p class="warn">That file couldn't be read: ${esc(why)}.</p>`;
      }
    };
    return;
  }
  if (IMP.target) return reviewUpdate(el, sheetOf(IMP.target));
  return reviewNew(el);
}

const STATUS = { bazaar: "the Bazaar", aurora: "Aurora's list", typed: "as printed" , base: "the Bazaar, as the plain weapon" };
function listsHtml(d) {
  const feat = d.features.map((f, i) => `<div class="drow"><label class="inline"><input type="checkbox" data-pf="${i}" ${f.pick ? "checked" : ""}> <b>${esc(f.name)}</b></label> <span class="tag">${esc(f.group)}${f.max ? ` · ${f.max} uses, ${f.refresh === "short" ? "short rest (dawn)" : "long rest"}${f.worked ? " (worked out)" : ""}` : ""}${f.src ? " · in the index" : ""}${f.r2024 ? ` · <span class="warn">2024 rules</span>` : ""}</span>${f.text ? `<div class="mini ftext">${esc(f.text.slice(0, 260))}${f.text.length > 260 ? "..." : ""}</div>` : ""}</div>`).join("");
  const sp = d.spells.map((s, i) => `<div class="drow"><label class="inline"><input type="checkbox" data-ps="${i}" ${s.pick ? "checked" : ""}> <b>${esc(s.name)}</b></label> <span class="tag">${s.levelUnknown ? `<span class="warn">level unknown</span>` : s.level ? "level " + s.level : "cantrip"} · ${esc(s.cls || "")}${s.matched ? " · from the index" : " · from the card"}</span></div>`).join("");
  const it = d.items.map((t, i) => `<div class="drow"><label class="inline"><input type="checkbox" data-pi="${i}" ${t.pick ? "checked" : ""}> <input type="number" data-pq="${i}" value="${t.qty}" min="1" style="width:64px"> <b>${esc(t.name)}</b></label> <span class="tag">${t.status === "typed" ? `<span class="warn">${/\bpack$/i.test(t.name) && !t.from ? "a pack: it opens into its contents once the Rules Index is built" : "not found in the Bazaar or Aurora"}</span>` : "from " + STATUS[t.status]}${lc(t.printed) !== lc(t.name) ? ` (printed "${esc(t.printed)}")` : ""}${t.from ? " · from " + esc(t.from) : ""}${t.worn ? " · worn" : ""}${t.magic ? " · magic" : ""}${t.twice ? " · listed twice on the sheet" : ""}</span>
</div>`).join("");
  const at = d.attacks.map((a, i) => `<div class="drow"><label class="inline"><input type="checkbox" data-pa="${i}" ${a.pick ? "checked" : ""}> <b>${esc(a.name)}</b> ${esc(a.hit || "")} ${esc(a.damage || "")}</label>${a.pick ? "" : ` <span class="tag">the sheet works this one out from the weapon itself</span>`}</div>`).join("");
  return { feat, sp, it, at };
}
function pickLists(d, root) {
  root.querySelectorAll("[data-pf]").forEach(c => d.features[+c.dataset.pf].pick = c.checked);
  root.querySelectorAll("[data-ps]").forEach(c => d.spells[+c.dataset.ps].pick = c.checked);
  root.querySelectorAll("[data-pi]").forEach(c => d.items[+c.dataset.pi].pick = c.checked);
  root.querySelectorAll("[data-pq]").forEach(c => d.items[+c.dataset.pq].qty = Math.max(1, parseInt(c.value) || 1));
  root.querySelectorAll("[data-pa]").forEach(c => d.attacks[+c.dataset.pa].pick = c.checked);
}

/* Things on the sheet that only the 2024 rules have: say so, and suggest leaving them out. */
function ask2024(d, redraw) {
  const flagged = d.features.map((f, i) => [f, i]).filter(([f]) => f.r2024);
  if (!flagged.length || d.asked2024) return;
  d.asked2024 = true;
  ask(`<h2>From the 2024 Rules</h2><p class="sub">${flagged.length === 1 ? "This comes" : "These come"} from the 2024 rules, which this table doesn't use. The suggested fix is to leave ${flagged.length === 1 ? "it" : "them"} out, and choose what the older rules give at that level instead (the level-up assistant can offer it).</p>
    <div class="dlist">${flagged.map(([f, i]) => `<div class="drow"><b>${esc(f.name)}</b><div class="row"><label class="inline"><input type="radio" name="x${i}" value="out" checked> Leave it out</label><label class="inline"><input type="radio" name="x${i}" value="keep"> Keep it anyway</label></div></div>`).join("")}</div>`,
    fd => { for (const [f, i] of flagged) { f.pick = fd.get("x" + i) !== "out"; f.kept2024 = f.pick; } redraw(); }, "Settle them", { cancelText: "Decide on the list" });
}
function reviewNew(el) {
  const snap = formSnap(el.querySelector("#impForm"));
  const d = IMP.d, s = d.sheet, L = listsHtml(d);
  el.innerHTML = `<div class="card"><h2>Look It Over</h2><p class="sub">Read from ${esc(IMP.file)}. Change anything that came out wrong, untick what shouldn't come in, then keep it.</p>
    ${d.warn.map(w => `<p class="warn">${esc(w)}</p>`).join("")}
    ${IMP.maybe ? `<p class="warn">There's already a character named ${esc(s.name)}. <button class="sm" id="asUpdate">Update that sheet instead</button></p>` : ""}
    <form id="impForm"><div class="grid">
      <label>Name</label><input type="text" name="name" value="${esc(s.name)}" required><label>Player</label><input type="text" name="player" value="${esc(s.player)}">
      <label>Called</label><select name="pronoun"><option value="he">he / him</option><option value="she">she / her</option><option value="they" selected>they / them</option></select>
      <label>Species</label><input type="text" name="species" value="${esc(s.species)}"><label>Background</label><input type="text" name="background" value="${esc(s.background)}">
      <label>Classes</label><input type="text" name="classes" value="${esc(classText(s.classes))}"><label>Alignment</label><input type="text" name="alignment" value="${esc(s.alignment)}">
      ${ABIL.map(a => `<label>${ABIL_NAME[a]}</label><input type="number" name="${a}" value="${s.scores[a]}" min="1" max="30">`).join("")}
      <label>Armor Class</label><input type="number" name="ac" value="${s.ac != null ? s.ac : ""}"><label>Hit point maximum</label><input type="number" name="hpMax" value="${s.hpMax || ""}">
      <label>Speed</label><input type="number" name="walk" value="${s.speed.walk || 30}"><label>Senses</label><input type="text" name="senses" value="${esc(s.senses)}">
      <label>Languages</label><input type="text" name="languages" value="${esc(s.languages.join(", "))}">
    </div>
    <p class="mini">Saves: ${ABIL.filter(a => s.saves[a]).map(a => ABIL_NAME[a]).join(", ") || "none"}. Skills: ${SKILLS.filter(([k]) => s.skills[k]).map(([k, , n]) => n + (s.skills[k] === 2 ? " (expertise)" : "")).join(", ") || "none"}.</p>
    <h3 class="sub3">Features (${d.features.length})</h3><div class="dlist">${L.feat || `<p class="note">None read.</p>`}</div>
    <h3 class="sub3">Spells (${d.spells.length})</h3><div class="dlist">${L.sp || `<p class="note">None read.</p>`}</div>
    <h3 class="sub3">Gear (${d.items.length})</h3><p class="mini">Goes into ${esc(s.name || "their")}'s inventory. Quivers, bolt cases and shot bags are filled from the ammunition.</p><div class="dlist">${L.it || `<p class="note">None read.</p>`}</div>
    ${d.attacks.length ? `<h3 class="sub3">Attacks</h3><div class="dlist">${L.at}</div>` : ""}
    <div class="row" style="margin-top:12px"><button type="button" class="primary" id="impKeep">Keep this character</button><button type="button" id="impBack">Start over</button></div></form></div>`;
  formRestore($("impForm"), snap);
  ask2024(d, () => reviewNew(el));
  if ($("asUpdate")) $("asUpdate").onclick = () => { IMP.target = IMP.maybe; IMP.for = IMP.maybe; go("import", IMP.maybe); };
  $("impBack").onclick = () => { IMP = null; importPage(null, el); };
  $("impKeep").onclick = async () => {
    const f = $("impForm"); if (!f.reportValidity()) return;
    const fd = new FormData(f); pickLists(d, f);
    const sh = JSON.parse(JSON.stringify(s));
    for (const k of ["name", "player", "species", "background", "alignment", "senses", "pronoun"]) sh[k] = String(fd.get(k) || "").trim();
    for (const a of ABIL) sh.scores[a] = parseInt(fd.get(a)) || 10;
    sh.ac = fd.get("ac") === "" ? null : parseInt(fd.get("ac")); sh.hpMax = parseInt(fd.get("hpMax")) || null; sh.hp = sh.hpMax;
    sh.speed.walk = parseInt(fd.get("walk")) || 30;
    sh.languages = String(fd.get("languages") || "").split(",").map(x => x.trim()).filter(Boolean);
    sh.classes = parseClasses(String(fd.get("classes") || ""), s.classes);
    const id = lc(sh.name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || uid("pc");
    if (store.get("sheets/" + id)) return toast("There's already a character by that name; update that sheet instead.");
    await saveNew(id, sh, d);
    toast(sh.name + " is aboard.");
    IMP = null; go("sheet", id);
  };
}
export function parseClasses(text, prev = []) {
  return text.split(",").map(x => x.trim()).filter(Boolean).map(part => {
    const m = part.match(/^(.+?)(?:\s*\(([^)]*)\))?\s+(\d+)$/);
    const name = m ? m[1].trim() : part, old = prev.find(c => lc(c.name) === lc(name)) || {};
    return { name, sub: m && m[2] ? m[2].trim() : "", level: m ? +m[3] : 1, die: old.die };
  });
}
async function saveNew(id, sh, d) {
  sh.features = d.features.filter(f => f.pick).map(clip);
  sh.spells = d.spells.filter(s => s.pick).map(clip);
  sh.attacks = d.attacks.filter(a => a.pick).map(a => ({ name: a.name, hit: a.hit, damage: a.damage, note: a.note }));
  sh.insp = 0; sh.imported = { file: IMP.file, kind: d.kind, date: store.get("meta/date") || null, base: baseOut(importBase(sh, sh.features, sh.spells)) };
  const u = { ["sheets/" + id]: sh };
  Object.assign(u, itemUpdates("pc:" + id, d.items.filter(i => i.pick)));
  // Everyone starts dressed: common clothes, unless the sheet brought clothes of its own
  if (!d.items.some(i => i.pick && CLOTHES_RE.test(i.name))) startingClothes(id, u);
  else for (const k of Object.keys(u)) if (u[k] && u[k].name && CLOTHES_RE.test(u[k].name)) { u[k].worn = true; u[k].loc = "carried"; }
  await store.commit(u, { label: "bringing in " + sh.name });
}
const clip = x => { const o = Object.assign({}, x); for (const k of ["pick", "matched", "levelUnknown", "group", "worked", "r2024", "kept2024"]) delete o[k]; return o; };
// Items into the inventory; ammunition fills quivers and cases first
export function itemUpdates(at, list, existing = []) {
  const u = {}, conts = existing.filter(i => i.holds).map(i => Object.assign({}, i));
  const ammo = [];
  for (const it of list) {
    const kind = ammoKind(it.name), cont = CONTAINERS.find(c => c.re.test(it.name));
    if (kind && !cont && !it.magic) { ammo.push([kind, it.qty, it]); continue; }
    const id = uid("i");
    const bz = catalogMatch(it.bazaar || it.name), chg = (String((bz || {}).note || "").match(/(\d+)\s+(uses|charges)\b/i) || [])[1];
    u["items/" + id] = { chargesMax: chg ? +chg : null, charges: chg ? +chg : null, name: it.name, qty: it.qty, at, loc: it.stored ? "stowed" : (it.worn || cont) ? "carried" : "backpack", worn: !!it.worn || !!cont, magic: !!it.magic, notes: it.note || "", bazaar: it.bazaar || null, holds: cont ? cont.holds : null, cap: cont ? capOf(it.name, cont) : null, ready: 0 };
    if (cont) conts.push(Object.assign({ id }, u["items/" + id]));
  }
  for (const [kind, n0] of ammo) {
    let n = n0;
    for (const c of contsFor(conts.map(c => u["items/" + c.id] ? Object.assign({ id: c.id }, u["items/" + c.id]) : c), kind)) {
      const key = "items/" + c.id + "/ready", path = "items/" + c.id;
      const now = u[path] ? u[path].ready : (u[key] != null ? u[key] : c.ready || 0);
      const put = Math.min((c.cap || 20) - now, n); if (put <= 0) continue;
      if (u[path]) { u[path].ready = now + put; if (u[path].holds === "gun") u[path].load = kind; } else { u[key] = now + put; if (c.holds === "gun" || c.holds === "ball") u["items/" + c.id + "/load"] = kind; }
      n -= put;
    }
    if (n > 0) {
      const names = SPARE_NAMES;
      const ex = Object.entries(u).find(([k, v]) => v && v.spare === kind);
      if (ex) ex[1].qty += n; else u["items/" + uid("i")] = { name: names[kind], qty: n, at, loc: "backpack", spare: kind };
    }
  }
  return u;
}

function reviewUpdate(el, mine) {
  const snap = formSnap(el.querySelector("#updForm"));
  const d = IMP.d, diff = diffSheet(mine, d);
  const show = v => esc(typeof v === "boolean" ? (v ? "yes" : "no") : v === "" || v == null ? "(none)" : String(v));
  const skillName = v => ["none", "proficient", "expertise"][+v] || v;
  const rowHtml = (r, i) => {
    const fmtv = v => r.path.startsWith("skills/") ? skillName(v) : show(v);
    return `<div class="drow"><b>${esc(r.label)}</b>: ${fmtv(r.mine)} &rarr; ${fmtv(r.theirs)}<div class="row">${r.played
      ? `<span class="chip">changed in play</span><label class="inline"><input type="radio" name="r${i}" value="mine" required> Keep mine</label><label class="inline"><input type="radio" name="r${i}" value="pdf"> Take the PDF's</label>`
      : `<label class="inline"><input type="checkbox" name="r${i}" value="pdf" checked> Take the PDF's</label>`}</div></div>`;
  };
  const listHtml = (x, i) => {
    const what = x.kind === "new" ? (x.removedInPlay ? `<b>${esc(x.theirs.name)}</b> was taken off the sheet in play, and is still on the PDF` : `New on the PDF: <b>${esc(x.theirs.name)}</b>`) : x.kind === "gone" ? `<b>${esc(x.mine.name)}</b> is on the sheet but not on the PDF` : `<b>${esc(x.mine.name)}</b> reads differently on the PDF`;
    const choice = x.played
      ? `<span class="chip">changed in play</span><label class="inline"><input type="radio" name="l${i}" value="mine" required> Keep mine</label><label class="inline"><input type="radio" name="l${i}" value="pdf"> Take the PDF's</label>`
      : `<label class="inline"><input type="checkbox" name="l${i}" value="pdf" ${x.kind === "gone" ? "" : "checked"}> ${x.kind === "new" ? "Add it" : x.kind === "gone" ? "Remove it" : "Take the PDF's"}</label>`;
    return `<div class="drow">${esc(x.label)}: ${what}${x.kind === "changed" && x.theirs.text ? `<div class="mini ftext">${esc(String(x.theirs.text).slice(0, 220))}</div>` : ""}<div class="row">${choice}</div></div>`;
  };
  const have = new Set(itemsAt("pc:" + mine.id).map(i => IX.norm(i.name)));
  const newItems = d.items.map((t, i) => [t, i]).filter(([t]) => !have.has(IX.norm(t.name)));
  el.innerHTML = `<div class="card"><h2>Update ${esc(mine.name)}</h2><p class="sub">Read from ${esc(IMP.file)}. Here is everything that differs. Where something was changed in play, choose which stands.</p>
    ${d.warn.map(w => `<p class="warn">${esc(w)}</p>`).join("")}
    <form id="updForm">
    ${d.sheet.name && IX.norm(d.sheet.name) !== IX.norm(mine.name) ? `<p class="warn">This PDF is for <b>${esc(d.sheet.name)}</b>, not ${esc(mine.name)}.</p><label class="inline"><input type="checkbox" name="sameChar" required> It's ${esc(mine.name)} all the same; go on</label>` : ""}
    <h3 class="sub3">The Sheet</h3><div class="dlist">${diff.rows.map(rowHtml).join("") || `<p class="note">Nothing differs.</p>`}</div>
    <h3 class="sub3">Features and Spells</h3><div class="dlist">${diff.lists.map(listHtml).join("") || `<p class="note">Nothing differs.</p>`}</div>
    <h3 class="sub3">Gear on the PDF that isn't in the inventory</h3><p class="mini">The inventory moves in play, so nothing here comes in unless ticked.</p>
    <div class="dlist">${newItems.map(([t, i]) => `<div class="drow"><label class="inline"><input type="checkbox" data-ni="${i}"> ${t.qty} x <b>${esc(t.name)}</b></label> <span class="tag">from ${STATUS[t.status]}</span></div>`).join("") || `<p class="note">Nothing new.</p>`}</div>
    <div class="row" style="margin-top:12px"><button type="button" class="primary" id="updKeep">Make the changes</button><button type="button" id="updBack">Start over</button></div></form></div>`;
  formRestore($("updForm"), snap);
  ask2024(d, () => reviewUpdate(el, mine));
  $("updBack").onclick = () => { IMP = null; importPage(mine.id, el); };
  $("updKeep").onclick = async () => {
    const f = $("updForm");
    if (!f.reportValidity()) return toast("Choose Keep mine or Take the PDF's for each change made in play.");
    const fd = new FormData(f), u = {}, base = "sheets/" + mine.id + "/";
    diff.rows.forEach((r, i) => {
      if (fd.get("r" + i) !== "pdf") return;
      if (r.path === "classes") u[base + "classes"] = d.sheet.classes;
      else if (r.path === "languages") u[base + "languages"] = d.sheet.languages;
      else if (r.path.startsWith("profs/")) u[base + r.path] = d.sheet.profs[r.path.slice(6)];
      else if (r.path.startsWith("skills/")) u[base + r.path] = r.theirs || null;
      else if (r.path.startsWith("saves/")) u[base + r.path] = r.theirs || null;
      else u[base + r.path] = r.theirs;
      if (r.played) u[base + "inPlay/" + r.path] = null;
    });
    const feats = toArr(mine.features).slice(), spells = toArr(mine.spells).slice();
    const listOf = k => k === "features" ? feats : spells;
    const drop = { features: new Set(), spells: new Set() };
    diff.lists.forEach((x, i) => {
      if (fd.get("l" + i) !== "pdf") return;
      const L = listOf(x.key);
      if (x.kind === "new") L.push(clip(x.theirs));
      else if (x.kind === "gone") drop[x.key].add(x.mine);
      else { const j = L.indexOf(x.mine); const keep = x.key === "features" ? { used: x.mine.used || 0 } : { prepared: !!x.mine.prepared }; L[j] = Object.assign(clip(x.theirs), keep, { id: x.mine.id }); }
    });
    u[base + "features"] = feats.filter(x => !drop.features.has(x));
    u[base + "spells"] = spells.filter(x => !drop.spells.has(x));
    u[base + "imported"] = { file: IMP.file, kind: d.kind, date: store.get("meta/date") || null, base: baseOut(importBase(d.sheet, d.features, d.spells)) };
    const picked = []; f.querySelectorAll("[data-ni]").forEach(c => { if (c.checked) picked.push(d.items[+c.dataset.ni]); });
    Object.assign(u, itemUpdates("pc:" + mine.id, picked, itemsAt("pc:" + mine.id)));
    await store.commit(u, { label: "updating " + mine.name + " from a PDF" });
    toast(mine.name + "'s sheet is brought up to date.");
    IMP = null; go("sheet", mine.id);
  };
}

register({
  id: "importer",
  routes: { import: importPage },
});
