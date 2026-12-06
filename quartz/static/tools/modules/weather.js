/* The weather: set by the Keeper for each ship and port, in the Keeper's Cabin.
   data/places/{id}/wx  { temp, sky, lvl, wind, dir, night }
     temp: "extreme heat" | "hot" | "mild" | "cold" | "extreme cold"   (mild if never set)
     sky:  "clear" | "cloud" | "rain" | "snow", with lvl "light" | "medium" | "heavy"
     wind: "dead" | "light" | "medium" | "heavy", dir: "N" | "NE" | ... (the way it blows, as Owlbear's weather arrows show it)
     night: true when a storm keeps everyone soaked through the night (nothing dries at dawn)
   The penalties come from the Weather table in House Rules, read from the site, so the numbers can be
   changed in the vault alone. The table below is only the fallback until the site is read. */
import { store } from "../core/store.js";
import { lc } from "../core/util.js";
import { readSite, col } from "../core/bazaar.js";

export const TEMPS = ["extreme heat", "hot", "mild", "cold", "extreme cold"];
export const SKIES = ["clear", "cloud", "rain", "snow"];
export const LEVELS = ["light", "medium", "heavy"];
export const WINDS = ["dead", "light", "medium", "heavy"];
export const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
/* Arrows for the way the wind blows, N being up the map */
export const ARROW = { N: "\u2191", NE: "\u2197", E: "\u2192", SE: "\u2198", S: "\u2193", SW: "\u2199", W: "\u2190", NW: "\u2196" };
const cap = s => String(s || "").replace(/\b\w/g, c => c.toUpperCase());

