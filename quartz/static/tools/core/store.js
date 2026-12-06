/* The shared state and every change made to it.
   All live campaign state sits under data/ in the ledger. Each record (data/<collection>/<id>)
   carries a _rev counter that goes up with every change, which is how a device that was
   offline can tell whether someone else changed the same record while it was away.

   commit() is the one way anything changes: it writes every path at once, keeps an undo
   record, and can write a log line. */
import { say } from "./text.js";
import { DB } from "./db.js";
import { clone, canon, toArr } from "./util.js";
import { LOCAL_KEY } from "../config.js";

const QKEY = LOCAL_KEY + "-queue";
let CACHE = {}, ONLINE = true, READY = false;
let QUEUE = [];
try { QUEUE = JSON.parse(localStorage.getItem(QKEY) || "[]") || []; } catch (e) { QUEUE = []; }
const saveQueue = () => { try { localStorage.setItem(QKEY, JSON.stringify(QUEUE)); } catch (e) { } };
const HIST = [];
const listeners = new Set();
let conflictResolver = async () => "mine";
let statusHook = () => { };

const ks = p => String(p).split("/").filter(Boolean);
function getIn(tree, p) { let o = tree; for (const k of ks(p)) { if (o == null || typeof o !== "object") return null; o = o[k]; } return o === undefined ? null : o; }
function setIn(tree, p, v) {
  const a = ks(p); let o = tree;
  for (let i = 0; i < a.length - 1; i++) { if (typeof o[a[i]] !== "object" || o[a[i]] === null) o[a[i]] = {}; o = o[a[i]]; }
  if (v == null) delete o[a[a.length - 1]]; else o[a[a.length - 1]] = clone(v);
}
const recordOf = p => ks(p).slice(0, 2).join("/");

/* What everyone sees: the ledger, with anything this device changed while offline laid on top. */
let MERGED = {};
function remerge() {
  MERGED = clone(CACHE) || {};
  for (const op of QUEUE) for (const p in op.changes) setIn(MERGED, p, op.changes[p]);
}
function emit() { remerge(); for (const f of listeners) { try { f(MERGED); } catch (e) { console.error(e); } } }

export const store = {
  get ready() { return READY; },
  get online() { return ONLINE; },
  get pending() { return QUEUE.length; },
  /* Read a value (a copy, safe to change). */
  get(p) { return clone(getIn(MERGED, p)); },
  /* Every record in a collection, each with its id as .id */
  // Every record in a collection (never the bookkeeping, like a stray "_rev" at the collection's top)
  all(coll) { const box = getIn(MERGED, coll) || {}; return Object.keys(box).filter(k => box[k] != null && k[0] !== "_").map(k => Object.assign(clone(box[k]), { id: k })); },
  subscribe(f) { listeners.add(f); if (READY) f(MERGED); return () => listeners.delete(f); },
  onConflict(f) { conflictResolver = f; },
  onStatus(f) { statusHook = f; },

  start() {
    DB.on("data", v => { CACHE = v || {}; READY = true; emit(); }, e => window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: e })));
    DB.connected(on => {
      const was = ONLINE; ONLINE = !!on; statusHook(ONLINE, QUEUE.length);
      if (ONLINE && !was) flushQueue();
      if (ONLINE && QUEUE.length) flushQueue();
    });
  },

  /* changes: { "places/abc/name": "Santa Curla", "people/p9": null, ... } (paths under data/)
     opts.log: a log entry (see log.js), or a list of them
     opts.label: what the undo button will say
     opts.undo: false to leave it out of the undo history */
  async commit(changes, opts = {}) {
    const before = {}, recs = new Set();
    for (const p in changes) { before[p] = clone(getIn(MERGED, p)); recs.add(recordOf(p)); }
    const full = Object.assign({}, changes), baseRevs = {};
    for (const r of [...recs]) {
      const cur = getIn(MERGED, r);
      // Only records that are boxes carry a rev (a plain value like a number has nowhere to keep one).
      const deeper = Object.keys(changes).some(p => p.startsWith(r + "/"));
      const isObj = r in changes ? (changes[r] != null && typeof changes[r] === "object") : (deeper ? (cur == null || typeof cur === "object") : false);
      if (!isObj || r.startsWith("meta/") || r === "meta") { recs.delete(r); continue; } // settings carry no rev
      baseRevs[r] = cur && cur._rev || 0;
      if (!(r in changes)) full[r + "/_rev"] = baseRevs[r] + 1;
    }
    // A whole record written at once carries its rev inside it.
    for (const r of recs) if (r in full && full[r] != null && typeof full[r] === "object") { full[r] = Object.assign({}, full[r], { _rev: baseRevs[r] + 1 }); delete full[r + "/_rev"]; }
    const op = { at: Date.now(), changes: full, baseRevs, log: opts.log ? [].concat(opts.log) : [] };
    if (ONLINE && !QUEUE.length) {
      await DB.update(prefix(full));
      for (const l of op.log) await writeLog(l);
    } else {
      QUEUE.push(op); saveQueue(); emit(); statusHook(ONLINE, QUEUE.length);
    }
    if (opts.undo !== false) { HIST.push({ label: opts.label || "the last change", before, after: clone(changes) }); if (HIST.length > 40) HIST.shift(); }
    return true;
  },

  canUndo() { return HIST.length ? HIST[HIST.length - 1].label : null; },
  /* Undo puts things back only if nobody has touched them since. */
  async undo() {
    const h = HIST[HIST.length - 1];
    if (!h) return { ok: false, why: "none" };
    for (const p in h.after) if (canon(getIn(MERGED, p)) !== canon(h.after[p])) { HIST.length = 0; return { ok: false, why: "moved" }; }
    HIST.pop();
    await store.commit(h.before, { undo: false, log: { kind: "undo", text: say("undo.done", { what: h.label }) } });
    return { ok: true, label: h.label };
  },
  clearUndo() { HIST.length = 0; },

  /* Straight writes outside data/ (log, backups, settings kept elsewhere). */
  raw: { get: p => DB.get(p), set: (p, v) => DB.set(p, v), update: o => DB.update(o), push: (p, v) => DB.push(p, v), on: (p, f) => DB.on(p, f), onLast: (p, n, f) => DB.onLast(p, n, f) },
};

