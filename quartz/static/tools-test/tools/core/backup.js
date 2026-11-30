/* Restore points, export and restore.
   Restore points live in backups/ (the Keeper's Chest). Export downloads a file anyone can keep;
   Restore (Keeper only) puts a file back. A single place travels as a Message in a Bottle:
   the place and everything that belongs to it (its people, chest, flows), gathered by the
   modules through registry.placeParts. */
import { store } from "./store.js";
import { DB } from "./db.js";
import { clone } from "./util.js";
import { DATA_VERSION } from "../config.js";
import { registry } from "./registry.js";
import { say, hasWords } from "./text.js";

export async function layAway(reason, { hand = false } = {}) {
  const data = store.get("") || {};
  if (!Object.keys(data).length) return null;
  const at = Date.now();
  await DB.set("backups/" + at, { at, reason, hand, version: DATA_VERSION, date: data.meta && data.meta.date || null, data });
  return at;
}
export async function listBackups() { const b = await DB.get("backups") || {}; return Object.keys(b).sort().reverse().map(k => ({ key: k, at: b[k].at, reason: b[k].reason, hand: !!b[k].hand, date: b[k].date })); }
/* Keep only the newest n automatic restore points; hand-laid ones are never thinned. */
export async function thinBackups(n = 30) {
  const b = await DB.get("backups") || {};
  const auto = Object.keys(b).filter(k => !b[k].hand).sort().reverse();
  const u = {}; for (const k of auto.slice(n)) u["backups/" + k] = null;
  if (Object.keys(u).length) await DB.update(u);
}
export async function restoreBackup(key) {
  const b = await DB.get("backups/" + key); if (!b) throw new Error("That restore point is gone.");
  await layAway("Before a restore point was opened");
  await DB.set("data", b.data);
  store.clearUndo();
  // the log is history and stays; this line marks where the ledger turned back
  const text = hasWords("restore.opened") ? say("restore.opened", { reason: b.reason || "laid away" }) : `The ledger turns back to a restore point (${b.reason || "laid away"}).`;
  await store.raw.push("log", { at: Date.now(), kind: "restore", text, byKeeper: true });
}

/* ---------------- Export and Restore by file ---------------- */
function download(name, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 1)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
export function exportAll() { download(`oceana-tools-${stamp()}.json`, { kind: "all", version: DATA_VERSION, at: Date.now(), data: store.get("") || {} }); }
/* Everything belonging to one place. */
export function bottleOf(placeId) {
  const paths = new Set(["places/" + placeId]);
  for (const f of registry.placeParts) for (const p of f(placeId)) paths.add(p);
  const parts = {}; for (const p of paths) { const v = store.get(p); if (v != null) parts[p] = v; }
  return { kind: "bottle", version: DATA_VERSION, at: Date.now(), place: placeId, parts };
}
export function exportPlace(placeId, name) { download(`bottle-${(name || placeId).replace(/[^a-z0-9]+/gi, "-")}-${stamp()}.json`, bottleOf(placeId)); }
export async function restoreFile(obj) {
  if (!obj || !obj.kind) throw new Error("That isn't a file from the tools.");
  await layAway(obj.kind === "bottle" ? "Before a bottle was uncorked" : "Before a file was restored");
  if (obj.kind === "all") { await DB.set("data", clone(obj.data)); store.clearUndo(); return; }
  if (obj.kind === "bottle") {
    // Whatever belongs to the place now but isn't in the bottle goes; the bottle's contents come back.
    const now = bottleOf(obj.place), u = {};
    for (const p in now.parts) u[p] = null;
    for (const p in obj.parts) u[p] = obj.parts[p];
    await store.commit(u, { undo: false, log: { kind: "bottle", text: "A bottle was uncorked, and the place stands as it was.", place: obj.place } });
    store.clearUndo();
  }
}
