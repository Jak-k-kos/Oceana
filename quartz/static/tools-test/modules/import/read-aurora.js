/* Reading an Aurora character sheet PDF (the flat kind, text only) by where things sit on the page.
   Aurora prints the same template every time; regions are anchored on its printed labels. */
import { find, has, inBox, lines, joinItems, flow, ascii } from "./pdftext.js";

const ABILITIES = [["STRENGTH", "str", "Strength"], ["DEXTERITY", "dex", "Dexterity"], ["CONSTITUTION", "con", "Constitution"], ["INTELLIGENCE", "int", "Intelligence"], ["WISDOM", "wis", "Wisdom"], ["CHARISMA", "cha", "Charisma"]];
const SKILLS = { "Acrobatics": "acrobatics", "Animal Handling": "animal handling", "Arcana": "arcana", "Athletics": "athletics", "Deception": "deception", "History": "history", "Insight": "insight", "Intimidation": "intimidation", "Investigation": "investigation", "Medicine": "medicine", "Nature": "nature", "Perception": "perception", "Performance": "performance", "Persuasion": "persuasion", "Religion": "religion", "Sleight of Hand": "sleight of hand", "Stealth": "stealth", "Survival": "survival" };

const SKILL_ABIL = { "acrobatics": "dex", "animal handling": "wis", "arcana": "int", "athletics": "str", "deception": "cha", "history": "int", "insight": "wis", "intimidation": "cha", "investigation": "int", "medicine": "wis", "nature": "int", "perception": "wis", "performance": "cha", "persuasion": "cha", "religion": "int", "sleight of hand": "dex", "stealth": "dex", "survival": "wis" };
export const isAurora = pdf => pdf.pages.some(p => has(p, "CHARACTER LEVEL, RACE, & CLASS") && has(p, "SKILLS"));
const num = s => { const t = String(s == null ? "" : s).replace(/,/g, ""); const f = t.match(/(\d+)\s*\/\s*(\d+)/); if (f && /lb/.test(t)) return +f[1] / +f[2]; const m = t.match(/[-+]?(\d+(\.\d+)?|\.\d+)/); return m ? +m[0] : null; };

// The value printed just above a label (Aurora prints values over their captions)
function above(page, label, width = 100, from = 16) {
  const l = typeof label === "string" ? find(page, label) : label;
  if (!l) return "";
  return joinItems(inBox(page, l.x - 3, l.y - from, l.x + width, l.y - 2).sort((a, b) => a.x - b.x));
}

/* ---------- Paragraphs headed in bold ("Ki. You have 5 Ki Points...") ---------- */
export function paragraphs(items) {
  if (!items.length) return [];
  const ls = lines(items, 1.5);
  const minX = Math.min(...ls.map(l => l.x));
  const boldFont = ls[0].items[0].f;           // every such block opens with a name in bold
  const out = [];
  for (const l of ls) {
    const first = l.items[0];
    const isHead = first.f === boldFont && /[.:)]\s*$/.test(first.s.trim()) || (first.f === boldFont && l.items.length === 1 && first.s.length < 60);
    if (isHead && l.x <= minX + 2) {
      out.push({ name: first.s.trim().replace(/[.:]\s*$/, ""), parts: [joinItems(l.items.slice(1))] });
    } else if (isHead && out.length) {
      out[out.length - 1].parts.push("\n" + first.s.trim() + " " + joinItems(l.items.slice(1)));
    } else if (out.length) {
      out[out.length - 1].parts.push(l.text);
    } else out.push({ name: "", parts: [l.text] });
  }
  return out.map(p => {
    const text = p.parts.reduce((acc, t) => t.startsWith("\n") ? acc + t : flow([acc, t]), "").trim();
    return { name: ascii(p.name), text: ascii(text) };
  }).filter(p => p.name || p.text);
}

// "Flurry of Blows (Bonus Action-Ki)" -> name, action, uses
export function featureFrom(p, group) {
  const f = { name: p.name, text: p.text, group };
  const m = p.name.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
  if (m && /action|reaction|ki|rest|attack|channel|charge|sorcery|superiority/i.test(m[2])) {
    f.name = m[1].trim();
    f.how = m[2].trim();
    const u = m[2].match(/(\d+)\s*\/\s*(long|short)\s*rest/i);
    if (u) { f.max = +u[1]; f.refresh = /short/i.test(u[2]) ? "short" : "long"; }
  }
  const ki = p.text.match(/You have (\d+) (ki points|sorcery points|superiority dice)/i);
  if (ki) { f.max = +ki[1]; f.refresh = "short"; }
  const per = p.text.match(/\b(\d+)\s*\/\s*(long|short) rest\b/i);
  if (per && !f.max) { f.max = +per[1]; f.refresh = /short/i.test(per[2]) ? "short" : "long"; }
  return f;
}

