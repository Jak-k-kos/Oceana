/* Dawn Breaks: one button, every place that wakes, one report.
   Modules hand the engine their steps through the registry:
     dawnPlace  (ctx, placeId)          run for each waking place, in module order
     dawnPerson (ctx, person, placeId)  run for each soul at a waking place
     dawnAfter  (ctx)                   run once after every place has woken
   A step reads with ctx.get(path) and writes with ctx.set(path, value); everything lands in one
   save at the end. It reports with ctx.line(text, {place, bad}) and asks for saves with
   ctx.save({ who, name, what, dc, onFail(ctx2) }), which the table marks pass or fail afterwards.
   A restore point is laid away first, so only the Keeper can roll a dawn back, date and all. */
import { register, registry } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, clone, toArr } from "../core/util.js";
import { say } from "../core/text.js";
import { ask, toast, tell, fitFrame, closeAll } from "../core/ui.js";
import { layAway } from "../core/backup.js";
import { addDays, fmtDate, eventsOn, eveOf, noteUrl, nightWord } from "../core/date.js";
import { isKeeper } from "../core/keeper.js";
import { places, peopleAt, personName, KIND_NAME } from "./people.js";

const PICK = "oceana-tools-dawn-pick";

function makeCtx(newDay) {
  // A working copy of everything: steps read from it and write to it, and every write is
  // also collected for the one save at the end.
  const W = store.get("") || {}, changes = {};
  const ks = p => p.split("/").filter(Boolean);
  const getIn = p => { let o = W; for (const k of ks(p)) { if (o == null || typeof o !== "object") return null; o = o[k]; } return o === undefined ? null : o; };
  const setIn = (p, v) => { const a = ks(p); let o = W; for (let i = 0; i < a.length - 1; i++) { if (typeof o[a[i]] !== "object" || o[a[i]] === null) o[a[i]] = {}; o = o[a[i]]; } if (v == null) delete o[a[a.length - 1]]; else o[a[a.length - 1]] = clone(v); };
  const ctx = {
    newDay, lines: [], saves: [], logs: [], after: [],
    date: clone(getIn("meta/date")),
    get(p) { return clone(getIn(p)); },
    set(p, v) { changes[p] = clone(v); setIn(p, v); },
    line(text, opt = {}) { ctx.lines.push(Object.assign({ text }, opt)); ctx.logs.push(Object.assign({ kind: "dawn", text }, opt)); },
    save(s) { ctx.saves.push(s); },
    changes,
  };
  return ctx;
}

export async function breakDawn(placeIds, newDay, form = {}) {
  if (!placeIds.length) return;
  await layAway("Before dawn broke" + (newDay ? "" : " (the calendar keeping its page)"));
  const ctx = makeCtx(newDay);
  ctx.form = form || {}; ctx.placeIds = placeIds;
  const names = placeIds.map(id => (store.get("places/" + id) || {}).name || id);
  if (newDay && ctx.date) { ctx.date = addDays(ctx.date, 1); ctx.set("meta/date", ctx.date); ctx.line(say("dawn.calendar", { date: fmtDate(ctx.date) })); }
  else ctx.line(say("dawn.noCalendar", { places: names.join(", ") }));
  for (const pid of placeIds) {
    for (const f of [...registry.dawnPlace].sort((a, b) => (a.order ?? 50) - (b.order ?? 50))) try { await f(ctx, pid); } catch (e) { console.error(e); ctx.line("A dawn step stumbled at " + (store.get("places/" + pid) || {}).name + ": " + e.message, { bad: true, place: pid }); }
    const ps = peopleAt(pid);
    for (const p of ps) for (const f of registry.dawnPerson) try { await f(ctx, p, pid); } catch (e) { console.error(e); }
    // Who slept, and who kept the watch.
    const unrested = ps.filter(p => p.rested === false).map(p => personName(p));
    if (unrested.length) ctx.line(say("dawn.unrested", { names: unrested.join(", ") }), { place: pid });
    for (const p of ps) if (p.rested === false) ctx.set("people/" + p.id + "/rested", true); // the tick resets for the next night
  }
  for (const f of registry.dawnAfter) try { await f(ctx); } catch (e) { console.error(e); }
  const marker = { at: Date.now(), places: placeIds, newDay, date: ctx.date || null };
  const dawns = toArr(store.get("meta/dawns")).concat([marker]).slice(-40);
  ctx.set("meta/dawns", dawns);
  for (const pid of placeIds) ctx.set("places/" + pid + "/lastDawn", ctx.date ? fmtDate(ctx.date) : marker.at);
  // The report shows the day's holidays itself, so this device doesn't also get the separate pop-up.
  if (ctx.date) try { localStorage.setItem("oceana-tools-holiday-" + fmtDate(ctx.date), "1"); } catch (e) { }
  await store.commit(ctx.changes, { undo: false, log: ctx.logs.map(l => Object.assign({ place: l.place || (placeIds.length === 1 ? placeIds[0] : null) }, l)) });
  store.clearUndo();
  if (ctx.form.quiet) { for (const f of ctx.after) try { f(); } catch (e) { console.error(e); } }
  else showReport(ctx, names);
  return ctx;
}

