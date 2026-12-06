/* Starting the tools: load the words, rules and calendar, reach the ledger, and show a page. */
import { $, esc, when } from "./util.js";
import { loadWords, loadRules, loadCrew, say } from "./text.js";
import { connect, DB } from "./db.js";
import { store } from "./store.js";
import { followTheme, startFrameFitting, fitFrame, ask, tell, toast, confirmBox, confirmTwice, resolveConflict, snark, EMBEDDED } from "./ui.js";
import { startKeeper, isKeeper, keeperKnown, onKeeper, keeperButton, keeperButtonText } from "./keeper.js";
import { startLog, onLog, entries, renderLog, who, setWho } from "./log.js";
import { loadCalendar, calendarLoaded, fmtDate, eventsOn, eveOf, vaultDate, same, diffDays, months, noteUrl, nightWord } from "./date.js";
import { registry } from "./registry.js";
import { layAway, listBackups, restoreBackup, exportAll, restoreFile } from "./backup.js";
import { DATA_VERSION, TEST_COPY, ROOT, TOOLS_VERSION } from "../config.js";

const here = new URL(".", import.meta.url);
async function text(name) { try { const r = await fetch(new URL("../" + name, here), { cache: "no-cache" }); return r.ok ? await r.text() : ""; } catch (e) { return ""; } }