/* ---------- The class line: "Level 5 Grung Monk, Way of the Kensei" ---------- */
const CLASS_WORDS = ["Artificer", "Barbarian", "Bard", "Blood Hunter", "Cleric", "Druid", "Fighter", "Monk", "Paladin", "Ranger", "Rogue", "Sorcerer", "Warlock", "Wizard"];
export function readClassLine(line, known = CLASS_WORDS) {
  let s = ascii(line).trim();
  const lv = num((s.match(/^Level\s+(\d+)/i) || [])[1]);
  s = s.replace(/^Level\s+\d+\s*/i, "");
  // species is whatever comes before the first class name
  const re = new RegExp("\\b(" + known.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")\\b", "i");
  const m = s.match(re);
  if (!m) return { level: lv, species: s, classes: [] };
  const species = s.slice(0, m.index).trim();
  const rest = s.slice(m.index);
  // "Monk, Way of the Kensei" | "Paladin 3 / Warlock 2" | "Fighter (3), Champion / Rogue (2)"
  const classes = rest.split(/\s*\/\s*/).map(part => {
    const mm = part.match(re);
    const name = mm ? known.find(k => k.toLowerCase() === mm[1].toLowerCase()) : part.trim();
    let after = mm ? part.slice(mm.index + mm[0].length) : "";
    const lvl = num((after.match(/^\s*\(?\s*(\d+)\s*\)?/) || [])[1]);
    after = after.replace(/^\s*\(?\s*\d+\s*\)?/, "");
    const sub = after.replace(/^\s*,\s*/, "").trim();
    return { name, level: lvl, sub };
  });
  if (classes.length === 1 && !classes[0].level) classes[0].level = lv;
  return { level: lv, species, classes };
}

