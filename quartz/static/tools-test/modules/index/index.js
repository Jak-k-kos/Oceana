/* The rules index: loading it (plain or locked), the Keeper's homebrew, and the questions the
   sheet, the importer and the level-up assistant ask of it.
   Files live beside the tools at index/index-core.json, index-spells.json, index-items.json,
   index-lore.json (or the same names ending .lock when the Keeper keeps the index locked). */
import { store } from "../../core/store.js";
import { plain } from "./aurora.js";

const PARTS = ["core", "spells", "items", "lore"];
const PASS_KEY = "oceana-tools-index-pass";
let BASE = "index/";
const cache = {};
let PASS_ASK = null;           // the page that asks for the password registers itself here

export const setIndexBase = b => { BASE = b; for (const k in cache) delete cache[k]; };
export const setPasswordAsker = f => { PASS_ASK = f; };
export const indexLocked = () => store.get("meta/indexLocked") !== false;   // locked unless the Keeper says otherwise

/* ---------- Locking: AES-GCM with a key drawn from the password ---------- */
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => { let s = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function keyFrom(pass, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 150000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function lockText(text, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFrom(pass, salt);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(text));
  return JSON.stringify({ oceanaLocked: 1, salt: b64(salt), iv: b64(iv), data: b64(data) });
}
export async function unlockText(wrapped, pass) {
  const w = typeof wrapped === "string" ? JSON.parse(wrapped) : wrapped;
  const key = await keyFrom(pass, unb64(w.salt));
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(w.iv) }, key, unb64(w.data));
  return dec.decode(data);
}

function savedPass() { try { return localStorage.getItem(PASS_KEY) || ""; } catch (e) { return ""; } }
function keepPass(p) { try { localStorage.setItem(PASS_KEY, p); } catch (e) { } }
export function forgetPass() { try { localStorage.removeItem(PASS_KEY); } catch (e) { } }

async function fetchPart(part) {
  const locked = indexLocked();
  const url = BASE + "index-" + part + (locked ? ".lock" : ".json");
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) {
    // Say plainly when the other kind of file is there instead
    const other = BASE + "index-" + part + (locked ? ".json" : ".lock");
    let has = false; try { has = (await fetch(other, { method: "HEAD", cache: "no-cache" })).ok; } catch (e) { }
    if (has && locked) throw new Error("The index is locked, so it reads the .lock files, but the site has the plain .json ones. Download the locked files from the Index Builder (Keeper), or turn the lock off there.");
    if (has) throw new Error("The index lock is off, so it reads the .json files, but the site has the .lock ones. Turn the lock back on in the Index Builder (Keeper).");
    throw new Error("The index isn't on the site yet (" + url + ").");
  }
  const text = await res.text();
  if (!locked) return JSON.parse(text);
  let pass = savedPass();
  for (let tries = 0; tries < 4; tries++) {
    if (pass) {
      try { const out = JSON.parse(await unlockText(text, pass)); keepPass(pass); return out; }
      catch (e) { forgetPass(); }
    }
    if (!PASS_ASK) throw new Error("The index is locked.");
    pass = await PASS_ASK(tries > 0);
    if (!pass) throw new Error("The index stays locked.");
  }
  throw new Error("That isn't the index password.");
}

export async function loadPart(part) {
  if (!PARTS.includes(part)) throw new Error("No such part of the index: " + part);
  if (!cache[part]) cache[part] = fetchPart(part).catch(e => { delete cache[part]; throw e; });
  return cache[part];
}
// For tests and the builder's preview: hand the index in directly.
export function useIndex(parts) { for (const [k, v] of Object.entries(parts)) cache[k] = Promise.resolve(v); }

/* ---------- Homebrew (the Keeper's own entries, kept in the store) ---------- */
// data/index/homebrew/{id}: { kind: "spell"|"feature"|"feat"|"item"|"species"|"background", n, ... }
export function homebrew() { return store.all("index/homebrew"); }

