/* The character sheet.
   data/sheets/{id} {
     name, player, species, background, alignment, xp, portrait,
     classes: [{ name, sub, level, die }],                  die like "d8"
     scores: { str, dex, con, int, wis, cha },
     saves: { str: true, ... }, skills: { stealth: 1 | 2 }, (1 proficient, 2 expertise), jack (half proficiency)
     misc: { init, ac, hpPerLevel, save, speed }, ac, acNote, sinks (heavy or medium armor in the water),
     hpMax, hp, temp, hd: { d8: used }, death: { s, f },
     speed: { walk, fly, swim, climb }, senses, languages, resist, profs: { armor, weapons, tools, vehicles },
     attacks: [{ name, ability, prof, bonus, dice, type, range, props, note }]   written in by hand or from the PDF
     atk: { itemId: { ability, bonus } }                     how the tools work out a carried weapon
     features: [{ id, name, text, max, used, refresh: "short"|"long"|"dawn"|"day"|"", inPlay }],
     casting: [{ cls, ability }], slots: { 1: used, ... }, pact: used, spells: [{ id, name, level, cls, prepared, always, ritual, conc, text }],
     conditions: [names], effects: { id: { name, text, from, until, date } }, conc: spell name,
     insp: number, training: [{ id, what, cat, need, done, today, trainer }], inPlay: { path: true },
     guns: { itemId: { wet, loaded } }, archived
   }
   Exhaustion lives on the soul in the bunks (one shared number), so it is read from People. */
import { register, registry } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, fmt, rnd, roll, toArr, sum, cap, lc, clean } from "../core/util.js";
import { say, rule, ruleNum, ruleSection } from "../core/text.js";
import { ask, toast, confirmBox, confirmTwice, snark, tell, closeAll, fitFrame } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go, route, render } from "../core/app.js";
import { readSite, col, price } from "../core/bazaar.js";
import { fmtDate } from "../core/date.js";
import { entries, renderLog, who as whoName } from "../core/log.js";
import { place, places, peopleAt, linkedTo, personName, removePeople, addRow, movePeople, PLACE_EXTRAS } from "./people.js";
import { itemsAt, fireOne, payDialog, ammoState, takeSpare, pcWeather, spendCharge, chargesLeft } from "./inventory.js";
import { breakDawn, dawnDialog } from "./dawn.js";
import { houseTraining } from "./weather.js";
/* A use of a healer's kit: from the part-used one of a stack; an empty kit is thrown away. */
function useKit1(k, u) { if (k.chargesMax) return spendCharge(k, u); const q = +k.qty || 1; u["items/" + k.id + (q > 1 ? "/qty" : "")] = q > 1 ? q - 1 : null; return true; }

/* ---------------- The numbers ---------------- */
export const ABIL = ["str", "dex", "con", "int", "wis", "cha"];
export const ABIL_NAME = { str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma" };
export const SKILLS = [["acrobatics", "dex", "Acrobatics"], ["animal handling", "wis", "Animal Handling"], ["arcana", "int", "Arcana"], ["athletics", "str", "Athletics"], ["deception", "cha", "Deception"], ["history", "int", "History"], ["insight", "wis", "Insight"], ["intimidation", "cha", "Intimidation"], ["investigation", "int", "Investigation"], ["medicine", "wis", "Medicine"], ["nature", "int", "Nature"], ["perception", "wis", "Perception"], ["performance", "cha", "Performance"], ["persuasion", "cha", "Persuasion"], ["religion", "int", "Religion"], ["sleight of hand", "dex", "Sleight of Hand"], ["stealth", "dex", "Stealth"], ["survival", "wis", "Survival"]];
export const CONDITIONS = ["Blinded", "Charmed", "Deafened", "Frightened", "Grappled", "Incapacitated", "Invisible", "Paralyzed", "Petrified", "Poisoned", "Prone", "Restrained", "Stunned", "Unconscious"];
const HIT_DIE = { barbarian: 12, fighter: 10, paladin: 10, ranger: 10, "blood hunter": 10, artificer: 8, bard: 8, cleric: 8, druid: 8, monk: 8, rogue: 8, warlock: 8, sorcerer: 6, wizard: 6 };
export const mod = s => Math.floor(((+s || 10) - 10) / 2);
const sgn = n => (n >= 0 ? "+" : "") + n;
export const level = s => sum(toArr(s.classes), c => +c.level || 0) || 1;
export const prof = s => 2 + Math.floor((level(s) - 1) / 4);
const dieOf = c => { const d = parseInt(String(c.die || "").replace(/\D/g, "")); return d || HIT_DIE[lc(c.name)] || 8; };
/* The weather's penalty for how they're dressed: Acrobatics, Sleight of Hand, Stealth, Dexterity saves. */
export const WX_SKILLS = ["acrobatics", "sleight of hand", "stealth"];
export const wxPen = s => { try { return s && s.id ? pcWeather(s.id).pen || 0 : 0; } catch (e) { return 0; } };
export const saveBonus = (s, a) => mod((s.scores || {})[a]) + ((s.saves || {})[a] ? prof(s) : 0) + (+((s.misc || {}).save) || 0) + (a === "dex" ? wxPen(s) : 0);
export function skillBonus(s, key) {
  const sk = SKILLS.find(x => x[0] === key), p = (s.skills || {})[key] || 0;
  return mod((s.scores || {})[sk[1]]) + (p === 2 ? 2 * prof(s) : p === 1 ? prof(s) : s.jack ? Math.floor(prof(s) / 2) : 0) + (WX_SKILLS.includes(key) ? wxPen(s) : 0);
}
export const passive = (s, key) => 10 + skillBonus(s, key);
export const initiative = s => mod((s.scores || {}).dex) + (+((s.misc || {}).init) || 0);
/* Max HP is always the maximum: a full hit die at every level, plus Constitution, plus known bonuses. */
export function expectedHp(s) {
  const cls = toArr(s.classes); if (!cls.length) return null;
  const con = mod((s.scores || {}).con), lv = level(s);
  let hp = sum(cls, c => dieOf(c) * (+c.level || 0)) + con * lv;
  const feats = toArr(s.features).map(f => lc(f.name));
  if (feats.some(n => /^tough\b/.test(n))) hp += 2 * lv;
  if (feats.some(n => /dwarven toughness/.test(n)) || /hill dwarf/i.test(s.species || "")) hp += lv;
  if (feats.some(n => /draconic resilience/.test(n))) hp += sum(cls.filter(c => /sorcerer/i.test(c.name)), c => +c.level || 0);
  return hp + (+((s.misc || {}).hpPerLevel) || 0) * lv;
}
/* Spell slots: one multiclass table, pact magic apart. */
const SLOTS = [[], [2], [3], [4, 2], [4, 3], [4, 3, 2], [4, 3, 3], [4, 3, 3, 1], [4, 3, 3, 2], [4, 3, 3, 3, 1], [4, 3, 3, 3, 2], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1, 1], [4, 3, 3, 3, 3, 1, 1, 1, 1], [4, 3, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 3, 2, 2, 1, 1]];
const FULL = ["bard", "cleric", "druid", "sorcerer", "wizard"], HALF = ["paladin", "ranger"], THIRD = { fighter: /eldritch knight/i, rogue: /arcane trickster/i };
export function casterLevel(s) {
  let lv = 0;
  for (const c of toArr(s.classes)) {
    const n = lc(c.name), l = +c.level || 0;
    if (FULL.includes(n)) lv += l; else if (HALF.includes(n)) lv += Math.floor(l / 2); else if (n === "artificer") lv += Math.ceil(l / 2);
    else if (THIRD[n] && THIRD[n].test(c.sub || "")) lv += Math.floor(l / 3);
  }
  // a single half or third caster uses their own table, which the multiclass one matches once rounded as above
  const only = toArr(s.classes).filter(c => FULL.includes(lc(c.name)) || HALF.includes(lc(c.name)) || lc(c.name) === "artificer" || (THIRD[lc(c.name)] && THIRD[lc(c.name)].test(c.sub || "")));
  if (only.length === 1 && HALF.includes(lc(only[0].name)) && (+only[0].level || 0) >= 2) lv = Math.ceil((+only[0].level || 0) / 2);
  return Math.min(20, lv);
}
export const slotMax = s => SLOTS[casterLevel(s)] || [];
const PACT = [[0, 0], [1, 1], [2, 1], [2, 2], [2, 2], [2, 3], [2, 3], [2, 4], [2, 4], [2, 5], [2, 5], [3, 5], [3, 5], [3, 5], [3, 5], [3, 5], [3, 5], [4, 5], [4, 5], [4, 5], [4, 5]];
export function pact(s) { const w = toArr(s.classes).find(c => lc(c.name) === "warlock"); if (!w) return null; const [n, lv] = PACT[Math.min(20, +w.level || 0)]; return { n, lv }; }
const PREP = { cleric: l => l, druid: l => l, wizard: l => l, paladin: l => Math.floor(l / 2), artificer: l => Math.floor(l / 2) };
export function prepLimit(s, cls, ability) {
  const c = toArr(s.classes).find(x => lc(x.name) === lc(cls)); if (!c || !PREP[lc(cls)]) return null;
  return Math.max(1, mod((s.scores || {})[ability]) + PREP[lc(cls)](+c.level || 0));
}
const DEFAULT_ABIL = { bard: "cha", cleric: "wis", druid: "wis", paladin: "cha", ranger: "wis", sorcerer: "cha", warlock: "cha", wizard: "int", artificer: "int", fighter: "int", rogue: "int" };
export const spellDC = (s, ab) => 8 + prof(s) + mod((s.scores || {})[ab]);
export const spellAtk = (s, ab) => prof(s) + mod((s.scores || {})[ab]);

/* ---------------- Attacks from what's carried ---------------- */
let ARMS = null, ARMOR = null;
/* An item's own AC (custom armor made by hand) wins over the Arms page. */
export const armorOf = i => i && i.ac && +i.ac.base ? { name: i.name, shield: !!i.ac.shield, base: +i.ac.base, dex: !!i.ac.dex, max: i.ac.max != null && i.ac.max !== "" ? +i.ac.max : null, swim: i.ac.swim || "" } : armorFor(i && i.name);
export const armorFor = name => { if (!ARMOR) return null; const n = lc(name).replace(/\s*\+\d+$/, "").replace(/,?\s*\+\d+\s*$/, "").trim(); return ARMOR[n] || null; };
/* Armor Class from what is worn: body armor, a shield, Unarmored Defense, and the sheet's own AC bonus.
   Worked out when the character owns armor or a shield, or has an unarmored defense; otherwise the AC
   as written stands. "Work out AC from worn armor" in Edit turns it off. */
export function armorClass(s) {
  if (s.acAuto === false || !ARMOR) return null;
  const all = itemsAt("pc:" + s.id), worn = all.filter(i => i.worn);
  const feats = toArr(s.features).map(f => lc(f.name)), cls = toArr(s.classes).map(c => lc(c.name));
  const unarmored = feats.some(n => /unarmored defense|draconic resilience/.test(n));
  // armor the Arms page doesn't know can't be counted, so the typed AC stands
  if (all.some(i => !armorOf(i) && !i.holds && /\barmou?r\b|\bmail\b|\bplate\b|breastplate|\bshield\b/i.test(i.name))) return null;
  // a hide or shell of its own (Tortle, Lizardfolk, Warforged...) keeps the AC typed on the sheet
  if (!unarmored && !all.some(i => i.worn && armorOf(i)) && feats.some(n => /natural armor|armored casing|integrated protection|tortle protection|shell defense/.test(n))) return null;
  const sc = s.scores || {}, dex = mod(sc.dex);
  const body = worn.map(i => [i, armorOf(i)]).find(([, a]) => a && !a.shield), sh = worn.map(i => [i, armorOf(i)]).find(([, a]) => a && a.shield);
  let ac, note = [];
  if (body) { const [i, a] = body; ac = a.base + (a.dex ? (a.max != null ? Math.min(dex, a.max) : dex) : 0) + magicOf(i.name); note.push(i.name);
    if (feats.some(n => /^defense$|fighting style.*defense/.test(n))) { ac += 1; note.push("Defense"); } }
  else if (feats.some(n => /unarmored defense/.test(n)) && cls.includes("barbarian")) { ac = 10 + dex + mod(sc.con); note.push("Unarmored Defense"); }
  else if (feats.some(n => /unarmored defense/.test(n)) && cls.includes("monk") && !sh) { ac = 10 + dex + mod(sc.wis); note.push("Unarmored Defense"); }
  else if (feats.some(n => /draconic resilience/.test(n))) { ac = 13 + dex; note.push("Draconic Resilience"); }
  else { ac = 10 + dex; note.push("no armor"); }
  if (sh) { ac += sh[1].base + magicOf(sh[0].name); note.push(sh[0].name.replace(/^shield/i, "shield")); }
  const bonus = +((s.misc || {}).ac) || 0; if (bonus) { ac += bonus; note.push((bonus > 0 ? "+" : "") + bonus + " other"); }
  const swim = body ? lc(body[1].swim) : "";
  return { ac, note: note.join(", "), sinks: /sinks/.test(swim), swimDis: /disadvantage/.test(swim) };
}
export async function loadArms() {
  try {
    const site = await readSite({ only: ["arms"] }), pg = site.pages.arms, out = {};
    if (pg) for (const t of pg.tables) {
      const d = col(t.head, /^damage$/i), pr = col(t.head, /^properties$/i); if (d < 0) continue;
      for (const r of t.rows) { if (!r[0]) continue; const m = String(r[d]).match(/(\d+d\d+|\d+)\s*([a-z]+)?/i); out[lc(r[0].replace(/\*+/g, ""))] = { name: r[0].replace(/\*+/g, ""), dice: m ? m[1] : "", type: m && m[2] ? lc(m[2]) : "", props: pr >= 0 ? String(r[pr] || "") : "", cat: t.h2 || t.h1 || "" }; }
    }
    ARMS = Object.assign({}, ARMS || {}, out);   // the Bazaar wins over the index
    // Armor: its AC ("11 + Dex", "14 + Dex (max 2)", "18", "+2") and what it does in the water
    ARMOR = {};
    if (pg) for (const t of pg.tables) {
      const a = col(t.head, /^ac$/i), sw = col(t.head, /^swimming$/i); if (a < 0) continue;
      for (const r of t.rows) { const nm = String(r[0] || "").replace(/\*+/g, "").trim(), ac = String(r[a] || "").trim(); if (!nm || !ac) continue;
        const m = ac.match(/^([+]?)(\d+)\s*(\+\s*dex)?(?:\s*\(max\s*(\d+)\))?/i); if (!m) continue;
        const rec = { name: nm, shield: !!m[1], base: +m[2], dex: !!m[3], max: m[4] != null ? +m[4] : null, swim: sw >= 0 ? String(r[sw] || "") : "" };
        ARMOR[lc(nm)] = rec; ARMOR[lc(nm) + " armor"] = rec; }
    }
  } catch (e) { ARMS = ARMS || {}; }
}
/* Weapons the Bazaar doesn't sell (or a site without its Arms page) come from the rules index. */
export function addIndexArms(items) {
  ARMS = ARMS || {};
  for (const r of Object.values(items || {})) {
    if (r.t !== "Weapon" || !r.dmg || !r.dmg.d) continue;
    const k = lc(r.n); if (ARMS[k]) continue;
    const sup = toArr(r.sup).map(x => String(x).replace(/^id_.*_property_/, "")), has = w => sup.some(x => x.includes(w));
    const props = [has("ammunition") && "ammunition" + (r.rng ? ` (range ${r.rng})` : ""), has("finesse") && "finesse", has("light") && "light", has("heavy") && "heavy", has("loading") && "loading", has("thrown") && "thrown" + (r.rng ? ` (range ${r.rng})` : ""), (has("two_handed") || has("twohanded")) && "two-handed", has("reach") && "reach", r.vers && `versatile (${r.vers})`, has("firearm") && "firearm"].filter(Boolean).join(", ");
    const cat = has("simple") ? "Simple Weapons" : has("martial") ? "Martial Weapons" : "";
    ARMS[k] = { name: r.n, dice: r.dmg.d, type: lc(r.dmg.t || ""), props, cat, fromIndex: true };
  }
}
export const armsFor = name => { if (!ARMS) return null; const n = lc(name).replace(/\s*\+\d+$/, "").trim(); return ARMS[n] || Object.values(ARMS).find(w => n.startsWith(lc(w.name))) || null; };
/* A gunsmith's mod changes the gun: its ranges, its die, its properties. A mod the tools don't know
   is shown with the gun so it isn't forgotten. */