/* ---------- The pages ---------- */
function mainPage(p, out) {
  out.classLine = above(p, "CHARACTER LEVEL, RACE, & CLASS", 240);
  out.xp = num(above(p, "EXPERIENCE", 60));
  const nameL = find(p, "CHARACTER NAME");
  if (nameL) out.name = ascii(joinItems(inBox(p, 30, nameL.y - 30, 250, nameL.y - 2)));
  out.background = ascii(above(p, "BACKGROUND", 100));
  out.alignment = ascii(above(p, "ALIGNMENT", 50));
  out.deity = ascii(above(p, "DEITY", 90));
  out.player = ascii(above(p, "PLAYER NAME", 80));
  const cl = readClassLine(out.classLine);
  out.species = cl.species; out.classes = cl.classes; out.level = cl.level;

  out.scores = {}; out.mods = {};
  for (const [L, k] of ABILITIES) {
    const l = find(p, L); if (!l) continue;
    const box = inBox(p, l.x - 25, l.y + 2, l.x + 40, l.y + 55).filter(i => /^[-+]?\d+$/.test(i.s.trim()));
    const big = box.slice().sort((a, b) => b.h - a.h)[0];
    const small = box.filter(i => i !== big).sort((a, b) => a.y - b.y)[0];
    if (big) out.mods[k] = num(big.s);
    if (small) out.scores[k] = num(small.s);
  }
  const pb = find(p, "PROFICIENCY BONUS");
  if (pb) { const v = inBox(p, pb.x + 40, pb.y - 8, pb.x + 110, pb.y + 8).find(i => /^[-+]?\d+$/.test(i.s.trim())); if (v) out.prof = num(v.s); }

  // saves and skills: label at the left edge of the column, value just before it, marks before that
  const rowOf = (label) => {
    const val = p.items.find(i => Math.abs(i.y - label.y) <= 2 && i.x >= label.x - 16 && i.x < label.x - 4 && /^[-+]?\d+$/.test(i.s.trim()));
    const marks = p.items.filter(i => Math.abs(i.y - label.y) <= 3 && i.x >= label.x - 32 && i.x < label.x - 14 && i.s.trim().length === 1 && !/[A-Za-z]/.test(i.s));
    return { bonus: val ? num(val.s) : null, marks: marks.length };
  };
  out.saves = {}; out.saveBonus = {};
  const savesHead = find(p, "SAVING THROWS");
  for (const [, k, word] of ABILITIES) {
    const l = p.items.find(i => i.s.trim() === word && (!savesHead || i.y < savesHead.y) && i.x > 110 && i.x < 150);
    if (!l) continue;
    const r = rowOf(l); out.saveBonus[k] = r.bonus; if (r.marks) out.saves[k] = true;
  }
  out.skills = {}; out.skillBonus = {};
  for (const [word, k] of Object.entries(SKILLS)) {
    const l = p.items.find(i => i.s.trim() === word && i.x > 110 && i.x < 150 && (!savesHead || i.y > savesHead.y));
    if (!l) continue;
    const r = rowOf(l); out.skillBonus[k] = r.bonus;
    let lvl = r.marks >= 2 ? 2 : r.marks;
    const ab = SKILL_ABIL[k], pb = out.prof;
    if (r.bonus != null && out.mods[ab] != null && pb) {          // the numbers settle it where they can
      const d = r.bonus - out.mods[ab];
      if (d >= 2 * pb) lvl = 2; else if (d >= pb) lvl = Math.max(1, Math.min(lvl, 1)); else if (lvl === 2) lvl = 1;
    }
    if (lvl) out.skills[k] = lvl;
  }
  // armor class
  const acL = find(p, "AC");
  if (acL) { const v = inBox(p, acL.x - 20, acL.y - 25, acL.x + 30, acL.y).filter(i => /^\d+$/.test(i.s.trim())).sort((a, b) => b.h - a.h)[0]; if (v) out.ac = num(v.s); }
  const arL = find(p, "ARMOR");
  if (arL) out.acNote = ascii(joinItems(inBox(p, arL.x - 2, arL.y + 3, arL.x + 130, arL.y + 16)));
  const maxL = find(p, "MAXIMUM"), hdL = find(p, "HIT DICE"), tmpL = find(p, "TEMPORARY");
  if (maxL) out.hpMax = num(joinItems(inBox(p, maxL.x - 2, maxL.y + 2, hdL ? hdL.x - 2 : maxL.x + 60, maxL.y + 22)));
  if (hdL) out.hitDice = ascii(joinItems(inBox(p, hdL.x - 2, hdL.y + 2, tmpL ? tmpL.x - 2 : hdL.x + 55, hdL.y + 22)));
  const spL = find(p, "SPEED"), flyL = find(p, "FLY"), clL = find(p, "CLIMB"), swL = find(p, "SWIM");
  if (spL) {
    const sp = (x0, x1) => num(joinItems(inBox(p, x0, spL.y + 2, x1, spL.y + 20)));
    out.speed = { walk: sp(spL.x - 2, flyL ? flyL.x - 2 : spL.x + 40), fly: flyL ? sp(flyL.x - 2, clL ? clL.x - 2 : flyL.x + 40) : 0, climb: clL ? sp(clL.x - 2, swL ? swL.x - 2 : clL.x + 40) : 0, swim: swL ? sp(swL.x - 2, swL.x + 45) : 0 };
  }
  const visL = find(p, "VISION"), insL = find(p, "INSPIRATION"), senL = find(p, "SPEED, SENSES, & CONDITIONS");
  if (visL && senL) {
    const box = lines(inBox(p, visL.x - 4, visL.y + 3, insL ? insL.x - 4 : visL.x + 80, senL.y - 2)).map(l => ascii(l.text));
    const cond = lines(inBox(p, visL.x - 4, visL.y + 3, visL.x + 180, senL.y - 2)).map(l => ascii(l.text));
    out.senses = cond.filter(t => !/^(Immunities|Resistances|Vulnerabilities|Condition Immunities)\b/.test(t) && box.includes(t)).join(", ");
    out.resist = cond.filter(t => /^(Immunities|Resistances|Vulnerabilities|Condition Immunities)\b/.test(t)).join("; ");
  }
  if (insL) { const v = inBox(p, insL.x - 2, insL.y + 2, insL.x + 40, insL.y + 22).find(i => /^\d+$/.test(i.s.trim())); if (v) out.insp = num(v.s); }
  const iniL = find(p, "INITIATIVE");
  if (iniL) { const v = inBox(p, iniL.x + 25, iniL.y - 10, iniL.x + 75, iniL.y + 8).find(i => /^[-+]?\d+$/.test(i.s.trim())); if (v) out.init = num(v.s); }
  const ppL = find(p, "PASSIVE PERCEPTION");
  if (ppL) { const v = inBox(p, ppL.x - 40, ppL.y - 8, ppL.x - 2, ppL.y + 8).find(i => /^\d+$/.test(i.s.trim())); if (v) out.passive = num(v.s); }

  // features, racial traits, proficiencies
  const featL = find(p, "FEATURES & TRAITS"), raceL = find(p, "RACIAL TRAITS"), profL = find(p, "PROFICIENCIES & LANGUAGES");
  const colX = featL ? featL.x - 60 : 405;
  out.features = out.features || [];
  if (featL) for (const q of paragraphs(inBox(p, colX, 120, 612, featL.y - 2))) out.features.push(featureFrom(q, "class"));
  if (raceL && senL) for (const q of paragraphs(inBox(p, senL.x - 45, senL.y + 6, colX, raceL.y - 2))) out.features.push(featureFrom(q, "species"));
  if (profL && featL) {
    out.profs = { armor: [], weapons: [], tools: [] }; out.languages = [];
    for (const q of paragraphs(inBox(p, colX, featL.y + 6, 612, profL.y - 2))) {
      const list = q.text.split(/\s*,\s*/).map(x => x.trim()).filter(x => x && x !== "-");
      if (/^Armor/i.test(q.name)) out.profs.armor = list;
      else if (/^Weapon/i.test(q.name)) out.profs.weapons = list;
      else if (/^Tool/i.test(q.name)) out.profs.tools = list;
      else if (/^Language/i.test(q.name)) out.languages = list;
    }
  }
  // attacks
  const atkL = find(p, "ATTACKS & SPELLCASTING"), nameH = p.items.find(i => i.s.trim() === "NAME" && atkL && i.y > atkL.y - 200 && i.y < atkL.y);
  const rangeH = find(p, "RANGE"), hitH = find(p, "ATTACK"), dmgH = find(p, "DAMAGE / TYPE");
  out.attacks = []; out.attackNotes = [];
  if (atkL && nameH && rangeH && hitH && dmgH) {
    const ls = lines(inBox(p, 20, nameH.y + 4, colX - 2, atkL.y - 2));
    for (const l of ls) {
      const col = (x0, x1) => ascii(joinItems(l.items.filter(i => i.x >= x0 && i.x < x1)));
      const isRow = l.items.some(i => i.x >= rangeH.x - 4);
      if (isRow) out.attacks.push({ name: col(0, rangeH.x - 4), range: col(rangeH.x - 4, hitH.x - 4), hit: col(hitH.x - 4, dmgH.x - 4), damage: col(dmgH.x - 4, 999), note: "" });
      else {
        const last = out.attacks[out.attacks.length - 1];
        if (last && !last.note && l.items[0].h < 6.6 && l.y - (last._y || 0) < 14) last.note = ascii(l.text);
        else out.attackNotes.push(ascii(l.text));
      }
      if (isRow) out.attacks[out.attacks.length - 1]._y = l.y;
    }
    out.attacks.forEach(a => delete a._y);
  }
}

