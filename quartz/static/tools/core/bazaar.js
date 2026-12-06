/* Reading the Bazaar (and other rules pages) straight from the published site.
   Core reads the pages and their tables; each feature module turns the tables it cares
   about into its own catalog. Rows that can't be read are listed in a report, so a stray
   bracket never fails quietly again.
   Renamed rows: [renamed] in the rules file maps an old item id to its new one.
   Aurora names: [aliases] in the rules file maps an Aurora item name to its Bazaar name. */
import { SITE_BASE } from "../config.js";
import { clean, slug, lc } from "./util.js";
import { ruleSection } from "./text.js";

/* The pages the tools read, by where they live in the vault. */
export const PAGES = {
  provisions: /(^|\/)the bazaar\/provisions\.md$/i,
  supplies: /(^|\/)the bazaar\/ship supplies\.md$/i,
  goods: /(^|\/)the bazaar\/raw goods\.md$/i,
  store: /(^|\/)the bazaar\/general store\.md$/i,
  arms: /(^|\/)the bazaar\/arms and armor\.md$/i,
  apothecary: /(^|\/)the bazaar\/apothecary\.md$/i,
  clothier: /(^|\/)the bazaar\/the clothier\.md$/i,
  port: /(^|\/)the bazaar\/port of call\.md$/i,
  recipes: /(^|\/)recipe book\/index\.md$/i,
  weapons: /(^|\/)sails and seas\/ship weapons\.md$/i,
  upgrades: /(^|\/)sails and seas\/ship upgrades\.md$/i,
  shiptypes: /(^|\/)sails and seas\/ship types\/[^/]+\.md$/i,
  houserules: /(^|\/)house rules\.md$/i,
  monsters: /(^|\/)monster parts\.md$/i,
};
export const PAGE_NAME = { provisions: "Provisions", supplies: "Ship Supplies", goods: "Raw Goods", store: "General Store", arms: "Arms and Armor", apothecary: "Apothecary", clothier: "The Clothier", port: "Port of Call", recipes: "Recipe Book", weapons: "Ship Weapons", upgrades: "Ship Upgrades", shiptypes: "Ship types", houserules: "House Rules", monsters: "Monster Parts" };

