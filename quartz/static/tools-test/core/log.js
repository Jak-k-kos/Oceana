/* The shared log: one list for everything, sliced by page. */
import { store, setLogDecorator } from "./store.js";
import { isKeeper } from "./keeper.js";
import { esc, when } from "./util.js";
import { fmtDate } from "./date.js";

export const WHO_KEY = "oceana-tools-who";
export const who = () => { try { return localStorage.getItem(WHO_KEY) || ""; } catch (e) { return ""; } };
export function setWho(n) { try { localStorage.setItem(WHO_KEY, n); } catch (e) { } }

/* Every entry gets the campaign date, whoever is at this device, and whether the Keeper wrote it. */
setLogDecorator(e => Object.assign({ date: store.get("meta/date") || null, who: who(), byKeeper: isKeeper() }, e));

/* entry: { kind, text, place?, people?: [ids], person?, purse?, keeperOnly?, bad? } */
let LOG = {};
export function startLog(n = 600) { store.raw.onLast("log", n, v => { LOG = v || {}; for (const f of hooks) f(); }); }
const hooks = new Set();
export const onLog = f => { hooks.add(f); return () => hooks.delete(f); };
export function entries(filter = {}) {
  return Object.keys(LOG).sort().reverse().map(k => Object.assign({ key: k }, LOG[k])).filter(e => {
    if (e.keeperOnly && !isKeeper()) return false;
    if (filter.place && e.place !== filter.place) return false;
    if (filter.person && e.person !== filter.person && !(e.people || []).includes(filter.person)) return false;
    if (filter.purse && e.purse !== filter.purse && !(e.purses || []).includes(filter.purse)) return false;
    if (filter.kind && e.kind !== filter.kind) return false;
    if (filter.text && !String(e.text).toLowerCase().includes(filter.text.toLowerCase())) return false;
    return true;
  });
}
/* Grouped by campaign day, newest first. */
export function renderLog(list, { max = 200, del = false } = {}) {
  if (!list.length) return `<p class="note">Nothing written here yet.</p>`;
  let html = "", lastDay = null;
  for (const e of list.slice(0, max)) {
    const day = e.date ? fmtDate(e.date) : "";
    if (day !== lastDay) { html += `<div class="day">${esc(day || "Undated")}</div>`; lastDay = day; }
    html += `<p class="${e.bad ? "bad" : ""}">${esc(e.text)}<span class="tag"> &middot; ${esc(e.who ? e.who + ", " : "")}${esc(when(e.at))}</span>${del ? ` <button class="sm danger" data-dellog="${esc(e.key)}" title="Strike this line from the log">&times;</button>` : ""}</p>`;
  }
  return `<div class="log">${html}</div>`;
}