let TABLE = {
  "extreme heat": { ship: 0, none: 0, warm: -2, cold: -4, full: -4, water: 2 },
  "hot": { ship: 0, none: 0, warm: -1, cold: -2, full: -2, water: 1 },
  "mild": { ship: 0, none: 0, warm: 0, cold: -2, full: -2, water: 1 },
  "cold": { ship: -2, none: -2, warm: 0, cold: 0, full: 0, water: 1 },
  "extreme cold": { ship: -2, none: -4, warm: -2, cold: -2, full: 0, water: 1 },
};
export const weatherTable = () => TABLE;
/* Read House Rules' Weather table: its columns by their words, its rows by the weather's name. */
export function readWeatherTable(tables) {
  const t = (tables || []).find(t => t.head.some(h => /sail check/.test(h)) && t.head.some(h => /nothing warm/.test(h)));
  if (!t) return false;
  const n = v => { const m = String(v || "").replace(/\u2212/g, "-").match(/[-+]?\d+/); return m ? +m[0] : 0; };
  const c = {
    ship: col(t.head, /sail check/), none: col(t.head, /nothing warm/), full: col(t.head, /hat|gloves/),
    cold: t.head.findIndex(h => /cold-weather/.test(h) && !/hat|gloves/.test(h)), warm: t.head.findIndex(h => /(^|wearing )warm$/.test(h.trim())), water: col(t.head, /water/),
  };
  const out = {};
  for (const r of t.rows) {
    const k = lc(r[0] || "").replace(/\*+/g, "").trim(); if (!TEMPS.includes(k)) continue;
    out[k] = {}; for (const [f, i] of Object.entries(c)) out[k][f] = i >= 0 ? n(r[i]) : (f === "water" ? 1 : 0);
    if (!out[k].water) out[k].water = 1;
  }
  if (Object.keys(out).length) { TABLE = Object.assign({}, TABLE, out); return true; }
  return false;
}
/* House Rules' training table ("What | Training Days"), read the same way: the kind of training by its words. */
let TRAINING = {};
export const houseTraining = () => TRAINING;
export function readTrainingTable(tables) {
  const t = (tables || []).find(t => t.head.some(h => /training days/.test(h))); if (!t) return false;
  const dc = col(t.head, /training days/), out = {};
  for (const r of t.rows) {
    const w = lc(r[0] || ""), d = parseInt(String(r[dc] || "").replace(/[^\d]/g, "")); if (!d) continue;
    if (/off.?hand/.test(w)) out.offhand = d;
    else if (/weapon/.test(w)) out.weapon = d;
    if (/tool/.test(w)) out.tool = d; if (/language/.test(w)) out.language = d; if (/vehicle/.test(w)) out.vehicle = d;
    if (/light armou?r/.test(w)) out["light armor"] = d; if (/medium armou?r/.test(w)) out["medium armor"] = d; if (/heavy armou?r/.test(w)) out["heavy armor"] = d;
    if (/fighting style|\bstyle\b/.test(w)) out.style = d; if (/\bskill\b/.test(w)) out.skill = d; if (/\bfeat\b/.test(w)) out.feat = d;
  }
  TRAINING = out; return Object.keys(out).length > 0;
}
/* The feats that can't be trained, from House Rules' Feats paragraph ("...can't be learned by training: A, B and C."). */
export function readNoFeats(sections) {
  for (const sec of sections || []) for (const l of sec.lines || []) {
    const m = String(l).match(/can'?t be (?:learned|trained) by training:\s*(.+?)\.?\s*$/i);
    if (m) { TRAINING.noFeats = m[1].split(/,|\band\b/).map(x => x.trim()).filter(Boolean); return true; }
  }
  return false;
}
export async function loadWeatherRules() {
  try { const site = await readSite({ only: ["houserules"] }); const pg = site.pages.houserules; if (pg) { readWeatherTable(pg.tables); readTrainingTable(pg.tables); readNoFeats(pg.sections); } } catch (e) { }
}

export const wxOf = pid => Object.assign({ temp: "mild", sky: "clear", lvl: "light", wind: "light", dir: "N" }, (pid && (store.get("places/" + pid) || {}).wx) || {});
export const rowFor = temp => TABLE[temp] || TABLE.mild;
/* The ship's share of the weather: a penalty to every Sail check aboard, Deck Grip easing it by 1. */
export function shipPenalty(pid, grip = 0) { const v = rowFor(wxOf(pid).temp).ship || 0; return v < 0 ? Math.min(0, v + grip) : v; }
/* A character's own penalty, by what they wear ("none", "warm", "cold", or "full" for cold-weather gear
   with a warm hat and gloves). */
export function dressPenalty(temp, dress) { const r = rowFor(temp); return r[dress] != null ? r[dress] : 0; }
export const waterFor = pid => rowFor(wxOf(pid).temp).water || 1;
/* How it reads in a line: "Cold, medium rain, wind light from the NE". */
export function wxLine(pid) {
  const w = wxOf(pid), bits = [cap(w.temp)];
  if (w.sky === "rain" || w.sky === "snow") bits.push(`${w.lvl} ${w.sky}`); else if (w.sky === "cloud") bits.push(w.lvl === "heavy" ? "overcast" : w.lvl === "medium" ? "cloudy" : "a few clouds");
  bits.push(w.wind === "dead" ? "no wind" : `wind ${w.wind}, blowing ${w.dir} ${ARROW[w.dir] || ""}`.trim());
  return bits.join(", ");
}
/* The Owlbear Weather extension's numbers for the same weather. */
export const OWL_SPEED = { dead: 1, light: 2, medium: 3, heavy: 4 };
export const OWL_DENSITY = { light: 2, medium: 3, heavy: 4 };

import { register } from "../core/registry.js";
register({ id: "weather", start: () => { loadWeatherRules(); store.subscribe(showWeather); } });
/* By the date: the weather wherever the characters are (each place, if they're split up). */
function showWeather() {
  const el = document.getElementById("liveWx"); if (!el) return;
  const here = [...new Set(store.all("people").filter(p => p.link && p.link.type === "pc" && !(store.get("sheets/" + p.link.id) || {}).archived).map(p => p.place).filter(Boolean))];
  const set = here.filter(pid => (store.get("places/" + pid) || {}).wx);
  if (!set.length) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = set.length === 1 && here.length === 1 ? wxLine(set[0]) : set.map(pid => ((store.get("places/" + pid) || {}).name || "") + ": " + wxLine(pid)).join(" \u00b7 ");
}