function prefix(changes) { const o = {}; for (const p in changes) o["data/" + p] = changes[p]; return o; }

/* ---------------- The log ---------------- */
let logDecorate = e => e;
export function setLogDecorator(f) { logDecorate = f; }
async function writeLog(entry) { try { await DB.push("log", logDecorate(Object.assign({ at: Date.now() }, entry))); } catch (e) { console.error(e); } }
export const writeLogEntry = writeLog;

/* ---------------- Coming back online ---------------- */
let flushing = false;
async function flushQueue() {
  if (flushing || !QUEUE.length) return;
  flushing = true;
  try {
    while (QUEUE.length && ONLINE) {
      const op = QUEUE[0];
      const clashes = [];
      for (const r in op.baseRevs) {
        const now = await DB.get("data/" + r);
        const rev = now && now._rev || 0;
        if (rev !== op.baseRevs[r]) clashes.push({ record: r, theirs: now, mine: mineFor(op, r, now) });
      }
      let choice = "mine";
      if (clashes.length) choice = await conflictResolver(op, clashes);
      if (choice === "mine") {
        const fixed = Object.assign({}, op.changes);
        for (const c of clashes) { const rev = (c.theirs && c.theirs._rev || 0) + 1; if (c.record in fixed && fixed[c.record]) fixed[c.record]._rev = rev; else if ((c.record + "/_rev") in fixed) fixed[c.record + "/_rev"] = rev; }
        await DB.update(prefix(fixed));
        for (const l of op.log) await writeLog(l);
      }
      QUEUE.shift(); saveQueue(); emit();
    }
  } catch (e) { console.error(e); }
  flushing = false;
  statusHook(ONLINE, QUEUE.length);
}
function mineFor(op, r, theirs) { const t = { [r.split("/")[0]]: { [r.split("/")[1]]: clone(theirs) } }; for (const p in op.changes) if (recordOf(p) === r) setIn(t, p, op.changes[p]); return getIn(t, r); }

/* Testing: let a test switch the line off and on. */
export const _test = { setOnline(v) { const was = ONLINE; ONLINE = v; statusHook(ONLINE, QUEUE.length); if (v && !was) return flushQueue(); }, queue: () => clone(QUEUE), cache: () => clone(CACHE) };
export { toArr };