export function hashText(t) { let h = 2166136261; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

export async function fetchPage(path) {
  for (const u of [SITE_BASE + path + ".html", SITE_BASE + path]) {
    try { const r = await fetch(encodeURI(u).replace(/'/g, "%27"), { cache: "no-cache" }); if (r.ok) { const html = await r.text(); return { doc: new DOMParser().parseFromString(html, "text/html"), html }; } } catch (x) { }
  }
  return null;
}
/* Every table on a page, with the headings it sits under and the paragraphs that follow it. */
export function tablesOf(doc) {
  const root = doc.querySelector("article") || doc.body, out = [];
  let h1 = "", h2 = "", h3 = "", lead = [];
  root.querySelectorAll("h1,h2,h3,table,p").forEach(el => {
    if (el.tagName === "H1") { h1 = clean(el.textContent); h2 = ""; h3 = ""; lead = []; }
    else if (el.tagName === "H2") { h2 = clean(el.textContent); h3 = ""; lead = []; }
    else if (el.tagName === "H3") { h3 = clean(el.textContent); lead = []; }
    else if (el.tagName === "P") { const t = clean(el.textContent); lead.push(t); if (out.length && out[out.length - 1].h1 === h1 && out[out.length - 1].h2 === h2) out[out.length - 1].after.push(t); }
    else {
      const rows = [...el.querySelectorAll("tr")].map(tr => [...tr.children].map(td => clean(td.textContent)));
      if (rows.length) out.push({ h1, h2, h3, lead: lead.slice(), head: rows[0].map(lc), rows: rows.slice(1).filter(r => r.some(Boolean)), after: [] });
      lead = [];
    }
  });
  return out;
}
/* Headed paragraphs, for pages written as ### Name / Desc: lines (Ship Upgrades). */
/* Every heading below the top with the words under it, for write-ups like "## Deadman's Draught" */
export function sectionsOf(doc) {
  const root = doc.querySelector("article") || doc.body, out = []; let cur = null;
  root.querySelectorAll("h1,h2,h3,h4,p,li").forEach(el => {
    if (el.tagName === "H1") cur = null;
    else if (/^H[234]$/.test(el.tagName)) { cur = { name: clean(el.textContent), lines: [] }; out.push(cur); }
    else if (cur) cur.lines.push(clean(el.textContent));
  });
  return out;
}
export function blocksOf(doc) {
  const root = doc.querySelector("article") || doc.body, out = []; let cur = null, h1 = "";
  root.querySelectorAll("h1,h2,h3,p,li").forEach(el => {
    if (el.tagName === "H1" || el.tagName === "H2") { h1 = clean(el.textContent); cur = null; }
    else if (el.tagName === "H3") { cur = { section: h1, name: clean(el.textContent), lines: [] }; out.push(cur); }
    else if (cur) cur.lines.push(clean(el.textContent));
  });
  return out;
}

/* Numbers as the Bazaar writes them: "2,400 SH", "1/5 ton", "18 1/5". */
export const num = t => { t = String(t).replace(/,/g, "").trim(); let v = 0; for (const p of t.split(/\s+/)) { const f = p.match(/^(\d+)\/(\d+)$/); if (f) v += f[1] / f[2]; else if (/^\d+(\.\d+)?$/.test(p)) v += +p; else return NaN; } return v; };
export function price(t) { const m = String(t || "").replace(/,/g, "").match(/^\s*([\d.]+)\s*SH\b/i); return m ? +m[1] : NaN; }
export const col = (head, re) => head.findIndex(h => re.test(h));

/* Renames and Aurora names, from the rules file. */
export function renamedId(id) { const r = ruleSection("renamed"); return r[id] || id; }
export function bazaarNameFor(auroraName) {
  const a = ruleSection("aliases"), k = lc(clean(auroraName));
  for (const n in a) if (lc(n) === k) return a[n];
  return null;
}
export const itemId = name => renamedId(slug(name));

/* Read every page the tools use. Returns { pages: {key: {title, tables, blocks, sig}}, report: [] }.
   Results are kept on the device and reused while the pages haven't changed. */
const CACHE_KEY = "oceana-tools-bazaar-3";
export async function readSite({ only } = {}) {
  const res = await fetch(SITE_BASE + "static/contentIndex.json", { cache: "no-cache" });
  if (!res.ok) throw new Error("The site's page index could not be read.");
  const ci = await res.json(), entries = Object.entries(ci);
  let cache = {}; try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"); } catch (e) { }
  const out = { at: Date.now(), pages: {}, report: [] };
  const want = only ? only : Object.keys(PAGES);
  for (const key of want) {
    const hits = entries.filter(([, v]) => v && PAGES[key].test(v.filePath || ""));
    if (!hits.length) { out.report.push({ where: PAGE_NAME[key], why: "the page could not be found on the site" }); continue; }
    for (const [path, info] of hits) {
      const sig = hashText(String(info.content || "") + (info.title || ""));
      const name = key === "shiptypes" ? key + ":" + path : key;
      if (cache[name] && cache[name].sig === sig) { out.pages[name] = cache[name]; continue; }
      const page = await fetchPage(path);
      if (!page) { out.report.push({ where: info.title || PAGE_NAME[key], why: "the page could not be opened" }); continue; }
      out.pages[name] = { title: info.title || PAGE_NAME[key], path, sig, tables: tablesOf(page.doc), blocks: blocksOf(page.doc), sections: sectionsOf(page.doc) };
    }
  }
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(out.pages)); } catch (e) { }
  return out;
}

/* A plain lint pass: rows with a Price column whose price can't be read. Feature modules add their own. */
export function lintPrices(pages, report) {
  for (const k in pages) for (const t of pages[k].tables) {
    const pc = col(t.head, /^price$/); if (pc < 0) continue;
    for (const r of t.rows) { const p = r[pc]; if (p && p !== "-" && !/see below|varies|by the dm/i.test(p) && isNaN(price(p)) && !/per|SH/i.test(p)) report.push({ where: `${pages[k].title}, ${t.h1}: ${r[0]}`, why: `the price "${p}" could not be read` }); }
  }
  return report;
}