function personalPage(p, out) {
  out.personal = {};
  for (const [L, k] of [["GENDER", "gender"], ["AGE", "age"], ["HEIGHT", "height"], ["WEIGHT", "weight"], ["EYES", "eyes"], ["SKIN", "skin"], ["HAIR", "hair"]]) {
    const v = ascii(above(p, L, 70, 18)); if (v) out.personal[k] = v;
  }
  const bfL = find(p, "BACKGROUND FEATURE"), trL = find(p, "TRINKET"), flL = find(p, "FLAW");
  if (bfL && flL) {
    const items = inBox(p, 25, flL.y + 6, bfL.x + 130, bfL.y - 2);
    const big = items.slice().sort((a, b) => b.h - a.h)[0];
    if (big) {
      const text = flow(lines(items.filter(i => i !== big)).map(l => l.text));
      out.features.push({ name: ascii(big.s.trim()), text: ascii(text), group: "background" });
    }
  }
  const addL = find(p, "ADDITIONAL FEATURES"), bsL = find(p, "BACKGROUND STORY");
  if (addL && bsL) for (const q of paragraphs(inBox(p, bsL.x - 150, bsL.y + 6, 612, addL.y - 2))) out.features.push(featureFrom(q, "class"));
}

function gearPage(p, out) {
  const gearH = find(p, "ADVENTURING GEAR"), magicH = find(p, "MAGIC ITEMS"), invL = find(p, "INVENTORY"), attL = find(p, "ATTUNED MAGIC ITEMS");
  const hashes = p.items.filter(i => i.s.trim() === "#" && gearH && Math.abs(i.y - gearH.y) < 3).sort((a, b) => a.x - b.x);
  const table = (x0, x1, y0, y1, qx, magic) => {
    for (const l of lines(inBox(p, x0, y0, x1, y1))) {
      const name = ascii(joinItems(l.items.filter(i => i.x < qx - 4)));
      const nums = l.items.filter(i => i.x >= qx - 4).map(i => i.s.trim());
      if (!name) continue;
      out.items.push({ name: name.replace(/^\[(.*)\]$/, "$1"), qty: num(nums[0]) || 1, wt: nums[1] != null ? num(nums[1]) : null, magic, equipped: /^\[.*\]$/.test(name) });
    }
  };
  out.items = out.items || [];
  if (gearH && hashes[0]) table(gearH.x - 4, magicH ? magicH.x - 4 : 210, gearH.y + 4, invL ? invL.y - 4 : 450, hashes[0].x, false);
  if (magicH && hashes[1]) table(magicH.x - 4, 400, magicH.y + 4, attL ? attL.y - 6 : 250, hashes[1].x, true);
  const cpL = find(p, "COPPER");
  if (cpL) {
    out.coins = {};
    for (const [L, k] of [["COPPER", "cp"], ["SILVER", "sp"], ["ELECTRUM", "ep"], ["GOLD", "gp"], ["PLATINUM", "pp"]]) {
      const l = find(p, L); if (!l) continue;
      const v = inBox(p, l.x - 10, l.y + 4, l.x + 40, l.y + 20).find(i => /^\d+$/.test(i.s.trim().replace(/,/g, "")));
      out.coins[k] = v ? num(v.s) : 0;
    }
  }
  const descL = find(p, "INVENTORY — ITEM DESCRIPTIONS & NOTES") || p.items.find(i => /ITEM DESCRIPTIONS/.test(i.s));
  if (descL) { out.itemNotes = out.itemNotes || {}; for (const q of paragraphs(inBox(p, descL.x - 30, 30, 612, descL.y - 2))) if (q.name) out.itemNotes[q.name] = q.text; }
  // stored items (two boxes)
  const stored = p.items.filter(i => i.s.trim() === "STORED ITEM").sort((a, b) => a.x - b.x), stL = find(p, "STORED ITEMS");
  stored.forEach((h, n) => {
    const hx = p.items.filter(i => i.s.trim() === "#" && Math.abs(i.y - h.y) < 3 && i.x > h.x).sort((a, b) => a.x - b.x)[0];
    if (!hx) return;
    for (const l of lines(inBox(p, h.x - 4, h.y + 4, h.x + 180, stL ? stL.y - 4 : 760))) {
      const name = ascii(joinItems(l.items.filter(i => i.x < hx.x - 4))); if (!name) continue;
      const nums = l.items.filter(i => i.x >= hx.x - 4).map(i => i.s.trim());
      out.items.push({ name, qty: num(nums[0]) || 1, wt: nums[1] != null ? num(nums[1]) : null, stored: n + 1 });
    }
  });
}

