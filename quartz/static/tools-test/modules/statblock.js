/* Reading 5e stat blocks: the vault's Creatures notes (as markdown, or as the site serves them) and any
   block pasted from a book, a PDF or a website. A note may hold more than one creature. */
const SECTIONS = /^(traits|actions|bonus actions|reactions|legendary actions|lair actions|mythic actions|harvest|hatchlings|dm notes|description|tactics|loot|variants?)$/i;
const ABL = ["str", "dex", "con", "int", "wis", "cha"];
const SMALL = new Set(["of", "the", "and", "in", "from", "to", "a", "an", "on", "with", "at", "or", "for", "by"]);
const mod = s => Math.floor(((+s || 10) - 10) / 2);
const clean = t => String(t || "").replace(/\r/g, "").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/\*\*|__/g, "").replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|[.,;:]|$)/g, "$1$2").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, "-").replace(/\u00bd/g, "1/2");
/* "Wing Buffet." / "Lightning Discharge (Recharge 5-6; storm only)." at the start of a line */
function entryStart(line) {
  const m = line.match(/^([A-Z][^.]{0,70}?(?:\([^)]*\))?)\.\s+(.+)$/); if (!m) return null;
  const name = m[1].trim(), bare = name.replace(/\([^)]*\)/g, "").trim(), words = bare.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 6) return null;
  if (!words.every((w, i) => /^[A-Z0-9]/.test(w) || (i > 0 && SMALL.has(w.toLowerCase())) || /^[-'(]/.test(w))) return null;
  return { name, text: m[2].trim() };
}
const cells = l => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(x => x.trim());
const isSep = l => /^\|?\s*:?-{3,}/.test(l.trim());
/* A table's header and first data row, as a map */
function tableAt(lines, i) {
  const head = cells(lines[i]); let j = i + 1; if (lines[j] && isSep(lines[j])) j++;
  const row = lines[j] && lines[j].trim().startsWith("|") ? cells(lines[j]) : [];
  const m = {}; head.forEach((h, k) => m[h.toLowerCase()] = row[k] ?? ""); return { m, end: j };
}
export function attackOf(text) {
  const t = String(text || ""), b = t.match(/([+-]\d+)\s+to hit/i) || t.match(/Attack Roll:?\s*([+-]\d+)/i), h = t.match(/Hit:?\s*\d+\s*\(([^)]+)\)\s*([a-z]+)\s+damage/i);
  const reach = (t.match(/(reach [\d,]+\s*ft\.?|range [\d,/]+\s*ft\.?)/i) || [])[1] || "";
  const dc = t.match(/DC (\d+) (\w+) saving throw/i) || ((m => m && [m[0], m[2], m[1]])(t.match(/(\w+) Saving Throw:?\s*DC (\d+)/i)));
  return { bonus: b ? +b[1] : "", damage: h ? `${h[1].replace(/\s+/g, "")} ${h[2]}` : "", note: [reach, dc ? `DC ${dc[1]} ${dc[2]} save` : ""].filter(Boolean).join(", ") };
}
function readBlock(name, lines) {
  const c = { name, kind: "creature", scores: {}, traits: [], attacks: [], bonus: [], reactions: [], legendary: [] };
  let sec = "traits", cur = null, stop = false;
  const push = e => { cur = e; if (sec === "actions") { const a = attackOf(e.text); c.attacks.push({ name: e.name, bonus: a.bonus, damage: a.damage, note: a.note, text: e.text }); cur = c.attacks[c.attacks.length - 1]; } else c[sec].push(cur = { name: e.name, text: e.text }); };
  for (let i = 0; i < lines.length && !stop; i++) {
    let l = lines[i].trim(); if (!l) { continue; }
    if (/^(-{3,}|\*{3,})$/.test(l)) continue;
    if (l.startsWith("|")) {
      if (isSep(l)) continue;
      const { m, end } = tableAt(lines, i); i = end;
      if (m.ac != null && m.ac !== "") { const a = m.ac.match(/(\d+)\s*(?:\(([^)]*)\))?/); if (a) { c.ac = +a[1]; c.acNote = a[2] || ""; } }
      if (m.hp) { const h = m.hp.match(/(\d+)\s*(?:\(([^)]*)\))?/); if (h) { c.hp = +h[1]; c.hpDice = (h[2] || "").replace(/\s+/g, ""); } }
      if (m.speed) c.speed = m.speed;
      for (const a of ABL) if (m[a]) c.scores[a] = parseInt(m[a]) || 10;
      if (m.size) c.size = m.size; if (m.type) c.type = m.type; if (m.cr) c.cr = m.cr;
      continue;
    }
    const hd = l.match(/^#{1,6}\s*(.+)$/), word = (hd ? hd[1] : l).replace(/[:.]$/, "").trim();
    if (SECTIONS.test(word) && (hd || l.length < 25)) {
      const w = word.toLowerCase();
      if (/harvest|hatchlings|dm notes|loot|description|tactics|variants?/.test(w)) { stop = true; break; }
      sec = w === "actions" ? "actions" : w === "bonus actions" ? "bonus" : w === "reactions" ? "reactions" : /legendary|lair|mythic/.test(w) ? "legendary" : "traits"; cur = null; continue;
    }
    if (hd) { continue; }
    l = l.replace(/^[-*\u2022]\s+/, "");
    let m;
    if ((m = l.match(/^Armor Class:?\s*(\d+)\s*(?:\(([^)]*)\))?/i))) { c.ac = +m[1]; c.acNote = m[2] || ""; continue; }
    if ((m = l.match(/^Hit Points:?\s*(\d+)\s*(?:\(([^)]*)\))?/i))) { c.hp = +m[1]; c.hpDice = (m[2] || "").replace(/\s+/g, ""); continue; }
    if ((m = l.match(/^Speed:?\s*(.+)$/i))) { c.speed = m[1]; continue; }
    if ((m = l.match(/^Saving Throws:?\s*(.+)$/i))) { c.saves = m[1]; cur = null; continue; }
    if ((m = l.match(/^Skills:?\s*(.+)$/i))) { c.skills = m[1]; cur = null; continue; }
    if ((m = l.match(/^Senses:?\s*(.+)$/i))) { c.senses = m[1]; cur = null; continue; }
    if ((m = l.match(/^Languages:?\s*(.+)$/i))) { c.languages = m[1]; cur = null; continue; }
    if ((m = l.match(/^Challenge:?\s*(.+)$/i))) { c.cr = m[1]; cur = null; continue; }
    if ((m = l.match(/^(Damage (?:Resistances|Immunities|Vulnerabilities)|Condition Immunities):?\s*(.+)$/i))) { c.defenses = (c.defenses ? c.defenses + "; " : "") + m[1] + " " + m[2]; cur = null; continue; }
    if (/^(STR|DEX|CON|INT|WIS|CHA)(\s+(STR|DEX|CON|INT|WIS|CHA))*\s*$/i.test(l)) continue;
    const nums = [...l.matchAll(/(\d+)\s*\(\s*[+-\u2212]?\s*\d+\s*\)/g)].map(x => +x[1]);
    if (nums.length === 6 && !Object.keys(c.scores).length) { ABL.forEach((a, k) => c.scores[a] = nums[k]); continue; }
    if (/^(Tiny|Small|Medium|Large|Huge|Gargantuan)\b.*(,|\b(beast|humanoid|monstrosity|dragon|fiend|undead|construct|elemental|fey|giant|plant|ooze|aberration|celestial)\b)/i.test(l) && !c.size) { c.size = l; continue; }
    const e = entryStart(l);
    if (e) { push(e); continue; }
    if (cur) cur.text = (cur.text + " " + l).trim();
  }
  for (const a of c.attacks) if (a.bonus === "" || !a.damage) { const x = attackOf(a.text); if (a.bonus === "") a.bonus = x.bonus; if (!a.damage) a.damage = x.damage; if (!a.note) a.note = x.note; }
  c.init = mod(c.scores.dex);
  if (c.hp == null) c.hp = 10; if (c.ac == null) c.ac = 10;
  return c;
}
/* Every creature in a page or a paste. */
export function readStatBlocks(text, fallbackName = "Creature") {
  const lines = clean(text).split("\n");
  const starts = [];
  lines.forEach((l, i) => { if (/^\|\s*AC\s*\|/i.test(l.trim()) || /^[-*\s]*Armor Class\b/i.test(l.trim())) starts.push(i); });
  const out = [];
  starts.forEach((s, k) => {
    // the creature's name: the nearest heading above at the highest level found there (so a lore
    // subheading like "The Empty Ship" under "# Siren" isn't taken for the name), else the first line of a paste
    let name = "", from = 0, best = 7;
    for (let i = s - 1; i >= (k ? starts[k - 1] + 1 : 0); i--) { const h = lines[i].trim().match(/^(#{1,6})\s*(.+)$/); if (h && h[1].length < best && !SECTIONS.test(h[2].replace(/[:.]$/, "").trim())) { best = h[1].length; name = h[2].trim(); from = i + 1; } }
    if (!name) { const first = lines.slice(k ? starts[k - 1] + 1 : 0, s).map(x => x.trim()).filter(x => x && !x.startsWith("|") && !/^(Tiny|Small|Medium|Large|Huge|Gargantuan)\b/i.test(x)); name = first.length ? first[first.length - 1].replace(/^#+\s*/, "") : fallbackName; from = s; }
    // the block runs to the next creature's name heading (or its table), whichever comes first
    let to = lines.length;
    if (k + 1 < starts.length) { to = starts[k + 1]; for (let i = starts[k + 1] - 1; i > s; i--) { const h = lines[i].trim().match(/^#{1,6}\s*(.+)$/); if (h && !SECTIONS.test(h[1].replace(/[:.]$/, "").trim())) { to = i; break; } } }
    // the size/type/CR table sits just above the AC table
    const pre = lines.slice(Math.max(from, s - 4), s).filter(l => /^\|\s*Size\s*\|/i.test(l.trim()) || isSep(l) || /^\|/.test(l.trim()));
    out.push(readBlock(name, pre.concat(lines.slice(s, to))));
  });
  return out;
}
