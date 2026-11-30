/* The two ledgers: this device alone (local test mode), or the shared one on Firebase.
   Both speak the same small language, so nothing else needs to know which is in use.
   Every path is relative to the tools' own root (ROOT), so testing never touches live data. */
import { clone, toArr } from "./util.js";
import { FIREBASE_CONFIG, KEEPER_EMAIL, ROOT, LOCAL_KEY } from "../config.js";

/* Firebase refuses undefined anywhere in a value; the local ledger quietly drops it. Make both the same. */
const plain = v => v === undefined ? null : v === null || typeof v !== "object" ? v : JSON.parse(JSON.stringify(v));
const keys = p => String(p).split("/").filter(Boolean);

function makeLocal() {
  let tree = {};
  try { tree = JSON.parse(localStorage.getItem(LOCAL_KEY) || "{}") || {}; } catch (e) { }
  const subs = new Set();
  const getP = p => { let o = tree; for (const k of keys(p)) { if (o == null || typeof o !== "object") return null; o = o[k]; } return o === undefined ? null : clone(o); };
  const setP = (p, v) => {
    const ks = keys(p); if (!ks.length) { tree = v == null ? {} : clone(v); return; }
    let o = tree;
    for (let i = 0; i < ks.length - 1; i++) { if (typeof o[ks[i]] !== "object" || o[ks[i]] === null) o[ks[i]] = {}; o = o[ks[i]]; }
    if (v == null) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = clone(v);
  };
  const fire = () => { for (const s of subs) s.f(s.n ? lastN(getP(s.p), s.n) : getP(s.p)); };
  const persist = () => { try { localStorage.setItem(LOCAL_KEY, JSON.stringify(tree)); } catch (e) { } fire(); };
  const lastN = (v, n) => { if (!v || typeof v !== "object") return v; const ks = Object.keys(v).sort().slice(-n); const r = {}; for (const k of ks) r[k] = v[k]; return r; };
  addEventListener("storage", e => { if (e.key === LOCAL_KEY) { try { tree = JSON.parse(e.newValue || "{}") || {}; } catch (x) { } fire(); } });
  let seq = 0;
  // Refuse what Firebase refuses, so a key the live ledger won't take fails here too
  const badKeys = (v, at) => { if (!v || typeof v !== "object") return; for (const k of Object.keys(v)) { if (k === "" || /[.#$\/\[\]]/.test(k)) throw new Error(`update failed: invalid key (${k}) in property '${at}'. Keys must be non-empty strings and can't contain ".", "#", "$", "/", "[", or "]"`); badKeys(v[k], at + "/" + k); } };
  return {
    local: true,
    on(p, f) { const s = { p: ROOT + "/" + p, f }; subs.add(s); setTimeout(() => { if (subs.has(s)) f(getP(s.p)); }, 0); return () => subs.delete(s); },
    onLast(p, n, f) { const s = { p: ROOT + "/" + p, f, n }; subs.add(s); setTimeout(() => { if (subs.has(s)) f(lastN(getP(s.p), n)); }, 0); return () => subs.delete(s); },
    async get(p) { return getP(ROOT + "/" + p); },
    async set(p, v) { badKeys(v, p); setP(ROOT + "/" + p, v); persist(); },
    async update(o) {
      for (const k in o) badKeys(o[k], k);
      // Firebase refuses one update that writes a path and something beneath it
      const ks = Object.keys(o).map(k => k.replace(/^\/+|\/+$/g, "")).sort();
      for (let i = 1; i < ks.length; i++) if (ks[i].startsWith(ks[i - 1] + "/")) throw new Error(`update failed: values argument contains a path /${ROOT}/${ks[i - 1]} that is ancestor of another path /${ROOT}/${ks[i]}`);
      for (const k in o) setP(ROOT + "/" + k, o[k]); persist();
    },
    async push(p, v) { const k = Date.now().toString(36).padStart(9, "0") + (seq++).toString(36).padStart(3, "0"); setP(ROOT + "/" + p + "/" + k, v); persist(); return k; },
    async tx(p, fn) { const cur = getP(ROOT + "/" + p); const nv = fn(cur); if (nv === undefined) return { committed: false, val: cur }; setP(ROOT + "/" + p, nv); persist(); return { committed: true, val: getP(ROOT + "/" + p) }; },
    connected(cb) { cb(true); return () => { }; },
    /* Test helpers: wipe or seed the whole local ledger. */
    _reset(v) { tree = v ? clone(v) : {}; persist(); },
    _dump() { return clone(tree); },
  };
}

export const LocalDB = makeLocal();
export let DB = LocalDB;
export let AUTH = null;

export async function connect() {
  if (!FIREBASE_CONFIG.apiKey || !FIREBASE_CONFIG.databaseURL) return false;
  /* Firebase refuses one update that writes a path and something beneath it. Should one slip
     through, fold the child into its parent (or drop it, when the parent is being removed). */
  const nest = o => {
    const out = {}, ks = Object.keys(o).filter(k => o[k] !== undefined).map(k => [k.replace(/^\/+|\/+$/g, ""), o[k]]).sort((a, b) => a[0].length - b[0].length);
    for (const [k, v] of ks) {
      const anc = Object.keys(out).find(a => k.startsWith(a + "/"));
      if (!anc) { out[k] = v; continue; }
      if (out[anc] === null || typeof out[anc] !== "object") continue;
      out[anc] = JSON.parse(JSON.stringify(out[anc]));
      const parts = k.slice(anc.length + 1).split("/"); let o2 = out[anc];
      for (const p of parts.slice(0, -1)) { if (!o2[p] || typeof o2[p] !== "object") o2[p] = {}; o2 = o2[p]; }
      if (v === null) delete o2[parts[parts.length - 1]]; else o2[parts[parts.length - 1]] = v;
    }
    return out;
  };
  try {
    const V = "10.12.2";
    const app = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
    const d = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-database.js`);
    const fb = app.initializeApp(FIREBASE_CONFIG, "oceana-tools");
    const db = d.getDatabase(fb);
    const R = p => d.ref(db, ROOT + "/" + p);
    DB = {
      local: false,
      on(p, f, onErr) { return d.onValue(R(p), s => f(s.val()), e => { console.error(e); if (onErr) onErr(e); }); },
      onLast(p, n, f) { return d.onValue(d.query(R(p), d.orderByKey(), d.limitToLast(n)), s => f(s.val()), e => console.error(e)); },
      get(p) { return d.get(R(p)).then(s => s.val()); },
      set(p, v) { return d.set(R(p), plain(v)); },
      update(o) { const u = {}; for (const [k, v] of Object.entries(nest(o))) u[ROOT + "/" + k] = plain(v); return d.update(d.ref(db), u); },
      push(p, v) { const r = d.push(R(p)); return d.set(r, plain(v)).then(() => r.key); },
      tx(p, fn) { return d.runTransaction(R(p), c => { const r = fn(c); return r === undefined ? undefined : plain(r); }).then(r => ({ committed: r.committed, val: r.snapshot.val() })); },
      connected(cb) { return d.onValue(d.ref(db, ".info/connected"), s => cb(!!s.val())); },
    };
    try {
      const a = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`);
      const auth = a.getAuth(fb);
      AUTH = {
        signIn(pw) { return a.signInWithEmailAndPassword(auth, KEEPER_EMAIL, pw); },
        signOut() { return a.signOut(auth); },
        onChange(cb) { a.onAuthStateChanged(auth, cb); },
      };
    } catch (e) { console.error(e); AUTH = null; }
    return true;
  } catch (e) { console.error(e); DB = LocalDB; return false; }
}
export { toArr };