// Cards in three columns: spells (with CASTING TIME) and items
function cards(p) {
  const colOf = x => x < 215 ? 0 : x < 405 ? 1 : 2;
  const tops = p.items.filter(i => i.h >= 9).sort((a, b) => a.y - b.y);
  const out = [];
  for (const t of tops) {
    const c = colOf(t.x);
    const next = tops.find(u => colOf(u.x) === c && u.y > t.y + 5);
    const items = p.items.filter(i => colOf(i.x) === c && i.y >= t.y - 1 && i.y < (next ? next.y - 1 : 780) && !/generated by Aurora/i.test(i.s));
    out.push({ col: c, name: ascii(t.s.trim()), ls: lines(items.filter(i => i !== t)) });
  }
  return out;
}
const LEVEL_WORD = s => { const m = s.match(/^(\d+)(st|nd|rd|th)-level/i); return m ? +m[1] : /cantrip/i.test(s) ? 0 : null; };
function spellPage(p, out) {
  out.spells = out.spells || [];
  for (const c of cards(p)) {
    const ls = c.ls; if (!ls.length) continue;
    const school = ascii(ls[0].text);
    const get = L => { const l = ls.find(x => x.items[0].s.trim() === L); return l ? ascii(joinItems(l.items.slice(1))) : ""; };
    const footer = ls[ls.length - 1];
    const textLines = ls.slice(1).filter(l => !["CASTING TIME", "RANGE", "DURATION", "COMPONENTS"].includes(l.items[0].s.trim()) && l !== footer);
    out.spells.push({ name: c.name, level: LEVEL_WORD(school), school, time: get("CASTING TIME"), range: get("RANGE"), duration: get("DURATION"), components: get("COMPONENTS"),
      cls: ascii(footer.items[0].s.trim()), source: ascii(joinItems(footer.items.slice(1))), text: ascii(flow(textLines.map(l => l.text))) });
  }
}
function itemCardPage(p, out) {
  out.itemCards = out.itemCards || {};
  for (const c of cards(p)) {
    const ls = c.ls; if (!ls.length) continue;
    const footer = ls[ls.length - 1];
    const wt = num((footer.items.find(i => /lb\.?$/.test(i.s.trim())) || {}).s);
    out.itemCards[c.name] = { cat: ascii(ls[0].text), text: ascii(flow(ls.slice(1, -1).map(l => l.text))), wt };
  }
}

