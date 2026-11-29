/* The campaign calendar: the live date, date maths, and what falls on a day.
   The calendar's shape (months, moons, holidays) is read from the site's published
   calendarium.json; the live "today" sits in the shared ledger (data/meta/date) so it
   moves the moment a dawn breaks, with no site push. The date maths match calendar.html. */
import { SITE_BASE } from "../config.js";

let CAL = null, MONTHS = [], YEAR_LEN = 100;
const wrap = (n, m) => ((n % m) + m) % m;

/* Moon nights, kept identical to calendar.html. */
export const MOON_NIGHTS = {
  "Ellehwin": { nights: 3, name: "The Oathmoon", note: "World Events/Moon Nights/The Oathmoon.md" },
  "Ostin": { nights: 1, name: "The Maker's Moon", note: "World Events/Moon Nights/The Maker's Moon.md" },
  "Winstra": { nights: 1, name: "The Wayfarer's Moon", note: "World Events/Moon Nights/The Wayfarer's Moon.md" },
};
const ALIGNMENTS = [
  { phase: "full", name: "The Siblings' Dance", note: "World Events/Moon Nights/The Siblings' Dance.md", description: "All three moons full together" },
  { phase: "new", name: "The Empty Sky", note: "World Events/Moon Nights/The Empty Sky.md", description: "All three moons new together" },
];

export async function loadCalendar(fallback) {
  try {
    const r = await fetch(SITE_BASE + "static/calendarium.json", { cache: "no-cache" });
    if (r.ok) { const j = await r.json(); setup(j.calendars ? j.calendars[0] : j); return true; }
  } catch (e) { }
  if (fallback) { setup(fallback); return true; }
  return false;
}
export function setup(cal) {
  CAL = cal;
  MONTHS = cal.static.months.filter(m => m.type === "month");
  YEAR_LEN = MONTHS.reduce((a, m) => a + m.length, 0);
}
export const calendarLoaded = () => !!CAL;
export const months = () => MONTHS.map(m => m.name);
/* The date the published (vault) calendar says it is. */
export const vaultDate = () => CAL && CAL.current ? { year: CAL.current.year, month: CAL.current.month, day: CAL.current.day } : null;

function daysFromYearOne(y) { if (y == 1) return 0; const yr = y >= 1 ? y : y + 1; return Math.abs(yr - 1) * YEAR_LEN; }
function monthDaysBefore(m) { let t = 0; for (let i = 0; i < m; i++) t += MONTHS[i].length; return t; }
export function daysBefore(d) { return daysFromYearOne(d.year) + monthDaysBefore(d.month) + d.day - 1; }
export function addDays(d, n) {
  let { year, month, day } = d; day += n;
  while (day > MONTHS[month].length) { day -= MONTHS[month].length; month++; if (month >= MONTHS.length) { month = 0; year++; } }
  while (day < 1) { month--; if (month < 0) { month = MONTHS.length - 1; year--; } day += MONTHS[month].length; }
  return { year, month, day };
}
export const same = (a, b) => !!(a && b && a.year === b.year && a.month === b.month && a.day === b.day);
export const diffDays = (a, b) => daysBefore(b) - daysBefore(a);
/* 2574-Calra-14, the way Jarod writes dates. */
export function fmtDate(d) { if (!d) return ""; const m = MONTHS[d.month]; return `${d.year}-${m ? m.name : d.month + 1}-${d.day}`; }

function inYearRange(yr, y) { if (yr == null) return true; if (typeof yr === "number") return yr === y; const [a, b] = yr; return (a == null || y >= a) && (b == null || y <= b); }
function moonWindow(moon, d, target, nights) {
  const c = Number(moon.cycle);
  const k = wrap(daysBefore(d) - Number(moon.offset || 0), c);
  let diff = k - c * target;
  if (diff >= c / 2) diff -= c;
  if (diff < -c / 2) diff += c;
  diff = Math.round(diff * 1e6) / 1e6;
  if (!(diff >= -nights / 2 && diff < nights / 2)) return 0;
  return Math.floor(diff + nights / 2) + 1; // which night of the event this is
}
const nightsFor = m => (MOON_NIGHTS[m.name] || { nights: 1 }).nights;

/* Everything on a day: holidays and history from the calendar, and the moon nights.
   Each: { name, note, description, night, of } (night/of only for multi-night events). */
export function eventsOn(d) {
  if (!CAL) return [];
  const out = [];
  for (const e of CAL.events || []) {
    const dt = e.date || {};
    if (dt.day != null && dt.day !== d.day) continue;
    if (dt.month != null && dt.month !== d.month) continue;
    if (!inYearRange(dt.year, d.year)) continue;
    out.push({ name: e.name, note: e.note || null, description: e.description || "" });
  }
  const moons = CAL.static.moons || [];
  if (moons.length) {
    for (const a of ALIGNMENTS) {
      const t = a.phase === "full" ? 0.5 : 0;
      if (moons.every(m => moonWindow(m, d, t, nightsFor(m)))) out.push({ name: a.name, note: a.note, description: a.description, rare: true });
    }
    for (const m of moons) {
      const cfg = MOON_NIGHTS[m.name]; if (!cfg) continue;
      const n = moonWindow(m, d, 0.5, cfg.nights);
      if (n) out.push({ name: cfg.name, note: cfg.note, description: `${m.name}'s full moon`, night: cfg.nights > 1 ? n : 0, of: cfg.nights });
    }
  }
  return out;
}
/* What's coming tomorrow, for the eve pop-up. Multi-night events only announce their first night. */
export function eveOf(d) { return eventsOn(addDays(d, 1)).filter(e => !e.night || e.night === 1); }

/* A link to a vault note on the published site, the way Quartz names its pages. */
export function noteUrl(path) {
  if (!path) return null;
  const s = path.replace(/\.md$/i, "").split("/").map(seg => seg.trim().toLowerCase().replace(/\s/g, "-").replace(/&/g, "-and-").replace(/%/g, "-percent").replace(/[?#]/g, "")).join("/");
  return SITE_BASE + encodeURI(s);
}
export function nightWord(n) { return ["", "first", "second", "third", "fourth", "fifth"][n] || n + "th"; }
