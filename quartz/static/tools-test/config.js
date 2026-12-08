/* =====================================================================
   THE LIVE LEDGER
   The same Firebase project the Ship's Larder uses. The tools keep their
   own corner of it (ROOT), so they never disturb the old larder's data.
   The test copy (served from static/tools-test/) uses a separate corner.
   Add ?local=1 to the address to keep everything on this device instead.
   ===================================================================== */
export const KEEPER_EMAIL = "dm@oceana-ad350.firebaseapp.com";
const LIVE_CONFIG = {
  apiKey: "AIzaSyB4HT_DyuZdUkYlXXGJA3OXxOTcSC161PA",
  authDomain: "oceana-ad350.firebaseapp.com",
  databaseURL: "https://oceana-ad350-default-rtdb.firebaseio.com",
  projectId: "oceana-ad350",
  appId: "1:985719043072:web:4911dae8ca70a8978314e5"
};
const params = new URLSearchParams(location.search);
export const LOCAL_ONLY = params.has("local") || location.protocol === "file:";
export const FIREBASE_CONFIG = LOCAL_ONLY ? {} : LIVE_CONFIG;
export const TEST_COPY = /\/tools-test\//.test(location.pathname);
export const ROOT = TEST_COPY ? "tools-test" : "tools";
export const LOCAL_KEY = "oceana-tools-db" + (TEST_COPY ? "-test" : "");
/* The data's own version. A newer tool meeting older data upgrades it at start. */
export const DATA_VERSION = 3;
/* Which update of the tools this is: a page left open notices when the site has a newer one. */
export const TOOLS_VERSION = 27;
/* Where the site lives, worked out from this file's own address (…/static/tools/). */
export const SITE_BASE = new URL("../../", import.meta.url).href;
