/* Reading the official fillable character sheet (the one with named form fields). */
import { ascii } from "./pdftext.js";
import { readClassLine } from "./read-aurora.js";

export const isFormSheet = pdf => {
  const f = Object.keys(pdf.fields || {}).map(k => k.trim());
  return f.includes("CharacterName") && f.includes("STR") && f.includes("ClassLevel");
};
const num = s => { const m = String(s == null ? "" : s).replace(/,/g, "").match(/[-+]?\d+/); return m ? +m[0] : null; };
const SAVE_BOX = { str: 11, dex: 18, con: 19, int: 20, wis: 21, cha: 22 };
const SKILL_FIELDS = [["acrobatics", "Acrobatics", "dex"], ["animal handling", "Animal", "wis"], ["arcana", "Arcana", "int"], ["athletics", "Athletics", "str"], ["deception", "Deception", "cha"], ["history", "History", "int"], ["insight", "Insight", "wis"], ["intimidation", "Intimidation", "cha"], ["investigation", "Investigation", "int"], ["medicine", "Medicine", "wis"], ["nature", "Nature", "int"], ["perception", "Perception", "wis"], ["performance", "Performance", "cha"], ["persuasion", "Persuasion", "cha"], ["religion", "Religion", "int"], ["sleight of hand", "SleightofHand", "dex"], ["stealth", "Stealth", "dex"], ["survival", "Survival", "wis"]];
const SAVE_NAMES = { str: "ST Strength", dex: "ST Dexterity", con: "ST Constitution", int: "ST Intelligence", wis: "ST Wisdom", cha: "ST Charisma" };