/* ---------- Aurora's fillable export: the same pages, but the values sit in form fields ---------- */
const isYes = v => v === true || /^\/?(yes|on|true)$/i.test(String(v || "").trim());
function fromFields(F, out) {
  const g = k => ascii(F[k] == null ? "" : F[k]).trim();
  const set = (k, v) => { if (v != null && v !== "" && !(typeof v === "number" && isNaN(v))) out[k] = v; };
  if (g("details_build")) {
    out.classLine = g("details_build");
    const cl = readClassLine(out.classLine); out.species = cl.species; out.classes = cl.classes; out.level = cl.level;
  }
  set("name", g("details_character_name") || g("background_character_name"));
  set("background", g("details_background")); set("alignment", g("details_alignment")); set("deity", g("details_deity")); set("player", g("details_player"));
  set("xp", num(g("details_xp"))); set("prof", num(g("details_proficiency_bonus")));
  // the two boxes are swapped on some versions of the sheet: the score is whichever reads as one
  out.scores = out.scores || {}; out.mods = out.mods || {};
  for (const [, k] of ABILITIES) {
    const a = g(`details_${k}_score`), b = g(`details_${k}_modifier`);
    const na = num(a), nb = num(b); if (na == null && nb == null) continue;
    const fits = (sc, md) => sc != null && md != null && Math.floor((sc - 10) / 2) === md;
    let sc, md;
    if (fits(nb, na)) { sc = nb; md = na; } else if (fits(na, nb)) { sc = na; md = nb; }
    else if (/^[-+]/.test(a)) { sc = nb; md = na; } else { sc = na; md = nb; }
    if (sc != null) out.scores[k] = sc;
    out.mods[k] = md != null ? md : Math.floor((sc - 10) / 2);
  }
  out.saves = out.saves || {}; out.saveBonus = out.saveBonus || {};
  for (const [, k] of ABILITIES) {
    if (isYes(F[`details_${k}_save_proficiency`])) out.saves[k] = true;
    if (num(g(`details_${k}_save_total`)) != null) out.saveBonus[k] = num(g(`details_${k}_save_total`));
  }
  out.skills = out.skills || {}; out.skillBonus = out.skillBonus || {};
  for (const k of Object.values(SKILLS)) {
    const f = "details_" + k.replace(/\s+/g, "");
    if (!(f + "_total" in F)) continue;
    out.skillBonus[k] = num(g(f + "_total"));
    const lvl = isYes(F[f + "_expertise"]) ? 2 : isYes(F[f + "_proficiency"]) ? 1 : 0;
    if (lvl) out.skills[k] = lvl; else delete out.skills[k];
  }
  set("ac", num(g("details_armor_class")));
  const arm = [g("details_equipped_armor"), g("details_equipped_shield")].filter(Boolean).join(", ");
  set("acNote", arm);
  set("hpMax", num(g("details_hp_max"))); set("hp", num(g("details_hp_current"))); set("temp", num(g("details_hp_temp")));
  set("hitDice", g("details_hd")); set("init", num(g("details_initiative"))); set("passive", num(g("details_passive_perception_total")));
  set("insp", num(g("details_inspiration")));
  if ("details_speed_walking" in F) out.speed = { walk: num(g("details_speed_walking")) || 30, fly: num(g("details_speed_fly")) || 0, climb: num(g("details_speed_climb")) || 0, swim: num(g("details_speed_swim")) || 0 };
  set("senses", g("details_vision")); set("resist", g("details_resistances"));
  // attacks: numbered rows
  const atk = [];
  for (let n = 1; n < 20; n++) {
    const nm = g(`details_attack${n}_weapon`); if (!(`details_attack${n}_weapon` in F)) break; if (!nm) continue;
    atk.push({ name: nm, range: g(`details_attack${n}_range`), hit: g(`details_attack${n}_attack`), damage: g(`details_attack${n}_damage`), note: g(`details_attack${n}_description`) });
  }
  if (atk.length) out.attacks = atk;
  // gear, magic items, valuables: "name", "name.0", "name.1"...
  const rows = (base, extra) => {
    const keys = Object.keys(F).filter(k => k === base + "_name" || k.startsWith(base + "_name.")).sort((a, b) => (+(a.split(".")[1] ?? -1)) - (+(b.split(".")[1] ?? -1)));
    for (const k of keys) {
      const sfx = k.slice((base + "_name").length), name = g(k); if (!name) continue;
      out.items.push(Object.assign({ name: name.replace(/^\[(.*)\]$/, "$1"), qty: num(g(base + "_count" + sfx)) || 1, wt: num(g(base + "_weight" + sfx)), equipped: /^\[.*\]$/.test(name) }, extra));
    }
  };
  if (Object.keys(F).some(k => k.startsWith("equipment_page_"))) {
    out.items = out.items.filter(i => i.stored);   // the page text has none of them; start clean
    rows("equipment_page_gear", { magic: false }); rows("equipment_page_magic_gear", { magic: true }); rows("equipment_page_valuable", { magic: false });
    for (const v of [1, 2]) rows(`equipment_page_vehicle_${v}_cargo`, { stored: v });
    out.coins = {}; for (const k of ["cp", "sp", "ep", "gp", "pp"]) out.coins[k] = num(g("equipment_page_coins_" + k)) || 0;
  }
  out.personal = out.personal || {};
  for (const k of ["gender", "age", "height", "weight", "eyes", "skin", "hair"]) if (g("background_" + k)) out.personal[k] = g("background_" + k);
  // the background feature's title is a field; its text is printed beneath it
  const bf = g("background_feature_name").replace(/^Feature:\s*/i, "");
  if (bf) {
    const f = out.features.find(x => x.group === "background");
    if (f) { f.text = ascii(flow([f.name, f.text])); f.name = bf; } else out.features.push({ name: bf, text: "", group: "background" });
  }
}