const DIE_UP = { d4: "d6", d6: "d8", d8: "d10", d10: "d12", d12: "d12" };
export function withMod(w, mod) {
  if (!w || !mod) return w;
  const m = lc(mod), o = Object.assign({}, w);
  let p = String(w.props || "");
  const ranges = f => { p = p.replace(/\((\d+)\/(\d+)\)/, (x, a, b) => `(${Math.round(f * a / 5) * 5}/${Math.round(f * b / 5) * 5})`); };
  const add = x => { if (!new RegExp("\\b" + x + "\\b", "i").test(p)) p = p ? p + ", " + x : x; };
  const drop = x => { p = p.split(/,\s*/).filter(y => lc(y.trim()) !== x).join(", "); };
  if (/rifled/.test(m)) ranges(1.5);
  else if (/rain lock/.test(m)) add("sure-fire");
  else if (/cut-?down/.test(m)) { ranges(0.5); add("close quarters"); }
  else if (/wide bore/.test(m)) p = p.replace(/scatter \((\d+)-ft/i, (x, a) => `scatter (${+a + 5}-ft`);
  else if (/heavy bore/.test(m)) { o.dice = String(w.dice).replace(/d(4|6|8|10|12)\b/, d => DIE_UP[d] || d); drop("light"); add("heavy"); }
  else if (/double barrel/.test(m)) { drop("light"); add("heavy"); add("double barrel (a second shot once per turn, ignoring loading)"); }
  else if (/engraved/.test(m)) add("engraved (+1 Charisma (Intimidation) while drawn)");
  else add(mod);
  if (/rifled|rain lock|cut-?down|wide bore|heavy bore/.test(m)) add(lc(mod));
  o.props = p; o.mod = mod;
  return o;
}
const magicOf = name => { const m = String(name).match(/\+(\d)\b/); return m ? +m[1] : 0; };
/* The 2014 levels of exhaustion, each with those below it */
const EXH = ["Disadvantage on ability checks", "Speed halved", "Disadvantage on attack rolls and saving throws", "Hit point maximum halved", "Speed reduced to 0", "Death"];
const exhaustionText = n => EXH.slice(0, Math.min(6, n)).join("; ") + ".";
const k0 = o => Object.keys(o).length > 0;
export const ammoFor = (name, a) => /crossbow/i.test(name) ? "bolt" : /blowgun/i.test(name) ? "needle" : /sling/i.test(name) ? "sling" : (a.gun || /firearm|pistol|musket|blunderbuss|gun|arquebus|dragoon/i.test(name + " " + (a.props || "") + " " + (a.cat || ""))) ? (/scatter/i.test(a.props || "") ? "shot" : "ball") : "arrow";
/* Spells that hit or call for a save, read from their text, for the Attacks table */
export function spellAttacks(s) {
  const lv = level(s), tier = lv >= 17 ? 4 : lv >= 11 ? 3 : lv >= 5 ? 2 : 1;
  const cast = toArr(s.casting), abilOf = sp => (cast.find(c => lc(c.cls) === lc(sp.cls || "")) || {}).ability || DEFAULT_ABIL[lc(sp.cls || "")] || (cast[0] || {}).ability || DEFAULT_ABIL[lc((toArr(s.classes)[0] || {}).name || "")] || "int";
  const out = [];
  toArr(s.spells).forEach((sp, i) => {
    const t = String(sp.text || ""), l = +sp.level || 0;
    if (l > 0 && !(sp.prepared || sp.always || !needsPrep(s, sp))) return;
    const atk = /(ranged|melee) spell attack/i.test(t), sv = t.match(/(strength|dexterity|constitution|intelligence|wisdom|charisma) saving throw/i);
    const dm = t.match(/(\d+)d(\d+)(?:\s*\+\s*your spellcasting ability modifier)?\s+([a-z]+)\s+damage/i);
    if (!atk && !sv) return; if (!dm && !atk) return;
    const ab = abilOf(sp), n = dm ? +dm[1] * (l === 0 && /increases by|reaches 5th level|5th level \(/i.test(t) ? tier : 1) : 0;
    out.push({ i, name: sp.name, level: l, hit: atk ? sgn(spellAtk(s, ab)) : `DC ${spellDC(s, ab)} ${cap(sv[1].slice(0, 3))}`, dmg: dm ? `${n}d${dm[2]}${/spellcasting ability modifier/i.test(dm[0]) ? sgn(mod((s.scores || {})[ab])) : ""} ${lc(dm[3])}` : "", conc: !!sp.conc });
  });
  return out;
}
const needsPrep = (s, sp) => ["cleric", "druid", "paladin", "wizard", "artificer"].includes(lc(sp.cls || ""));
/* Martial Arts: the monk's unarmed strike, and Dexterity and the Martial Arts die for monk weapons */
const maDie = s => { const m = toArr(s.classes).find(c => lc(c.name) === "monk"); if (!m || !toArr(s.features).some(f => /martial arts/i.test(f.name))) return null; const l = +m.level || 1; return l >= 17 ? 10 : l >= 11 ? 8 : l >= 5 ? 6 : 4; };
const monkWeapon = (s, w) => lc(w.name) === "shortsword" || (/simple/i.test(w.cat || "") && /melee/i.test(w.cat || "") && !/two-handed|heavy/i.test(w.props || "")) || toArr(s.features).some(f => new RegExp("kensei weapon.*" + lc(w.name).replace(/[^a-z ]/g, ""), "i").test(lc(f.name)));
export function carriedAttacks(s) {
  const out = [];
  for (const i of itemsAt("pc:" + s.id).filter(i => i.worn)) {
    const w0 = withMod(armsFor(i.name), i.mod); if (!w0) continue; const w = Object.assign({}, w0);
    const props = lc(w.props), ranged = /ammunition|range/.test(props) && !/thrown/.test(props), ma = maDie(s), mw = ma && !ranged && monkWeapon(s, w), finesse = /finesse/.test(props) || !!mw;
    if (mw) { const d = +(String(w.dice).match(/d(\d+)/) || [])[1] || 0; if (ma > d) w.dice = (String(w.dice).match(/^(\d+)d/) || [, "1"])[1] + "d" + ma; }
    const set = (s.atk || {})[i.id] || {};
    const best = mod(s.scores.str) >= mod(s.scores.dex) ? "str" : "dex";
    const ab = set.ability || (finesse ? best : ranged ? "dex" : "str");
    const profd = proficientWith(s, w), mag = magicOf(i.name) + (+set.bonus || 0);
    // In the off hand (a bonus action): no ability modifier on the damage unless it's negative, or the
    // character fights in the Two-Weapon style
    const off = !!set.off && !ranged, twf = off && hasStyle(s, "two-weapon fighting"), dmgMod = off && !twf ? Math.min(0, mod(s.scores[ab])) : mod(s.scores[ab]);
    const vers = (props.match(/versatile \((\d+d\d+)\)/) || [])[1];
    out.push({ id: i.id, name: i.name, ability: ab, finesse, hit: mod(s.scores[ab]) + (profd ? prof(s) : 0) + mag, dice: w.dice, vers: off ? null : vers, dmg: dmgMod + mag, off, oneHand: !/two-handed/.test(props) && !ranged, light: /\blight\b/.test(props), type: w.type, props: w.props, ranged, item: i, profd, loading: /loading/.test(props), gun: /firearm|misfire|gunpowder|pistol|musket|blunderbuss|gun/.test(lc(w.name + " " + w.props + " " + w.cat)), sureFire: /sure-?fire/.test(props) });
  }
  const ma = maDie(s);
  if (ma) { const ab = mod(s.scores.dex) >= mod(s.scores.str) ? "dex" : "str"; out.push({ id: "unarmed", name: "Unarmed strike (Martial Arts)", ability: ab, finesse: true, hit: mod(s.scores[ab]) + prof(s), dice: "1d" + ma, dmg: mod(s.scores[ab]), type: "bludgeoning", props: "Martial Arts", ranged: false, profd: true, unarmed: true }); }
  return out;
}
/* A fighting style the character has, from a feature named for it or chosen under Fighting Style. */
export const hasStyle = (s, style) => toArr(s.features).some(f => lc(f.name).includes(style) || (/fighting style/i.test(f.name) && lc(f.text || "").startsWith(style)) || lc(f.choice || "") === style);
/* What may go in the off hand: a light weapon; any one-handed one with Dual Wielder; or one the
   character has trained to use there (the "Off-hand weapon" training). */
export function offHandOk(s, a) {
  if (a.light) return true;
  if (toArr(s.features).some(f => /dual wielder/i.test(f.name))) return true;
  const base = lc(String(a.name).replace(/\s*\+\d+$/, ""));
  return toArr(s.offhand).some(n => lc(n) === base || base.includes(lc(n)));
}
function proficientWith(s, w) {
  const p = lc(toArr((s.profs || {}).weapons).join(", ")), n = lc(w.name), cat = lc(w.cat);
  if (p.includes(n) || p.includes(n + "s")) return true;
  if (/simple/.test(cat) && /simple/.test(p)) return true;
  if (/martial/.test(cat) && /martial/.test(p)) return true;
  if (/firearm|gun/.test(cat + n) && /firearm/.test(p)) return true;
  return false;
}

/* ---------------- Pages ---------------- */
const sheets = () => store.all("sheets").filter(s => !s.archived).sort((a, b) => String(a.name).localeCompare(b.name));
/* "He is", "She is", "They are", for log lines */
export const pron = s => ({ he: ["He", "is", "his"], she: ["She", "is", "her"], they: ["They", "are", "their"] })[(s && s.pronoun) || "they"] || ["They", "are", "their"];
export const sheetOf = id => { const s = store.get("sheets/" + id); return s ? Object.assign({ id, scores: {}, saves: {}, skills: {}, classes: [] }, s, { scores: Object.assign({ str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, s.scores || {}) }) : null; };
const save = (id, u, label, log) => store.commit(Object.fromEntries(Object.entries(u).map(([k, v]) => ["sheets/" + id + "/" + k, v])), { label, log });
const personOf = id => linkedTo("pc", id);
const classLine = s => toArr(s.classes).map(c => `${c.name}${c.sub ? " (" + c.sub + ")" : ""} ${c.level}`).join(" / ") || "No class yet";

function listPage(arg, el) {
  const ss = sheets();
  el.innerHTML = `<div class="card"><h2>Characters</h2><p class="sub">Any player may open and change any sheet.</p>
    <div class="dlist">${ss.map(s => { const p = personOf(s.id), pl = p ? place(p.place) : null; return `<div class="drow"><div class="row" style="justify-content:space-between"><a class="dhead" href="#/sheet/${esc(s.id)}">${esc(s.name)}</a><span class="tag">${esc(classLine(sheetOf(s.id)))}${pl ? " &middot; " + esc(pl.name) : ""}</span></div></div>`; }).join("") || `<p class="note">No characters yet.</p>`}</div>
    <div class="row" style="margin-top:10px"><button id="newSheet">A new character</button>${registry.routes["import"] ? `<button id="importPdf">Bring one in from a PDF</button>` : ""}<button id="party">The party at a glance</button></div></div>`;
  $("newSheet").onclick = () => ask(`<h2>A New Character</h2><div class="grid"><label>Name</label><input type="text" name="n" required><label>Player</label><input type="text" name="p"></div>`, async fd => {
    const name = String(fd.get("n")).trim(), id = lc(name).replace(/[^a-z0-9]+/g, "-") || uid("pc");
    if (store.get("sheets/" + id)) return toast("There's already a character by that name.");
    const { startingClothes } = await import("./inventory.js");
    await store.commit(startingClothes(id, { ["sheets/" + id]: { name, player: String(fd.get("p") || "").trim(), scores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, insp: 0 } }), { label: "a new character" });
    go("sheet", id);
  }, "Make the sheet");
  if ($("importPdf")) $("importPdf").onclick = () => go("import");
  $("party").onclick = () => go("party");
}

const TAB_KEY = "oceana-tools-sheet-tab";
let INSP_SEEN = {};
/* The weather where they are, and what it costs them for how they're dressed. */
const DRESS_SAY = { none: "nothing warm", warm: "warm", cold: "cold-weather gear", full: "cold-weather gear, hat and gloves" };
function wxChip(s) {
  const w = pcWeather(s.id); if (!w.temp) return "";
  const t = w.temp[0].toUpperCase() + w.temp.slice(1);
  if (w.off) return ` <span class="chip" title="The Keeper has them out of the weather">${esc(t)}: sheltered</span>${isKeeper() ? `<button class="sm" id="wxOff">Back in the weather</button>` : ""}`;
  return w.pen ? ` <span class="chip dis" title="To Sail checks, Acrobatics, Sleight of Hand, Stealth and Dexterity saves">${esc(t)}: ${w.pen} (${esc(DRESS_SAY[w.dress] || w.dress)})</span>${isKeeper() ? `<button class="sm" id="wxOff" title="Shelter, magic or anything else that keeps the weather off them">Sheltered</button>` : ""}` : "";
}
function sheetPage(id, el) {
  const s = sheetOf(id);
  if (!s) { el.innerHTML = `<div class="card"><p class="note">That character isn't here.</p></div>`; return; }
  // Each sheet opens on its main page; a tab chosen is kept for that sheet only while this window is open
  let tab = "main"; try { tab = sessionStorage.getItem(TAB_KEY + "-" + id) || "main"; } catch (e) { }
  const p = personOf(id), pl = p ? place(p.place) : null, ex = p ? (p.ex || 0) : (s.ex || 0);
  const exp = expectedHp(s), lowHp = exp != null && (+s.hpMax || 0) < exp;
  // Inspiration awarded while the sheet is open
  const seenKey = "oceana-tools-insp-" + id; let seen = null; try { seen = localStorage.getItem(seenKey); } catch (e) { }
  if (seen != null && +s.insp > +seen) setTimeout(() => tell("Inspiration Awarded!", `<p class="sub">${esc(s.name)} now holds ${s.insp} Inspiration.</p>`), 50);
  try { localStorage.setItem(seenKey, String(+s.insp || 0)); } catch (e) { }
  const tabs = [["main", "Sheet"], ["features", "Features"], ["spells", "Spells"], ["effects", "Effects"], ["training", "Training"], ["log", "Log"]];
  el.innerHTML = `<div class="card sheet">
    <div class="titlerow"><div><h2>${esc(s.name)}</h2><p class="sub">${[s.species, classLine(s), s.background].filter(Boolean).map(esc).join(" &middot; ")}${pl ? ` &middot; at <a href="#/place/${esc(pl.id)}">${esc(pl.name)}</a>` : ` &middot; <span class="warn">not anywhere yet, so no dawns pass for them</span>`} <button class="sm" id="moveMe">${pl ? "Move..." : "Put somewhere..."}</button>${pl ? ` <button class="sm" id="dawnHere">Dawn here...</button>` : ""}</p></div>
      <div class="row"><a class="sm" href="#/sheets">&larr; All Sheets</a><a class="sm" href="#/inv/pc:${esc(id)}">Inventory</a><button class="sm" id="edit">Edit</button>${registry.routes["import"] ? `<a class="sm" href="#/import/${esc(id)}">Update from a PDF</a>` : ""}${registry.routes["levelup"] ? `<a class="sm" href="#/levelup/${esc(id)}">Level up</a>` : ""}${s.lrest ? `<button class="sm" id="breakRest">Break the long rest</button>` : `<button class="sm" id="longRest">Begin long rest</button>`}${docHere(p) ? `<button class="sm" id="doctor">See the doctor</button>` : ""}</div></div>
    <div class="row chips">${toArr(s.conditions).map(c => `<span class="chip bad">${esc(c)}</span>`).join("")}${s.conc ? `<span class="chip">Concentrating: ${esc(s.conc)}</span>` : ""}${ex ? `<span class="chip bad">Exhaustion ${ex}</span>` : ""}${s.lrest ? `<span class="chip good">Long rest: day ${+s.lrest.day || 0} of ${ruleNum("rest", "long_rest_days", 3)}${pl && pl.id !== s.lrest.place ? " (left the place: it breaks at the next dawn)" : ""}</span>` : ""}
      <span class="chip ${+s.insp ? "good" : ""}">Inspiration ${+s.insp || 0}</span>${isKeeper() ? `<button class="sm" id="giveInsp">Award</button>` : ""}${+s.insp ? `<button class="sm" id="useInsp">Use one</button>` : ""}${wxChip(s)}</div>
    <div class="tabs">${tabs.map(([k, l]) => `<button type="button" data-tab="${k}" class="${tab === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div id="sheetBody"></div></div>`;
  el.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => { try { sessionStorage.setItem(TAB_KEY + "-" + id, b.dataset.tab); } catch (e) { } sheetPage(id, el); fitFrame(); });
  $("edit").onclick = () => editDialog(id);
  $("moveMe").onclick = () => moveDialog(s);
  if ($("dawnHere")) $("dawnHere").onclick = () => dawnDialog(pl.id);
  if ($("longRest")) $("longRest").onclick = () => longRest(id);
  if ($("breakRest")) $("breakRest").onclick = () => confirmBox("Break the Long Rest?", `${esc(s.name)} gives up the rest, and the days already spent count for nothing.`, "Break it", () => save(id, { lrest: null }, "breaking the long rest", { kind: "rest", text: say("sheet.restBroken", { name: s.name }), person: p && p.id }));
  if ($("doctor")) $("doctor").onclick = () => doctorVisit(id);
  if ($("wxOff")) $("wxOff").onclick = () => store.commit({ ["sheets/" + id + "/wxOff"]: s.wxOff ? null : true }, { label: s.wxOff ? "the weather counts again" : "out of the weather" });
  if ($("giveInsp")) $("giveInsp").onclick = () => { const mx = ruleNum("inspiration", "max", 5); if ((+s.insp || 0) >= mx) return toast(`${s.name} already holds the most (${mx}).`); save(id, { insp: (+s.insp || 0) + 1 }, "awarding Inspiration", { kind: "insp", text: say("sheet.inspAward", { name: s.name }), person: p && p.id }); };
  if ($("useInsp")) $("useInsp").onclick = () => save(id, { insp: Math.max(0, (+s.insp || 0) - 1) }, "using Inspiration", { kind: "insp", text: say("sheet.inspSpend", { name: s.name }), person: p && p.id });
  const body = $("sheetBody");
  ({ main: mainTab, features: featuresTab, spells: spellsTab, effects: effectsTab, training: trainingTab, log: logTab }[tab] || mainTab)(s, body, { p, ex, exp, lowHp });
}

/* ---------------- The main tab ---------------- */
/* ---------------- Actions ----------------
   Everything a character can do, grouped as it's used at the table: attacks, spells and features.
   A button only where doing it spends something (a use, a point, a slot, ammunition). */
const GROUPS = [["action", "Actions"], ["bonus", "Bonus actions"], ["reaction", "Reactions"], ["other", "Other features"]];
const groupOf = t => { t = String(t || "");
  // Aurora tags a feature at its end: (Action), (Bonus Action), (Reaction), (Attack)
  const tag = (t.match(/\((bonus action|reaction|action|attack)\)\s*$/i) || [])[1];
  if (tag) return /bonus/i.test(tag) ? "bonus" : /reaction/i.test(tag) ? "reaction" : "action"; if (/\bbonus action\b/i.test(t)) return "bonus"; if (/\b(use|take|as) (?:your |a |an )?reaction\b|\bas a reaction\b|\byour reaction\b/i.test(t)) return "reaction"; if (/\b(as an|use an|use your|take the|take an|you can use your) action\b|\bmagic action\b|\baction to\b/i.test(t)) return "action"; return "other"; };
const NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, a: 1, an: 1 };
// Pools other features draw from, by the words their text uses
const POOLS = [[/\bki points?\b/i, /^ki\b|ki points/i, "ki"], [/\bsorcery points?\b/i, /sorcery points|font of magic/i, "sorcery points"], [/\bsuperiority di(?:c)?e\b/i, /superiority dice|combat superiority/i, "superiority dice"], [/\bchannel divinity\b/i, /^channel divinity/i, "Channel Divinity"], [/\buse of (?:your )?wild shape\b|\bexpend (?:a|one) use of wild shape\b/i, /^wild shape/i, "Wild Shape"], [/\bbardic inspiration\b/i, /^bardic inspiration/i, "Bardic Inspiration"]];
function featureCost(s, f) {
  const feats = toArr(s.features), t = String(f.text || "");
  if (f.max) return { pool: feats.indexOf(f), n: 1, own: true };
  for (const [use, poolName, word] of POOLS) {
    if (!use.test(t)) continue;
    const pi = feats.findIndex(x => x !== f && x.max && poolName.test(x.name)); if (pi < 0) continue;
    const m = t.match(new RegExp("(?:spend|expend)s?\\s+(\\d+|one|two|three|four|five|a|an)\\s+(?:use of\\s+(?:your\\s+)?)?" + use.source.replace(/^\\b|\\b$/g, ""), "i"));
    return { pool: pi, n: m ? (+m[1] || NUMW[lc(m[1])] || 1) : 1, word };
  }
  return null;
}
const lastsFor = t => { const m = String(t || "").match(/\b(?:for|lasts(?: for)?)\s+(1|one|an?|\d+)\s+(rounds?|minutes?|hours?)\b/i); return m ? (/^(one|an?)$/i.test(m[1]) ? "1" : m[1]) + " " + lc(m[2]) : ""; };
/* Natural weapons from species features (or the species itself) */
const NATURAL = [[/cat'?s claws|tabaxi/i, "Claws", "1d4", "slashing"], [/leonin|^claws$/i, "Claws", "1d4", "slashing"], [/\bbite\b|hungry jaws|lizardfolk/i, "Bite", "1d6", "piercing"], [/tortle/i, "Claws", "1d4", "slashing"], [/\bhorns?\b|minotaur/i, "Horns", "1d6", "piercing"], [/talons|aarakocra/i, "Talons", "1d4", "slashing"], [/hooves|centaur/i, "Hooves", "1d4", "bludgeoning"], [/\bram\b|satyr/i, "Ram", "1d4", "bludgeoning"]];
export function naturalAttacks(s) {
  const names = toArr(s.features).map(f => f.name).concat([s.species || ""]), out = [], seen = new Set(), sc = s.scores || {};
  for (let [re, name, dice, type] of NATURAL) {
    if (seen.has(name) || !names.some(n => re.test(n))) continue; seen.add(name);
    const ft = toArr(s.features).find(f => re.test(f.name)), d2 = ft && String(ft.name + " " + (ft.text || "")).match(/(\d+d\d+)/);   // the sheet's own die wins (a house rule)
    if (d2) dice = d2[1];
    const ab = maDie(s) && mod(sc.dex) > mod(sc.str) ? sc.dex : sc.str;   // a monk strikes with Dexterity
    out.push({ name: name + " (natural)", hit: mod(ab) + prof(s), dice, dmg: mod(ab), type });
  }
  // A dragonborn's breath: a save, its damage growing with level, its type from the ancestry
  const bw = toArr(s.features).find(f => /breath weapon/i.test(f.name));
  if (bw) {
    const lv = level(s), n = lv >= 16 ? 5 : lv >= 11 ? 4 : lv >= 6 ? 3 : 2;
    const ty = ((toArr(s.features).map(f => f.name + " " + (f.text || "")).join(" ") + " " + (s.species || "")).match(/\b(acid|cold|fire|lightning|poison)\b/i) || [, "fire"])[1].toLowerCase();
    const shape = /cold|poison/.test(ty) ? "15-foot cone" : /acid|lightning/.test(ty) ? "5 by 30 ft. line" : "15-foot cone";
    out.push({ name: "Breath Weapon", save: `DC ${8 + mod(sc.con) + prof(s)} ${/cold|poison/.test(ty) ? "Con" : "Dex"}`, dice: n + "d6", type: ty, note: shape, feat: toArr(s.features).indexOf(bw) });
  }
  return out;
}
let OPEN_OTHER = false, OPEN_BASIC = false;
try { OPEN_BASIC = localStorage.getItem("oceana-tools-basic") === "1"; OPEN_OTHER = localStorage.getItem("oceana-tools-other") === "1"; } catch (e) { }
/* The actions anyone can take, for reference (2014 SRD, in brief). Nothing to spend, so no buttons. */
const BASIC = [
  ["Action", [["Attack", "Make one melee or ranged attack (more with Extra Attack). In place of one attack you can grapple (Athletics against their Athletics or Acrobatics) or shove a creature prone or 5 feet away."],
    ["Cast a Spell", "Cast a spell with a casting time of 1 action."], ["Dash", "Gain extra movement equal to your speed this turn."],
    ["Disengage", "Your movement doesn't provoke opportunity attacks for the rest of the turn."], ["Dodge", "Until your next turn, attacks against you have disadvantage if you can see the attacker, and you make Dexterity saves with advantage."],
    ["Help", "Give an ally advantage on their next check for a task you could help with, or on their next attack against a creature within 5 feet of you."],
    ["Hide", "Make a Dexterity (Stealth) check to hide, when you're out of sight."], ["Ready", "Choose a trigger and an action (or a move); when the trigger happens before your next turn, you take it with your reaction. A readied spell needs concentration."],
    ["Search", "Look for something: a Wisdom (Perception) or Intelligence (Investigation) check."], ["Use an Object", "Use something that takes an action, or a second object interaction."],
    ["Improvise", "Anything else you can think of; the Keeper says what it takes."]]],
  ["Bonus Action", [["Off-hand attack", "After you attack with a light weapon in one hand (or an off-hand weapon you've trained), attack with the other. No ability modifier to its damage, unless it's negative or you have the Two-Weapon Fighting style."]]],
  ["Reaction", [["Opportunity attack", "When a creature you can see leaves your reach, make one melee attack against it."], ["Readied action", "Take the action you readied when its trigger happens."]]],
  ["Free", [["Object interaction", "Draw or sheathe a weapon, open a door, pick something up: one a turn for free."], ["Talk", "A few words, in or out of turn."], ["Drop", "Let go of something you hold."]]],
];
const basicHtml = () => `<details id="basicF"${OPEN_BASIC ? " open" : ""} class="basicacts"><summary>Basic actions</summary>${BASIC.map(([g, xs]) => `<p class="sub3">${g}</p>${xs.map(([n, t]) => `<p class="mini"><b>${n}.</b> ${t}</p>`).join("")}`).join("")}</details>`;
const activeFx = (s, name) => Object.entries(s.effects || {}).filter(([, e]) => e && e.from === "used" && lc(e.name) === lc(name)).map(([k]) => k);
/* Wild Shape: choose a beast (kept on the sheet for next time), spend the use, and the beast's
   hit points and AC stand in front of the character's until it drops or they change back. */
const shapeFxKey = s => Object.entries(s.effects || {}).filter(([, e]) => e && e.shape).map(([k]) => k);
function endShapeFx(s) { const u = {}; for (const k of shapeFxKey(s)) u["effects/" + k] = null; return u; }
function wildShape(s, c) {
  const beasts = s.beasts || {}, names = Object.keys(beasts);
  const druid = toArr(s.classes).find(x => lc(x.name) === "druid"), hours = Math.max(1, Math.floor((+(druid || {}).level || 2) / 2));
  const h0 = ask(`<h2>Wild Shape</h2><p class="sub">For up to ${hours} hour${hours === 1 ? "" : "s"}. A beast used before is kept here; a new one is written in once.</p>
    <div class="grid"><label>Beast</label><select name="b">${names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("")}<option value="__new">A new beast...</option></select>
    <label>Name</label><input type="text" name="n" placeholder="Brown bear"><label>Hit points</label><input type="number" name="hp" min="1"><label>AC</label><input type="number" name="ac" min="1">
    <label>Speed, attacks</label><input type="text" name="at" placeholder="40 ft., climb 30 ft. Bite +6, 1d8+4; Claws +6, 2d6+4"></div>`, fd => {
    const pick = fd.get("b"), old = beasts[pick];
    const b = pick !== "__new" && old ? old : { name: String(fd.get("n") || "").trim(), hp: parseInt(fd.get("hp")) || 0, ac: parseInt(fd.get("ac")) || 10, attacks: String(fd.get("at") || "").trim() };
    if (!b.name || !b.hp) return toast("Give the beast a name and its hit points.");
    const pf = toArr(s.features)[c.pool], k = uid("e");
    save(s.id, { ["features/" + c.pool + "/used"]: (+pf.used || 0) + c.n, shape: { name: b.name, hp: b.hp, hpMax: b.hp, ac: b.ac, attacks: b.attacks }, ["beasts/" + b.name.replace(/[.#$\/\[\]]/g, " ")]: b,
      ["effects/" + k]: { name: "Wild Shape: " + b.name, text: `${b.hp} HP, AC ${b.ac}. ${b.attacks}`, from: "Wild Shape", until: hours + " hour" + (hours === 1 ? "" : "s"), shape: true, date: store.get("meta/date") } }, "wild shape");
  }, "Change shape");
  const sel = h0.pop.querySelector("[name=b]"), fill = () => { const b = beasts[sel.value]; for (const [k, v] of [["n", b ? b.name : ""], ["hp", b ? b.hp : ""], ["ac", b ? b.ac : ""], ["at", b ? b.attacks : ""]]) { const x = h0.pop.querySelector(`[name=${k}]`); x.value = v; x.disabled = !!b; } };
  sel.onchange = fill; fill();
}
/* Skills A to Z, or grouped under their ability (Strength first): kept per device */
const SORT_KEY = "oceana-tools-skill-sort";
const bySkillAbility = () => { try { return localStorage.getItem(SORT_KEY) === "ability"; } catch (e) { return false; } };
function skillRows(s) {
  const pen = wxPen(s), wx = k => pen && WX_SKILLS.includes(k) ? ` <span class="chip dis" title="The weather, for how they're dressed">${pen} weather</span>` : "";
  const row = ([k, a, n]) => `<tr><td>${(s.skills || {})[k] === 2 ? "&#9679;&#9679;" : (s.skills || {})[k] ? "&#9679;" : "&#9675;"}</td><td>${n} <span class="mini">(${a})</span>${wx(k)}</td><td><b>${sgn(skillBonus(s, k))}</b></td></tr>`;
  if (!bySkillAbility()) return SKILLS.map(row).join("");
  return ABIL.map(a => { const sk = SKILLS.filter(x => x[1] === a); return sk.length ? `<tr class="grp"><th colspan="3">${esc(ABIL_NAME[a])}</th></tr>` + sk.map(row).join("") : ""; }).join("");
}
function mainTab(s, el, { p, ex, exp, lowHp }) {
  const id = s.id, pb = prof(s);
  const hd = {}; for (const c of toArr(s.classes)) { const k = "d" + dieOf(c); hd[k] = (hd[k] || 0) + (+c.level || 0); }
  const atks = carriedAttacks(s), manual = toArr(s.attacks), sAtks = spellAttacks(s), slotsMax = slotMax(s), pc0 = pact(s);
  // A line from the PDF for a weapon now worn is shown once, as the tools work it out
  const bare = n => lc(n).replace(/[,+]\s*\+?\d+\s*$/, "").replace(/[^a-z]+/g, " ").trim();
  const shown = a => !atks.some(x => bare(x.name) === bare(a.name));
  // Firing costs ammunition, so a line for a weapon that takes it gets Fire; others need no button
  const usesAmmo = a => { const w = armsFor(a.name); return !!w && /ammunition/i.test(w.props || "") && !/thrown/i.test(w.props || ""); };
  const feats = toArr(s.features), pools = feats.map((f, i) => ({ f, i })).filter(x => x.f.max);
  const rows = [], inv = "pc:" + s.id;
  // weapons the tools work out
  for (const a of atks) {
    const g = (s.guns || {})[a.id] || {}, kind = a.ranged ? ammoFor(a.name, a) : null, am = kind ? ammoState(inv, kind) : null;
    const fireBtn = !a.ranged ? "" : am.ready > 0 || g.chamber ? `<button class="sm" data-fire="${esc(a.id)}" ${g.wet && !a.sureFire ? "disabled" : ""}>Fire</button>` : am.spare > 0 ? `<button class="sm" data-reload="${esc(a.id)}" title="the ammunition isn't in a worn quiver or bag">Reload from the pack (action or bonus action)</button>` : `<button class="sm" disabled>No ammunition</button>`;
    rows.push({ g: a.off ? "bonus" : "action", html: `<tr><td>${esc(a.name)}${a.off ? ` <span class="chip">off hand</span>` : ""}${a.profd ? "" : ` <span class="chip bad">not proficient</span>`}${a.loading ? ` <span class="chip">one shot a turn</span>` : ""}<div class="mini">${esc(a.props)}${a.ranged ? ` &middot; ${am.ready} to hand${am.spare ? `, ${am.spare} in the pack` : ""}${g.chamber ? ", one loaded" : ""}` : ""}</div></td><td><b>${sgn(a.hit)}</b>${a.finesse ? ` <select data-fin="${esc(a.id)}"><option value="str" ${a.ability === "str" ? "selected" : ""}>STR</option><option value="dex" ${a.ability === "dex" ? "selected" : ""}>DEX</option></select>` : ""}</td>
        <td>${esc(a.dice)}${a.dmg ? sgn(a.dmg) : ""} ${esc(a.type)}${a.vers ? ` <span class="mini">(${esc(a.vers)}${a.dmg ? sgn(a.dmg) : ""} two-handed)</span>` : ""}</td>
        <td class="acts">${fireBtn}${a.gun && !a.sureFire ? `<label class="inline mini"><input type="checkbox" data-wet="${esc(a.id)}" ${g.wet ? "checked" : ""}> wet</label>` : ""}${a.oneHand && !a.unarmed ? `<label class="inline mini" title="Wield it in the off hand: a bonus action, without your modifier on the damage"><input type="checkbox" data-off="${esc(a.id)}" ${a.off ? "checked" : ""}> off hand</label>` : ""}${a.unarmed ? "" : `<input type="number" data-abonus="${esc(a.id)}" value="${+((s.atk || {})[a.id] || {}).bonus || 0}" title="a modifier of your own" style="width:52px">`}</td></tr>` });
  }
  for (const a of naturalAttacks(s)) {
    const f = a.feat != null ? feats[a.feat] : null, left = f && f.max ? f.max - (+f.used || 0) : null;
    rows.push({ g: "action", html: `<tr><td>${esc(a.name)}${a.note ? `<div class="mini">${esc(a.note)}</div>` : ""}</td><td><b>${a.save ? esc(a.save) : sgn(a.hit)}</b></td><td>${esc(a.dice)}${a.dmg ? sgn(a.dmg) : ""} ${esc(a.type)}</td><td class="acts">${a.feat != null ? `<button class="sm" data-breath="${a.feat}" ${left === 0 ? "disabled" : ""}>Use${left != null ? ` (${left} left)` : ""}</button>` : ""}</td></tr>` });
  }
  manual.forEach((a, i) => { if (shown(a)) rows.push({ g: "action", html: `<tr><td>${esc(a.name)}${a.note ? `<div class="mini">${esc(a.note)}</div>` : ""}</td><td><b>${esc(a.hit || "")}</b></td><td>${esc(a.damage || "")}</td><td class="acts">${usesAmmo(a) ? `<button class="sm" data-mfire="${i}">Fire</button> ` : ""}<button class="sm danger" data-delatk="${i}">Remove</button></td></tr>` }); });
  const gr = grantedSpells(s), grI = new Set(gr.map(x => x.i));
  for (const a of sAtks) { const sp = toArr(s.spells)[a.i]; if (grI.has(a.i)) continue; rows.push({ g: groupOf((String(sp.text || "").match(/casting time:[^\n]*/i) || [""])[0]) === "other" ? "action" : groupOf((String(sp.text || "").match(/casting time:[^\n]*/i) || [""])[0]), html: `<tr><td>${esc(a.name)}<div class="mini">${a.level ? "level " + a.level + " spell" : "cantrip"}${a.conc ? ", concentration" : ""}</div></td><td><b>${esc(a.hit)}</b></td><td>${esc(a.dmg)}</td><td class="acts">${a.level ? `<button class="sm" data-cast="${a.i}">Cast</button>` : ""}</td></tr>` }); }
  // features: a button where they spend a use or a point; the rest listed so everything is in one place
  feats.forEach((f, i) => {
    if (/breath weapon/i.test(f.name)) return;
    const pool = POOLS.some(([, pn]) => pn.test(f.name)) && groupOf(f.text) === "other";   // Ki, sorcery points...: counted above, spent by other features
    const g = groupOf(f.text), c = pool ? null : featureCost(s, f), left = c ? (feats[c.pool].max - (+feats[c.pool].used || 0)) : null;
    const first = String(f.text || "").split(/(?<=\.)\s/)[0].slice(0, 160);
    const on = activeFx(s, f.name).length;   // a feature that lasts and is going now (a rage): End it here
    const btn = (on ? `<span class="chip">active</span> <button class="sm danger" data-endfeat="${esc(f.name)}">End${/^rage/i.test(f.name) ? " the rage" : ""}</button> ` : "") + (c && !on ? `<button class="sm" data-use="${i}" ${left < c.n ? "disabled" : ""}>Use${c.own ? "" : ` (${c.n} ${esc(c.word)})`}</button>` : "");
    rows.push({ g: g === "other" && c ? "action" : g, html: `<tr><td>${esc(f.name)}<div class="mini">${esc(first)}</div></td><td></td><td>${c && c.own ? `${left}/${f.max}` : ""}</td><td class="acts">${btn}</td></tr>` });
  });
  // Spells a feat or a trait grants (Magic Initiate and the like): cast once a long rest without a slot
  for (const { sp, i, from } of gr) {
    const key = grantKey(sp.name), used = !!(s.granted || {})[key], g0 = groupOf((String(sp.text || "").match(/casting time:[^\n]*/i) || [""])[0]);
    rows.push({ g: g0 === "other" ? "action" : g0, html: `<tr><td>${esc(sp.name)} <span class="chip">${esc(from)}</span><div class="mini">level ${+sp.level} spell, once a long rest without a slot${sp.conc ? ", concentration" : ""}. ${esc(String(sp.text || "").replace(/^[\s\S]*?duration:[^\n]*\n?/i, "").split(/(?<=\.)\s/)[0].slice(0, 140))}</div></td><td></td><td>${used ? 0 : 1}/1</td><td class="acts"><button class="sm" data-grant="${esc(key)}" data-v="${used ? "" : "1"}">${used ? "+" : "Cast"}</button></td></tr>` });
  }
  // AC follows what is worn; kept on the sheet itself too, so Owlbear's bubbles show it
  const acW = armorClass(s);
  if (acW && (acW.ac !== s.ac || !!acW.sinks !== !!s.sinks || acW.note !== s.acNote)) store.commit({ ["sheets/" + s.id + "/ac"]: acW.ac, ["sheets/" + s.id + "/acNote"]: acW.note, ["sheets/" + s.id + "/sinks"]: acW.sinks }, { undo: false, label: "armor class" });
  el.innerHTML = `
    <div class="abil">${ABIL.map(a => `<div class="stat"><b>${sgn(mod(s.scores[a]))}</b><span>${ABIL_NAME[a]} ${s.scores[a]}</span><span class="mini">save ${sgn(saveBonus(s, a))}${(s.saves || {})[a] ? " &#9679;" : ""}${a === "dex" && wxPen(s) ? ` <span class="dis" title="The weather, for how they're dressed">(${wxPen(s)} weather)</span>` : ""}</span></div>`).join("")}</div>
    <div class="stats">
      <div class="stat"><b>${acW ? acW.ac : s.ac != null ? s.ac : "-"}</b><span>Armor Class${acW ? ` (${esc(acW.note)})` : s.acNote ? ` (${esc(s.acNote)})` : ""}${(acW ? acW.sinks : s.sinks) ? `<br><span class="warn">Sinks or Swim</span>` : acW && acW.swimDis ? `<br><span class="mini">disadvantage to swim</span>` : ""}</span></div>
      <div class="stat"><b>${sgn(initiative(s))}</b><span>Initiative</span></div>
      <div class="stat"><b>${sgn(pb)}</b><span>Proficiency, level ${level(s)}</span></div>
      <div class="stat"><b>${esc((s.speed || {}).walk || 30)} ft</b><span>Speed${["fly", "swim", "climb"].filter(k => +(s.speed || {})[k]).map(k => `, ${k} ${(s.speed || {})[k]}`).join("")}</span></div>
      <div class="stat"><b>${passive(s, "perception")}</b><span>Passive Perception, Insight ${passive(s, "insight")}, Investigation ${passive(s, "investigation")}</span></div>
    </div>
    <div class="block hp"><div class="titlerow"><h3>Hit Points: ${fmt(+s.hp || 0)} / ${fmt(+s.hpMax || 0)}${+s.temp ? ` <span class="chip good">+${s.temp} temp</span>` : ""}</h3>
      ${lowHp ? `<span class="chip bad" title="A full hit die at every level, plus Constitution">Max should be ${exp}</span><button class="sm" id="fixHp">Fix it</button>` : ""}</div>
      <div class="row"><input type="number" id="hpN" min="0" placeholder="amount" style="width:90px"><button class="sm" id="dmg">Damage</button><button class="sm" id="heal">Heal</button><button class="sm" id="tmp">Temp HP</button></div>
      <div class="row">Hit Dice: ${Object.entries(hd).map(([d, n]) => { const used = +((s.hd || {})[d]) || 0; return `<span class="tracker">${d}: <button class="sm" data-hd="${d}" data-n="1">-</button><b>${n - used}</b>/${n}<button class="sm" data-hd="${d}" data-n="-1">+</button></span>`; }).join(" ") || "none"}</div>
      ${(+s.hp || 0) <= 0 ? `<div class="row">Death saves: ${["s", "f"].map(k => `<span class="tracker">${k === "s" ? "successes" : "failures"} <button class="sm" data-ds="${k}" data-n="-1">-</button><b>${((s.death || {})[k]) || 0}</b><button class="sm" data-ds="${k}" data-n="1">+</button></span>`).join(" ")}${s.stable ? ` <span class="chip good">stable</span>` : ` <button class="sm" id="stab" title="Spends a use of a healer's kit">Stabilize</button>`}</div>` : ""}
      <div class="row">Exhaustion <span class="tracker"><button class="sm" data-ex="-1">-</button><b>${ex}</b><button class="sm" data-ex="1">+</button></span>${p ? "" : `<span class="mini">(not in a bunk, so kept on the sheet)</span>`}</div>
      <div class="row">Conditions: ${CONDITIONS.map(c => `<label class="inline mini"><input type="checkbox" data-cond="${esc(c)}" ${toArr(s.conditions).includes(c) ? "checked" : ""}> ${c}</label>`).join("")}</div>
      ${p ? `<div class="row">Diseases: ${Object.entries(DISEASES).map(([k, d]) => `<label class="inline mini"><input type="checkbox" data-dis="${k}" ${p[k] ? "checked" : ""}> ${d[0]}${k === "flux" && p.fluxLv ? ` (${p.fluxLv} from it)` : k === "fever" && p.fever && p.feverP ? ` (${p.feverP} passed)` : ""}</label>`).join("")} <span class="mini">(the same as on their bunk)</span></div>` : ""}</div>
    <div class="two">
      <div><div class="titlerow"><h3 class="sub3">Skills</h3><button class="sm" id="skillSort" title="Sort the skills A to Z, or grouped under their ability">${bySkillAbility() ? "A to Z" : "By ability"}</button></div><table class="skills">${skillRows(s)}</table></div>
      <div><h3 class="sub3">Proficiencies and Senses</h3>
        <p><b>Armor:</b> ${esc(toArr((s.profs || {}).armor).join(", ") || "none")}</p><p><b>Weapons:</b> ${esc(toArr((s.profs || {}).weapons).join(", ") || "none")}</p><p><b>Tools:</b> ${esc(toArr((s.profs || {}).tools).join(", ") || "none")}</p>
        <p><b>Languages:</b> ${esc(toArr(s.languages).join(", ") || "none")}</p><p><b>Senses:</b> ${esc(s.senses || "none")}</p>${s.resist ? `<p><b>Resistances and immunities:</b> ${esc(s.resist)}</p>` : ""}</div>
    </div>
    ${slotsMax.length || pc0 ? `<div class="row">Spell slots: ${slotsMax.map((n, i) => { const used = +((s.slots || {})[i + 1]) || 0; return `<span class="tracker">${i + 1}: <button class="sm" data-mslot="${i + 1}" data-n="1">-</button><b>${n - used}</b>/${n}<button class="sm" data-mslot="${i + 1}" data-n="-1">+</button></span>`; }).join(" ")}${pc0 ? ` <span class="tracker">pact (level ${pc0.lv}): <button class="sm" data-mpact="1">-</button><b>${pc0.n - (+s.pact || 0)}</b>/${pc0.n}<button class="sm" data-mpact="-1">+</button></span>` : ""}</div>` : ""}
    ${s.shape ? `<div class="block shape"><div class="titlerow"><h3>In the shape of ${esc(s.shape.name)}: ${fmt(+s.shape.hp || 0)} / ${fmt(+s.shape.hpMax || 0)} HP, AC ${esc(s.shape.ac || "-")}</h3><button class="sm" id="unshape">Change back</button></div>${s.shape.attacks ? `<p class="mini">${esc(s.shape.attacks)}</p>` : ""}<p class="mini">Damage and healing go to the beast first; past 0 the rest carries to ${esc(s.name)}.</p></div>` : ""}
    ${pools.length ? `<div class="row">${pools.map(({ f, i }) => `<span class="tracker" title="back on a ${esc(REFRESH[f.refresh || ""] || "")}">${esc(f.name)}: <button class="sm" data-fu="${i}" data-n="1">-</button><b>${f.max - (+f.used || 0)}</b>/${f.max}<button class="sm" data-fu="${i}" data-n="-1">+</button></span>`).join(" ")}</div>` : ""}
    <h3 class="sub3">Actions</h3>
    <div class="tablewrap"><table class="attacks"><thead><tr><th>Name</th><th>To hit or DC</th><th>Damage</th><th></th></tr></thead><tbody>
      ${GROUPS.map(([g, label]) => { const rs = rows.filter(r => r.g === g); if (!rs.length) return ""; const body = rs.map(r => r.html).join(""); return g === "other" ? `<tr class="grp"><th colspan="4"><details id="otherF"${OPEN_OTHER ? " open" : ""}><summary>${label} (${rs.length})</summary></details></th></tr>${OPEN_OTHER ? body : ""}` : `<tr class="grp"><th colspan="4">${label}</th></tr>${body}`; }).join("")}
      ${!rows.length ? `<tr class="empty"><td colspan="4">Mark a weapon worn or wielded in the inventory, or add an attack by hand.</td></tr>` : ""}
    </tbody></table></div>
    <div class="row"><button class="sm" id="addAtk">Add an attack by hand</button></div>
    ${basicHtml()}
    ${s.companions || store.all("cards").some(c => c.owner === s.id) ? `<h3 class="sub3">Companions</h3><div class="dlist">${store.all("cards").filter(c => c.owner === s.id && !c.archived).map(c => `<div class="drow"><a href="#/card/${esc(c.id)}">${esc(c.name)}</a> <span class="tag">HP ${c.hp}/${c.hpMax}, AC ${c.ac}</span></div>`).join("")}</div>` : ""}`;
  const n = () => Math.max(0, parseInt($("hpN").value) || 0);
  $("skillSort").onclick = () => { try { localStorage.setItem(SORT_KEY, bySkillAbility() ? "az" : "ability"); } catch (e) { } render(); };
  $("dmg").onclick = () => { let a = n(); if (!a) return;
    if (s.shape) { const left = (+s.shape.hp || 0) - a; if (left > 0) return save(s.id, { "shape/hp": left }, "damage to the beast"); a = -left; save(s.id, { shape: null, ...endShapeFx(s) }, "the beast falls"); toast(`${s.shape.name} drops; ${a} damage carries over to ${s.name}.`); if (!a) return; } let t = +s.temp || 0; const fromT = Math.min(t, a); t -= fromT; a -= fromT; const hp = Math.max(0, (+s.hp || 0) - a); save(s.id, { hp, temp: t }, "damage", hp === 0 && (+s.hp || 0) > 0 ? { kind: "hp", text: say("sheet.down", { name: s.name }), bad: true, person: p && p.id } : null); if (s.conc) { const dc = Math.max(10, Math.floor((fromT + a) / 2)); toast(`Concentration on ${s.conc}: Constitution save DC ${dc}.`); try { const seen = JSON.parse(localStorage.getItem(CONC_SEEN) || "{}"), at = Date.now(); seen[s.id] = at; localStorage.setItem(CONC_SEEN, JSON.stringify(seen)); store.commit({ ["sheets/" + s.id + "/concAlert"]: { dc, spell: s.conc, dmg: fromT + a, at } }, { undo: false }); } catch (e) { } } };
  $("heal").onclick = () => { const a = n(); if (!a) return;
    if (s.shape) return save(s.id, { "shape/hp": Math.min(+s.shape.hpMax || 0, (+s.shape.hp || 0) + a) }, "healing the beast"); save(s.id, { hp: Math.min(+s.hpMax || 0, (+s.hp || 0) + a), death: null, stable: null }, "healing"); };
  $("tmp").onclick = () => { const a = n(); save(s.id, { temp: Math.max(+s.temp || 0, a) }, "temporary hit points"); };
  if ($("fixHp")) $("fixHp").onclick = () => save(s.id, { hpMax: exp, hp: Math.min(exp, (+s.hp || 0) + (exp - (+s.hpMax || 0))) }, "max hit points", { kind: "hp", text: say("sheet.maxFixed", { name: s.name, max: exp }), person: p && p.id });
  el.querySelectorAll("[data-hd]").forEach(b => b.onclick = () => { const d = b.dataset.hd, used = Math.max(0, Math.min(hd[d], (+((s.hd || {})[d]) || 0) + +b.dataset.n)); save(s.id, { ["hd/" + d]: used }, "hit dice"); });
  if ($("stab")) $("stab").onclick = () => {
    const kit = itemsAt("pc:" + s.id).concat(itemsAt("chest:party")).find(i => /healer'?s kit/i.test(i.name) && (i.chargesMax ? chargesLeft(i) > 0 : (i.qty || 1) > 0));
    const done = useKit => { const u = { ["sheets/" + s.id + "/death"]: { s: 0, f: 0 }, ["sheets/" + s.id + "/stable"]: true }; if (useKit && kit) useKit1(kit, u); store.commit(u, { label: "stabilizing " + s.name, log: { kind: "hp", text: `${s.name} is stabilized${useKit && kit ? " with a healer's kit" : ""}.` } }); };
    if (kit) return done(true);
    if (isKeeper()) return confirmBox("No Healer's Kit", `No healer's kit to hand for ${s.name}. Allow it anyway (a Medicine check, or your say)?`, "Allow it", () => done(false));
    toast("Stabilizing takes a healer's kit, and there's none to hand. The Keeper can allow it anyway.");
  };
  el.querySelectorAll("[data-ds]").forEach(b => b.onclick = () => { const k = b.dataset.ds, v = Math.max(0, Math.min(3, (((s.death || {})[k]) || 0) + +b.dataset.n)); save(s.id, { ["death/" + k]: v }, "a death save", v === 3 && k === "f" && (((s.death || {})[k]) || 0) < 3 ? { kind: "hp", text: say("sheet.deathFailed", { name: s.name }), bad: true } : null); });
  el.querySelectorAll("[data-ex]").forEach(b => b.onclick = () => { const v = Math.max(0, Math.min(6, ex + +b.dataset.ex)); if (p) store.commit({ ["people/" + p.id + "/ex"]: v }, { label: "exhaustion" }); else save(s.id, { ex: v }, "exhaustion"); });
  el.querySelectorAll("[data-dis]").forEach(c => c.onchange = () => { const pp = personOf(s.id); if (!pp) return; const k = c.dataset.dis, P = "people/" + pp.id + "/", u = { [P + k]: c.checked || null }; if (k === "flux" && !c.checked) u[P + "fluxLv"] = null; if (k === "fever") u[P + "feverP"] = c.checked ? 0 : null; store.commit(u, { label: c.checked ? "falling sick" : "getting well", log: { kind: "rest", text: `${s.name} ${c.checked ? "has" : "is over"} ${DISEASES[k][0]}.`, person: pp.id } }); });
  el.querySelectorAll("[data-cond]").forEach(c => c.onchange = () => { const list = toArr(s.conditions).filter(x => x !== c.dataset.cond); if (c.checked) list.push(c.dataset.cond); save(s.id, { conditions: list }, "a condition"); });
  el.querySelectorAll("[data-off]").forEach(x => x.onchange = () => {
    const a = atks.find(z => z.id === x.dataset.off); if (!a) return;
    if (x.checked && !offHandOk(s, a)) { x.checked = false; return toast(`${a.name} isn't light. To wield it in the off hand, ${s.name} needs the Dual Wielder feat, or off-hand training with it.`); }
    save(s.id, { ["atk/" + a.id + "/off"]: x.checked || null }, x.checked ? "the off hand" : "the main hand");
  });
  el.querySelectorAll("[data-fin]").forEach(x => x.onchange = () => save(s.id, { ["atk/" + x.dataset.fin + "/ability"]: x.value }, "finesse"));
  el.querySelectorAll("[data-abonus]").forEach(x => x.onchange = () => save(s.id, { ["atk/" + x.dataset.abonus + "/bonus"]: parseInt(x.value) || 0 }, "an attack modifier"));
  el.querySelectorAll("[data-wet]").forEach(x => x.onchange = () => save(s.id, { ["guns/" + x.dataset.wet + "/wet"]: x.checked }, "a wet gun"));
  // From a worn quiver or bag, loading is part of the shot; from the pack, a round is loaded first
  el.querySelectorAll("[data-fire]").forEach(b => b.onclick = async () => {
    const a = atks.find(x => x.id === b.dataset.fire), g = (s.guns || {})[a.id] || {};
    if (g.chamber) return save(s.id, { ["guns/" + a.id + "/chamber"]: null }, "firing");
    await fireOne(inv, ammoFor(a.name, a));
  });
  el.querySelectorAll("[data-reload]").forEach(b => b.onclick = async () => {
    const a = atks.find(x => x.id === b.dataset.reload);
    if (await takeSpare(inv, ammoFor(a.name, a))) { save(s.id, { ["guns/" + a.id + "/chamber"]: true }, "reloading"); toast("Loaded from the pack: that took an action or a bonus action."); }
  });
  // Feature uses and pools
  el.querySelectorAll("[data-fu]").forEach(b => b.onclick = () => { const i = +b.dataset.fu, f = feats[i]; save(s.id, { ["features/" + i + "/used"]: Math.max(0, Math.min(f.max, (+f.used || 0) + +b.dataset.n)) }, "a use"); });
  el.querySelectorAll("[data-use]").forEach(b => b.onclick = () => {
    const i = +b.dataset.use, f = feats[i], c = featureCost(s, f), pf = feats[c.pool];
    if (pf.max - (+pf.used || 0) < c.n) return toast(`Not enough ${c.own ? "uses" : c.word} left.`);
    if (/^wild shape/i.test(f.name) || (c.word === "Wild Shape" && /wild shape/i.test(f.text || ""))) return wildShape(s, c);
    const u = { ["features/" + c.pool + "/used"]: (+pf.used || 0) + c.n }, til = lastsFor(f.text);
    if (til || /^rage/i.test(f.name)) {
      // One of each at a time: using it again starts it afresh rather than stacking a second
      for (const k of activeFx(s, f.name)) u["effects/" + k] = null;
      u["effects/" + uid("e")] = { name: f.name, text: String(f.text || "").slice(0, 400), from: "used", until: til || "1 minute", date: store.get("meta/date") };
    }
    save(s.id, u, "using " + f.name);
  });
  el.querySelectorAll("[data-endfeat]").forEach(b => b.onclick = () => { const u = {}; for (const k of activeFx(s, b.dataset.endfeat)) u["effects/" + k] = null; save(s.id, u, b.dataset.endfeat + " ends"); });
  el.querySelectorAll("[data-breath]").forEach(b => b.onclick = () => {
    const i = +b.dataset.breath, f = feats[i];
    if (!f.max) return save(s.id, { ["features/" + i + "/max"]: 1, ["features/" + i + "/used"]: 1, ["features/" + i + "/refresh"]: f.refresh || "short" }, "a breath weapon");
    if ((+f.used || 0) >= f.max) return toast("No breath left until a rest.");
    save(s.id, { ["features/" + i + "/used"]: (+f.used || 0) + 1 }, "a breath weapon");
  });
  // Only a real change of the fold redraws: a fold drawn already open fires "toggle" itself, and
  // redrawing on that would redraw forever (and every button with it).
  const od = $("otherF"); if (od) od.addEventListener("toggle", () => { if (od.open === OPEN_OTHER) return; OPEN_OTHER = od.open; try { localStorage.setItem("oceana-tools-other", OPEN_OTHER ? "1" : "0"); } catch (e) { } render(); });
  const bd = $("basicF"); if (bd) bd.addEventListener("toggle", () => { OPEN_BASIC = bd.open; try { localStorage.setItem("oceana-tools-basic", OPEN_BASIC ? "1" : "0"); } catch (e) { } });
  if ($("unshape")) $("unshape").onclick = () => save(s.id, { shape: null, ...endShapeFx(s) }, "changing back");
  el.querySelectorAll("[data-mslot]").forEach(b => b.onclick = () => { const l = b.dataset.mslot, used = Math.max(0, Math.min(slotsMax[l - 1], (+((s.slots || {})[l]) || 0) + +b.dataset.n)); save(s.id, { ["slots/" + l]: used }, "a spell slot"); });
  el.querySelectorAll("[data-mpact]").forEach(b => b.onclick = () => save(s.id, { pact: Math.max(0, Math.min(pc0.n, (+s.pact || 0) + +b.dataset.mpact)) }, "a pact slot"));
  // Casting a levelled spell spends the lowest slot that can hold it (a pact slot for a warlock's spell)
  el.querySelectorAll("[data-grant]").forEach(b => b.onclick = () => save(s.id, { ["granted/" + b.dataset.grant]: b.dataset.v ? true : null }, b.dataset.v ? "casting a granted spell" : "a granted spell back"));
  el.querySelectorAll("[data-cast]").forEach(b => b.onclick = () => {
    const sp = toArr(s.spells)[+b.dataset.cast], l = +sp.level || 1;
    if (pc0 && lc(sp.cls || "") === "warlock" && (+s.pact || 0) < pc0.n && pc0.lv >= l) return save(s.id, { pact: (+s.pact || 0) + 1, ...(sp.conc ? { conc: sp.name } : {}) }, "casting " + sp.name);
    for (let k = l; k <= slotsMax.length; k++) { const used = +((s.slots || {})[k]) || 0; if (used < slotsMax[k - 1]) { if (k > l) toast(`No level ${l} slot left; a level ${k} slot is spent.`); return save(s.id, { ["slots/" + k]: used + 1, ...(sp.conc ? { conc: sp.name } : {}) }, "casting " + sp.name); } }
    if (pc0 && (+s.pact || 0) < pc0.n && pc0.lv >= l) return save(s.id, { pact: (+s.pact || 0) + 1 }, "casting " + sp.name);
    toast("No slot left to cast it with.");
  });
  el.querySelectorAll("[data-mfire]").forEach(b => b.onclick = () => fireOne("pc:" + s.id, ammoFor(manual[+b.dataset.mfire].name, armsFor(manual[+b.dataset.mfire].name) || {})));
  el.querySelectorAll("[data-delatk]").forEach(b => b.onclick = () => { const list = manual.slice(); list.splice(+b.dataset.delatk, 1); save(s.id, { attacks: list }, "removing an attack"); });
  $("addAtk").onclick = () => ask(`<h2>An Attack</h2><div class="grid"><label>Name</label><input type="text" name="n" required><label>To hit</label><input type="text" name="h" placeholder="+5"><label>Damage</label><input type="text" name="d" placeholder="1d8+3 piercing"><label>Note</label><input type="text" name="note"></div>`, fd => save(s.id, { attacks: manual.concat([{ name: fd.get("n"), hit: fd.get("h"), damage: fd.get("d"), note: fd.get("note") }]), ["inPlay/attacks"]: true }, "an attack"), "Add");
}

/* ---------------- Features ---------------- */
const REFRESH = { short: "short rest (dawn)", long: "long rest", dawn: "dawn", day: "each day", "": "no refresh" };
function featuresTab(s, el) {
  const fs = toArr(s.features);
  el.innerHTML = `<div class="dlist">${fs.map((f, i) => `<div class="drow feature"><div class="row" style="justify-content:space-between"><b>${esc(f.name)}</b>${f.inPlay ? `<span class="chip">changed in play</span>` : ""}
      ${f.max ? `<span class="tracker"><button class="sm" data-use="${i}" data-n="1">Use</button><b>${f.max - (f.used || 0)}</b>/${f.max}<button class="sm" data-use="${i}" data-n="-1">+</button> <span class="mini">${esc(REFRESH[f.refresh || ""] || "")}</span></span>` : ""}</div>
      ${f.text ? `<div class="mini ftext">${esc(f.text).replace(/\n/g, "<br>")}</div>` : ""}<div class="row"><button class="sm" data-fedit="${i}">Edit</button></div></div>`).join("") || `<p class="note">No features yet. Bring the character in from a PDF, or add them by hand.</p>`}</div>
    <div class="row"><button id="addFeat">Add a feature</button></div>`;
  el.querySelectorAll("[data-use]").forEach(b => b.onclick = () => { const i = +b.dataset.use, f = fs[i], used = Math.max(0, Math.min(f.max, (f.used || 0) + +b.dataset.n)); save(s.id, { ["features/" + i + "/used"]: used }, "using " + f.name); });
  const dlg = (i) => { const f = i == null ? {} : fs[i]; ask(`<h2>${i == null ? "A Feature" : esc(f.name)}</h2><div class="grid"><label>Name</label><input type="text" name="n" value="${esc(f.name || "")}" required><label>Uses</label><input type="number" name="m" min="0" value="${f.max || 0}"><label>Refresh</label><select name="r">${Object.entries(REFRESH).map(([k, l]) => `<option value="${k}" ${(f.refresh || "") === k ? "selected" : ""}>${l}</option>`).join("")}</select><label>Text</label><textarea name="t" rows="6">${esc(f.text || "")}</textarea></div>`, fd => {
    const nf = Object.assign({}, f, { name: String(fd.get("n")).trim(), max: parseInt(fd.get("m")) || 0, refresh: fd.get("r"), text: fd.get("t") });
    // Only a real change counts as changed in play
    const was = [f.name, +f.max || 0, f.refresh || "", f.text || ""].join("\u0001"), now = [nf.name, nf.max, nf.refresh || "", nf.text || ""].join("\u0001");
    if (was === now) return; nf.inPlay = true;
    const list = fs.slice(); if (i == null) { nf.id = uid("f"); list.push(nf); } else list[i] = nf;
    save(s.id, { features: list }, "a feature");
  }, "Keep it", { extraButtons: i == null ? "" : `<button type="button" class="danger" id="fdel">Remove</button>` });
    const d = document.getElementById("fdel"); if (d) d.onclick = () => { closeAll(); const list = fs.slice(); list.splice(i, 1); save(s.id, { features: list }, "removing a feature"); }; };
  el.querySelectorAll("[data-fedit]").forEach(b => b.onclick = () => dlg(+b.dataset.fedit));
  $("addFeat").onclick = () => dlg(null);
}

/* ---------------- Spells ---------------- */
/* How many cantrips and spells each class knows at its level (2014 tables). Prepared casters' spells
   are counted by the prepared line instead; only their cantrips are counted here. */
const CANTRIPS = { bard: [[1, 2], [4, 3], [10, 4]], cleric: [[1, 3], [4, 4], [10, 5]], druid: [[1, 2], [4, 3], [10, 4]], sorcerer: [[1, 4], [4, 5], [10, 6]], warlock: [[1, 2], [4, 3], [10, 4]], wizard: [[1, 3], [4, 4], [10, 5]], artificer: [[1, 2], [10, 3], [14, 4]], "eldritch knight": [[3, 2], [10, 3]], "arcane trickster": [[3, 3], [10, 4]] };
const KNOWN = { bard: [4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 15, 16, 18, 19, 19, 20, 22, 22, 22], sorcerer: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 12, 13, 13, 14, 14, 15, 15, 15, 15], warlock: [2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15], ranger: [0, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11], "eldritch knight": [0, 0, 3, 4, 4, 4, 5, 6, 6, 7, 8, 8, 9, 10, 10, 11, 11, 11, 12, 13], "arcane trickster": [0, 0, 3, 4, 4, 4, 5, 6, 6, 7, 8, 8, 9, 10, 10, 11, 11, 11, 12, 13] };
export function knownLimits(s) {
  const out = [];
  for (const c of toArr(s.classes)) {
    const n = lc(c.name), l = +c.level || 1, key = n === "fighter" && /eldritch knight/i.test(c.sub || "") ? "eldritch knight" : n === "rogue" && /arcane trickster/i.test(c.sub || "") ? "arcane trickster" : n;
    const ct = (CANTRIPS[key] || []).filter(([at]) => l >= at).pop(), kn = (KNOWN[key] || [])[l - 1];
    const castCls = key === "eldritch knight" || key === "arcane trickster" ? "Wizard" : c.name;   // their spells come from the wizard's list
    const mine = toArr(s.spells).filter(x => lc(x.cls || "") === lc(c.name) || lc(x.cls || "") === lc(castCls));
    if (ct) out.push({ cls: c.name, what: "cantrips", n: mine.filter(x => !(+x.level)).length, lim: ct[1] });
    if (kn) out.push({ cls: c.name, what: "spells known", n: mine.filter(x => +x.level > 0 && !x.always).length, lim: kn });
  }
  return out;
}
function spellsTab(s, el) {
  const casting = toArr(s.casting).length ? toArr(s.casting) : toArr(s.classes).filter(c => DEFAULT_ABIL[lc(c.name)] && (lc(c.name) !== "fighter" && lc(c.name) !== "rogue" || THIRD[lc(c.name)].test(c.sub || ""))).map(c => ({ cls: c.name, ability: DEFAULT_ABIL[lc(c.name)] }));
  const max = slotMax(s), pc = pact(s), spells = toArr(s.spells);
  const byLvl = {}; spells.forEach((sp, i) => (byLvl[+sp.level || 0] = byLvl[+sp.level || 0] || []).push([sp, i]));
  const limits = casting.map(c => ({ c, lim: prepLimit(s, c.cls, c.ability), n: spells.filter(x => lc(x.cls || "") === lc(c.cls) && x.prepared && !x.always && +x.level > 0).length }));
  el.innerHTML = `<div class="stats">${casting.map(c => `<div class="stat"><b>DC ${spellDC(s, c.ability)}</b><span>${esc(c.cls)}: ${ABIL_NAME[c.ability]}, attack ${sgn(spellAtk(s, c.ability))}</span></div>`).join("") || `<p class="note">No spellcasting.</p>`}</div>
    ${limits.filter(x => x.lim != null).map(x => `<p class="${x.n > x.lim ? "warn" : "mini"}">${esc(x.c.cls)}: ${x.n} of ${x.lim} prepared.</p>`).join("")}
    ${knownLimits(s).map(x => `<p class="${x.n > x.lim ? "warn" : "mini"}">${esc(x.cls)}: ${x.n} of ${x.lim} ${x.what}${x.n > x.lim ? " (more than the class knows)" : x.n < x.lim ? ` (${x.lim - x.n} still to choose)` : ""}.</p>`).join("")}
    ${max.length ? `<div class="row">Slots: ${max.map((n, i) => { const used = +((s.slots || {})[i + 1]) || 0; return `<span class="tracker">${i + 1}: <button class="sm" data-slot="${i + 1}" data-n="1">-</button><b>${n - used}</b>/${n}<button class="sm" data-slot="${i + 1}" data-n="-1">+</button></span>`; }).join(" ")}</div>` : ""}
    ${pc ? `<div class="row">Pact slots (level ${pc.lv}): <span class="tracker"><button class="sm" data-pact="1">-</button><b>${pc.n - (+s.pact || 0)}</b>/${pc.n}<button class="sm" data-pact="-1">+</button></span> <span class="mini">back at every dawn</span></div>` : ""}
    ${Object.keys(byLvl).sort((a, b) => a - b).map(l => `<h3 class="sub3">${+l ? "Level " + l : "Cantrips"}</h3><div class="dlist">${byLvl[l].map(([sp, i]) => `<div class="drow"><div class="row" style="justify-content:space-between"><span>${+l ? `<input type="checkbox" data-prep="${i}" ${sp.prepared || sp.always ? "checked" : ""} ${sp.always ? "disabled" : ""}>` : ""} <b>${esc(sp.name)}</b> <span class="tag">${esc(sp.cls || "")}${sp.ritual ? " &middot; ritual" : ""}${sp.conc ? " &middot; concentration" : ""}${sp.always ? " &middot; always prepared" : ""}</span></span><span class="row">${sp.conc ? `<button class="sm" data-conc="${i}">Concentrate</button>` : ""}<button class="sm" data-sedit="${i}">Card</button></span></div></div>`).join("")}</div>`).join("") || `<p class="note">No spells written down.</p>`}
    <div class="row"><button id="addSpell">Add a spell</button>${s.conc ? `<button id="dropConc">End concentration on ${esc(s.conc)}</button>` : ""}</div>`;
  el.querySelectorAll("[data-slot]").forEach(b => b.onclick = () => { const l = b.dataset.slot, used = Math.max(0, Math.min(max[l - 1], (+((s.slots || {})[l]) || 0) + +b.dataset.n)); save(s.id, { ["slots/" + l]: used }, "a spell slot"); });
  el.querySelectorAll("[data-pact]").forEach(b => b.onclick = () => save(s.id, { pact: Math.max(0, Math.min(pc.n, (+s.pact || 0) + +b.dataset.pact)) }, "a pact slot"));
  el.querySelectorAll("[data-prep]").forEach(c => c.onchange = () => {
    const sp = spells[+c.dataset.prep], lim = limits.find(x => lc(x.c.cls) === lc(sp.cls || ""));
    if (c.checked && lim && lim.lim != null && lim.n >= lim.lim) { c.checked = false; return toast(`${sp.cls} can prepare only ${lim.lim}.`); }
    save(s.id, { ["spells/" + c.dataset.prep + "/prepared"]: c.checked }, "preparing a spell");
  });
  el.querySelectorAll("[data-conc]").forEach(b => b.onclick = () => { const sp = spells[+b.dataset.conc]; save(s.id, { conc: sp.name }, "concentration"); if (s.conc && s.conc !== sp.name) toast(`Concentration on ${s.conc} ends.`); });
  if ($("dropConc")) $("dropConc").onclick = () => save(s.id, { conc: null }, "ending concentration");
  const dlg = (i) => { const sp = i == null ? {} : spells[i]; ask(`<h2>${i == null ? "A Spell" : esc(sp.name)}</h2><div class="grid"><label>Name</label><input type="text" name="n" value="${esc(sp.name || "")}" required><label>Level</label><input type="number" name="l" min="0" max="9" value="${sp.level || 0}"><label>Class</label><input type="text" name="c" value="${esc(sp.cls || (casting[0] || {}).cls || "")}"><label>Ritual</label><input type="checkbox" name="r" ${sp.ritual ? "checked" : ""}><label>Concentration</label><input type="checkbox" name="k" ${sp.conc ? "checked" : ""}><label>Always prepared</label><input type="checkbox" name="a" ${sp.always ? "checked" : ""}><label>Text</label><textarea name="t" rows="7">${esc(sp.text || "")}</textarea></div>`, fd => {
    const ns = Object.assign({}, sp, { name: String(fd.get("n")).trim(), level: parseInt(fd.get("l")) || 0, cls: String(fd.get("c") || ""), ritual: !!fd.get("r"), conc: !!fd.get("k"), always: !!fd.get("a"), text: fd.get("t") });
    const list = spells.slice(); if (i == null) { ns.id = uid("s"); list.push(ns); } else list[i] = ns;
    save(s.id, { spells: list, ["inPlay/spells"]: true }, "a spell");
  }, "Keep it", { wide: true, extraButtons: i == null ? "" : `<button type="button" class="danger" id="sdel">Remove</button>` });
    const d = document.getElementById("sdel"); if (d) d.onclick = () => { closeAll(); const list = spells.slice(); list.splice(i, 1); save(s.id, { spells: list }, "removing a spell"); }; };
  el.querySelectorAll("[data-sedit]").forEach(b => b.onclick = () => dlg(+b.dataset.sedit));
  $("addSpell").onclick = () => SPELL_PICKER ? SPELL_PICKER(s, casting, () => dlg(null)) : dlg(null);
}
/* The index, when it's built, offers its spell lists here. */
let SPELL_PICKER = null;
export const setSpellPicker = f => { SPELL_PICKER = f; };

/* ---------------- Effects ---------------- */
function effectsTab(s, el, ctx = {}) {
  const fx = Object.entries(s.effects || {});
  const draughts = fx.filter(([, e]) => e.draught).length, lim = ruleNum("effects", "draught_limit", 2);
  const exN = +ctx.ex || 0;
  const pp = personOf(s.id), ill = pp ? Object.keys(DISEASES).filter(k => pp[k]) : [];
  el.innerHTML = `${ill.map(k => `<div class="drow"><b>${DISEASES[k][0]}</b> <span class="tag">a disease, until it's beaten</span><div class="mini">${esc(DIS_TEXT[k])}</div></div>`).join("")}${exN ? `<div class="drow"><b>Exhaustion, level ${exN}</b> <span class="tag">until it is rested off, or a remedy</span><div class="mini">${esc(exhaustionText(exN))}</div></div>` : ""}<div class="dlist">${fx.map(([k, e]) => `<div class="drow"><div class="row" style="justify-content:space-between"><span><b>${esc(e.name)}</b> <span class="tag">${esc(e.from || "")}${e.until ? " &middot; until " + esc(e.until === "dawn" ? "the next dawn" : e.until === "long" ? "a long rest" : e.until === "short" ? "the next short rest" : e.until) : ""}${e.draught ? " &middot; draught" : ""}</span></span><button class="sm danger" data-endfx="${esc(k)}">End</button></div>${e.text ? `<div class="mini">${esc(e.text)}</div>` : ""}</div>`).join("") || `<p class="note">No effects.</p>`}</div>
    ${draughts > lim ? `<p class="warn">More than ${lim} draughts at once.</p>` : ""}
    <div class="row"><button id="addFx">Add an effect</button></div>`;
  el.querySelectorAll("[data-endfx]").forEach(b => b.onclick = () => save(s.id, Object.assign({ ["effects/" + b.dataset.endfx]: null }, (s.effects || {})[b.dataset.endfx] && s.effects[b.dataset.endfx].shape ? { shape: null } : {}), "an effect ends"));
  $("addFx").onclick = async () => {
    // Known effects to pick from: conditions, the Apothecary's draughts and remedies, and Port of Call's meals and lodgings
    const known = CONDITIONS.map(c => ({ name: c, text: "", until: "" }));
    try {
      const I = await import("./inventory.js"); await I.loadCatalog();
      for (const c of I.catalog()) { const e = I.useEffect(c); if (e && !e.now) known.push({ name: c.name, text: e.text, until: e.until === "dawn" || e.until === "long" ? e.until : "", draught: e.draught }); }
      for (const r of I.portRows ? I.portRows() : []) if (r.effect) known.push({ name: r.name, text: r.effect, until: "dawn" });
    } catch (e) { }
    const h = ask(`<h2>An Effect</h2><div class="grid"><label>Name</label><input type="text" name="n" required list="fxList" autocomplete="off" placeholder="start typing: a condition, a draught, a meal..."><datalist id="fxList">${known.map(k => `<option value="${esc(k.name)}">`).join("")}</datalist><label>What it does</label><textarea name="t" rows="3"></textarea><label>Lasts until</label><select name="u"><option value="dawn">the next dawn</option><option value="long">a long rest</option><option value="">it's ended by hand</option></select><label>A draught or tincture</label><input type="checkbox" name="d"></div>`, fd => {
      if (fd.get("d") && draughts >= lim) return toast(`Only ${lim} draughts at once.`);
      if (CONDITIONS.includes(String(fd.get("n")).trim()) && !String(fd.get("t") || "").trim()) { const list = toArr(s.conditions).filter(x => x !== fd.get("n")); list.push(String(fd.get("n")).trim()); return save(s.id, { conditions: list }, "a condition"); }
      save(s.id, { ["effects/" + uid("e")]: { name: fd.get("n"), text: fd.get("t"), until: fd.get("u"), draught: !!fd.get("d"), date: store.get("meta/date") } }, "an effect");
    }, "Add");
    const f = h.pop, n = f.querySelector("[name=n]");
    n.addEventListener("change", () => { const k = known.find(x => lc(x.name) === lc(n.value.trim())); if (!k) return; const t = f.querySelector("[name=t]"); if (!t.value) t.value = k.text || ""; f.querySelector("[name=u]").value = k.until || ""; f.querySelector("[name=d]").checked = !!k.draught; });
  };
}

/* ---------------- Training ---------------- */
const CATS = [["skill", "A skill"], ["tool", "A tool"], ["language", "A language"], ["vehicle", "A vehicle"], ["weapon", "A single weapon"], ["offhand", "A weapon in the off hand"], ["light armor", "Light armor"], ["medium armor", "Medium armor"], ["heavy armor", "Heavy armor"], ["style", "A fighting style"], ["feat", "A feat"]];
const TRAIN_DAYS = { weapon: 15, offhand: 15, tool: 20, language: 20, vehicle: 20, "light armor": 20, "medium armor": 30, "heavy armor": 40, skill: 50, style: 40, feat: 60 };
// The days come from House Rules' training table when the site has been read, else rules.txt, else these
const trainDays = cat => houseTraining()[cat] || ruleNum("training", cat, TRAIN_DAYS[cat] || 20);
const STYLES = ["Archery", "Defense", "Dueling", "Great Weapon Fighting", "Protection", "Two-Weapon Fighting"];
/* What can be trained, by kind, so a name can't be mistyped: the Bazaar's tools and kits, the rules
   index's tools, vehicles and languages (when it opens without asking), the Bazaar's weapons, the skills. */
const LANGS = ["Common", "Dwarvish", "Elvish", "Giant", "Gnomish", "Goblin", "Halfling", "Orc", "Abyssal", "Aquan", "Auran", "Celestial", "Deep Speech", "Draconic", "Ignan", "Infernal", "Primordial", "Sylvan", "Terran", "Undercommon", "Merfolk", "Sahuagin", "Grung"];
async function trainOptions() {
  // Weapons are the Bazaar's own; a weapon for the off hand is a one-handed one that isn't light
  const bz = Object.values(ARMS || {}).filter(w => !w.fromIndex);
  const out = { skill: SKILLS.map(([, , n]) => n), tool: [], vehicle: ["Vehicles (water)", "Vehicles (land)"], language: LANGS.slice(), weapon: bz.map(w => w.name),
    offhand: bz.filter(w => !/two-handed|\blight\b|ammunition|range \(/i.test(w.props || "") || /thrown/i.test(w.props || "") && !/\blight\b|two-handed/i.test(w.props || "")).map(w => w.name), style: STYLES.slice(), feat: [] };
  const noFeat = new Set((houseTraining().noFeats || String(rule("training", "no_feats", "Skilled")).split(",")).map(x => lc(String(x).trim())));
  try { const I = await import("./inventory.js"); await I.loadCatalog(); out.tool.push(...I.catalog().filter(c => /^(tools|kits and supplies|instruments)$/i.test(c.section || "") || /\bset\b/i.test(c.name)).map(c => c.name.replace(/\s*\(.*\)$/, ""))); } catch (e) { }
  try {
    let known = false; try { known = !!localStorage.getItem("oceana-tools-index-pass"); } catch (e) { }
    const IX = await import("./index/index.js");
    if (!IX.indexLocked() || known) {
      const el = (await IX.loadPart("core")).el;
      for (const r of Object.values(el)) {
        if (r.t === "Language") out.language.push(r.n);
        const m = r.t === "Proficiency" && String(r.n).match(/^Tool Proficiency \((.+)\)$/);
        if (m && !/^vehicles/i.test(m[1])) out.tool.push(m[1]);
        if (r.t === "Feat" && !noFeat.has(lc(r.n)) && !r.hide) out.feat.push(r.n);
        if (r.t === "Class Feature" && String(r.sup || "").includes("Fighting Style") && !/^fighting style$/i.test(r.n)) out.style.push(r.n);
      }
    }
  } catch (e) { }
  for (const k in out) { const seen = new Set(); out[k] = out[k].filter(n => { const x = lc(n); if (!n || seen.has(x)) return false; seen.add(x); return true; }).sort((a, b) => a.localeCompare(b)); }
  return out;
}
function trainingTab(s, el) {
  const tr = toArr(s.training), p = personOf(s.id), pl = p ? place(p.place) : null;
  el.innerHTML = `<p class="sub">Each dawn asks whether ${esc(s.name)} trained, a full day or half of one. In port a day with the teacher is a full day; at sea it's half (a full day sailing under an expert, for water vehicles).${pl ? ` Now: <b>${esc(pl.name)}</b>.` : ""}</p>
    <div class="dlist">${tr.map((t, i) => `<div class="drow"><div class="row" style="justify-content:space-between"><span><b>${esc(t.what)}</b> <span class="tag">${esc((CATS.find(c => c[0] === t.cat) || [, t.cat])[1])}${t.trainer ? ", with " + esc(t.trainer) : ""}</span></span><span>${t.learned ? `<span class="chip good">learned in play</span>` : `${fmt(t.done || 0)} of ${t.need} days <button class="sm danger" data-untrain="${i}" title="Stop this training (the days done are kept if it's begun again)">Stop</button>`}</span></div></div>`).join("") || `<p class="note">Nothing being learned.</p>`}</div>
    <div class="row"><button id="addTrain">Begin training</button></div>`;
  el.querySelectorAll("[data-untrain]").forEach(b => b.onclick = () => { const t = tr[+b.dataset.untrain]; confirmBox("Stop Training?", `${t.what}: ${fmt(t.done || 0)} of ${t.need} days done. They're kept, should it be begun again.`, "Stop", () => save(s.id, { training: tr.filter((x, k) => k !== +b.dataset.untrain), ["trainKept/" + grantKey(t.cat + ":" + t.what)]: t.done || 0 }, "stopping training")); });
  $("addTrain").onclick = async () => {
    const experts = sheets().filter(x => x.id !== s.id).map(x => x.name).concat(store.all("cards").filter(c => !c.archived).map(c => c.name));
    const opts = await trainOptions();
    const h0 = ask(`<h2>Begin Training</h2><div class="grid"><label>Kind</label><select name="c">${CATS.map(([k, l]) => `<option value="${k}">${l} (${trainDays(k)} days)</option>`).join("")}</select><label>What</label><span><input type="text" name="w" list="trainList" autocomplete="off" placeholder="start typing, then choose"><datalist id="trainList"></datalist><label class="inline mini"><input type="checkbox" name="own"> not on the list (the Keeper's own)</label></span><label>Teacher</label><input type="text" name="t" list="experts"><datalist id="experts">${experts.map(n => `<option value="${esc(n)}">`).join("")}</datalist></div><p class="note" id="trNote">Only an expert can teach: the Keeper's say for NPCs, expertise for PCs.</p>`, async fd => {
      const cat = fd.get("c"), need = trainDays(cat), armor = /armor/.test(cat);
      // The name must be one from the list (spelled the list's way), unless it's marked as the Keeper's own
      let what = armor ? cap(cat) : String(fd.get("w") || "").trim();
      if (!armor) {
        const hit = (opts[cat] || []).find(n => lc(n) === lc(what));
        if (hit) what = hit;
        else if (!fd.get("own")) return toast(what ? `"${what}" isn't on the list for ${lc(CATS.find(c => c[0] === cat)[1])}. Choose one from the list, or tick "not on the list".` : "Choose what is being trained.");
      }
      if (cat === "offhand") { const w = (ARMS || {})[lc(what)]; if (w && !proficientWith(s, w)) return toast(`${s.name} needs proficiency with the ${lc(what)} first. Train it as a single weapon.`); if (toArr(s.offhand).some(n => lc(n) === lc(what))) return toast(`${s.name} already wields a ${lc(what)} in the off hand.`); }
      if (cat === "feat" && !fd.get("own")) { const ok = await featPrereq(s, what); if (ok !== true) return toast(ok); }
      if (cat === "style" && hasStyle(s, lc(what))) return toast(`${s.name} already fights in the ${what} style.`);
      const kept = +((s.trainKept || {})[grantKey(cat + ":" + what)] || 0);
      let text = ""; if (cat === "feat" || cat === "style") try { const IX = await import("./index/index.js"); const r = cat === "feat" ? (await IX.feats({})).find(x => lc(x.n) === lc(what)) : null; text = r ? clean(String(r.x || r.d || "").replace(/<[^>]+>/g, " ")) : ""; } catch (e) { }
      save(s.id, { training: tr.concat([{ id: uid("t"), what, cat, trainer: String(fd.get("t") || ""), need, done: kept, text: String(text || "").slice(0, 1500) }]), ["trainKept/" + grantKey(cat + ":" + what)]: null }, "training", { kind: "train", text: say("sheet.training", { name: s.name, what }) });
    }, "Begin");
    const pop = h0.pop, kind = pop.querySelector("[name=c]"), w = pop.querySelector("[name=w]"), note = pop.querySelector("#trNote");
    const NOTES = { offhand: "A one-handed weapon that isn't light, which they're already proficient with. Once learned, it can be wielded in the off hand (a bonus action, no ability modifier on the damage).", feat: "Any feat whose prerequisites they meet, except Skilled and the distinctly magic ones. Taught by someone who has it.", style: "A fighting style, taught by someone who fights in it." };
    const fill = () => { const armor = /armor/.test(kind.value); w.disabled = armor; w.value = armor ? cap(kind.value) : (opts[kind.value] || []).some(n => lc(n) === lc(w.value)) ? w.value : ""; pop.querySelector("#trainList").innerHTML = (opts[kind.value] || []).map(n => `<option value="${esc(n)}">`).join(""); note.textContent = NOTES[kind.value] || "Only an expert can teach: the Keeper's say for NPCs, expertise for PCs."; };
    kind.onchange = fill; fill();
  };
}
/* A day's training, unless the dawn pop-up says otherwise: a full day in port (ashore, a storehouse, or
   ashore from a docked ship), half at sea; water vehicles count in full while sailing. */
function trainDefault(t, pl, p) {
  const atSea = pl && pl.kind === "ship" && !(p && p.ash);
  return !atSea || (t.cat === "vehicle" && /water/i.test(t.what)) ? "full" : "half";
}
const TRAIN_PICK = {
  html(pid, state) {
    const pl = place(pid), rows = peopleAt(pid).filter(p => p.link && p.link.type === "pc").map(p => ({ p, s: sheetOf(p.link.id) })).filter(x => x.s && toArr(x.s.training).some(t => !t.learned));
    if (!rows.length) return "";
    return `<div class="block"><b>Training at ${esc(pl ? pl.name : "")}:</b> ${rows.map(({ p, s }) => { const t = toArr(s.training).find(t => !t.learned), k = "trn-" + s.id, v = state.form[k] || trainDefault(t, pl, p); return `<label class="inline">${esc(s.name)} (${esc(t.what)}) <select name="${k}" data-dawn="1"><option value="full" ${v === "full" ? "selected" : ""}>trained a full day</option><option value="half" ${v === "half" ? "selected" : ""}>trained half a day</option><option value="none" ${v === "none" ? "selected" : ""}>didn't train</option></select></label>`; }).join(" ")}</div>`;
  },
};
/* Whether a character meets a feat's prerequisites, as the rules index writes them. */
async function featPrereq(s, name) {
  try {
    const IX = await import("./index/index.js"), list = await IX.feats({}), f = list.find(x => lc(x.n) === lc(name));
    if (!f || !f.req) return true;
    const owned = new Set(); for (const x of toArr(s.features)) if (x.src) owned.add(x.src); for (const x of toArr(s.spells)) if (x.src) owned.add(x.src);
    const levels = {}; for (const c of toArr(s.classes)) levels[lc(c.name)] = +c.level || 0;
    const ctx = { owned, levels, level: Object.values(levels).reduce((a, b) => a + b, 0) || 1, scores: s.scores };
    return IX.meets(f.req, ctx) ? true : `${s.name} doesn't meet the prerequisites for ${f.n}.`;
  } catch (e) { return true; }
}
function logTab(s, el) { const p = personOf(s.id); el.innerHTML = renderLog(entries({}).filter(e => (p && (e.person === p.id || toArr(e.people).includes(p.id))) || String(e.text).includes(s.name)), { max: 80 }); }

/* ---------------- Editing (anyone may) ---------------- */
function editDialog(id) {
  const s = sheetOf(id);
  const L = (a) => toArr(a).join(", ");
  ask(`<h2>Edit ${esc(s.name)}</h2><div class="grid">
    <label>Name</label><input type="text" name="name" value="${esc(s.name)}"><label>Player</label><input type="text" name="player" value="${esc(s.player || "")}">
    <label>Called</label><select name="pronoun">${[["he", "he / him"], ["she", "she / her"], ["they", "they / them"]].map(([v, l]) => `<option value="${v}" ${(s.pronoun || "they") === v ? "selected" : ""}>${l}</option>`).join("")}</select>
    <label>Species</label><input type="text" name="species" value="${esc(s.species || "")}"><label>Background</label><input type="text" name="background" value="${esc(s.background || "")}">
    <label>Classes</label><input type="text" name="classes" value="${esc(toArr(s.classes).map(c => `${c.name}${c.sub ? " (" + c.sub + ")" : ""} ${c.level}`).join(", "))}" placeholder="Paladin (Oath of Vengeance) 3, Warlock 2">
    ${ABIL.map(a => `<label>${ABIL_NAME[a]}</label><span class="row"><input type="number" name="${a}" value="${s.scores[a]}" style="width:70px"><label class="inline mini"><input type="checkbox" name="save-${a}" ${(s.saves || {})[a] ? "checked" : ""}> save</label></span>`).join("")}
    <label>Skills</label><div class="choices">${SKILLS.map(([k, , n]) => `<label class="inline mini">${n} <select name="sk-${k}"><option value="0">-</option><option value="1" ${(s.skills || {})[k] === 1 ? "selected" : ""}>prof</option><option value="2" ${(s.skills || {})[k] === 2 ? "selected" : ""}>expert</option></select></label>`).join("")}</div>
    <label>Jack of All Trades</label><input type="checkbox" name="jack" ${s.jack ? "checked" : ""}>
    <label>Work out AC</label><label class="inline mini"><input type="checkbox" name="acAuto" ${s.acAuto !== false ? "checked" : ""}> from worn armor, a shield and Unarmored Defense (the Armor Class box below is then kept up for you; AC extra still counts)</label>
    <label>Armor Class</label><span class="row"><input type="number" name="ac" value="${s.ac ?? ""}" style="width:70px"><input type="text" name="acNote" value="${esc(s.acNote || "")}" placeholder="how"><label class="inline mini"><input type="checkbox" name="sinks" ${s.sinks ? "checked" : ""}> Sinks or Swim (medium or heavy armor)</label></span>
    <label>Hit point maximum</label><input type="number" name="hpMax" value="${s.hpMax ?? ""}">
    <label>Speed</label><span class="row">${["walk", "swim", "climb", "fly"].map(k => `${k} <input type="number" name="sp-${k}" value="${(s.speed || {})[k] ?? (k === "walk" ? 30 : 0)}" style="width:60px">`).join(" ")}</span>
    <label>Senses</label><input type="text" name="senses" value="${esc(s.senses || "")}"><label>Languages</label><input type="text" name="languages" value="${esc(L(s.languages))}">
    <label>Resistances</label><input type="text" name="resist" value="${esc(s.resist || "")}">
    <label>Armor</label><input type="text" name="armor" value="${esc(L((s.profs || {}).armor))}"><label>Weapons</label><input type="text" name="weapons" value="${esc(L((s.profs || {}).weapons))}"><label>Tools</label><input type="text" name="tools" value="${esc(L((s.profs || {}).tools))}">
    <label>Initiative extra</label><input type="number" name="init" value="${(s.misc || {}).init || 0}">
    <label>AC extra</label><input type="number" name="acx" value="${(s.misc || {}).ac || 0}" title="a ring of protection, a cloak, a spell: added to the AC worked out from armor"></div>
    ${isKeeper() ? `<div class="row keeperrow"><button type="button" class="danger" id="retire">Retire or died...</button></div>` : ""}`, fd => {
    const g = k => String(fd.get(k) || "").trim(), list = k => g(k).split(",").map(x => x.trim()).filter(Boolean);
    const classes = g("classes").split(",").map(x => x.trim()).filter(Boolean).map(x => { const m = x.match(/^(.+?)(?:\s*\((.+)\))?\s+(\d+)$/); return m ? { name: m[1].trim(), sub: m[2] || "", level: +m[3], die: "d" + (HIT_DIE[lc(m[1].trim())] || 8) } : null; }).filter(Boolean);
    const u = { name: g("name") || s.name, player: g("player"), pronoun: g("pronoun") || "they", species: g("species"), background: g("background"), classes, jack: !!fd.get("jack"), acAuto: !!fd.get("acAuto"), ac: g("ac") === "" ? null : +g("ac"), acNote: g("acNote"), sinks: !!fd.get("sinks"), hpMax: g("hpMax") === "" ? null : +g("hpMax"),
      senses: g("senses"), languages: list("languages"), resist: g("resist"), profs: { armor: list("armor"), weapons: list("weapons"), tools: list("tools") }, "misc/init": parseInt(g("init")) || 0, "misc/ac": parseInt(g("acx")) || 0 };
    for (const a of ABIL) { u["scores/" + a] = parseInt(fd.get(a)) || 10; u["saves/" + a] = !!fd.get("save-" + a); }
    for (const [k] of SKILLS) u["skills/" + k] = +fd.get("sk-" + k) || 0;
    for (const k of ["walk", "swim", "climb", "fly"]) u["speed/" + k] = parseInt(fd.get("sp-" + k)) || 0;
    if (s.hp == null && u.hpMax) u.hp = u.hpMax;
    // Write only what actually changed, so an Edit kept as it was changes nothing
    const cur = k => k.split("/").reduce((o, p) => o == null ? undefined : o[p], s);
    const norm = v => v == null || v === "" || v === false || v === 0 ? "" : Array.isArray(v) ? JSON.stringify(v) : typeof v === "object" ? JSON.stringify(Object.fromEntries(Object.entries(v).filter(([, x]) => !(x == null || x === "" || (Array.isArray(x) && !x.length))).sort())) : String(v);
    for (const k of Object.keys(u)) if (norm(cur(k)) === norm(u[k]) || (Array.isArray(u[k]) && !u[k].length && cur(k) == null)) delete u[k];
    if (k0(u)) save(id, u, "editing the sheet");
  }, "Keep it", { wide: true });
  const r = document.getElementById("retire"); if (r) r.onclick = () => {
    closeAll();
    ask(`<h2>${esc(s.name)}</h2><div class="choices"><label class="inline"><input type="radio" name="w" value="retire" checked> Retired</label><label class="inline"><input type="radio" name="w" value="died"> Died</label></div>`, fd => {
      const w = fd.get("w"), p = personOf(id);
      const go2 = async () => { if (p) await removePeople([p.id], w); else await save(id, { archived: { way: w, at: Date.now(), date: store.get("meta/date") } }, w); go("sheets"); };
      confirmTwice(w === "died" ? "A Death" : "Retire", `${s.name} is laid away, not deleted.`, "So be it", go2);
    }, "Next");
  };
}

/* ---------------- Rests ---------------- */
/* A long rest is begun in port and counted one dawn at a time: each dawn at the same place,
   fed in full where a hold keeps count, is a day. After long_rest_days days it is complete.
   Leaving the place or going short breaks it, and it can be broken by hand. */
/* What a long rest gives back: hit points, all the Hit Dice, slots, features and effects that
   refresh, death saves, and all exhaustion. Diseases stay. */
/* Spells a character has from a feat or a trait rather than a class: their class is one the character
   doesn't have. Each names where it came from (the feature whose text begins with that class, like
   Magic Initiate's "Wizard."), and is cast once a long rest without a slot. */
export const grantKey = n => String(n || "").replace(/[.#$\/\[\]]/g, "_");
export function grantedSpells(s) {
  const mine = toArr(s.classes).map(c => lc(c.name || ""));
  return toArr(s.spells).map((sp, i) => ({ sp, i })).filter(({ sp }) => +sp.level > 0 && sp.cls && !mine.includes(lc(sp.cls))).map(x => {
    const f = toArr(s.features).find(f => new RegExp("^" + String(x.sp.cls).replace(/[^a-z]/gi, "") + "\\b", "i").test(String(f.text || "").trim()) || /initiate|touched/i.test(f.name || ""));
    return Object.assign(x, { from: f ? f.name : "a feat" });
  });
}
function restUpdates(who, sheetGet = sheetOf, personGet = personOf) {
  const u = {}, names = [];
  for (const sid of who) {
      const x = sheetGet(sid); if (!x) continue; names.push(x.name);
      u["sheets/" + sid + "/hp"] = +x.hpMax || x.hp || 0; u["sheets/" + sid + "/temp"] = 0; u["sheets/" + sid + "/death"] = null; u["sheets/" + sid + "/slots"] = null; u["sheets/" + sid + "/pact"] = 0;
      u["sheets/" + sid + "/hd"] = null; // every Hit Die back
      u["sheets/" + sid + "/granted"] = null; // spells a feat grants come back
      toArr(x.features).forEach((f, i) => { if (f.max && ["short", "long", "dawn", "day"].includes(f.refresh || "")) u["sheets/" + sid + "/features/" + i + "/used"] = 0; });
      for (const [k, e] of Object.entries(x.effects || {})) if (e && (e.until === "long" || e.until === "dawn" || e.shape)) u["sheets/" + sid + "/effects/" + k] = null;
      if (x.shape) u["sheets/" + sid + "/shape"] = null;
      const pp = personGet(sid); if (pp && (pp.ex || 0) > 0) u["people/" + pp.id + "/ex"] = 0;
    }
  return { u, names };
}
const restKinds = () => String(rule("rest", "long_rest_places", "store, ashore")).split(",").map(x => x.trim());
async function longRest(id, chosen) {
  const s = sheetOf(id), p = personOf(id), pl = p ? place(p.place) : null;
  const okKinds = restKinds(), days = ruleNum("rest", "long_rest_days", 3);
  if (!pl) return restWhere(s, okKinds);
  if (!okKinds.includes(pl.kind)) return tell("No Long Rest Here", `<p class="sub">A long rest is ${days} days, and must be taken in port: ashore or at a storehouse. ${esc(pl.name)} is neither.</p>`);
  const begin = () => save(id, { lrest: { place: pl.id, day: 0, date: store.get("meta/date") || null } }, "beginning a long rest", { kind: "rest", text: say("sheet.restBegun", { name: s.name, place: pl.name }), place: pl.id, person: p.id });
  if (chosen) return begin();
  confirmBox("Begin a Long Rest", `${esc(s.name)} rests at ${esc(pl.name)}. Each dawn that breaks there counts a day${pl.kind === "store" ? ", so long as the stores feed them in full" : ""}. After ${days} days the long rest is complete: hit points, every Hit Die, spell slots, uses and all exhaustion come back. Leaving, or going short, breaks it.`, "Begin", begin);
}
/* No bunk yet: say where they rest, in the same pop-up, and the rest begins there. */
/* Moving a character from their own sheet: any place on the register, or a new place ashore */
function moveDialog(s) {
  const p = personOf(s.id), here = p ? p.place : null, spots = places().filter(x => x.id !== here);
  ask(`<h2>Move ${esc(s.name)}</h2><p class="sub">${here ? "Now at " + esc((place(here) || {}).name || "") + "." : esc(s.name) + " isn't anywhere yet. Once placed, the dawns there count for them."}</p>
    <div class="grid"><label>To</label><select name="to">${spots.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join("")}<option value="__new">A new place ashore...</option></select>
    <label>Its name</label><input type="text" name="newName" placeholder="only for a new place, e.g. The Gull and Lantern"></div>`, async fd => {
    let to = fd.get("to");
    if (to === "__new") {
      const name = String(fd.get("newName") || "").trim(); if (!name) return toast("Give the new place a name.");
      to = uid("pl"); await store.commit({ ["places/" + to]: { name, kind: "ashore", order: Date.now() } }, { label: "adding " + name, log: { kind: "place", text: say("people.ashore", { place: name }), place: to } });
    }
    if (p) await movePeople([p.id], to, { label: "moving " + s.name });
    else await addRow(to, { name: s.name, link: { type: "pc", id: s.id } });
  }, "Move");
}
function restWhere(s, okKinds) {
  const spots = places().filter(p => okKinds.includes(p.kind));
  ask(`<h2>Where Does ${esc(s.name)} Rest?</h2><p class="sub">${esc(s.name)} has no bunk yet. Choose where to rest, and the long rest begins there, a day for each dawn. ${esc(s.name)} keeps that bunk afterwards.</p>
    <div class="grid"><label>Rest at</label><select name="at">${spots.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}<option value="__new">A new place ashore...</option></select>
    <label>Its name</label><input type="text" name="newName" placeholder="only for a new place, e.g. The Gull and Lantern"></div>`, async fd => {
    let pid = fd.get("at");
    if (pid === "__new") {
      const name = String(fd.get("newName") || "").trim(); if (!name) return toast("Give the new place a name.");
      pid = uid("pl");
      await store.commit({ ["places/" + pid]: { name, kind: "ashore", order: Date.now() } }, { label: "adding " + name, log: { kind: "place", text: say("people.ashore", { place: name }), place: pid } });
    }
    await addRow(pid, { name: s.name, link: { type: "pc", id: s.id } });
    longRest(s.id, true);
  }, "Rest there");
}
/* At each dawn: count the day, or break the rest. */
function dawnLongRest(ctx, p, pid) {
  const sid = p.link.id, s = ctx.get("sheets/" + sid); if (!s || !s.lrest) return;
  const pl = store.get("places/" + pid) || {}, rp = store.get("places/" + s.lrest.place) || {}, P = "sheets/" + sid + "/lrest";
  if (s.lrest.place !== pid) { ctx.set(P, null); ctx.line(say("sheet.restLeft", { name: s.name, place: rp.name || "port" }), { place: pid, kind: "rest" }); return; }
  const held = pl.kind === "ship" || pl.kind === "store";
  if (held && ctx.get("people/" + p.id + "/wentShort")) { ctx.set(P, null); ctx.line(say("sheet.restShort", { name: s.name, place: pl.name }), { place: pid, kind: "rest", bad: true }); return; }
  const day = (+s.lrest.day || 0) + 1, days = ruleNum("rest", "long_rest_days", 3);
  if (day < days) { ctx.set(P + "/day", day); ctx.line(say("sheet.restDay", { name: s.name, place: pl.name, day, days }), { place: pid, kind: "rest" }); return; }
  const { u } = restUpdates([sid], i => ctx.get("sheets/" + i), () => Object.assign({ id: p.id }, ctx.get("people/" + p.id)));
  for (const k in u) ctx.set(k, u[k]);
  ctx.set(P, null);
  ctx.line(say("sheet.restDone", { name: s.name, place: pl.name }), { place: pid, kind: "rest" });
}
/* The Keeper's refresh: the long rest's benefits for the ticked, with no days passing and no food eaten. */
export function keeperRefresh(ids) {
  if (!ids.length) return toast("Tick who's refreshed.");
  const names = ids.map(i => (sheetOf(i) || {}).name).filter(Boolean);
  confirmBox("Refresh Them", `${names.join(", ")} get everything a long rest gives back: hit points, every Hit Die, spell slots, uses, and all exhaustion. No days pass and nothing is eaten.`, "Refresh", () => {
    const { u, names: got } = restUpdates(ids);
    for (const i of ids) if ((sheetOf(i) || {}).lrest) u["sheets/" + i + "/lrest"] = null;
    store.commit(u, { label: "the Keeper's refresh", log: { kind: "rest", text: say("sheet.refreshed", { names: got.join(", "), count: got.length }) } });
  });
}

/* ---------------- The doctor ---------------- */
/* A place ashore may keep a doctor (the Keeper says so). A sick soul there may see the doctor once a day,
   for the fee: the disease save is rolled again with advantage, and one pass cures it outright.
   Exhaustion it already laid on stays until a long rest. */
const DISEASES = { flux: ["Bilge Flux", 13], rot: ["Rot Gut", 12], fever: ["Fish Fever", 14] };
const DIS_TEXT = { flux: "Needs 2 water rations a day. DC 13 Constitution save at each short rest: a failure adds a level of exhaustion; a success takes one off, or cures it if there's none from it.", rot: "Food doesn't count, and no Hit Dice can be spent. DC 12 Constitution save at each short rest: a success cures it if they ate; a failure adds a level of exhaustion.", fever: "Disadvantage on Dexterity checks and saves, and on Sail and Operate. DC 14 Constitution save at each short rest: failing by 5 or more adds a level of exhaustion; two successes cure it." };
const docFee = pl => +pl.docFee || ruleNum("rest", "doctor_fee", 100);
const ills = p => Object.keys(DISEASES).filter(k => p && p[k]);
function docHere(p) { const pl = p && place(p.place); return !!(pl && pl.kind === "ashore" && pl.doctor && ills(p).length); }
function doctorVisit(id) {
  const s = sheetOf(id), p = personOf(id), pl = p && place(p.place); if (!docHere(p)) return;
  const today = store.get("meta/date") ? fmtDate(store.get("meta/date")) : "";
  if (today && p.docDay === today) return toast(`${s.name} has seen the doctor today already. Come back after the next dawn.`);
  const fee = docFee(pl), ks = ills(p);
  ask(`<h2>The Doctor at ${esc(pl.name)}</h2><p class="sub">${fee} SH a visit, once a day. The disease save is rolled again with advantage, and one pass cures it outright. Exhaustion it already laid on stays until a long rest.</p>
    <div class="grid"><label>The illness</label><select name="k">${ks.map(k => `<option value="${k}">${DISEASES[k][0]}</option>`).join("")}</select>
    <label>The save</label><div class="choices"><label class="inline"><input type="radio" name="r" value="auto" checked> Roll it for me (with advantage)</label><label class="inline"><input type="radio" name="r" value="pass"> Passed at the table</label><label class="inline"><input type="radio" name="r" value="fail"> Failed at the table</label></div>
    <label>Paid from</label><select name="from"><option value="pc-${esc(id)}">${esc(s.name)}'s purse</option><option value="party">The Party Chest</option></select></div>`, fd => {
    const k = fd.get("k"), how = fd.get("r");
    payDialog(fee, fd.get("from"), "a doctor's visit", async () => {
      let pass = how === "pass", note = "";
      if (how === "auto") { const a = rnd(20), b = rnd(20), tot = Math.max(a, b) + (+p.con || 0); pass = tot >= DISEASES[k][1]; note = ` (${tot} vs DC ${DISEASES[k][1]})`; }
      const u = { ["people/" + p.id + "/docDay"]: today || String(Date.now()) };
      if (pass) { u["people/" + p.id + "/" + k] = null; if (k === "flux") u["people/" + p.id + "/fluxLv"] = null; if (k === "fever") u["people/" + p.id + "/feverP"] = null; }
      const text = say("sheet.doctor", { name: s.name, place: pl.name, fee: fee + " SH" }) + (pass ? " " + say("sheet.cured", { name: s.name, disease: DISEASES[k][0] }) : "");
      await store.commit(u, { label: "a doctor's visit", log: { kind: "rest", text, place: pl.id, person: p.id } });
      toast(pass ? `Cured of ${DISEASES[k][0]}${note}.` : `Not cured this time${note}. Try again after the next dawn.`);
    });
  }, "Pay and see the doctor");
}
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-doctor]"); if (!b) return;
  const pl = place(b.dataset.doctor); if (!pl || !isKeeper()) return;
  ask(`<h2>A Doctor at ${esc(pl.name)}?</h2><div class="grid"><label>Doctor</label><label class="inline"><input type="checkbox" name="on" checked> A doctor keeps a practice here</label>
    <label>Fee</label><input type="number" name="fee" min="0" value="${docFee(pl)}"></div>`, fd => {
    store.commit({ ["places/" + pl.id + "/doctor"]: fd.get("on") ? true : null, ["places/" + pl.id + "/docFee"]: Math.max(0, parseInt(fd.get("fee")) || 0) || null }, { label: "the doctor at " + pl.name });
  }, "Keep it");
});
PLACE_EXTRAS.push(pid => { const pl = place(pid); if (!pl || pl.kind !== "ashore") return "";
  return `<p class="mini">${pl.doctor ? `A doctor keeps a practice here: ${docFee(pl)} SH a visit, from a sick soul's sheet.` : ""}${isKeeper() ? ` <button class="sm keeperbtn" data-doctor="${esc(pid)}">${pl.doctor ? "The doctor" : "Add a doctor"}</button>` : ""}</p>`; });
/* Spell recovery on a short rest, offered only when there are slots to win back: which are spent, and
   a box for each level, the levels together up to half the character's level (none of the 6th or higher). */
function recoverHtml(s) {
  const mx = slotMax(s), used = s.slots || {}, top = ruleNum("spell_recovery", "below_level", 6), spent = [];
  mx.forEach((n, i) => { const l = i + 1, u2 = Math.min(n, +used[l] || 0); if (l < top && u2 > 0) spent.push([l, u2]); });
  if (!spent.length) return "";
  const ord = l => l + (l === 1 ? "st" : l === 2 ? "nd" : l === 3 ? "rd" : "th");
  return `<div class="row"><span class="mini">Spent: ${spent.map(([l, n]) => `${n} of ${ord(l)}`).join(", ")}. Recover, levels together up to ${Math.ceil(level(s) / 2)}:</span>${spent.map(([l, n]) => `<label class="inline">${ord(l)} <input type="number" name="rec-${esc(s.id)}-${l}" min="0" max="${n}" value="0" style="width:52px"></label>`).join("")}</div>`;
}
/* The short rest is the night before each dawn: one pop-up for everyone, filled in by one person. */
function shortRestRows(ctx, pid) {
  return peopleAt(pid).filter(p => p.link && p.link.type === "pc").map(p => ({ p, s: sheetOf(p.link.id) })).filter(x => x.s);
}
export function shortRestDialog(rows, placeNames) {
  if (!rows.length) return;
  const kits = id => itemsAt("pc:" + id).concat(itemsAt("chest:party")).filter(i => /healer'?s kit/i.test(i.name) && (i.chargesMax ? chargesLeft(i) > 0 : (i.qty || 1) > 0));
  const html = rows.map(({ s, p }) => {
    const tot = {}; for (const c of toArr(s.classes)) { const k = "d" + dieOf(c); tot[k] = (tot[k] || 0) + (+c.level || 0); }
    const left = Object.entries(tot).map(([d, n]) => [d, n - (+((s.hd || {})[d]) || 0)]).filter(([, n]) => n > 0);
    const rested = p.rested !== false;
    return `<div class="drow"><div class="row" style="justify-content:space-between"><b>${esc(s.name)}</b><span class="tag">HP ${s.hp}/${s.hpMax}${rested ? "" : " &middot; kept the watch: no short rest"}</span></div>
      ${rested ? `<div class="row">${left.map(([d, n]) => `<label class="inline">${d} <input type="number" name="hd-${esc(s.id)}-${d}" min="0" max="${n}" value="0" style="width:56px"> of ${n}</label>`).join("") || `<span class="mini">No Hit Dice left.</span>`}
        ${left.length ? `<select name="hdr-${esc(s.id)}" title="who rolls the Hit Dice"><option value="auto">Roll them for me</option><option value="table">Rolled at the table</option></select><label class="inline mini">healed in all <input type="number" name="hdt-${esc(s.id)}" min="0" style="width:64px" placeholder="Con in"></label>` : ""}
        <label class="inline"><input type="checkbox" name="kit-${esc(s.id)}" ${kits(s.id).length ? "checked" : ""}> Tended with a healer's kit${kits(s.id).length ? "" : " <span class=\"mini\">(none to hand)</span>"}</label>
        ${isKeeper() ? `<label class="inline keeperbtn"><input type="checkbox" name="kov-${esc(s.id)}"> Keeper allows it without a kit</label>` : ""}
        <label class="inline"><input type="checkbox" name="tonic-${esc(s.id)}"> Sailor's tonic (2 dice per die)</label>
        ${(p.ex || 0) > 0 ? `<label class="inline"><input type="checkbox" name="ex-${esc(s.id)}" ${p.food !== "half" && p.food !== "none" && p.water !== "half" && p.water !== "none" ? "checked" : ""}> One level of hunger, thirst, sleep or weather exhaustion goes (ate and drank)</label>` : ""}
        ${recoverHtml(s)}</div>` : ""}</div>`;
  }).join("");
  ask(`<h2>The Night's Short Rest</h2><p class="sub">${esc(placeNames)}. Hit Dice need a healer's kit to tend them. Short-rest features and pact slots come back for everyone who rested, and one use of Rage.</p><div class="dlist">${html}</div>`, async fd => {
    const u = {}, lines = [];
    for (const { s, p } of rows) {
      if (p.rested === false) continue;
      const P = "sheets/" + s.id + "/";
      const oneBack = String(rule("rest", "short_rest_one_back", "Rage")).split(",").map(x => lc(x.trim())).filter(Boolean);
      toArr(s.features).forEach((f, i) => {
        if (f.max && f.used && ["short", "dawn", "day"].includes(f.refresh || "")) u[P + "features/" + i + "/used"] = 0;
        else if (f.max && +f.used > 0 && f.refresh === "long" && oneBack.some(k => { const n = lc(String(f.name || "").trim()); return n === k || n.startsWith(k + " ("); })) u[P + "features/" + i + "/used"] = +f.used - 1;
      });
      if (pact(s)) u[P + "pact"] = 0;
      for (const [k, e] of Object.entries(s.effects || {})) if (e && e.until === "short") u[P + "effects/" + k] = null;   // "when you next spend Hit Dice" remedies
      if (fd.get("ex-" + s.id) && (p.ex || 0) > 0) u["people/" + p.id + "/ex"] = p.ex - 1;
      const sl = []; for (let l = 1; l < ruleNum("spell_recovery", "below_level", 6); l++) { const n = parseInt(fd.get("rec-" + s.id + "-" + l)) || 0; for (let k = 0; k < n; k++) sl.push(l); }
      if (sl.length) {
        if (sum(sl) > Math.ceil(level(s) / 2)) lines.push(`${s.name}: those slots come to more than ${Math.ceil(level(s) / 2)} levels, so none were recovered.`);
        else { const used = Object.assign({}, s.slots || {}); for (const l of sl) used[l] = Math.max(0, (+used[l] || 0) - 1); u[P + "slots"] = used; }
      }
      let heal = 0, spent = 0; const hd = Object.assign({}, s.hd || {}), over = !!fd.get("kov-" + s.id), kit = !!fd.get("kit-" + s.id) && (kits(s.id).length > 0 || over), tonic = !!fd.get("tonic-" + s.id);
      const atTable = fd.get("hdr-" + s.id) === "table";
      for (const k of [...fd.keys()].filter(k => k.startsWith("hd-" + s.id + "-"))) {
        const d = k.split("-").pop(), n = parseInt(fd.get(k)) || 0; if (!n) continue;
        if (!kit && !over) { lines.push(`${s.name} can't spend Hit Dice untended (no healer's kit).`); break; }
        if (p.rot) { lines.push(`${s.name} has Rot Gut and can't spend Hit Dice.`); break; }
        if (!atTable) for (let i = 0; i < n; i++) { const r = roll((tonic ? 2 : 1) + d).total + mod(s.scores.con); heal += Math.max(1, r); }
        hd[d] = (+hd[d] || 0) + n; spent += n;
      }
      if (spent && atTable) heal = Math.max(0, parseInt(fd.get("hdt-" + s.id)) || 0);
      if (spent) {
        u[P + "hd"] = hd; u[P + "hp"] = Math.min(+s.hpMax || 0, (+s.hp || 0) + heal);
        const k = fd.get("kit-" + s.id) ? kits(s.id)[0] : null; if (k) useKit1(k, u);
        lines.push(`${s.name} spends ${spent} Hit ${spent === 1 ? "Die" : "Dice"} and heals ${heal}.`);
      }
    }
    await store.commit(u, { label: "the short rest", log: lines.length ? { kind: "rest", text: lines.join(" ") } : null });
    if (lines.length) toast(lines.join(" "));
  }, "Done", { wide: true });
}

/* ---------------- At dawn ---------------- */
function dawnPerson(ctx, p, pid) {
  if (!(p.link && p.link.type === "pc")) return;
  const sid = p.link.id, s = ctx.get("sheets/" + sid); if (!s) return;
  dawnLongRest(ctx, p, pid);
  // One-day effects end: a short rest is the whole night's sleep.
  for (const [k, e] of Object.entries(s.effects || {})) if (e && e.until === "dawn") ctx.set("sheets/" + sid + "/effects/" + k, null);
  // Wet guns dry, rested or not.
  const wet = (ctx.form || {})["dry-" + sid] === false ? [] : Object.entries(s.guns || {}).filter(([, g]) => g && g.wet);
  if (wet.length) { for (const [k] of wet) ctx.set("sheets/" + sid + "/guns/" + k + "/wet", false); ctx.line(say("dawn.dried", { names: s.name }), { place: pid }); }
  // Training: the one thing being learned, by the dawn pop-up's answer (a full day, half, or none)
  const pl = store.get("places/" + pid) || {};
  const ti = toArr(s.training).findIndex(t => !t.learned);
  toArr(s.training).forEach((t, i) => {
    if (i !== ti) return;
    const ans = (ctx.form || {})["trn-" + sid] || trainDefault(t, pl, p);
    const step = ans === "full" ? 1 : ans === "half" ? ruleNum("training", "at_sea", 0.5) : 0;
    if (!step) return;
    const done = (t.done || 0) + step, P = "sheets/" + sid + "/training/" + i + "/";
    ctx.set(P + "done", done);
    if (done >= t.need) {
      ctx.set(P + "learned", true);
      if (t.cat === "skill") { const sk = SKILLS.find(x => lc(x[2]) === lc(t.what) || x[0] === lc(t.what)); if (sk) ctx.set("sheets/" + sid + "/skills/" + sk[0], 1); }
      else if (t.cat === "language") ctx.set("sheets/" + sid + "/languages", toArr(s.languages).concat([t.what]));
      else if (t.cat === "offhand") ctx.set("sheets/" + sid + "/offhand", toArr(s.offhand).concat([t.what]));
      else if (t.cat === "feat" || t.cat === "style") ctx.set("sheets/" + sid + "/features", toArr(s.features).concat([{ id: uid("f"), name: t.cat === "style" ? "Fighting Style: " + t.what : t.what, text: t.text || "", learned: true, choice: t.cat === "style" ? lc(t.what) : undefined }]));
      else { const k = /armor/.test(t.cat) ? "armor" : t.cat === "weapon" ? "weapons" : "tools"; ctx.set("sheets/" + sid + "/profs/" + k, toArr((s.profs || {})[k]).concat([/armor/.test(t.cat) ? cap(t.cat) : t.what])); }
      ctx.set("sheets/" + sid + "/inPlay/training", true);
      ctx.line(say("dawn.trained", { name: s.name, what: t.what }), { place: pid });
    } else ctx.line(say("dawn.training", { name: s.name, what: t.what, done: fmt(done), need: t.need }) + (step < 1 ? " (half a day)" : ""), { place: pid });
  });
}
function dawnAfterRest(ctx) {
  if (ctx.form && ctx.form.quiet) return;
  const ids = (ctx.placeIds || []);
  const rows = ids.flatMap(pid => shortRestRows(ctx, pid));
  if (rows.length) ctx.after.push(() => shortRestDialog(rows.map(r => ({ p: store.get("people/" + r.p.id) ? Object.assign({ id: r.p.id }, store.get("people/" + r.p.id)) : r.p, s: sheetOf(r.s.id) })), ids.map(i => (store.get("places/" + i) || {}).name).join(", ")));
}

/* ---------------- The party at a glance ---------------- */
/* The save DC a sheet's first caster class uses, for the party view and the Keeper's Screen. */
export function saveDCOf(s) {
  const c = toArr(s.casting)[0] || (toArr(s.classes).filter(c => !THIRD[lc(c.name)] || THIRD[lc(c.name)].test(c.sub || "")).map(c => ({ ability: DEFAULT_ABIL[lc(c.name)] })).find(c => c.ability));
  return c && c.ability ? spellDC(s, c.ability) : null;
}
export { personOf, exhaustionText };
function partyPage(arg, el) {
  const ss = sheets().map(x => sheetOf(x.id));
  el.innerHTML = `<div class="card"><h2>The Party</h2><div class="tablewrap"><table class="party"><thead><tr><th></th><th>Character</th><th>HP</th><th>AC</th><th>Passive Perception</th><th>Save DC</th><th>Conditions</th><th>Inspiration</th></tr></thead><tbody>
    ${ss.map(s => { const c = toArr(s.casting)[0] || (toArr(s.classes).filter(c => !THIRD[lc(c.name)] || THIRD[lc(c.name)].test(c.sub || "")).map(c => ({ ability: DEFAULT_ABIL[lc(c.name)] })).find(c => c.ability)); const p = personOf(s.id); return `<tr><td><input type="checkbox" class="pick" value="${esc(s.id)}"></td><td><a href="#/sheet/${esc(s.id)}">${esc(s.name)}</a></td><td>${s.hp ?? "-"}/${s.hpMax ?? "-"}${+s.temp ? " +" + s.temp : ""}</td><td>${s.ac ?? "-"}</td><td>${passive(s, "perception")}</td><td>${c ? spellDC(s, c.ability) : "-"}</td><td>${esc(toArr(s.conditions).join(", "))}${p && p.ex ? ` exhaustion ${p.ex}` : ""}</td><td>${+s.insp || 0}${isKeeper() ? ` <button class="sm" data-insp="${esc(s.id)}">+1</button>` : ""}</td></tr>`; }).join("")}
    </tbody></table></div>
    <div class="row"><input type="number" id="partyN" min="0" placeholder="amount" style="width:90px"><button id="partyDmg">Damage the ticked</button><button id="partyHeal">Heal the ticked</button>${isKeeper() ? `<button id="partyRefresh" class="keeperbtn">Refresh the ticked</button>` : ""}</div></div>`;
  const picked = () => [...el.querySelectorAll(".pick:checked")].map(c => c.value), n = () => Math.max(0, parseInt($("partyN").value) || 0);
  const apply = sign => { const a = n(); if (!a) return; const ids = picked(); if (!ids.length) return toast("Tick who's hit."); const u = {};
    for (const id of ids) { const s = sheetOf(id); let hit = a, t = +s.temp || 0; if (sign < 0) { const ft = Math.min(t, hit); t -= ft; hit -= ft; u["sheets/" + id + "/temp"] = t; u["sheets/" + id + "/hp"] = Math.max(0, (+s.hp || 0) - hit); } else u["sheets/" + id + "/hp"] = Math.min(+s.hpMax || 0, (+s.hp || 0) + a); }
    store.commit(u, { label: sign < 0 ? "damage to the party" : "healing the party" }); };
  $("partyDmg").onclick = () => apply(-1); $("partyHeal").onclick = () => apply(1);
  if ($("partyRefresh")) $("partyRefresh").onclick = () => keeperRefresh(picked());
  el.querySelectorAll("[data-insp]").forEach(b => b.onclick = () => { const s = sheetOf(b.dataset.insp), mx = ruleNum("inspiration", "max", 5); if ((+s.insp || 0) >= mx) return toast("They hold the most already."); save(s.id, { insp: (+s.insp || 0) + 1 }, "awarding Inspiration", { kind: "insp", text: say("sheet.inspAward", { name: s.name }) }); });
}

/* Concentration alerts: damage to a concentrating PC (from the Keeper's Screen or anywhere that sets
   sheets/<id>/concAlert) pops up on that character's sheet and on any device whose logging name is the
   character's first, last or full name. Each alert shows once per device. */
const CONC_SEEN = "oceana-tools-conc-seen";
function concWatch(data) {
  const sheetsD = (data && data.sheets) || {}; let seen = {};
  try { seen = JSON.parse(localStorage.getItem(CONC_SEEN) || "{}"); } catch (e) { }
  const me = lc(String(whoName() || "").trim()), here = (location.hash.match(/^#\/sheet\/([^/]+)/) || [])[1];
  for (const [id, sh] of Object.entries(sheetsD)) {
    const a = sh && sh.concAlert; if (!a || !a.at || seen[id] === a.at || Date.now() - a.at > 10 * 60 * 1000) continue;
    const parts = lc(String(sh.name || "")).split(/\s+/).filter(Boolean);
    const mine = me && (me === lc(sh.name || "") || parts.includes(me) || (me.split(/\s+/).length > 1 && me.split(/\s+/).every(w => parts.includes(w))));
    if (here !== id && !mine) continue;
    seen[id] = a.at; try { localStorage.setItem(CONC_SEEN, JSON.stringify(seen)); } catch (e) { }
    tell("Hold Your Concentration!", `<p><b>${esc(sh.name)}</b> took ${esc(a.dmg || "")} damage while concentrating on <b>${esc(a.spell || "a spell")}</b>.</p><p>Constitution save, <b>DC ${esc(a.dc)}</b>. Fail it and the spell ends.</p>`, "Rolling it");
  }
}
let concOn = false;
function startConc() { if (concOn) return; concOn = true; store.subscribe(concWatch); addEventListener("hashchange", () => concWatch(store.get(""))); }
register({
  id: "sheet",
  home: [{ label: "Characters", route: "sheets", note: "Sheets, rests, training and the party", order: 5 }],
  routes: { sheets: listPage, sheet: sheetPage, party: partyPage },
  dawnPerson: [dawnPerson],
  dawnAfter: [dawnAfterRest],
  dawnPick: [TRAIN_PICK],
  start: () => { loadArms(); startConc(); },
});
