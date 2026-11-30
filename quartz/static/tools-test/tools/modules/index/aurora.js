/* Aurora content folder -> Oceana index.
   Shared by the Index Builder page (browser, DOMParser) and the tests (Node, xmldom).
   Nothing here touches the store; it takes files in and hands plain objects back. */

/* ---------- Which files and elements are allowed ---------- */

// Paths are relative to the "custom" folder, with forward slashes.
export function wantFile(path) {
  const p = path.replace(/\\/g, '/').replace(/^.*?custom\//, '').replace(/^\.\//, '');
  if (!/\.xml$/i.test(p)) return false;
  if (p.startsWith('AuroraLegacy/')) {
    if (/202[45]/.test(p)) return false;                 // the 2024 rules and 2025 books
    if (p.includes('/monster-manual')) return false;
    if (p.startsWith('AuroraLegacy/unearthed-arcana/'))  // UA: only the Mariner style, from this one file
      return p === 'AuroraLegacy/unearthed-arcana/20150504.xml';
    return true;
  }
  if (p.startsWith('third-party/mage-hand-press/')) return true;
  if (p.startsWith('third-party/critical-role/') && /bloodhunter/i.test(p)) return true;
  if (p.startsWith('third-party/arcanum-worlds/odyssey-of-the-dragonlords/')) return true;
  if (p === 'third-party/dms-guild/expanded-racial-feats.xml') return true;
  if (p === 'reddit/reddit-unearthed-arcana/arcane-artillery/feats.xml') return true;
  return false;
}

// The 2024 rules aren't taken in, but their names are noted, so an imported sheet that carries
// a 2024-only feature (Weapon Mastery, Epic Boons...) can be caught and a fix offered.
export function want2024(path) {
  const p = path.replace(/\\/g, '/').replace(/^.*?custom\//, '').replace(/^\.\//, '');
  return /\.xml$/i.test(p) && /^AuroraLegacy\/(core|supplements)\//.test(p) && /202[45]/.test(p);
}
const NAME_TYPES_2024 = new Set(['Class Feature', 'Archetype Feature', 'Feat', 'Feat Feature', 'Racial Trait', 'Species Trait', 'Background Feature', 'Race', 'Background', 'Archetype', 'Spell']);
const bare2024 = n => ascii(n).replace(/^level \d+:\s*/i, '').trim();

const AA_FEATS = new Set(['ID_RDDT_AA_FEAT_GUNMASTER', 'ID_RDDT_AA_FEAT_SIDEARM_MASTER',
  'ID_RDDT_AA_FEAT_AKIMBO_MASTER', 'ID_RDDT_AA_FEAT_BAYONETEER', 'ID_RDDT_AA_FEAT_PISTOL_WHIPPER',
  'ID_RDDT_AA_FEAT_CLOSE_QUARTERS_SHOOTER']);

// Elements left out by name of the Keeper's rulings.
export const LEFT_OUT = new Set([
  'ID_AW_OOTD_RACE_THYLEAN_SIREN',                     // Odyssey's siren
  'ID_WOTC_LR_RACE_LOCATHAH',                          // sea folk are the Keeper's own
  'ID_DMSG_ERF_FEAT_DAO_HERITAGE', 'ID_DMSG_ERF_FEAT_DJINN_HERITAGE',
  'ID_DMSG_ERF_FEAT_EFREET_HERITAGE', 'ID_DMSG_ERF_FEAT_MARID_HERITAGE',
  'ID_DMSG_ERF_FEAT_TRITON_DEEP_MAGIC', 'ID_DMSG_ERF_FEAT_URD_WINGS',
]);

function wantElement(path, id, type) {
  if (LEFT_OUT.has(id)) return false;
  const p = path.replace(/\\/g, '/');
  if (/unearthed-arcana\/20150504\.xml$/.test(p)) return id === 'ID_WOTC_UA_CLASS_FEATURE_FIGHTINGSTYLE_MARINER';
  if (/arcane-artillery\/feats\.xml$/.test(p)) return AA_FEATS.has(id);
  return true;
}

// Which part of the index each element type belongs to.
const PART = {
  'Spell': 'spells',
  'Weapon': 'items', 'Armor': 'items', 'Item': 'items',
  'Class': 'core', 'Class Feature': 'core', 'Archetype': 'core', 'Archetype Feature': 'core',
  'Feat': 'core', 'Feat Feature': 'core', 'Race': 'core', 'Sub Race': 'core', 'Race Variant': 'core',
  'Racial Trait': 'core', 'Background': 'core', 'Background Feature': 'core', 'Background Variant': 'core',
  'Language': 'core', 'Proficiency': 'core', 'Option': 'core', 'Ability Score Improvement': 'core',
  'Companion': 'core', 'Companion Action': 'core', 'Companion Trait': 'core', 'Companion Reaction': 'core',
  'Grants': 'core', 'Dragonmark': 'core',
};

// Long lore stays in its own file, fetched only when someone opens it.
const LORE = new Set(['Class', 'Race', 'Sub Race', 'Race Variant', 'Background', 'Archetype']);
const NO_TEXT = new Set(['Proficiency', 'Language', 'Grants']);

/* ---------- Text ---------- */

const KEEP_TAGS = new Set(['p', 'b', 'i', 'strong', 'em', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'br']);
const HEAD_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function kids(n) { const out = []; for (let c = n.firstChild; c; c = c.nextSibling) out.push(c); return out; }
function escText(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// Description markup -> a small, safe subset of HTML. No attributes survive.
export function cleanHtml(node) {
  if (!node) return '';
  let out = '';
  for (const c of kids(node)) {
    if (c.nodeType === 3 || c.nodeType === 4) { out += escText(c.nodeValue.replace(/\s+/g, ' ')); continue; }
    if (c.nodeType !== 1) continue;
    const tag = c.nodeName.toLowerCase();
    if (tag === 'div' && c.getAttribute && c.getAttribute('element')) continue;   // cross-references
    const inner = cleanHtml(c);
    if (HEAD_TAGS.has(tag)) { out += '<p><b>' + inner.trim() + '</b></p>'; continue; }
    if (tag === 'span' || tag === 'div' || tag === 'a') { out += inner; continue; }
    if (tag === 'br') { out += '<br>'; continue; }
    if (KEEP_TAGS.has(tag)) { out += '<' + tag + '>' + inner.trim() + '</' + tag + '>'; continue; }
    out += inner;
  }
  return out.replace(/\s*(<\/?(p|ul|ol|li|table|thead|tbody|tr)>)\s*/g, '$1').replace(/<p><\/p>/g, '').trim();
}

export function plain(html) {
  return String(html || '').replace(/<\/(p|li|tr)>/g, '\n').replace(/<br>/g, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
}

// Curly quotes and the like -> plain letters (the site keeps to plain ASCII where it can).
export function ascii(s) {
  return String(s == null ? '' : s)
    .replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-').replace(/…/g, '...').replace(/ /g, ' ')
    .normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/* ---------- One element ---------- */

function child(el, name) { for (const c of kids(el)) if (c.nodeType === 1 && c.nodeName === name) return c; return null; }
function attr(el, a) { const v = el.getAttribute(a); return v == null || v === '' ? undefined : v; }
function num(v) { if (v == null) return undefined; const n = +v; return isFinite(n) ? n : v; }
function list(s) { return s ? s.split(',').map(x => x.trim()).filter(Boolean) : []; }

function readRules(rules, rec) {
  if (!rules) return;
  for (const r of kids(rules)) {
    if (r.nodeType !== 1) continue;
    const lv = num(attr(r, 'level'));
    const req = attr(r, 'requirements');
    if (r.nodeName === 'grant') {
      const g = { t: attr(r, 'type'), id: attr(r, 'id') };
      if (lv) g.lv = lv;
      if (req) g.req = req;
      if (attr(r, 'spellcasting')) g.sc = attr(r, 'spellcasting');
      if (attr(r, 'prepared') === 'true') g.prep = true;
      if (attr(r, 'name')) g.n = ascii(attr(r, 'name'));
      (rec.g = rec.g || []).push(g);
    } else if (r.nodeName === 'select') {
      const s = { t: attr(r, 'type'), n: ascii(attr(r, 'name') || '') };
      if (attr(r, 'supports')) s.sup = attr(r, 'supports');
      if (attr(r, 'number')) s.k = num(attr(r, 'number'));
      if (lv) s.lv = lv;
      if (req) s.req = req;
      if (attr(r, 'optional') === 'true') s.opt = true;
      if (attr(r, 'spellcasting')) s.sc = attr(r, 'spellcasting');
      if (s.t === 'List') {        // personality trait tables and the like
        s.items = kids(r).filter(i => i.nodeType === 1).map(i => ascii(i.textContent.trim()));
      }
      (rec.sel = rec.sel || []).push(s);
    } else if (r.nodeName === 'stat') {
      const st = [attr(r, 'name'), num(attr(r, 'value'))];
      if (lv || attr(r, 'bonus') || req) st.push(lv || 0);
      if (attr(r, 'bonus') || req) st.push(attr(r, 'bonus') || '');
      if (req) st.push(req);
      (rec.st = rec.st || []).push(st);
    }
  }
}

function readSetters(setters, rec) {
  if (!setters) return;
  const s = {};
  for (const c of kids(setters)) {
    if (c.nodeType !== 1 || c.nodeName !== 'set') continue;
    const name = attr(c, 'name');
    if (!name || name === 'names' || name === 'names-format') continue;
    let v = ascii(c.textContent.trim());
    if (name === 'cost') { v = { v: num(v), c: attr(c, 'currency') || 'gp' }; }
    else if (name === 'weight') { const lb = attr(c, 'lb'); v = lb != null ? num(lb) : v; }
    else if (name === 'damage') { v = { d: v, t: attr(c, 'type') }; }
    else if (v === 'true') v = true; else if (v === 'false') v = false;
    s[name] = v;
  }
  if (Object.keys(s).length) rec.set = s;
}

export function readElement(el, path) {
  const id = attr(el, 'id'), type = attr(el, 'type');
  if (!id || !type) return null;
  const rec = { n: ascii(attr(el, 'name') || ''), t: type, s: ascii(attr(el, 'source') || '') };
  const d = child(el, 'description');
  const x = cleanHtml(d);
  if (x) rec.x = ascii(x);
  const sup = child(el, 'supports');
  if (sup) rec.sup = list(sup.textContent);
  const req = child(el, 'requirements');
  if (req && req.textContent.trim()) rec.req = req.textContent.trim();
  const pre = child(el, 'prerequisite');
  if (pre && pre.textContent.trim()) rec.pre = ascii(pre.textContent.trim());
  const sheet = child(el, 'sheet');
  if (sheet) {
    if (attr(sheet, 'display') === 'false') rec.hide = true;
    const sd = child(sheet, 'description');
    const sh = {};
    if (sd && sd.textContent.trim()) sh.d = ascii(sd.textContent.replace(/\s+/g, ' ').trim());
    if (sd && attr(sd, 'usage')) sh.u = ascii(attr(sd, 'usage'));
    if (attr(sheet, 'usage')) sh.u = ascii(attr(sheet, 'usage'));
    if (attr(sheet, 'action')) sh.a = attr(sheet, 'action');
    if (attr(sheet, 'alt')) sh.alt = ascii(attr(sheet, 'alt'));
    if (Object.keys(sh).length) rec.sh = sh;
  }
  readSetters(child(el, 'setters'), rec);
  readRules(child(el, 'rules'), rec);
  const sc = child(el, 'spellcasting');
  if (sc) {
    rec.sc = { n: attr(sc, 'name'), ab: attr(sc, 'ability') };
    if (attr(sc, 'prepare') === 'true') rec.sc.prep = true;
    if (attr(sc, 'allowReplace') === 'true') rec.sc.repl = true;
    if (attr(sc, 'extend') === 'true') rec.sc.ext = true;
    const li = child(sc, 'list');
    if (li) { rec.sc.list = li.textContent.trim(); if (attr(li, 'known') === 'true') rec.sc.known = true; }
    const ex = child(sc, 'extend');
    if (ex) rec.sc.extend = ex.textContent.trim();
  }
  const ext = child(el, 'extract');
  if (ext) rec.pack = kids(ext).filter(i => i.nodeType === 1 && i.nodeName === 'item')
    .map(i => [i.textContent.trim(), +(i.getAttribute('amount') || 1)]);
  const mc = child(el, 'multiclass');
  if (mc) {
    const m = { id: attr(mc, 'id') };
    const mr = child(mc, 'requirements');
    if (mr) m.req = mr.textContent.trim();
    const ms = child(mc, 'setters');
    if (ms) { const tmp = {}; readSetters(ms, tmp); if (tmp.set) m.set = tmp.set; }
    const mru = child(mc, 'rules');
    if (mru) { const tmp = {}; readRules(mru, tmp); if (tmp.g) m.g = tmp.g; if (tmp.sel) m.sel = tmp.sel; }
    rec.mc = m;
  }
  rec._f = path;
  return { id, rec };
}

/* ---------- Spells, items: compact shapes ---------- */

function spellShape(r) {
  const s = r.set || {};
  const o = { n: r.n, s: r.s, lv: +s.level || 0, sch: s.school || '', time: s.time || '', rng: s.range || '',
    dur: s.duration || '', x: r.x || '' };
  const comp = [];
  if (s.hasVerbalComponent) comp.push('V');
  if (s.hasSomaticComponent) comp.push('S');
  if (s.hasMaterialComponent) comp.push('M');
  o.cmp = comp.join(', ');
  if (s.materialComponent) o.mat = s.materialComponent;
  if (s.isConcentration) o.conc = true;
  if (s.isRitual) o.rit = true;
  o.cls = [];           // filled in after classes are known
  if (r.sup) o.sup = r.sup;
  return o;
}

function itemShape(r) {
  const s = r.set || {};
  if (s.rarity && !/^common$/i.test(s.rarity) && s.rarity !== 'Mundane') return null;
  if (s.magic === true || r.t === 'Magic Item') return null;
  const o = { n: r.n, t: r.t, s: r.s };
  if (s.category) o.cat = s.category;
  if (s.cost && s.cost.v != null) o.cost = s.cost;
  if (s.weight != null && s.weight !== '') o.wt = s.weight;
  if (s.damage) o.dmg = s.damage;
  if (s.versatile) o.vers = s.versatile;
  if (s.armorClass) o.ac = s.armorClass;
  if (s.armor) o.armor = s.armor;
  if (s.strength) o.str = s.strength;
  if (s.stealth) o.stealth = s.stealth;
  if (s.range) o.rng = s.range;
  if (s.slot) o.slot = s.slot;
  if (r.sup) o.sup = r.sup.map(x => x.replace(/^ID_INTERNAL_(WEAPON_PROPERTY|WEAPON_CATEGORY|DAMAGE_TYPE|WEAPON_GROUP|ARMOR_GROUP)_/, '').toLowerCase());
  if (r.x && plain(r.x)) o.x = r.x;
  if (r.st) o.st = r.st;
  if (r.pack) o.pack = r.pack;      // [[item id, how many], ...]
  if (s.container) o.container = true;
  return o;
}

/* ---------- The whole folder ---------- */

// files: [{path, text}]; parse: (text) => XML Document. Returns {core, spells, items, report}.
export function convert(files, parse, opts = {}) {
  const els = new Map();         // id -> rec (later files win, which merges duplicates)
  const report = { files: 0, skippedFiles: 0, elements: 0, dupes: 0, leftOut: 0, errors: [], byType: {} };
  const sorted = files.slice().sort((a, b) => a.path.localeCompare(b.path));
  const names2024 = new Map();
  for (const f of sorted) {
    if (want2024(f.path)) {
      try {
        const d = parse(f.text), root = d && d.documentElement;
        if (root) for (const el of kids(root)) if (el.nodeType === 1 && el.nodeName === 'element' && NAME_TYPES_2024.has(el.getAttribute('type'))) {
          const n = bare2024(el.getAttribute('name') || ''); if (n) names2024.set(n.toLowerCase(), n);
        }
      } catch (e) { }
      report.files2024 = (report.files2024 || 0) + 1;
      continue;
    }
    if (!wantFile(f.path)) { report.skippedFiles++; continue; }
    let doc;
    try { doc = parse(f.text); } catch (e) { report.errors.push(f.path + ': ' + e.message); continue; }
    const root = doc && doc.documentElement;
    if (!root || root.nodeName === 'parsererror' || root.getElementsByTagName('parsererror').length) {
      report.errors.push(f.path + ': not readable XML'); continue;
    }
    report.files++;
    for (const el of kids(root)) {
      if (el.nodeType !== 1 || el.nodeName !== 'element') continue;
      const type = el.getAttribute('type');
      if (!PART[type]) continue;
      const id = el.getAttribute('id');
      if (!wantElement(f.path, id, type)) { report.leftOut++; continue; }
      let got;
      try { got = readElement(el, f.path); } catch (e) { report.errors.push(f.path + ' ' + id + ': ' + e.message); continue; }
      if (!got) continue;
      if (els.has(got.id)) {
        report.dupes++;
        // keep the fuller of the two (Aurora repeats some entries in several books)
        const old = els.get(got.id);
        if ((old.x || '').length > (got.rec.x || '').length && !got.rec.g && old.g) continue;
      }
      els.set(got.id, got.rec);
    }
  }
  const extra = opts.leftOut || [];
  for (const id of extra) els.delete(id);

  const core = {}, spells = {}, items = {}, lore = {};
  const classNames = new Set();
  for (const [id, r] of els) if (r.t === 'Class') classNames.add(r.n);
  for (const [id, r] of els) {
    report.byType[r.t] = (report.byType[r.t] || 0) + 1;
    const part = PART[r.t];
    delete r._f;
    if (part === 'spells') spells[id] = spellShape(r);
    else if (part === 'items') { const it = itemShape(r); if (it) items[id] = it; }
    else {
      if (NO_TEXT.has(r.t)) delete r.x;
      else if (LORE.has(r.t) && r.x) { lore[id] = r.x; delete r.x; }
      core[id] = r;
    }
  }
  report.elements = els.size;

  // Class lists on spells: "supports" names, plus subclass spell grants.
  for (const [id, sp] of Object.entries(spells)) {
    sp.cls = (sp.sup || []).filter(x => classNames.has(x));
    delete sp.sup;
  }
  for (const [id, r] of Object.entries(core)) {
    for (const g of r.g || []) {
      if (g.t === 'Spell' && spells[g.id]) {
        const sp = spells[g.id];
        (sp.via = sp.via || []);
        if (!sp.via.includes(id)) sp.via.push(id);
      }
    }
  }
  // Names of proficiencies and languages for quick lookups
  const names = {};
  for (const [id, r] of Object.entries(core)) if (r.t === 'Proficiency' || r.t === 'Language') names[id] = r.n;

  // names found only in the 2024 books (not anywhere in the older ones, Aurora's 2024 names or not)
  const legacyNames = new Set();
  for (const r of els.values()) legacyNames.add(String(r.n).toLowerCase());
  const only2024 = [...names2024.entries()].filter(([k]) => !legacyNames.has(k)).map(([, n]) => n).sort();
  const built = opts.date || new Date().toISOString().slice(0, 10);
  return {
    core: { v: 1, built, el: core, names, only2024 },
    spells: { v: 1, built, el: spells },
    items: { v: 1, built, el: items },
    lore: { v: 1, built, el: lore },
    report,
  };
}