/* ---------------- The report ---------------- */
/* The day's lines, one section to a place (so it's plain which hold spoiled what), with what belongs
   to no place in particular first. */
function reportBody(ctx) {
  const line = l => `<p class="${l.bad ? "warn" : ""}">${esc(l.text)}</p>`;
  const loose = ctx.lines.filter(l => !l.place), by = {};
  for (const l of ctx.lines) if (l.place) (by[l.place] = by[l.place] || []).push(l);
  const order = (ctx.placeIds || []).filter(id => by[id]).concat(Object.keys(by).filter(id => !(ctx.placeIds || []).includes(id)));
  if (order.length < 2 && !loose.length) return `<div class="dsum">${ctx.lines.map(line).join("")}</div>`;
  return `<div class="dsum">${loose.map(line).join("")}</div>` + order.map(id => `<h3 class="sub3">${esc((store.get("places/" + id) || {}).name || "Elsewhere")}</h3><div class="dsum">${by[id].map(line).join("")}</div>`).join("");
}
function showReport(ctx, names) {
  const evs = ctx.newDay && ctx.date ? eventsOn(ctx.date) : [];
  const eve = ctx.newDay && ctx.date ? eveOf(ctx.date) : [];
  const saves = ctx.saves.map((s, i) => `<div class="drow"><div class="row" style="justify-content:space-between"><span>${esc(s.name)}: ${esc(s.what)}${s.dc ? `, DC ${esc(s.dc)}` : ""}</span><label class="inline"><input type="checkbox" name="fail${i}"> failed</label></div></div>`).join("");
  ask(`<h2>Dawn Breaks</h2><p class="sub">${esc(names.join(", "))}${ctx.date ? " &middot; " + esc(fmtDate(ctx.date)) : ""}</p>
    ${evs.length ? `<div class="block">${evs.map(e => `<p><b>${e.note ? `<a href="${noteUrl(e.note)}" target="_top">${esc(e.name)}</a>` : esc(e.name)}</b>${e.night ? ` (the ${nightWord(e.night)} night of ${e.of})` : ""}${e.description ? ` <span class="note">${esc(e.description)}</span>` : ""}</p>`).join("")}</div>` : ""}
    ${reportBody(ctx)}
    ${saves ? `<h3 class="sub3">Saves Owed</h3><p class="note">Roll these at the table, then tick any that failed.</p><div class="dlist">${saves}</div>` : ""}`,
    async fd => {
      const failed = ctx.saves.filter((s, i) => fd.get("fail" + i));
      if (failed.length) {
        const c2 = makeCtx(false);
        for (const s of failed) try { s.onFail && s.onFail(c2); } catch (e) { console.error(e); }
        await store.commit(c2.changes, { undo: false, log: [{ kind: "dawn", text: say("dawn.tableFailed", { who: failed.map(s => `${s.name} (${s.what})`).join(", ") }), bad: true }].concat(c2.logs) });
      }
      for (const f of ctx.after) try { f(); } catch (e) { console.error(e); }
    }, ctx.saves.length ? "Marked" : "Aye", { noCancel: true, wide: true });
}

/* ---------------- The dialog ----------------
   state.pick: the places ticked; state.cal: the calendar tick; state.form: whatever the modules'
   lines under each place hold (the Larder's "feed first", fuel, and the saves marked at the table). */