// Books the Keeper has set aside (setting species and backgrounds wait on the Keeper's approval)
export const hiddenSources = () => store.get("meta/indexHidden") || {};
export const srcKey = s => String(s || "").replace(/[.#$/\[\]]/g, "_");
const shown = (el) => { const h = hiddenSources(); if (!Object.keys(h).length) return el; const o = {}; for (const [k, r] of Object.entries(el)) if (!h[srcKey(r.s)]) o[k] = r; return o; };
export async function spellsAll() {
  const sp = shown((await loadPart("spells")).el);
  const out = Object.assign({}, sp);
  for (const h of homebrew()) if (h.kind === "spell") out["HB_" + h.id] = { n: h.n, s: "Homebrew", lv: +h.lv || 0, sch: h.sch || "", time: h.time || "", rng: h.rng || "", dur: h.dur || "", cmp: h.cmp || "", x: h.x || "", conc: !!h.conc, rit: !!h.rit, cls: String(h.cls || "").split(",").map(x => x.trim()).filter(Boolean), hb: true };
  return out;
}
export async function coreAll() {
  const c = shown((await loadPart("core")).el);
  const hb = homebrew().filter(h => ["feature", "feat", "species", "background"].includes(h.kind));
  if (!hb.length) return c;
  const out = Object.assign({}, c);
  const T = { feature: "Class Feature", feat: "Feat", species: "Race", background: "Background" };
  for (const h of hb) out["HB_" + h.id] = { n: h.n, t: T[h.kind], s: "Homebrew", x: h.x || "", sup: h.sup ? String(h.sup).split(",").map(x => x.trim()) : undefined, pre: h.pre || undefined, sh: h.uses ? { u: h.uses } : undefined, hb: true };
  return out;
}
export async function itemsAll() {
  const it = shown((await loadPart("items")).el);
  const out = Object.assign({}, it);
  for (const h of homebrew()) if (h.kind === "item") out["HB_" + h.id] = { n: h.n, t: "Item", s: "Homebrew", wt: +h.wt || 0, cost: h.cost ? { v: +h.cost, c: "gp" } : undefined, x: h.x || "", hb: true };
  return out;
}

/* ---------- Supports expressions ----------
   "Fighting Style,Paladin"  every tag present
   "Standard||Exotic"        any of them
   "ID_A|ID_B"               one of these ids
   "0,(Bard||Cleric)"        groups; numbers match a spell's level
   "$(spellcasting:list)"    variables the caller supplies */
export function tagsOf(id, rec, isSpell) {
  const t = new Set(rec.sup || []);
  t.add(id);
  if (rec.n) t.add(rec.n);
  if (isSpell) { t.add(String(rec.lv)); for (const c of rec.cls || []) t.add(c); if (rec.rit) t.add("Ritual"); }
  return t;
}
export function matchSupports(expr, tags, vars = {}) {
  if (!expr) return true;
  let s = String(expr).replace(/\$\(([^)]+)\)/g, (m, k) => vars[k] != null ? String(vars[k]) : "__none__");
  let i = 0;
  const peek = () => s[i], skipWs = () => { while (s[i] === " ") i++; };
  function atom() {
    skipWs();
    if (s[i] === "(") { i++; const v = orE(); skipWs(); if (s[i] === ")") i++; return v; }
    if (s[i] === "!") { i++; return !atom(); }
    let start = i;
    while (i < s.length && !",()".includes(s[i]) && !(s[i] === "|" )) i++;
    const word = s.slice(start, i).trim();
    if (!word) return true;
    // a level that may be a range written as "1-3"? keep it literal
    return tags.has(word);
  }
  function idList() {           // ID_A|ID_B (single bars)
    let v = atom();
    while (s[i] === "|" && s[i + 1] !== "|") { i++; v = atom() || v; }
    return v;
  }
  function andE() { let v = idList(); skipWs(); while (s[i] === ",") { i++; const r = idList(); v = v && r; skipWs(); } return v; }
  function orE() { let v = andE(); skipWs(); while (s[i] === "|" && s[i + 1] === "|") { i += 2; const r = andE(); v = v || r; skipWs(); } return v; }
  try { return !!orE(); } catch (e) { return false; }
}

/* ---------- Requirements ("!ID_X,[level:4],[str:13]") ---------- */
export function meets(req, ctx) {
  if (!req) return true;
  const s = String(req);
  let i = 0;
  const ws = () => { while (s[i] === " ") i++; };
  function atom() {
    ws();
    if (s[i] === "!") { i++; return !atom(); }
    if (s[i] === "(") { i++; const v = orE(); ws(); if (s[i] === ")") i++; return v; }
    if (s[i] === "[") {
      const j = s.indexOf("]", i); const body = s.slice(i + 1, j); i = j + 1;
      const [k, v] = body.split(":");
      if (k === "level") return (ctx.level || 0) >= +v;
      if (ctx.scores && ctx.scores[k.slice(0, 3)] != null) return +ctx.scores[k.slice(0, 3)] >= +v;
      return true;
    }
    let st = i; while (i < s.length && !",|()".includes(s[i])) i++;
    const id = s.slice(st, i).trim();
    if (!id) return true;
    return ctx.owned ? ctx.owned.has(id) : false;
  }
  function andE() { let v = atom(); ws(); while (s[i] === ",") { i++; v = atom() && v; ws(); } return v; }
  function orE() { let v = andE(); ws(); while (s[i] === "|") { i += s[i + 1] === "|" ? 2 : 1; v = andE() || v; ws(); } return v; }
  try { return !!orE(); } catch (e) { return true; }
}

/* ---------- Stats ("{{divine sense:count}}") ---------- */
const ABL = { strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha" };
// ctx: { core, owned:Set, levels:{paladin:3}, level, scores:{str..}, levelOf:(id)=>class level that brought it }
export function statValue(name, ctx, depth = 0) {
  if (depth > 6) return 0;
  const n = String(name).trim().toLowerCase();
  if (/^-?\d+(\.\d+)?$/.test(n)) return +n;
  const m1 = n.match(/^(strength|dexterity|constitution|intelligence|wisdom|charisma)(:modifier|:score)?$/);
  if (m1) { const sc = +((ctx.scores || {})[ABL[m1[1]]] || 10); return m1[2] === ":modifier" ? Math.floor((sc - 10) / 2) : sc; }
  if (n === "proficiency") return 2 + Math.floor(((ctx.level || 1) - 1) / 4);
  if (n === "level") return ctx.level || 1;
  if (n === "level:half") return Math.floor((ctx.level || 1) / 2);
  const m2 = n.match(/^level:([a-z' ]+?)(:half|:halfup)?$/);
  if (m2) { const l = +((ctx.levels || {})[m2[1]] || 0); return m2[2] === ":half" ? Math.floor(l / 2) : m2[2] === ":halfup" ? Math.ceil(l / 2) : l; }
  // add up the stat lines on everything owned
  let total = 0; const best = {};
  for (const id of ctx.owned || []) {
    const r = ctx.core[id]; if (!r || !r.st) continue;
    const lvl = ctx.levelOf ? ctx.levelOf(id) : (ctx.level || 1);
    for (const st of r.st) {
      if (String(st[0]).toLowerCase() !== n) continue;
      if (st[2] && st[2] > lvl) continue;
      if (st[4] && !meets(st[4], ctx)) continue;
      const v = typeof st[1] === "number" ? st[1] : statValue(st[1], ctx, depth + 1);
      if (st[3]) best[st[3]] = Math.max(best[st[3]] == null ? -Infinity : best[st[3]], v);
      else total += v;
    }
  }
  for (const v of Object.values(best)) total += v;
  return total;
}
export function usesOf(rec, ctx) {
  const u = rec.sh && rec.sh.u;
  if (!u) return { max: 0, refresh: "" };
  const m = u.match(/^\s*(?:\{\{([^}]+)\}\}|(\d+))\s*\/\s*(Long|Short)\s*Rest/i);
  if (!m) return { max: 0, refresh: "", note: u };
  const max = m[2] ? +m[2] : Math.max(1, statValue(m[1], ctx));
  return { max, refresh: /short/i.test(m[3]) ? "short" : "long" };
}
// Fill {{stat}} placeholders in a sheet line
export function fillStats(text, ctx) { return String(text || "").replace(/\{\{([^}]+)\}\}/g, (m, k) => String(statValue(k, ctx))); }

// The feature as the sheet keeps it
export function featureForSheet(id, rec, ctx) {
  const u = usesOf(rec, ctx);
  const text = plain(rec.x || "") || fillStats(rec.sh && rec.sh.d, ctx);
  const f = { id, name: rec.n, text, src: id };
  if (u.max) { f.max = u.max; f.refresh = u.refresh; f.used = 0; }
  if (rec.sh && rec.sh.a) f.action = rec.sh.a;
  return f;
}

/* ---------- Names ---------- */
export const norm = s => String(s || "").toLowerCase().replace(/[‘’']/g, "").replace(/\([^)]*\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
// Aurora writes some names backwards ("Clothes, Traveler's") and armor without the word ("Leather").
const itemKeys = n => { const a = norm(n), out = new Set([a, a.replace(/s$/, "")]); const m = String(n).match(/^([^,]+),\s*(.+)$/); if (m) out.add(norm(m[2] + " " + m[1])); return [...out]; };
export async function findItem(name) {
  const it = await itemsAll(), k = norm(name);
  const want = new Set([k, k.replace(/s$/, ""), k.replace(/ armou?r$/, ""), k.replace(/^set of /, "")]);
  let hit = null;
  for (const [id, r] of Object.entries(it)) { if (norm(r.n) === k) { hit = [id, r]; break; } }
  if (!hit) for (const [id, r] of Object.entries(it)) if (itemKeys(r.n).some(x => want.has(x))) { hit = [id, r]; break; }
  return hit ? Object.assign({ id: hit[0] }, hit[1]) : null;
}
export async function findByName(name, types) {
  const c = await coreAll(), k = norm(name);
  for (const [id, r] of Object.entries(c)) if ((!types || types.includes(r.t)) && norm(r.n) === k) return Object.assign({ id }, r);
  return null;
}
export async function findSpell(name) {
  const sp = await spellsAll(), k = norm(name);
  for (const [id, r] of Object.entries(sp)) if (norm(r.n) === k) return Object.assign({ id }, r);
  return null;
}

/* ---------- Classes and their levels ---------- */
export async function classes() {
  const c = await coreAll();
  return Object.entries(c).filter(([, r]) => r.t === "Class").map(([id, r]) => Object.assign({ id }, r));
}
export async function classByName(name) {
  const k = norm(name), list = await classes();
  // the newest printing wins where there are two (Artificer)
  const hits = list.filter(c => norm(c.n) === k);
  return hits.find(c => /tasha/i.test(c.s)) || hits[0] || null;
}
// The archetype select on a class ("Sacred Oath") and the subclasses that answer it
export async function subclassesOf(cls) {
  const c = await coreAll();
  let sup = null, lv = null;
  const look = r => { for (const s of r.sel || []) if (s.t === "Archetype") { sup = s.sup; lv = s.lv; } };
  look(cls);
  for (const g of cls.g || []) if (!sup && c[g.id]) { look(c[g.id]); if (sup && !lv) lv = g.lv; }
  if (!sup) return { sup: null, lv: null, list: [] };
  const list = Object.entries(c).filter(([id, r]) => r.t === "Archetype" && matchSupports(sup, tagsOf(id, r))).map(([id, r]) => Object.assign({ id }, r));
  return { sup, lv, list };
}
export async function subclassByName(cls, name) {
  const { list } = await subclassesOf(cls), k = norm(name);
  return list.find(r => norm(r.n) === k) || list.find(r => norm(r.n).includes(k) || k.includes(norm(r.n))) || null;
}

// What a class (and subclass) brings at one level: features and choices to make.
export async function gainsAt(cls, level, sub) {
  const c = await coreAll();
  const feats = [], choices = [];
  const fromGrants = (owner) => {
    for (const g of owner.g || []) {
      if (!/Feature/.test(g.t || "") || +g.lv !== +level) continue;
      if (g.req && /PHB24|MULTICLASS/.test(g.req) && !/^!/.test(g.req)) continue;
      const r = c[g.id]; if (!r) continue;
      feats.push(Object.assign({ id: g.id }, r));
    }
    for (const s of owner.sel || []) if (+s.lv === +level && s.t !== "Proficiency") choices.push(Object.assign({ from: owner.n }, s));
  };
  fromGrants(cls);
  if (sub) fromGrants(sub);
  // choices inside the new features themselves (a fighting style, the oath, an improvement)
  for (const f of feats) for (const s of f.sel || []) if (!s.lv || +s.lv === +level) choices.push(Object.assign({ from: f.n }, s));
  // and choices that come back at later levels from features gained before (improvements at 8, 12...)
  for (const owner of [cls, sub].filter(Boolean)) for (const g of owner.g || []) {
    if (!/Feature/.test(g.t || "") || !(+g.lv < +level)) continue;
    const r = c[g.id]; if (!r) continue;
    for (const s of r.sel || []) if (+s.lv === +level) choices.push(Object.assign({ from: r.n }, s));
  }
  return { feats, choices };
}
// The options that answer a choice
export async function optionsFor(sel, ctx = {}) {
  if (sel.t === "Spell") return [];
  const c = await coreAll();
  if (sel.items) return sel.items.map((n, i) => ({ id: "L" + i, n }));
  const want = sel.t;
  const out = [];
  for (const [id, r] of Object.entries(c)) {
    if (r.t !== want) continue;
    if (sel.sup && !matchSupports(sel.sup, tagsOf(id, r), ctx.vars)) continue;
    if (!sel.sup && want === "Class Feature") continue;
    if (r.req && ctx.owned && !meets(r.req, ctx)) continue;
    out.push(Object.assign({ id }, r));
  }
  return out.sort((a, b) => a.n.localeCompare(b.n));
}
export async function feats(ctx = {}) {
  const c = await coreAll();
  return Object.entries(c).filter(([id, r]) => r.t === "Feat" && (!r.req || !ctx.owned || meets(r.req, ctx)))
    .map(([id, r]) => Object.assign({ id }, r)).sort((a, b) => a.n.localeCompare(b.n));
}

/* ---------- Spells ---------- */
// Every spell on a class's list, up to a spell level
// Every class that has a spell list, for adding a spell from any list (a feat, a magic item, a boon)
export async function spellLists() { const sp = await spellsAll(), set = new Set(); for (const r of Object.values(sp)) for (const c of r.cls || []) set.add(c); return [...set].sort(); }
export async function spellsFor(className, maxLevel = 9, extraIds = []) {
  const sp = await spellsAll(), k = norm(className);
  const extra = new Set(extraIds);
  const every = k === "every list";
  return Object.entries(sp).filter(([id, r]) => (every || r.cls.some(c => norm(c) === k) || extra.has(id)) && r.lv <= maxLevel)
    .map(([id, r]) => Object.assign({ id }, r)).sort((a, b) => a.lv - b.lv || a.n.localeCompare(b.n))
    .filter((r, i, all) => all.findIndex(x => norm(x.n) === norm(r.n)) === i);   // a spell printed in two books shows once
}
// Spell as the sheet keeps it
export function spellForSheet(sp, cls) {
  return { id: sp.id, name: sp.n, level: sp.lv, cls: cls || "", ritual: !!sp.rit, conc: !!sp.conc, prepared: false,
    text: [sp.sch && (sp.lv ? `Level ${sp.lv} ${sp.sch}` : `${sp.sch} cantrip`), sp.time && "Casting time: " + sp.time, sp.rng && "Range: " + sp.rng, sp.cmp && "Components: " + sp.cmp + (sp.mat ? " (" + sp.mat + ")" : ""), sp.dur && "Duration: " + sp.dur, "", plain(sp.x)].filter(x => x !== false && x != null).join("\n").trim(),
    src: sp.id };
}

/* For filling in a form as someone types: the index's item if it can be had without asking
   for the password (unlocked, the password kept on this device, or already opened). */
export async function quietItem(name) {
  try {
    if (indexLocked() && !savedPass() && !cache.items) return null;
    return await findItem(name);
  } catch (e) { return null; }
}
