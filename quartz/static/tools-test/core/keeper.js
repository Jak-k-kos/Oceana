/* The Keeper (the DM). Same account as the old larder. The ledger's rules let only the
   Keeper read keeper/, so being able to read it is how the tools know who's at the helm.
   In local test mode this device holds every key. */
import { DB, AUTH } from "./db.js";
import { ask, toast } from "./ui.js";

let KEEPER = false, signedIn = false, KNOWN = false;
const hooks = new Set();
export const isKeeper = () => KEEPER;
/* Whether the ledger has said yet who's signed in (a page shouldn't turn the Keeper away before it knows). */
export const keeperKnown = () => KNOWN;
export const onKeeper = f => { hooks.add(f); f(KEEPER); return () => hooks.delete(f); };
const tell = () => { KNOWN = true; for (const f of hooks) try { f(KEEPER); } catch (e) { console.error(e); } };

export function startKeeper() {
  if (DB.local) { KEEPER = true; tell(); return; }
  if (!AUTH) { KNOWN = true; return; }
  AUTH.onChange(async user => {
    signedIn = !!user;
    if (!user) { KEEPER = false; tell(); return; }
    try { await DB.get("keeper/ping"); KEEPER = true; } catch (e) { KEEPER = false; }
    tell();
  });
}
export function keeperButtonText() { return DB.local ? "" : (KEEPER || signedIn ? "Leave DM's Access" : "DM's Access"); }
export async function keeperButton() {
  if (!AUTH) return;
  if (signedIn) { await AUTH.signOut(); return; }
  ask(`<h2>The Keeper's Word</h2><p class="sub">Speak the password, and the ledger will know its Keeper.</p><div class="grid"><label>Password</label><input type="password" name="pw" autocomplete="current-password" required></div>`, async fd => {
    try { await AUTH.signIn(String(fd.get("pw") || "")); toast("Welcome aboard, Keeper."); }
    catch (e) {
      const c = e && e.code || "";
      toast(c === "auth/too-many-requests" ? "Too many wrong words. The ledger will listen again shortly."
        : c === "auth/network-request-failed" ? "The ledger could not be reached."
          : "That is not the Keeper's word.");
    }
  }, "Enter");
}
/* Testing only. */
export function _setKeeper(v) { KEEPER = !!v; tell(); }