export function dawnDialog(preselect, state) {
  const ps = places();
  if (!ps.length) return toast("There's nowhere on the register to wake yet.");
  if (!state) {
    let pick = preselect ? [preselect] : []; if (!pick.length) try { pick = JSON.parse(localStorage.getItem(PICK) || "[]"); } catch (e) { }
    state = { pick, cal: true, form: {} };
  }
  const d = store.get("meta/date");
  const extra = pid => registry.dawnPick.map(h => { try { return h.html(pid, state) || ""; } catch (e) { console.error(e); return ""; } }).join("");
  const rows = ps.map(p => `<div class="drow"><label class="inline choice dhead"><input type="checkbox" name="p" value="${esc(p.id)}" ${state.pick.includes(p.id) ? "checked" : ""}> ${esc(p.name)} <span class="tag">${KIND_NAME[p.kind] || ""}${p.lastDawn ? " &middot; last dawn " + esc(p.lastDawn) : ""}${peopleAt(p.id).length ? " &middot; " + peopleAt(p.id).length + " aboard" : ""}</span></label>${(x => x ? `<details class="dawnx" data-open="${esc(p.id)}" ${(state.open || {})[p.id] ?? /class="mk/.test(x) ? "open" : ""}><summary>The morning's choices, already filled in from the rules</summary>${x}</details>` : "")(extra(p.id))}</div>`).join("");
  const read = form => { state.pick = [...form.querySelectorAll("input[name=p]")].filter(x => x.checked).map(x => x.value); state.cal = !!form.querySelector("input[name=cal]")?.checked; for (const x of form.querySelectorAll("[data-dawn]")) state.form[x.name] = x.type === "checkbox" ? x.checked : x.value; };
  const reopen = form => { read(form); closeAll(); dawnDialog(null, state); };
  const h = ask(`<h2>Dawn Breaks</h2><p class="sub">Which places wake? Those picked together share the same morning.</p>
    ${registry.dawnPick.map(x => x.top ? x.top(state) : "").join("")}
    <div class="row"><button type="submit" class="sm" value="x-all">Everything</button><button type="submit" class="sm" value="x-none">Nothing</button></div>
    <div class="dlist">${rows}</div>
    <label class="inline"><input type="checkbox" name="cal" ${state.cal ? "checked" : ""}> A new day on the calendar${d ? ` (${esc(fmtDate(d))} becomes ${esc(fmtDate(addDays(d, 1)))})` : ""}</label>
    <p class="note">Untick the calendar to catch up a place nobody's at without moving the date. A restore point is laid away first.</p>`,
    async fd => {
      const ids = state.pick; if (!ids.length) return toast("Pick at least one place to wake.");
      try { localStorage.setItem(PICK, JSON.stringify(ids)); } catch (e) { }
      for (const x of registry.dawnPick) if (x.confirm && !(await x.confirm(ids, state, () => dawnDialog(null, state)))) return;
      await breakDawn(ids, state.cal, state.form);
    }, "Let the sun rise", { wide: true });
  const form = h.pop;
  form.addEventListener("click", ev => { const b = ev.target.closest("button[value=x-all],button[value=x-none]"); if (!b) return; ev.preventDefault(); form.querySelectorAll("input[name=p]").forEach(x => x.checked = b.value === "x-all"); }, true);
  form.querySelector("button.primary").addEventListener("click", () => read(form), true);
  form.querySelectorAll("details.dawnx").forEach(dt => dt.addEventListener("toggle", () => { state.open = state.open || {}; state.open[dt.dataset.open] = dt.open; }));
  for (const x of registry.dawnPick) if (x.wire) try { x.wire(form, state, () => reopen(form)); } catch (e) { console.error(e); }
  return h;
}

function dawnPage(arg, el) {
  const d = store.get("meta/date"), dawns = toArr(store.get("meta/dawns")).slice().reverse();
  el.innerHTML = `<div class="card"><h2>Dawn</h2><p class="sub">It is ${esc(d ? fmtDate(d) : "an unknown day")}.</p>
    <div class="row"><button class="primary" id="dawnGo">Dawn Breaks</button></div>
    <h3 class="sub3">Recent Dawns</h3><div class="dlist">${dawns.slice(0, 12).map(m => `<div class="drow"><span>${esc(m.date ? fmtDate(m.date) : "")}</span> <span class="tag">${esc(m.places.map(id => (store.get("places/" + id) || {}).name || id).join(", "))}${m.newDay ? "" : " (calendar kept its page)"}</span></div>`).join("") || `<p class="note">No dawns yet.</p>`}</div>
    ${isKeeper() ? `<p class="note">To roll a dawn back, open the restore point laid away "Before dawn broke" in the Keeper's Cabin. The date goes back with it.</p>` : ""}</div>`;
  $("dawnGo").onclick = () => dawnDialog();
}

register({
  id: "dawn",
  home: [{ label: "Dawn Breaks", route: "dawn", note: "A new day for the places you pick", order: 10 }],
  routes: { dawn: dawnPage },
});