export function readAurora(pdf) {
  const out = { kind: "aurora", features: [], items: [], spells: [] };
  for (const p of pdf.pages) {
    if (has(p, "CHARACTER LEVEL, RACE, & CLASS") && has(p, "SKILLS")) mainPage(p, out);
    else if (has(p, "BACKGROUND STORY")) personalPage(p, out);
    else if (has(p, "ADVENTURING GEAR")) gearPage(p, out);
    else if (has(p, "CASTING TIME")) spellPage(p, out);
    else if (p.items.some(i => /lb\.$/.test(i.s.trim())) && p.items.some(i => i.h >= 9)) itemCardPage(p, out);
  }
  if (pdf.fields && "details_build" in pdf.fields) fromFields(pdf.fields, out);
  // "Crossbow, Hand" is one weapon
  if (out.profs) for (let i = out.profs.weapons.length - 1; i > 0; i--) if (/^(hand|light|heavy)$/i.test(out.profs.weapons[i])) out.profs.weapons.splice(i - 1, 2, out.profs.weapons[i] + " " + out.profs.weapons[i - 1]);
  // the same spell printed twice (two sources granting it) is one spell
  const seen = new Set();
  out.spells = out.spells.filter(s => { const k = s.name + "|" + s.cls; if (seen.has(k)) return false; seen.add(k); return true; });
  return out;
}
