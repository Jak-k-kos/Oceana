/* The three hand-edited text files: words, rules and crew.
   All three share one simple shape:

     ; a comment line
     [section name]
     key = value          (rules and crew)
     a line of words      (words: each line is one way of saying it)

   A key written more than once collects every value, in order. */
import { deal } from "./util.js";
import { tpl } from "./tpl.js";
export { tpl };

export function parseSections(text, { pairs = true } = {}) {
  const out = {}, order = [];
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("//")) continue;
    const h = line.match(/^\[(.+)\]$/);
    if (h) { cur = h[1].trim(); if (!out[cur]) { out[cur] = pairs ? {} : []; order.push(cur); } continue; }
    if (cur == null) continue;
    if (!pairs) { out[cur].push(line); continue; }
    const m = line.match(/^([^=]+?)\s*=\s*(.*)$/);
    if (!m) continue;
    const k = m[1].trim(), v = m[2].trim();
    if (k in out[cur]) { if (!Array.isArray(out[cur][k]) || !out[cur][k].__multi) { const a = [out[cur][k]]; a.__multi = true; out[cur][k] = a; } out[cur][k].push(v); }
    else out[cur][k] = v;
  }
  return { sections: out, order };
}

/* ---------------- Words ---------------- */
let WORDS = {}, PARAMS = {};
/* A words heading may name the values its lines are handed: [larder.stow: a, n] */
export function loadWords(text) {
  const raw = parseSections(text, { pairs: false }).sections;
  WORDS = {}; PARAMS = {};
  for (const [h, lines] of Object.entries(raw)) {
    const i = h.indexOf(":"), key = (i < 0 ? h : h.slice(0, i)).trim();
    WORDS[key] = (WORDS[key] || []).concat(lines);
    if (i >= 0) PARAMS[key] = h.slice(i + 1).split(",").map(x => x.trim()).filter(Boolean);
  }
  return WORDS;
}
export const wordLines = key => WORDS[key] || [];
export const wordParams = key => PARAMS[key] || [];
/* say("bunk.died", {name:"Tam"}) picks one of the lines for that key and fills in {name}. */
export function say(key, vars = {}) {
  const lines = WORDS[key];
  if (!lines || !lines.length) return fill(`[${key}]`, vars);
  return fill(deal("w-" + key, lines), vars);
}
export function hasWords(key) { return !!(WORDS[key] && WORDS[key].length); }
export function fill(s, vars) { return tpl(s, vars); }

/* ---------------- Rules ---------------- */
let RULES = {};
export function loadRules(text) { RULES = parseSections(text).sections; return RULES; }
/* rule("spoilage", "Stagnant") -> "13"; ruleNum gives a number; ruleList splits on commas. */
export function rule(section, key, dflt) { const s = RULES[section]; return s && key in s ? s[key] : dflt; }
export function ruleNum(section, key, dflt) { const v = parseFloat(rule(section, key)); return isNaN(v) ? dflt : v; }
export function ruleList(section, key) { const v = rule(section, key); return v == null ? [] : String(v).split(",").map(x => x.trim()).filter(Boolean); }
export function ruleSection(section) { return RULES[section] || {}; }

/* ---------------- Crew templates ---------------- */
let CREW = { sections: {}, order: [] };
export function loadCrew(text) { CREW = parseSections(text); return CREW; }
const arr = v => v == null ? [] : (Array.isArray(v) ? v : [v]);
export function crewTemplates() {
  return CREW.order.map(name => {
    const s = CREW.sections[name];
    const scores = {}; for (const a of ["str", "dex", "con", "int", "wis", "cha"]) scores[a] = parseInt(s[a]) || 10;
    return {
      role: name,
      base: s.base || "",
      wage: s.wage || "",
      ac: parseInt(s.ac) || 10, acNote: s.ac_note || "",
      hp: parseInt(s.hp) || 4, hpDice: s.hp_dice || "",
      speed: s.speed || "30 ft.",
      scores,
      saves: s.saves || "", skills: s.skills || "", senses: s.senses || "", languages: s.languages || "",
      attacks: arr(s.attack).map(a => { const [name, bonus, damage, note] = a.split("|").map(x => x.trim()); return { name, bonus: parseInt(bonus) || 0, damage: damage || "", note: note || "" }; }),
      traits: arr(s.trait).map(t => { const i = t.indexOf("|"); return i < 0 ? { name: t, text: "" } : { name: t.slice(0, i).trim(), text: t.slice(i + 1).trim() }; }),
      sail: parseInt(s.sail_bonus) || 0, operate: parseInt(s.operate_bonus) || 0, command: parseInt(s.command_bonus) || 0,
      kit: arr(s.kit).map(k => { const [name, qty, how] = k.split("|").map(x => x.trim()); return { name, qty: parseInt(qty) || 1, how: /wield/i.test(how || "") ? "wielded" : /worn|wear/i.test(how || "") ? "worn" : "packed" }; }),
    };
  });
}