let ROUTE = { name: "home", arg: null };
export const route = () => ROUTE;
export function go(name, arg) { location.hash = "#/" + name + (arg ? "/" + encodeURIComponent(arg) : ""); }
function readRoute() {
  const q = new URLSearchParams(location.search);
  const h = location.hash.replace(/^#\/?/, "").split("/");
  if (h[0]) return { name: h[0], arg: h[1] ? decodeURIComponent(h[1]) : null };
  if (q.get("pc")) return { name: "sheet", arg: q.get("pc") };
  if (q.get("card")) return { name: "card", arg: q.get("card") };
  if (q.get("place")) return { name: "place", arg: q.get("place") };
  try { const t = localStorage.getItem("oceana-tools-tab"); if (t) { const [n, a] = t.split("|"); return { name: n, arg: a || null }; } } catch (e) { }
  return { name: "home", arg: null };
}

/* ---------------- Header ---------------- */
function renderHeader() {
  const d = store.get("meta/date");
  $("liveDate").textContent = d ? fmtDate(d) : "";
  const u = store.canUndo();
  $("undoBtn").hidden = !u; $("undoBtn").title = u ? "Undo " + u : "";
  const kb = keeperButtonText(); $("keeperBtn").hidden = !kb; $("keeperBtn").textContent = kb;
  $("keeperLink").hidden = !isKeeper();
  $("whoBtn").textContent = who() ? who() : "Who's here?";
  $("testTag").hidden = !(TEST_COPY || DB.local);
  $("testTag").textContent = DB.local ? "This device only" : "Test copy";
}
function setStatus(online, pending) {
  const s = $("status");
  if (DB.local) { s.textContent = "On this device"; s.className = "status"; return; }
  s.textContent = online ? (pending ? `Sending ${pending}...` : "Live") : (pending ? `Offline: ${pending} waiting` : "Offline");
  s.className = "status " + (online ? "live" : "off");
}

/* ---------------- Pages ---------------- */
export function render() {
  ROUTE = readRoute();
  try { localStorage.setItem("oceana-tools-tab", ROUTE.name + "|" + (ROUTE.arg || "")); } catch (e) { }
  renderHeader();
  const el = $("main");
  const page = registry.routes[ROUTE.name] || CORE_ROUTES[ROUTE.name] || CORE_ROUTES.home;
  try { page(ROUTE.arg, el); } catch (e) { console.error(e); el.innerHTML = `<div class="card"><p class="warn">This page tripped over something. ${esc(e.message)}</p></div>`; }
  fitFrame();
}
const CORE_ROUTES = {
  home(arg, el) {
    el.innerHTML = `<div class="card"><h2>Welcome Aboard</h2><p class="sub">Choose where to go.</p><div class="homegrid">${registry.home.filter(h => !h.keeper || isKeeper()).map(h => `<button class="homebtn" data-go="${esc(h.route)}">${esc(h.label)}${h.note ? `<span>${esc(h.note)}</span>` : ""}</button>`).join("")}
      <button class="homebtn" data-go="log">The Full Log<span>Everything, from every deck</span></button></div></div>`;
    el.querySelectorAll("[data-go]").forEach(b => b.onclick = () => go(b.dataset.go));
  },
  log(arg, el) {
    const f = { text: (window.__logFilter || {}).text || "" };
    el.innerHTML = `<div class="card"><div class="titlerow"><h2>The Full Log</h2><input type="text" id="logFind" placeholder="Search the log" value="${esc(f.text)}"></div><div id="logBody"></div></div>`;
    const keeper = isKeeper();
    const draw = () => {
      const list = entries({ text: $("logFind").value });
      $("logBody").innerHTML = renderLog(list, { max: 400, del: keeper }) + (keeper ? `<div class="row keeperrow"><button class="danger" id="logShown">Strike what's shown${$("logFind").value ? " (" + list.length + ")" : ""}</button><button class="danger" id="logAll">Clear the whole log...</button></div><p class="mini">Struck lines are gone for good. Clearing the whole log saves a copy to this device first.</p>` : "");
      if (keeper) {
        $("logBody").querySelectorAll("[data-dellog]").forEach(b => b.onclick = () => store.raw.update({ ["log/" + b.dataset.dellog]: null }));
        $("logShown").onclick = () => { if (!$("logFind").value) return toast("Search for something first; to clear everything, use Clear the whole log."); confirmBox("Strike These?", `${list.length} line${list.length === 1 ? "" : "s"} matching "${esc($("logFind").value)}" leave the log for good.`, "Strike them", () => store.raw.update(Object.fromEntries(list.map(e => ["log/" + e.key, null])))); };
        $("logAll").onclick = () => confirmTwice("Clear the Whole Log?", "Every line in the log goes, for everyone. A copy is saved to this device first.", "Clear it", async () => {
          const all = (await store.raw.get("log")) || {};
          const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(all, null, 1)], { type: "application/json" })); a.download = "oceana-log-" + new Date().toISOString().slice(0, 10) + ".json"; a.click();
          const keys = Object.keys(all); for (let i = 0; i < keys.length; i += 500) await store.raw.update(Object.fromEntries(keys.slice(i, i + 500).map(k => ["log/" + k, null])));
          toast("The log is clear. A copy was saved to this device.");
        });
      }
      fitFrame();
    };
    $("logFind").oninput = () => { window.__logFilter = { text: $("logFind").value }; draw(); };
    draw();
  },
  keeper(arg, el) {
    if (!isKeeper() && !keeperKnown()) { el.innerHTML = `<div class="card"><p class="note">Checking who's at the helm...</p></div>`; return; }
    if (!isKeeper()) { snark("chest", "Hands Off the Chest!"); return CORE_ROUTES.home(null, el); }
    const tab = arg === "chest" ? "chest" : "screen";
    const tabs = `<div class="row cabintabs"><button class="sm ${tab === "screen" ? "primary-sm" : ""}" data-cab="screen">The Screen</button><button class="sm ${tab === "chest" ? "primary-sm" : ""}" data-cab="chest">Date and Restore Points</button></div>`;
    if (tab === "screen") {
      if (!el.querySelector(".screen")) el.innerHTML = tabs + `<div id="screenHere"><div class="card"><p class="note">Setting up the screen...</p></div></div>`;
      el.querySelectorAll("[data-cab]").forEach(b => b.onclick = () => go("keeper", b.dataset.cab));
      import("../modules/screen.js").then(S => { const h = $("screenHere") || el; S.screenPage(h); fitFrame(); }).catch(e => { console.error(e); const h = $("screenHere"); if (h) h.innerHTML = `<div class="card"><p class="warn">The screen couldn't be set up: ${esc(e.message)}</p></div>`; });
      return;
    }
    const d = store.get("meta/date"), v = vaultDate();
    el.innerHTML = tabs + `<div class="card"><h2>The Keeper's Cabin</h2>
      <h3 class="sub3">The Date</h3>
      <p>The live date is <b>${esc(d ? fmtDate(d) : "not set")}</b>. ${v ? `The vault's calendar says <b>${esc(fmtDate(v))}</b>.` : ""}</p>
      ${d && v && !same(d, v) ? `<p class="warn">The vault's calendar is ${Math.abs(diffDays(v, d))} day${Math.abs(diffDays(v, d)) === 1 ? "" : "s"} ${diffDays(v, d) > 0 ? "behind" : "ahead"}. Update Calendarium when it suits you.</p>` : ""}
      <div class="row"><button id="setDate">Set the date</button></div>
      <h3 class="sub3">Restore Points</h3><div class="row"><button id="layAway">Lay Away Now</button><button id="exportAll">Export everything</button><button id="restoreFile">Restore from a file</button></div>
      <div id="chest" class="dlist"><p class="note">Opening the chest...</p></div></div>`;
    el.querySelectorAll("[data-cab]").forEach(b => b.onclick = () => go("keeper", b.dataset.cab));
    $("setDate").onclick = setDateDialog;
    $("layAway").onclick = async () => { await layAway("Laid away", { hand: true }); toast("Laid away safe in the Keeper's Chest."); render(); };
    $("exportAll").onclick = exportAll;
    $("restoreFile").onclick = pickRestoreFile;
    listBackups().then(list => {
      if (!$("chest")) return;   // the page was left before the chest opened
      $("chest").innerHTML = list.length ? list.slice(0, 60).map(b => `<div class="drow"><div class="dhead">${esc(b.reason)}${b.hand ? ' <span class="testtag">by hand</span>' : ""}</div><div class="row"><span class="tag">${esc(when(b.at))}${b.date ? " &middot; " + esc(fmtDate(b.date)) : ""}</span><button class="sm" data-k="${b.key}">Open this one</button></div></div>`).join("") : `<p class="note">The chest is empty.</p>`;
      $("chest").querySelectorAll("[data-k]").forEach(btn => btn.onclick = () => confirmBox("Open This Restore Point?", "Everything goes back to how it stood then. What stands now is laid away first, so this can be undone the same way.", "Open it", async () => { await restoreBackup(btn.dataset.k); toast("Restored."); }));
      fitFrame();
    }).catch(() => { if ($("chest")) $("chest").innerHTML = `<p class="warn">The chest could not be opened.</p>`; });
  },
};
export function setDateDialog() {
  const d = store.get("meta/date") || vaultDate() || { year: 2574, month: 0, day: 1 };
  ask(`<h2>Set the Date</h2><div class="grid"><label>Year</label><input type="number" name="y" value="${d.year}"><label>Month</label><select name="m">${months().map((m, i) => `<option value="${i}" ${i === d.month ? "selected" : ""}>${esc(m)}</option>`).join("")}</select><label>Day</label><input type="number" name="d" min="1" max="25" value="${d.day}"></div>`,
    async fd => {
      const nd = { year: +fd.get("y"), month: +fd.get("m"), day: Math.max(1, +fd.get("d")) };
      await store.commit({ "meta/date": nd }, { label: "setting the date", log: { kind: "date", text: say("date.set", { date: fmtDate(nd) }) } });
    }, "Set it");
}
function pickRestoreFile() {
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".json,application/json";
  inp.onchange = async () => {
    try { const obj = JSON.parse(await inp.files[0].text()); confirmBox("Restore From This File?", obj.kind === "bottle" ? "The place in this bottle goes back to how it stood. What stands now is laid away first." : "Everything goes back to how it stood in this file. What stands now is laid away first.", "Restore it", async () => { await restoreFile(obj); toast("Restored."); }); }
    catch (e) { toast("That file couldn't be read."); }
  };
  inp.click();
}

/* ---------------- Holidays: the eve and the day, once per device ---------------- */
function holidayCheck() {
  const d = store.get("meta/date"); if (!d || !calendarLoaded()) return;
  const key = "oceana-tools-holiday-" + fmtDate(d);
  try { if (localStorage.getItem(key)) return; } catch (e) { }
  const today = eventsOn(d), eve = eveOf(d);
  if (!today.length && !eve.length) return;
  try { localStorage.setItem(key, "1"); } catch (e) { }
  const line = e => `<p><b>${e.note ? `<a href="${noteUrl(e.note)}" target="_top">${esc(e.name)}</a>` : esc(e.name)}</b>${e.night ? ` (the ${nightWord(e.night)} night of ${e.of})` : ""}${e.description ? `<br><span class="note">${esc(e.description)}</span>` : ""}</p>`;
  tell(today.length ? "This Day" : "Tonight Is an Eve",
    (today.length ? `<p class="sub">${esc(fmtDate(d))}</p>${today.map(line).join("")}` : "") +
    (eve.length ? `<h3 class="sub3">Tomorrow</h3>${eve.map(e => line(Object.assign({}, e, { name: "The Eve of " + e.name.replace(/^The /, "the ") }))).join("")}` : ""));
}

/* ---------------- Who is at this device ---------------- */
function whoDialog() {
  ask(`<h2>Who's Here?</h2><p class="sub">Your name goes beside what you do in the log. It's remembered on this device.</p><div class="grid"><label>Name</label><input type="text" name="n" value="${esc(who())}"></div>`, fd => { setWho(String(fd.get("n") || "").trim()); renderHeader(); }, "That's me");
}

/* ---------------- Start ---------------- */
/* A newer update on the site: a banner asks to reload, so no one keeps running the old tools. */
function watchVersion() {
  const check = async () => {
    try {
      const t = await (await fetch(new URL("../config.js", import.meta.url).href + "?v=" + Date.now(), { cache: "no-store" })).text();
      const m = t.match(/TOOLS_VERSION\s*=\s*(\d+)/); if (!m || +m[1] <= TOOLS_VERSION || document.getElementById("newVer")) return;
      const d = document.createElement("div"); d.id = "newVer"; d.className = "newver"; d.innerHTML = `A new version of the tools is out. <button class="sm primary-sm">Tap to reload</button>`;
      d.querySelector("button").onclick = () => location.reload(); document.body.prepend(d);
    } catch (e) { }
  };
  setInterval(check, 5 * 60 * 1000); document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
}
export async function boot(loadFeatures) {
  watchVersion();
  followTheme(); startFrameFitting();
  const [w, r, c] = await Promise.all([text("words.txt"), text("rules.txt"), text("crew.txt")]);
  loadWords(w); loadRules(r); loadCrew(c);
  await loadCalendar();
  const live = await connect();
  store.onConflict((op, clashes) => resolveConflict(op, clashes));
  store.onStatus(setStatus);
  setStatus(true, 0);
  await loadFeatures();
  store.start(); startKeeper(); startLog();
  onKeeper(() => render());
  let logT = 0; onLog(() => { clearTimeout(logT); logT = setTimeout(render, 60); }); // every page shows its slice of the log
  $("undoBtn").onclick = async () => { const res = await store.undo(); toast(res.ok ? "Undone: " + res.label + "." : res.why === "moved" ? "That has changed since, by another hand or a dawn, so it can no longer be undone." : "Nothing left to unmake."); };
  $("keeperBtn").onclick = keeperButton;
  $("keeperLink").onclick = () => go("keeper");
  $("homeBtn").onclick = () => go("home");
  $("logBtn").onclick = () => go("log");
  $("dawnTop").onclick = async () => { const D = await import("../modules/dawn.js"); D.dawnDialog(); };
  $("whoBtn").onclick = whoDialog;
  addEventListener("hashchange", render);
  let first = true, lastDate = null;
  store.subscribe(async data => {
    if (first) { first = false; await upgrade(data); for (const f of registry.start) try { f(); } catch (e) { console.error(e); } }
    const d = data.meta && data.meta.date;
    if (!d && calendarLoaded() && vaultDate()) { await store.commit({ "meta/date": vaultDate() }, { undo: false }); return; }
    if (d && (!lastDate || !same(d, lastDate))) { lastDate = d; holidayCheck(); }
    render();
  });
  if (!live && !DB.local) setStatus(false, 0);
}
async function upgrade(data) {
  const v = data.meta && data.meta.version || 0, u = {};
  // Tidy: an upgrade once wrote whole collections as if each were one record, which left a "_rev" at
  // the top of every collection. Those go (they were never records).
  for (const k in data || {}) if (k !== "meta" && data[k] && typeof data[k] === "object" && "_rev" in data[k]) u[k + "/_rev"] = null;
  if (v < DATA_VERSION) {
    const was = JSON.parse(JSON.stringify(data || {}));
    let d = JSON.parse(JSON.stringify(data || {}));
    for (const m of registry.migrate) d = m(d, v) || d;
    // Write back only the records that changed, each as its own record
    for (const k in d) {
      if (k === "meta" || !d[k] || typeof d[k] !== "object") continue;
      const a = was[k] || {};
      for (const id in d[k]) if (id[0] !== "_" && JSON.stringify(d[k][id]) !== JSON.stringify(a[id])) u[k + "/" + id] = d[k][id];
      for (const id in a) if (id[0] !== "_" && !(id in d[k])) u[k + "/" + id] = null;
    }
    u["meta/version"] = DATA_VERSION;
  }
  // A device the ledger won't let tidy (a player's, say) leaves it to the Keeper's, without a word
  if (Object.keys(u).length) try { await store.commit(u, { undo: false }); } catch (e) { console.warn("[tools] tidy left for the Keeper", e); }
}
export { ROOT };

/* Anything that fails without being caught is said out loud, so a refused save is never silent.
   A refusal by the ledger's rules says which corner refused it. */
let lastFail = 0;
function sayFailure(err) {
  const msg = String((err && (err.message || err.code)) || err || "");
  if (!msg || Date.now() - lastFail < 1500) return; lastFail = Date.now();
  const denied = /permission[_ ]denied/i.test(msg);
  tell(denied ? "The Ledger Refused That" : "Something Went Wrong", `<p class="sub">${denied
    ? "Firebase's rules turned that save away, so nothing was kept. Check that the tools' rules (the \"tools\" block) are published in the Firebase console, then sign in again as the Keeper if you were."
    : "That didn't finish, so it may not have been kept."}</p><p class="mini">${esc(msg)}</p>`);
}
window.addEventListener("unhandledrejection", e => { console.error(e.reason); sayFailure(e.reason); });
window.addEventListener("error", e => { if (e.error) sayFailure(e.error); });
/* A box the browser won't accept stops a form without a word if it sits out of sight:
   bring it into view and say which one. */
document.addEventListener("invalid", e => {
  const el = e.target; if (!el || !el.scrollIntoView) return;
  if (Date.now() - lastFail < 800) return; lastFail = Date.now();
  el.scrollIntoView({ block: "center" });
  const lab = (el.closest("label") || {}).textContent || el.name || "a box";
  toast(`Check ${String(lab).trim().slice(0, 60)}: ${el.validationMessage}`);
}, true);