// Split free text into blocks at blank lines
const blocks = t => ascii(t).split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
// Split at commas that aren't inside brackets
function commaSplit(s) {
  const out = []; let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    if ((ch === "," || ch === ";") && !depth) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
}
const WORDNUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20 };
// "two (2) daggers" -> {name:"daggers", qty:2}; "arrows (20)" -> 20; "20 arrows" -> 20
export function itemFromPhrase(p) {
  let s = p.replace(/^(and|with)\s+/i, "").replace(/^set of\s+/i, "").trim();
  let qty = 1;
  let m = s.match(/^(\w+)\s*\((\d+)\)\s+(.*)$/);
  if (m) { qty = +m[2]; s = m[3]; }
  else if ((m = s.match(/^(\d+)\s+(.*)$/))) { qty = +m[1]; s = m[2]; }
  else if ((m = s.match(/^(a|an|one|two|three|four|five|six|seven|eight|nine|ten|twenty)\s+(.*)$/i))) { qty = WORDNUM[m[1].toLowerCase()]; s = m[2]; }
  const q2 = s.match(/^(.*?)\s*\((\d+)\)\s*$/);
  if (q2) { s = q2[1]; qty = +q2[2]; }
  const note = (s.match(/\(([^)]*)\)/) || [])[1] || "";
  s = s.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  return { name: s.replace(/^the\s+/i, ""), qty, note };
}
export function readEquipment(text) {
  const items = [];
  for (const b of blocks(text)) {
    const head = b.match(/^([^:(]+):\s*(.*)$/s);
    // "Burglar's Pack: (backpack, ...)" is one pack; "Carried Gear: a, b, c" is a list
    if (head && /pack\b/i.test(head[1])) { items.push({ name: head[1].trim(), qty: 1, note: head[2].replace(/^\(|\)$/g, "").trim(), pack: true }); continue; }
    if (head && /\b(tools?|kit|supplies)\b/i.test(head[1]) && /^\(/.test(head[2])) { items.push({ name: head[1].trim(), qty: 1, note: head[2].replace(/^\(|\)$/g, "") }); continue; }
    const body = head ? head[2] : b;
    for (const part of commaSplit(body)) {
      for (const bit of part.split(/\s+and\s+(?=\d|a\b|an\b|\w+\s*\()/i)) {
        const it = itemFromPhrase(bit);
        if (it.name) items.push(it);
      }
    }
  }
  return items;
}
export function readFeatureText(text) {
  return blocks(text).map(b => {
    const m = b.match(/^([^:(\n.]{2,60}?)\s*(?::|\.\s|\(|$)/);
    let name = m ? m[1].trim() : b.slice(0, 40);
    name = name.replace(/\*+$/, "").replace(/\s+Feat$/i, "").trim();
    return { name, text: b.replace(/\*\*/g, "").trim(), group: "class" };
  });
}

export function readForm(pdf) {
  const F = {}; for (const [k, v] of Object.entries(pdf.fields)) F[k.trim()] = v;
  const g = k => ascii(F[k] == null ? "" : F[k]).trim();
  const out = { kind: "form", features: [], items: [], spells: [], attacks: [] };
  out.name = g("CharacterName") || g("CharacterName 2");
  out.player = g("PlayerName"); out.background = g("Background"); out.alignment = g("Alignment"); out.species = g("Race");
  out.xp = num(g("XP"));
  // "Rogue Lvl. 2" | "Paladin 3 / Warlock 2" | "Fighter 5"
  const cl = readClassLine("Level 0 " + g("ClassLevel").replace(/\blvl\.?\s*/gi, "").replace(/\s*,\s*(?=[A-Z][a-z]+ \d)/g, " / "));
  out.classes = cl.classes; out.level = out.classes.reduce((a, c) => a + (+c.level || 0), 0) || null;
  out.scores = {}; out.mods = {};
  for (const [k, f, m] of [["str", "STR", "STRmod"], ["dex", "DEX", "DEXmod"], ["con", "CON", "CONmod"], ["int", "INT", "INTmod"], ["wis", "WIS", "WISmod"], ["cha", "CHA", "CHamod"]]) {
    if (num(g(f)) != null) out.scores[k] = num(g(f));
    if (num(g(m)) != null) out.mods[k] = num(g(m)); else if (out.scores[k] != null) out.mods[k] = Math.floor((out.scores[k] - 10) / 2);
  }
  out.prof = num(g("ProfBonus"));
  out.saves = {}; out.saveBonus = {};
  for (const [k, box] of Object.entries(SAVE_BOX)) { if (F["Check Box " + box] === true) out.saves[k] = true; out.saveBonus[k] = num(g(SAVE_NAMES[k])); }
  out.skills = {}; out.skillBonus = {};
  SKILL_FIELDS.forEach(([k, f, ab], i) => {
    const v = num(g(f)); out.skillBonus[k] = v;
    let lvl = F["Check Box " + (23 + i)] === true ? 1 : 0;
    if (v != null && out.mods[ab] != null && out.prof) { const d = v - out.mods[ab]; if (d >= 2 * out.prof) lvl = 2; else if (d >= out.prof) lvl = Math.max(lvl, 1); }
    if (lvl) out.skills[k] = lvl;
  });
  out.ac = num(g("AC")); out.init = num(g("Initiative")); out.hpMax = num(g("HPMax")); out.hp = num(g("HPCurrent")); out.temp = num(g("HPTemp"));
  out.hitDice = g("HDTotal") || g("HD"); out.passive = num(g("Passive")); out.insp = num(g("Inspiration"));
  out.speed = { walk: num(g("Speed")) || 30 };
  out.personal = {};
  for (const [k, f] of [["age", "Age"], ["height", "Height"], ["weight", "Weight"], ["eyes", "Eyes"], ["skin", "Skin"], ["hair", "Hair"]]) if (g(f)) out.personal[k] = g(f);
  // attacks: the three rows, then the free text
  for (const [n, a, d] of [["Wpn Name", "Wpn1 AtkBonus", "Wpn1 Damage"], ["Wpn Name 2", "Wpn2 AtkBonus", "Wpn2 Damage"], ["Wpn Name 3", "Wpn3 AtkBonus", "Wpn3 Damage"]]) {
    if (!g(n)) continue;
    const hit = g(a);
    out.attacks.push({ name: g(n), hit: hit && !/^[-+]/.test(hit) ? "+" + hit : hit, damage: g(d).replace(/\s*\+\s*/g, "+"), range: "", note: "" });
  }
  out.attackNotes = blocks(g("AttacksSpellcasting"));
  // proficiencies and languages
  out.profs = { armor: [], weapons: [], tools: [] }; out.languages = [];
  for (const b of blocks(g("ProficienciesLang"))) {
    const m = b.match(/^([^:]+):\s*(.*)$/s); if (!m) continue;
    const list = commaSplit(m[2]).map(x => x.trim()).filter(x => x && !/^none$/i.test(x));
    const k = m[1].toLowerCase();
    if (/armor/.test(k)) out.profs.armor = list; else if (/weapon/.test(k)) out.profs.weapons = list; else if (/tool/.test(k)) out.profs.tools = list; else if (/language/.test(k)) out.languages = list;
  }
  out.features = readFeatureText([g("Features and Traits"), g("Feat+Traits")].filter(Boolean).join("\n\n"));
  out.items = readEquipment(g("Equipment"));
  out.coins = {}; for (const k of ["cp", "sp", "ep", "gp", "pp"]) out.coins[k] = num(g(k.toUpperCase())) || 0;
  // spells: every filled spell line; the index tells their levels
  for (const [k, v] of Object.entries(F)) if (/^Spells \d+$/.test(k) && String(v).trim()) out.spells.push({ name: ascii(v).trim(), level: null, cls: g("Spellcasting Class 2") });
  return out;
}
