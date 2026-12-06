/* The Larder: holds, cold holds, smuggler's holds, cooking, preserving, rain, storehouses, papers.
   Carried over from the old Ship's Larder (larder.html), which stays frozen until switchover. The
   reckoning is the same line for line; what changed is where things are kept:
     data/holds/{placeId}   one place's hold: { day, lots, custom, jour, seized, inWater, coldMake, ... }
     data/places/{placeId}  the ship's papers or the storehouse's deeds (kind "ship" or "store")
     data/rows, data/people the bunks (from People): food, water, ticks, ills and exhaustion
   Every change goes through act(): the hold and the bunks it touches are worked on as one, and
   saved in one step, with the log lines going to the shared log. */
import { register, registry } from "../core/registry.js";
import { store } from "../core/store.js";
import { DB } from "../core/db.js";
import { ask as coreAsk, toast, snark as coreSnark, fitFrame, closeAll, confirmTwice } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go as appGo } from "../core/app.js";
import { layAway, exportPlace, restoreFile } from "../core/backup.js";
import { entries } from "../core/log.js";
import { fmtDate } from "../core/date.js";
import { SITE_BASE as TOOLS_SITE_BASE } from "../config.js";
import { ruleNum } from "../core/text.js";
import { CATALOG_DATA, SHIP_TYPES as SHIP_TYPES_DATA } from "./larder/catalog.js";
import { cap, lc, rnd, esc, fmt, clone, when, tonsText, tonsW, deal, say, sellLines, cookEnd, line, LOG, one, vb, pln, nv, keepOn, both, eg } from "./larder/words.js";
import { places, place as placeRec, personName, drawBunks, PLACE_EXTRAS, peopleAt, docked, dockToggle } from "./people.js";
import { dawnDialog } from "./dawn.js";
import { payDialog, addCoins, allPurses } from "./inventory.js";
import * as COINS from "../core/coins.js";
import { onLog } from "../core/log.js";
import { MARKUP } from "./larder/markup.js";
import { waterFor } from "./weather.js";

/* ---------------- Where the Larder lives on the page ----------------
   The Larder's page is built once and kept; it is laid into the tools' main panel when a hold is
   opened, and parked out of sight otherwise, so everything wired to it keeps working. */
const LV = document.createElement("div");
LV.id = "larderRoot"; LV.innerHTML = MARKUP;
const PARK = document.createElement("div"); PARK.hidden = true; PARK.append(LV); document.body.append(PARK);
const $ = id => LV.querySelector("#" + id) || document.getElementById(id);
const DEVICE = Math.random().toString(36).slice(2, 10);
const storeGet = p => clone(store.get(p));

/* ---------------- Pop-ups: the old larder's calls, answered by the tools' own pop-ups ---------------- */
const topPop = () => { const a = document.querySelectorAll("form.pop"); return a[a.length - 1] || null; };
function ask(html, onOk, okText, noCancel) { closeAll(); return coreAsk(html, fd => onOk && onOk(fd), okText || "So be it", { noCancel: !!noCancel }); }
const dform = new Proxy({}, { get(_, k) { const f = topPop() || document.createElement("form"); const v = f[k]; return typeof v === "function" ? v.bind(f) : v; } });
const dlg = { get open() { return !!topPop(); }, close() { closeAll(); }, contains(x) { const f = topPop(); return !!f && f.contains(x); } };
let onDlgOk = null;
function confirmBox(title, text, yes, onYes) { ask(`<h2>${esc(title)}</h2><p class="sub">${esc(text)}</p>`, () => onYes(), yes); }
const SNARK_HEAD = { scuttle: "Avast, Sailor!", chest: "Hands Off the Chest!", papers: "Unhand Those Papers!", overload: "She's Full, Sailor!", storeFull: "Those Walls Won't Stretch!", seize: "That's Customs Business!", recover: "That Cargo Is Impounded!", smuggler: "It's a Secret, Not a Warehouse!", coldFull: "No Room in the Cold!", close: "Those Doors Stay Open!", deeds: "Hands Off the Deeds!" };
const SNARK_BTN = { scuttle: "I unhand the axe", chest: "I back away slowly", papers: "I put the quill down", overload: "I take it back to the dock", storeFull: "I carry it back out", seize: "I leave it to the inspectors", recover: "I let it be", smuggler: "I take it back out", coldFull: "I let it sweat", close: "I put the keys down", deeds: "I put the deeds back" };
function snark(kind, extra) { closeAll(); coreSnark(kind, SNARK_HEAD[kind], SNARK_BTN[kind], extra || ""); }

/* ---------------- The register: ships and storehouses are People's places of kind ship or store ---------------- */
const holdIds = () => places().filter(p => p.kind === "ship" || p.kind === "store").map(p => p.id);
const SHIPS = new Proxy({}, {
  get: (_, id) => typeof id === "string" ? (store.get("places/" + id) || undefined) : undefined,
  has: (_, id) => !!store.get("places/" + id),
  ownKeys: () => holdIds(),
  getOwnPropertyDescriptor: (_, id) => ({ enumerable: true, configurable: true, value: store.get("places/" + id) }),
});
let SHIPID = null;
const shipName = id => (store.get("places/" + id) || {}).name || String(id || "");
const ship = () => store.get("places/" + SHIPID) || {};
const isStore = s => (s || {}).kind === "store";
const here = () => isStore(ship());
const maxF = () => { const m = ship().maxTons; return typeof m === "number" ? Math.round(m * 5) : null; };
const canKeep = () => isKeeper() || !!ship().test;
const regUpdate = u => store.commit(u, { label: "the papers" });
const allHolds = () => Object.fromEntries(holdIds().map(id => [id, storeGet("holds/" + id)]).filter(([, h]) => h));


/* ---------------- The catalog ---------------- */
const CATALOG=clone(CATALOG_DATA);
const SHIP_TYPES=SHIP_TYPES_DATA;

const DICE=["d20","d12","d10","d8","d6","d4"];
const SPOIL={Stagnant:{dc:13,dis:"Bilge Flux"},Rancid:{dc:12,dis:"Rot Gut"},Fishy:{dc:14,dis:"Fish Fever"},Sour:{dc:10,dis:null}};
const FUEL_NEED={Small:2,Medium:8,Large:16,Huge:32}; // sacks of kelp charcoal per day of steaming
// Meats salted aboard that the Bazaar does not sell (yet).
(function(){
  const at=CATALOG.findIndex(c=>c.id==="salted-ham")+1;
  const mk=(id,name)=>({id,name,cat:"Stores",kind:"food",single:"1 ration",w:"ration",wp:"rations",rat:1,water:false,keep:"d20",how:"Preserved",spoil:"Fishy",cargo:"Barrel",cargoPl:"barrels",per:150,f:1});
  CATALOG.splice(at,0,mk("salted-chicken","Salted chicken"),mk("salted-goat","Salted goat"),mk("salted-mutton","Salted mutton"));
})();
// What the built-in catalog alone knows of: hens lay, sheep become mutton, the charcoals burn.
(function(){
  const t=(id,o)=>{const c=CATALOG.find(x=>x.id===id);if(c)Object.assign(c,o);};
  t("live-chicken",{produces:{item:"eggs",dice:"1d4",every:1,make:12}});
  t("kelp-charcoal",{fuel:true});t("charcoal",{fuel:true});
})();
const BUILTIN=clone(CATALOG); // the catalog the larder was built with, for when the site cannot be read
const CAT={};CATALOG.forEach(c=>CAT[c.id]=c);
// Fresh meat and what it becomes when salted.
// Vegetables and the like that can be put up in vinegar, and fruit that can be dried in the sun.
let PICKLES={vegetables:"pickled-vegetables",cucumber:"pickled-cucumber",watermelon:"pickled-watermelon","green-beans":"pickled-green-beans",eggs:"pickled-eggs",garlic:"pickled-garlic"};
let DRIES={fruit:"dried-fruit",apple:"dried-apple",citrus:"dried-citrus",plantain:"dried-plantain"};
// Both charcoals feed the furnaces; kelp charcoal is the cheaper, so it goes first.
let FUELS=["kelp-charcoal","charcoal"];
const isFuel=id=>FUELS.includes(id);
let SALTS={fish:"salted-or-smoked-fish",shellfish:"smoked-or-salted-shellfish",chicken:"salted-chicken",pork:"salted-ham",goat:"salted-goat",mutton:"salted-mutton",beef:"salted-beef"};
let CATS=["Fresh Food","Stores","Delicacies","Pantry","Drink","Livestock","Ammunition","Repair and Upkeep","Fuel","Signals","Timber and Shipbuilding","Metal, Stone and Powder","Cloth, Dye and Leather","Sea and Field Goods","Custom"];
let PRESERVE_USE={}; // from -> {item, amt, basis:"ration"|"unit"} ; no entry means the method's usual cost
const METHOD_USE={salt:{item:"salt",amt:1,basis:"ration"},pickle:{item:"vinegar",amt:1,basis:"ration"},dry:null};
PRESERVE_USE.garlic={item:"vinegar",amt:1,basis:"unit"};
const slug=s=>s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g,"").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")||"x";


function shipFacts(s){
  const bits=[];
  if(isStore(s)){
    if(s.port)bits.push(s.port);
    bits.push(typeof s.maxTons==="number"?"holds "+tonsW(s.maxTons*5)+"":"no limit to its space");
    if(s.hearth)bits.push("a hearth");
    if(s.battery)bits.push("a battery");
    if(s.cellar)bits.push(typeof s.cellarTons==="number"?"a cold cellar of "+tonsW(s.cellarTons*5):"cold throughout");
    const p=toArr(s.production).filter(Boolean);if(p.length)bits.push(p.length+" "+(p.length===1?"thing":"things")+" produced");
    return bits.join(" · ");
  }
  if(typeof s.maxTons==="number")bits.push(tonsW(s.maxTons*5)+"");else bits.push("no Tonnage set");
  if(s.fuel)bits.push("Fuel Powered, "+(s.size||"Medium"));
  if(s.smuggler)bits.push("Smuggler's Hold");
  if(s.cold)bits.push("Cold Hold");
  return bits.join(" · ");
}

/* ---- Christening and the ship's particulars ---- */
function shipFields(s,withName){
  s=s||{};
  return `<div class="grid">
    ${withName?`<label>Name</label><input type="text" name="name" maxlength="70" required value="${esc(s.name||"")}">`:""}
    <label>Ship type</label><select name="type"><option value="">Custom</option>${SHIP_TYPES.map((t,i)=>`<option value="${i}">${esc(t.name)}</option>`).join("")}</select>
    <label>Max Tonnage</label><input type="number" name="tons" min="0" step="0.2" value="${typeof s.maxTons==="number"?s.maxTons:""}" placeholder="tons">
    <label>Fuel Powered</label><label class="inline"><input type="checkbox" name="fuel" ${s.fuel?"checked":""}> She burns kelp charcoal</label>
    <label>Size</label><select name="size">${["Small","Medium","Large","Huge"].map(z=>`<option ${z===(s.size||"Medium")?"selected":""}>${z}</option>`).join("")}</select>
    <label>Smuggler's Hold</label><label class="inline"><input type="checkbox" name="smug" ${s.smuggler?"checked":""}> Installed, hiding 1/10 of her Tonnage</label>
    <label>Cold Hold</label><label class="inline"><input type="checkbox" name="cold" ${s.cold?"checked":""}> Installed, keeping 1/5 of her Tonnage cold</label>
  </div>`;
}
// Her type's own note on the site, read once: crew, passengers and the whole stat block come with it.
const TYPE_STATS={};
function wireTypeFill(){
  const sel=dform.querySelector("select[name=type]");if(!sel)return;
  const form=dform;
  form.querySelectorAll("input[name=minCrew],input[name=maxCrew],input[name=passengers]").forEach(i=>i.addEventListener("input",()=>{delete i.dataset.auto;}));
  sel.onchange=async()=>{const t=SHIP_TYPES[sel.value];if(!t)return;
    form.querySelector("input[name=tons]").value=t.tons;
    form.querySelector("input[name=fuel]").checked=t.fuel;
    form.querySelector("select[name=size]").value=t.size;
    if(!form.querySelector("input[name=maxCrew]"))return;
    try{
      const S2=await import("./ship.js");
      if(!TYPE_STATS[t.name]){const txt=await S2.shipTypeNote(t.name);if(txt)TYPE_STATS[t.name]=S2.readShipNote(txt);}
      const st=TYPE_STATS[t.name];if(!st){toast(`The ${t.name}'s note couldn't be read from the site, so her crew and passengers are yours to fill in.`);return;}
      for(const [k,v] of [["minCrew",st.minCrew],["maxCrew",st.maxCrew],["passengers",st.passengers]]){const i=form.querySelector(`input[name=${k}]`);if(i&&v!=null&&(i.value===""||i.dataset.auto==="1")){i.value=v;i.dataset.auto="1";}}
    }catch(e){console.error(e);}
  };
}
function readShip(fd){
  const tv=String(fd.get("tons")||"").trim();
  const out={fuel:!!fd.get("fuel"),size:String(fd.get("size")||"Medium"),smuggler:!!fd.get("smug"),cold:!!fd.get("cold")};
  if(tv!==""){const n=Math.max(0,Math.round(parseFloat(tv)*5)/5);if(!isNaN(n))out.maxTons=n;}
  return out;
}

function storeFields(s,withName){
  s=s||{};
  return `<div class="grid">
    ${withName?`<label>Name</label><input type="text" name="name" maxlength="70" required value="${esc(s.name||"")}">`:""}
    <label>Port</label><input type="text" name="port" maxlength="60" value="${esc(s.port||"")}" placeholder="where it stands">
    <label>Capacity</label><input type="number" name="tons" min="0" step="0.2" value="${typeof s.maxTons==="number"?s.maxTons:""}" placeholder="tons, blank for no limit">
    <label>Hearth</label><label class="inline"><input type="checkbox" name="hearth" ${s.hearth?"checked":""}> A fire to cook on</label>
    <label>Battery</label><label class="inline"><input type="checkbox" name="battery" ${s.battery?"checked":""}> Cannons, mortars or other guns</label>
    <label>Cold cellar</label><label class="inline"><input type="checkbox" name="cellar" ${s.cellar?"checked":""}> Dug deep or cooled by a spring</label>
    <label>Cellar size</label><input type="number" name="ctons" min="0" step="0.2" value="${typeof s.cellarTons==="number"?s.cellarTons:""}" placeholder="tons, blank for all of it">
  </div>`;
}
function readStore(fd){
  const tv=String(fd.get("tons")||"").trim();
  const out={port:String(fd.get("port")||"").trim(),hearth:!!fd.get("hearth"),battery:!!fd.get("battery"),cellar:!!fd.get("cellar")};
  if(tv!==""){const n=Math.max(0,Math.round(parseFloat(tv)*5)/5);if(!isNaN(n))out.maxTons=n;}
  const cv=String(fd.get("ctons")||"").trim();
  if(cv!==""){const n=Math.max(0,Math.round(parseFloat(cv)*5)/5);if(!isNaN(n))out.cellarTons=n;}
  return out;
}

/* ---------------- The Harbor: every ship and storehouse with a hold ---------------- */
function renderShips() {
  const ids = holdIds().sort((a, b) => ((SHIPS[a] || {}).created || (SHIPS[a] || {}).order || 0) - ((SHIPS[b] || {}).created || (SHIPS[b] || {}).order || 0));
  const ships = ids.filter(id => !isStore(SHIPS[id])), stores = ids.filter(id => isStore(SHIPS[id]));
  const row = (id, st) => { const s = SHIPS[id]; return `<tr><td><b>${esc(shipName(id))}</b>${s.test ? ` <span class="testtag">test ${st ? "storehouse" : "ship"}</span>` : ""}<div class="tag">${esc(shipFacts(s))}${s.created ? ` · ${st ? "founded" : "christened"} ${esc(when(s.created))}` : ""}</div></td><td style="text-align:right"><div class="acts" style="justify-content:flex-end"><button class="sm" data-board="${esc(id)}">${st ? "Step Inside" : "Go Aboard"}</button><button class="sm danger" data-${st ? "close" : "scuttle"}="${esc(id)}">${st ? "Close" : "Scuttle"}</button></div></td></tr>`; };
  $("shipList").innerHTML = ships.length ? `<table><tbody>${ships.map(id => row(id, false)).join("")}</tbody></table>` : `<p class="note">No ship rides at anchor yet. Christen the first below.</p>`;
  $("storeList").innerHTML = stores.length ? `<table><tbody>${stores.map(id => row(id, true)).join("")}</tbody></table>` : `<p class="note">No storehouse stands ashore yet. Lay the first stone below.</p>`;
}
function onRegisterClick(e) {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.board) appGo("hold", b.dataset.board);
  if (b.dataset.scuttle && !isKeeper()) { snark("scuttle"); return; }
  if (b.dataset.close && !isKeeper()) { snark("close"); return; }
  if (b.dataset.scuttle) { const id = b.dataset.scuttle; confirmTwice("Scuttle " + shipName(id), "Send " + shipName(id) + " to the bottom? Her hold and bunks go down with her, but all rest in the Keeper's Chest until raised or given to the deep forever.", "Scuttle her", () => scuttle(id)); }
  if (b.dataset.close) { const id = b.dataset.close; confirmTwice("Close " + shipName(id), "Shut " + shipName(id) + " for good? Its stores and lodgers go with it, but all rest in the Keeper's Chest until reopened or let go forever.", "Close it", () => scuttle(id)); }
}
$("shipList").onclick = onRegisterClick;
$("storeList").onclick = onRegisterClick;
$("newShipBtn").onclick = () => {
  ask(`<h2>Christen a New Ship</h2><p class="sub">Name her, tell the Register what she can carry, and break the bottle on her bow.</p>${shipFields({}, true)}
    <div class="grid"><label>Fewest crew to sail</label><input type="number" name="minCrew" min="0" placeholder="from her type"><label>Most crew</label><input type="number" name="maxCrew" min="0" placeholder="from her type"><label>Passengers</label><input type="number" name="passengers" min="0" placeholder="all aboard, crew included"><label>Test ship</label><label class="inline"><input type="checkbox" name="test"> A ship for testing; her papers lie open to all</label></div>`, async fd => {
    const name = String(fd.get("name") || "").trim(); if (!name) { toast("A ship must have a name."); return; }
    if (!isKeeper() && !fd.get("test")) { toast("Only the Keeper enters a real ship in the Register. Tick \"Test ship\" to christen one for testing."); return; }   // anyone may christen a test ship
    const tsel = SHIP_TYPES[fd.get("type")], st = Object.assign({}, (tsel && TYPE_STATS[tsel.name]) || {});
    const n = k => { const v = parseInt(fd.get(k)); return isNaN(v) ? null : v; };
    if (n("minCrew") != null) st.minCrew = n("minCrew");
    delete st.maxCrew; delete st.passengers;
    const s = Object.assign({ name, kind: "ship", created: Date.now(), order: Date.now(), test: !!fd.get("test"), maxCrew: n("maxCrew") || 0, passengers: n("passengers") || null }, readShip(fd),
      tsel ? { type: tsel.name } : {}, Object.keys(st).length ? { stats: st } : {}, st.hullMax ? { hull: st.hullMax } : {});
    const id = "s" + Date.now().toString(36);
    await store.commit({ ["places/" + id]: s, ["holds/" + id]: holdOutOf(fresh()) }, { label: "christening " + name, log: { kind: "place", text: name + " is christened and entered in the Register.", place: id } });
    toast(name + " is christened!"); appGo("hold", id);
  }, "Christen Her");
  wireTypeFill();
};
$("newStoreBtn").onclick = () => {
  ask(`<h2>Found a Storehouse</h2><p class="sub">Name it, say where it stands and what it holds, and lay the first stone.</p>${storeFields({}, true)}
    <div class="grid"><label>Test storehouse</label><label class="inline"><input type="checkbox" name="test"> For testing; its deeds lie open to all</label></div>`, async fd => {
    const name = String(fd.get("name") || "").trim(); if (!name) { toast("A storehouse must have a name."); return; }
    if (!isKeeper()) { snark("deeds"); return; }
    const rec = Object.assign({ name, kind: "store", created: Date.now(), order: Date.now(), test: !!fd.get("test") }, readStore(fd));
    const id = "h" + Date.now().toString(36);
    await store.commit({ ["places/" + id]: rec, ["holds/" + id]: holdOutOf(fresh()) }, { label: "founding " + name, log: { kind: "place", text: name + " stands ready.", place: id } });
    toast(name + " stands ready."); appGo("hold", id);
  }, "Lay the Stone");
};
const holdOutOf = s => { const h = clone(s); for (const k of ["bunks", "log", "crew", "pseq", "bunksSet"]) delete h[k]; return h; };
/* Firebase keys can't hold "/", so a scuttled place keeps its parts as a list of path and value */
const partsOut = o => Object.entries(o).map(([p, v]) => ({ p, v }));
const partsIn = l => Array.isArray(l) || (l && l[0] && l[0].p) ? Object.fromEntries(Object.values(l).map(x => [x.p, x.v])) : Object.assign({}, l);
const placePaths = id => { const ps = new Set(["places/" + id]); for (const f of registry.placeParts) for (const p of f(id)) ps.add(p); return [...ps]; };
async function scuttle(id) {
  const parts = {}; for (const p of placePaths(id)) { const v = store.get(p); if (v != null) parts[p] = v; }
  const st = isStore(SHIPS[id]), nm = shipName(id);
  await backup("Before " + nm + (st ? " was closed" : " was scuttled"));
  await store.raw.set("trash/" + id, { parts: partsOut(parts), name: nm, store: st, deletedAt: Date.now() });
  const u = {}; for (const p in parts) u[p] = null;
  await store.commit(u, { label: st ? "closing " + nm : "scuttling " + nm, log: { kind: "place", text: st ? nm + " is shut and shuttered." : nm + " slips beneath the waves.", place: id } });
  toast(st ? nm + " is shut and shuttered." : nm + " slips beneath the waves.");
}
async function renderTrash() {
  const el = $("trashList"); if (!el) return;
  if (!isKeeper()) { el.innerHTML = `<p class="note">Only the Keeper may open this chest.</p>`; return; }
  let t = {}; try { t = (await store.raw.get("trash")) || {}; } catch (e) { }
  const ids = Object.keys(t).sort((a, b) => (t[b].deletedAt || 0) - (t[a].deletedAt || 0));
  el.innerHTML = ids.length ? `<table><tbody>${ids.map(id => `<tr><td><b>${esc(t[id].name || id)}</b><div class="tag">${t[id].store ? "closed" : "scuttled"} ${esc(when(t[id].deletedAt))}</div></td><td style="text-align:right"><div class="acts" style="justify-content:flex-end"><button class="sm" data-raise="${esc(id)}">${t[id].store ? "Reopen It" : "Raise Her"}</button><button class="sm danger" data-forever="${esc(id)}">${t[id].store ? "Let It Go" : "Give to the Deep"}</button></div></td></tr>`).join("")}</tbody></table>` : `<p class="note">The chest is empty. Nothing lies waiting here.</p>`;
}
$("trashList").onclick = async e => {
  const b = e.target.closest("button"); if (!b) return;
  if (!isKeeper()) { snark("chest"); return; }
  if (b.dataset.raise) {
    const id = b.dataset.raise, t = await store.raw.get("trash/" + id); if (!t) return;
    if (store.get("places/" + id)) { toast("Something of that name is already in the Register."); return; }
    await store.commit(partsIn(t.parts), { label: "raising " + (t.name || id), log: { kind: "place", text: (t.name || id) + (t.store ? " opens its doors again!" : " rises dripping from the deep!"), place: id } });
    await store.raw.set("trash/" + id, null); renderTrash();
  }
  if (b.dataset.forever) { const id = b.dataset.forever; confirmBox("Gone for Good", "This place and all it held will be gone for good. There is no bringing it back after this.", "Farewell", async () => { await store.raw.set("trash/" + id, null); toast("She is gone, and the sea keeps her."); renderTrash(); }); }
};
function showHarbor() {
  SHIPID = null;
  $("holdView").hidden = true; $("harborView").hidden = false;
  renderShips(); renderBazaar(); renderTrash();
}


/* =====================================================================
   THE HOLD
   ===================================================================== */
let S=fresh(), lastCustomKeys="";
function fresh(){return {day:1,crew:0,bunks:[],pseq:1,shared:false,lots:[],custom:{},log:[],seq:1,eggs:0,inWater:{},seized:[],jour:null};}
const toArr=x=>Array.isArray(x)?x:(x?Object.values(x):[]);
/* ---- Freshness: a perishable spends 5 points each dawn in the open, and 1 in the cold ---- */
const FP=5;
const keepDays=it=>Math.max(1,Math.round(+((it||{}).keepDays)||2));
const daysLeft=l=>l.cold?Math.max(0,l.fp||0):Math.ceil(Math.max(0,l.fp||0)/FP);
const expires=l=>(l.fp||0)<=0?"Spoiled":(daysLeft(l)<=1?"Expires tonight":`Expires in ${daysLeft(l)} days`)+(l.cold?" (cold)":"");
function normalize(v){
  const s=Object.assign(fresh(),v||{});s.lots=toArr(s.lots).filter(Boolean);s.log=toArr(s.log).filter(Boolean);s.custom=s.custom||{};s.inWater=s.inWater||{};s.eggs=s.eggs||0;
  s.seized=toArr(s.seized).filter(Boolean).map(z=>Object.assign({},z,{lots:toArr(z.lots).filter(Boolean)}));
  if(s.jour){for(const k of ["add","rem","stash","unstash","fed"])s.jour[k]=s.jour[k]||{};s.jour.food=s.jour.food||0;s.jour.water=s.jour.water||0;}
  // Holds kept by earlier versions of the larder: give old custom cargo the fields it now needs.
  for(const c of Object.values(s.custom)){
    if(!c||c.kind)continue;
    c.kind=c.keep&&c.keep!=="never"||c.rat?"food":"goods";
    c.single=c.single||"Unit";c.w=c.w||lc(c.single);c.wp=c.wp||(/s$/.test(c.w)?c.w:c.w+"s");
    if(c.per){c.f=c.f==null?1:c.f;c.cargo=c.cargo||"Crate";c.cargoPl=c.cargoPl||lc(c.cargo)+"s";}else{c.solo=true;c.f=c.f||0;}
    if(c.kind==="food")c.keep=c.keep||"never";
  }
  // Single-only things once stowed as "loose" become singles.
  for(const l of s.lots){const it=CAT[l.item]||s.custom[l.item];if(it&&it.solo&&l.form!=="solo")l.form="solo";if(l.spoiled==null)l.spoiled=0;}
  // Holds kept before freshness: a perishable's spoil day becomes its freshness, five to a day.
  const toFresh=(l,day)=>{if(!l||l.die!=="perish"||l.fp!=null)return;l.fp=Math.max(0,((l.spoilsOn!=null?l.spoilsOn:day+2)-day)*FP);delete l.spoilsOn;};
  for(const l of s.lots)toFresh(l,s.day||1);
  for(const z of s.seized)for(const l of z.lots)toFresh(l,s.day||1);
  s.coldMake=s.coldMake||{};
  normBunks(s);
  return s;
}
// "live pigs", not "pig (live)", wherever a name is said in passing
function dispName(it){const n=lc(it.name);if(it.kind==="live"&&/ \(live\)$/.test(n)){const b=n.replace(/ \(live\)$/,"");return "live "+(it.w===b&&it.wp?it.wp:(/(sheep|s)$/.test(b)?b:b+"s"));}return n;}
function item(id){return CAT[id]||S.custom[id]||{id,name:id,cat:"Custom",kind:"goods",single:"Unit",w:"unit",wp:"units",rat:0,keep:"never",solo:true,f:0};}
const holdPath=()=>"holds/"+SHIPID;

/* ---- Words for amounts ---- */
function amt(it,n){ // n single units, in words
  if(it.useMult){const L=Math.floor(n/it.useMult),u=n%it.useMult;const p=[];if(L)p.push(`${fmt(L)} load${L===1?"":"s"}`);if(u||!L)p.push(`${fmt(u)} use${u===1?"":"s"}`);return p.join(" and ");}
  return `${fmt(n)} ${n===1?it.w:it.wp}`;
}
function camt(it,n){return `${fmt(n)} ${n===1?lc(it.cargo||"cargo unit"):(it.cargoPl||"cargo units")}`;}
function lotAmt(l,n){const it=item(l.item);return l.form==="cargo"?camt(it,n):amt(it,n);}
function lotName(l){const it=item(l.item);return it.name+(l.form==="cargo"?` (${cap(it.cargoPl||"cargo units")})`:"");}
function rationWords(it,n){const r=n*(it.rat||0);return `${fmt(r)} ${it.water&&it.rat?"water ":""}ration${r===1?"":"s"}`;}
function firePhrase(it,n){
  if(it.useMult)return `${amt(it,n)} of ${lc(it.name)}`;
  if(it.id==="grappling-hook-and-chain")return `${fmt(n)} grappling hook${n===1?"":"s"}`;
  if(/(ball|bomb|shell|bolt|stone|harpoon|mine|plank|flare)$/i.test(it.name))return `${fmt(n)} ${lc(it.name)}${n===1?"":"s"}`;
  return `${amt(it,n)} of ${lc(it.name)}`;
}

/* ---- Weight ---- */
function lotF(l){const it=item(l.item);const n=(l.units||0)+(l.spoiled||0);if(l.form==="cargo"||l.form==="solo")return n*(it.f||0);return 0;}
const holdF=()=>S.lots.reduce((a,l)=>a+lotF(l),0);
const hidF=()=>S.lots.filter(l=>l.hid).reduce((a,l)=>a+lotF(l),0);
// The Smuggler's Hold hides 1/10 of her Tonnage, rounded down to the fifth of a ton.
const hidMaxF=()=>{const M=maxF();return ship().smuggler&&M!=null?Math.floor(M/10):null;};
// The cold: a ship's Cold Hold holds 1/5 of her Tonnage; a storehouse's cold cellar holds what its deeds say, or the whole of it.
const coldOn=s=>{s=s||ship();return isStore(s)?!!s.cellar:!!s.cold;};
const coldPlace=s=>isStore(s||ship())?"cold cellar":"cold hold";
function coldMaxOf(s){
  if(!coldOn(s))return 0;
  const M=typeof s.maxTons==="number"?Math.round(s.maxTons*5):null;
  if(isStore(s))return typeof s.cellarTons==="number"?Math.round(s.cellarTons*5):M;
  return M!=null?Math.floor(M/5):null;
}
const coldMaxF=()=>coldMaxOf(ship());
const coldF=()=>S.lots.filter(l=>l.cold).reduce((a,l)=>a+lotF(l),0);
function projColdF(){ // the cold's weight once the loose stores are packed at dawn
  let f=0;const loose={};
  for(const l of S.lots){
    if(!l.cold)continue;const it=item(l.item);
    if(l.form==="loose"&&it.per){const k=lotKey(l);const g=loose[k]||(loose[k]={u:0,s:0,it});g.u+=l.units||0;g.s+=l.spoiled||0;}
    else f+=lotF(l);
  }
  for(const g of Object.values(loose))f+=(Math.floor(g.u/g.it.per)+Math.floor(g.s/g.it.per))*(g.it.f||0);
  return f;
}
// What is made goes to the cold if the box for it is ticked and there is room.
function toCold(l,key){
  if(!coldOn()||!S.coldMake||!S.coldMake[key])return;
  const C=coldMaxF(),f0=projColdF();l.cold=true;
  if(C!=null&&projColdF()>C&&projColdF()>f0)delete l.cold;
}
// When the cold is taken out, everything in it comes out into the open hold.
function warmAll(){let n=0;for(const l of S.lots)if(l.cold){delete l.cold;n++;}if(n)logLine(say("coldGone",coldPlace()));return n;}


const r6 = x => Math.round(x * 1e6) / 1e6;
/* Food is counted in rations: half a ration is the smallest step, so a 10-ration wheel is cut in
   twentieths, and anything worth a ration or less steps by half a unit, as it always did. */
const unitStep = it => it && it.kind === "food" && it.rat > 1 ? r6(0.5 / it.rat) : 0.5;
function unitsForRations(it, r) { const st = unitStep(it); return r6(Math.ceil(r6(r / it.rat) / st - 1e-9) * st); }
/* ---- The bunks: People keeps the souls; the Larder reads them in and writes back what changed ---- */
const PF = [["f", "food"], ["w", "water"], ["ash", "ash"], ["nsp", "nsp"], ["re", "re"], ["rd", "rd"], ["con", "con"], ["adv", "adv"], ["ex", "ex"], ["flux", "flux"], ["fluxLv", "fluxLv"], ["rot", "rot"], ["fever", "fever"], ["feverP", "feverP"], ["pois", "pois"], ["ease", "ease"], ["tend", "tend"], ["ther", "ther"], ["wshort", "wentShort"]];
function bunksFrom(pid, get) {
  const rows = Object.entries(get("rows") || {}).filter(([, r]) => r && r.place === pid).map(([id, r]) => Object.assign({}, r, { id })).sort((a, b) => (a.order || 0) - (b.order || 0));
  const ppl = Object.entries(get("people") || {}).filter(([, p]) => p && p.place === pid).map(([id, p]) => Object.assign({}, p, { id }));
  const out = [];
  for (const r of rows) {
    const ms = ppl.filter(p => p.row === r.id).sort((a, b) => (a.no || 0) - (b.no || 0));
    if (!ms.length) continue;
    out.push({ id: r.id, name: r.name || "Someone", people: ms.map(m => { const p = { id: m.id, no: m.no }; for (const [a, b] of PF) if (m[b] != null && m[b] !== false) p[a] = m[b]; p._nm = personName(m, r); return p; }) });
  }
  return out;
}
const same0 = (x, y) => (x == null || x === false || x === 0 || x === "") && (y == null || y === false || y === 0 || y === "") ? true : x === y;
function peopleOut(get) {
  const ch = {};
  for (const row of S.bunks) for (const p of row.people) {
    const m = get("people/" + p.id); if (!m) continue;
    for (const [a, b] of PF) { const v = p[a] === undefined ? null : p[a]; if (!same0(v, m[b])) ch["people/" + p.id + "/" + b] = v; }
  }
  return ch;
}
function loadHold(id, get) {
  const v = get("holds/" + id) || {};
  const s = normalize(Object.assign({}, v, { bunks: [], bunksSet: true, log: [] }));
  delete s._rev;
  s.bunks = bunksFrom(id, get); s.bunksSet = true; normBunks(s);
  s.crew = s.bunks.reduce((a, r) => a + r.people.length, 0);
  return s;
}
function holdOut() { const h = clone(S); for (const k of ["bunks", "log", "crew", "pseq", "bunksSet", "_rev"]) delete h[k]; return h; }

/* ---- Every change to a hold goes through stage(): read it, change it, and hand back what to save ---- */
let LOGQ = null;
function stage(id, fn, get = storeGet) {
  const sS = S, sI = SHIPID, sQ = LOGQ;
  SHIPID = id; S = loadHold(id, get); LOGQ = [];
  try {
    if (fn() === false) return null;
    merge();
    return { hold: holdOut(), people: peopleOut(get), logs: LOGQ, S };
  } finally { S = sS; SHIPID = sI; LOGQ = sQ; }
}
const toLog = (id, logs) => logs.map(l => ({ kind: "larder", place: id, text: l.t, bad: l.b || undefined, flour: l.f || undefined, day: l.d }));
function commitStaged(parts, opts) {
  const ch = {}, logs = [];
  for (const [id, r] of parts) { ch["holds/" + id] = r.hold; Object.assign(ch, r.people); logs.push(...toLog(id, r.logs)); }
  return store.commit(ch, { label: opts && opts.label || "a change in the hold", log: logs });
}
/* opts.guard: refuse if it would carry her past her Tonnage.
   opts.force: the Keeper has agreed to overload her. */
function act(fn, after, opts) {
  if (!SHIPID) return Promise.resolve(false);
  opts = opts || {};
  const id = SHIPID; let over = null;
  const res = stage(id, () => {
    const M = maxF(), H = hidMaxF(), C = coldMaxF();
    const f0 = holdF(), h0 = hidF(), c0 = coldF();
    if (fn() === false) return false;
    merge();
    const f1 = holdF(), h1 = hidF(), c1 = coldF();
    if (opts.guard && M != null && f1 > M && f1 > f0) {
      if (!opts.force) { over = { f0, f1, M }; return false; }
      if (!here()) logLine(say("overload"), true);
    }
    if (opts.guard && H != null && h1 > H && h1 > h0 && !opts.forceHid) { over = { hid: true, h0, h1, H }; return false; }
    if (opts.guard && C != null && c1 > C && c1 > c0 && !opts.forceCold) { over = { cold: true, c0, c1, C }; return false; }
  });
  if (!res) { S = loadHold(id, storeGet); render(); if (over) overDialog(over, fn, after, opts); return Promise.resolve(false); }
  S = res.S; render();
  return commitStaged([[id, res]], opts).then(() => { if (after) after(); return true; }).catch(e => { toast("The ledger could not be reached. Try again in a moment."); console.error(e); return false; });
}
function overDialog(over, fn, after, opts) {
  if (over.cold) {
    const P = coldPlace(), PT = here() ? "Cold Cellar" : "Cold Hold";
    if (isKeeper()) confirmBox("Overfill the " + PT + "?", "This would put " + tonsText(over.c1) + " of " + tonsW(over.C) + " in the " + P + ". Pack it in anyway?", "Pack it in", () => act(fn, after, Object.assign({}, opts, { forceCold: true })));
    else snark("coldFull", "Room left in the " + P + ": " + tonsW(Math.max(0, over.C - over.c0)) + ".");
  } else if (over.hid) {
    if (isKeeper()) confirmBox("Overfill the Smuggler's Hold?", "This would put " + tonsText(over.h1) + " of " + tonsW(over.H) + " in the smuggler's hold. Stuff it in anyway?", "Stuff it in", () => act(fn, after, Object.assign({}, opts, { forceHid: true })));
    else snark("smuggler", "Room left in the smuggler's hold: " + tonsW(Math.max(0, over.H - over.h0)) + ".");
  } else {
    if (isKeeper()) {
      if (here()) confirmBox("Overfill the Storehouse?", "This would bring it to " + tonsText(over.f1) + " of " + tonsW(over.M) + ". Store it anyway?", "Store it anyway", () => act(fn, after, Object.assign({}, opts, { force: true })));
      else confirmBox("Overload Her?", "This would bring her to " + tonsText(over.f1) + " of " + tonsW(over.M) + ". A ship that heavy is Sinking. Load her anyway?", "Load her anyway", () => act(fn, after, Object.assign({}, opts, { force: true })));
    } else if (here()) snark("storeFull", "Room left in the storehouse: " + tonsW(Math.max(0, over.M - over.f0)) + ".");
    else snark("overload", "Room left in the hold: " + tonsW(Math.max(0, over.M - over.f0)) + ".");
  }
}
function backup(reason) { return layAway(reason).catch(e => console.error(e)); }


/* ---- The day's own ledger: what came aboard, what went, what was hidden, and what was eaten ---- */
function jour(){
  if(!S.jour||S.jour.d!==S.day)S.jour={d:S.day,add:{},rem:{},stash:{},unstash:{},fed:{},food:0,water:0};
  return S.jour;
}
function jot(kind,id,n){if(!n)return;const j=jour();j[kind][id]=(j[kind][id]||0)+n;}
function ateRations(it,n){if(!it.rat)return;const j=jour();if(it.water)j.water+=n*it.rat;else j.food+=n*it.rat;}
function lotSingles(l,n){return l.form==="cargo"?n*(item(l.item).per||1):n;}
function qtyWords(it,n){return it.per&&n>=it.per&&n%it.per===0?camt(it,n/it.per):amt(it,n);}
// Work on another place's hold, inside a transaction, as though standing in it.
// The shared ledger answers a transaction from what this page has already loaded. A hold nobody here is
// watching would look empty on the first try and the deed would be refused, so we watch it for a moment first.

// Work on another place's hold as though standing in it, and save it.
async function onHold(id, fn) {
  const r = stage(id, fn);
  if (!r) return { committed: false };
  await commitStaged([[id, r]], {});
  return { committed: true };
}


const tidy=t=>String(t)
  .replace(/\b(\w+?)(e?s)? of \1\b(?! \()/gi,"$1$2")
  .replace(/(\d[\d,.]*) (\w+) of ([a-z][a-z ]*?) \(live\)/gi,(m,n,w,base)=>{
    const c=CATALOG.find(x=>lc(x.name)===lc(base)+" (live)"),many=x=>c&&c.w===x&&c.wp?c.wp:(/(sheep|s)$/.test(x)?x:x+"s");
    if(/^(coops?|pairs?)$/i.test(w))return `${n} ${w} of live ${many(base)}`;
    return `${n} live ${w===base||w.startsWith(base)?w:(n==="1"?base:many(base))}`;})
  .replace(/\bdozen of (spoiled |fresh )?eggs\b/gi,"dozen $1eggs")
  .replace(/\b([Ll])oose ([a-z][a-z ]*?) \(live\)/g,(m,L,base)=>`${L}oose live ${/(sheep|s)$/.test(base)?base:base+"s"}`)
  .replace(/(\d[\d,.]*) rations? of ([^().]+?) \(\1 rations?\)/g,(m,n,x)=>`${n} ration${n==="1"?"":"s"} of ${x}`);

function logLine(text, bad, flour) {
  text = tidy(text);
  const e = { d: S.day, t: text, b: !!bad, f: !!flour };
  if (LOGQ) LOGQ.push(e); else { const id = SHIPID; setTimeout(() => store.commit({}, { undo: false, log: toLog(id, [e]) }), 0); }
}


function lotById(id){return S.lots.find(l=>l.id===+id);}

const CARRY=["fp","cold","wet","dryOn","oil","hid","fate","fateAll","out","rest"]; // what a lot's pieces keep when it is split
/* ---- Combining: like with like at once; loose goods are packed into cargo units at dawn ---- */
const lotKey=l=>[l.item,l.form,l.die,l.die==="perish"?l.fp:"",l.cold?"cold":"",l.wet?1:0,l.wet&&l.dryOn?l.dryOn:"",l.oil?1:0,l.hid?1:0,l.fate||"",l.fateAll?1:0,l.sun?"sun"+l.dryOn:"",l.out||"",l.rest?"rest":""].join("|"); // a lot under the Keeper's thumb keeps to itself
function combine(){
  const out=[],map={};
  for(const l of S.lots){
    if((l.units||0)<=0&&(l.spoiled||0)<=0)continue;
    const k=lotKey(l);
    if(map[k]){map[k].units=r6(map[k].units+(l.units||0));map[k].spoiled=r6(map[k].spoiled+(l.spoiled||0));if(l.fate&&!map[k].fate){map[k].fate=l.fate;map[k].fateAll=!!l.fateAll;}}
    else{map[k]=l;out.push(l);}
  }
  S.lots=out;
}
function merge(){combine();}
// At dawn, loose goods that fill a cargo unit are packed into it.
function repack(){
  combine(); // like with like first, so two small piles can fill a cargo unit together
  const extra=[];
  for(const l of S.lots){
    const it=item(l.item);
    if(l.form!=="loose"||!it.per)continue;
    const k=Math.floor((l.units||0)/it.per),ks=Math.floor((l.spoiled||0)/it.per);
    if(!k&&!ks)continue;
    l.units-=k*it.per;l.spoiled-=ks*it.per;
    const nl={id:S.seq++,item:l.item,form:"cargo",units:k,spoiled:ks,die:l.die};
    for(const p of CARRY)if(l[p]!==undefined)nl[p]=l[p];
    extra.push(nl);
    logLine(say("repack",dispName(it),camt(it,k+ks)));
  }
  S.lots.push(...extra);
  combine();
}

/* ---- Taking from the hold ---- */
// Take n single units from a lot, sound or spoiled. From cargo, just enough
// units are pried open; the rest join the loose stores at the same Keep.
function take(l,n,fromSpoiled){
  const it=item(l.item);
  if(l.form!=="cargo"||!it.per){if(fromSpoiled)l.spoiled=r6(l.spoiled-n);else l.units=r6(l.units-n);return 0;}
  const k=Math.ceil(n/it.per);
  if(fromSpoiled)l.spoiled-=k;else l.units-=k;
  const left=r6(k*it.per-n);
  if(left>0){const nl={id:S.seq++,item:l.item,form:"loose",units:fromSpoiled?0:left,spoiled:fromSpoiled?left:0,die:l.die};for(const p of CARRY)if(l[p]!==undefined)nl[p]=l[p];S.lots.push(nl);}
  return k;
}
const avail=(l,sp)=>(sp?l.spoiled:l.units)*(l.form==="cargo"?(item(l.item).per||1):1);
// Sound singles of an item across every lot (dry ones only, for charcoal).
// The smuggler's hold is never drawn from automatically: hidden cargo must be brought out first.
function itemAvail(id,dryOnly){return S.lots.filter(l=>l.item===id&&!l.hid&&!l.sun&&(!dryOnly||!l.wet)).reduce((a,l)=>a+avail(l,false),0);}
function takeAcross(id,n,dryOnly){
  let opened=0,got=0;
  const lots=S.lots.filter(l=>l.item===id&&l.units>0&&!l.hid&&!l.sun&&(!dryOnly||!l.wet)).sort((a,b)=>(a.form==="cargo")-(b.form==="cargo"));
  for(const l of lots){if(got>=n)break;const k=Math.min(avail(l,false),n-got);opened+=take(l,k,false);got+=k;}
  return {got,opened};
}

/* ---------------- Dawn ---------------- */
function stepDown(die){const i=DICE.indexOf(die);return i<0?die:(i===DICE.length-1?"turning":DICE[i+1]);}
function loseFrac(l,pctStep){
  const roll=rnd(4),pct=roll*pctStep,lost=Math.min(l.units,Math.max(1,Math.ceil(l.units*pct/100)));
  l.units-=lost;l.spoiled+=lost;return {roll,pct,lost};
}
function lossDie(l){
  const it=item(l.item),n=lc(it.name);
  if(it.how==="Hardy"||it.how==="Delicate"){
    const d=it.how==="Hardy"?6:4,v=rnd(d);
    if(v<=2){const x=loseFrac(l,5);logLine(say("hit","d"+d,v,x.roll,x.pct,lotAmt(l,x.lost),n),true);}
    else logLine(say("miss","d"+d,v,n,lc(it.how)));
  }
  else logLine(say("preserved",lotName(l),n));
}
function doStep(l,why){
  const from=l.die;l.die=stepDown(l.die);
  const to=l.die==="turning"?"Turning":l.die;
  logLine(why?`${lotName(l)}: ${why}; its Keep slips from ${from} to ${to}.`:say("slip",lotName(l),lc(item(l.item).name),from,to),l.die==="turning");
  lossDie(l);
}

/* ---- Feeding the crew: whatever is closest to spoiling goes first ---- */
const FEED_FOOD_CATS=["Fresh Food","Stores","Galley Fare","Custom"];
function urgency(l){
  if(l.die==="perish")return daysLeft(l)+(l.cold?0.5:0); // the open hold's goes first on a tie
  if(l.die==="turning")return 1e6;
  const i=DICE.indexOf(l.die);if(i>=0)return 2e6+(DICE.length-i);
  return 9e6;
}
/* =====================================================================
   THE BUNKS
   Every soul aboard has a bunk. A row on the Bunks tab holds one soul
   or a whole crowd, and every soul in it keeps their own share of food
   and water, their own ills, and their own tally of exhaustion.
   ===================================================================== */
const RATION_LEVEL={full:1,half:0.5,none:0};
const DIS={flux:{name:"Bilge Flux",dc:13},rot:{name:"Rot Gut",dc:12},fever:{name:"Fish Fever",dc:14}};
const DIS_OF={"Bilge Flux":"flux","Rot Gut":"rot","Fish Fever":"fever"};
const SHORT_DC=(f,w)=>f==="half"&&w==="half"?15:w==="half"?12:10;
const singular=n=>{n=String(n||"").trim();return /ies$/i.test(n)?n.slice(0,-3)+"y":(/[^s]s$/i.test(n)?n.slice(0,-1):n);};
function normBunks(s){
  s.bunks=toArr(s.bunks).filter(Boolean).map(r=>Object.assign({},r,{people:toArr(r.people).filter(Boolean)})).filter(r=>r.people.length);
  for(const r of s.bunks)for(const p of r.people){if(!RATION_LEVEL.hasOwnProperty(p.f))p.f="full";if(!RATION_LEVEL.hasOwnProperty(p.w))p.w="full";p.ex=Math.max(0,Math.min(6,+p.ex||0));}
  // Holds kept before bunks: the old count of mouths becomes one crowd row on full rations.
  if(!s.bunks.length&&!s.bunksSet&&(s.crew|0)>0){
    const r={id:"b0",name:"Crew",people:[]};
    for(let i=1;i<=(s.crew|0);i++)r.people.push({id:"p"+i,no:i,f:"full",w:"full"});
    s.bunks=[r];s.bunksSet=true;s.pseq=(s.crew|0)+1;
  }
  s.pseq=Math.max(+s.pseq||1,1);
  if(s.jour&&s.jour.fed)for(const k of Object.keys(s.jour.fed)){const r=s.jour.fed[k]||{};s.jour.fed[k]={f:+r.f||0,w:+r.w||0,sp:r.sp||{}};}
}
const newPid=()=>"p"+(S.pseq++);
const newRid=()=>"b"+(S.pseq++);
// Keep the count of souls where the rest of the larder looks for it.
function fixRows(){
  S.bunks=S.bunks.filter(r=>r.people.length);
  for(const r of S.bunks){
    if(r.people.length===1){const p=r.people[0];if(p.name){r.name=p.name;delete p.name;}}
  }
  S.crew=S.bunks.reduce((a,r)=>a+r.people.length,0);S.bunksSet=true;
}
function people(){const out=[];for(const row of S.bunks)row.people.forEach((p,i)=>out.push({p,row,i}));return out;}
function pname(p,row){if(p._nm)return p._nm;if(row.people.length===1)return row.name||"Someone";return p.name||`${singular(row.name)} ${p.no||row.people.indexOf(p)+1}`;}
function findP(pid){for(const row of S.bunks){const p=row.people.find(x=>x.id===pid);if(p)return {p,row};}return null;}
const rowById=rid=>S.bunks.find(r=>r.id===rid);
const wantF=p=>RATION_LEVEL[p.f];
// Water a day: the Weather table's water rations where the hold is (2 in extreme heat), doubled by Bilge Flux
const waterNeed=p=>(p.flux&&!p.ease?2:1)*(SHIPID?waterFor(SHIPID):1);
const wantW=p=>RATION_LEVEL[p.w]*waterNeed(p);
function fedRec(pid){const j=jour();j.fed=j.fed||{};return j.fed[pid]||(j.fed[pid]={f:0,w:0,sp:{}});}
const fedNow=pid=>{const j=jour();return (j.fed&&j.fed[pid])||{f:0,w:0,sp:{}};};
const sick=p=>!!(p.flux||p.rot||p.fever);

// A list of names for the log, short enough for a big ship: whole groups by name, five at most, then a count.
function whoList(xs){
  const parts=[],byRow=new Map();
  for(const x of xs){if(!byRow.has(x.row))byRow.set(x.row,[]);byRow.get(x.row).push(x);}
  for(const [row,ys] of byRow){
    if(row.people.length>1&&ys.length===row.people.length)parts.push({t:`the ${lc(row.name)} (${ys.length})`,n:ys.length});
    else for(const y of ys)parts.push({t:pname(y.p,row),n:1});
  }
  let shown=parts.slice(0,parts.length>5?4:5).map(x=>x.t);
  const rest=parts.slice(shown.length).reduce((a,x)=>a+x.n,0);
  if(rest)shown.push(`${rest} other${rest===1?"":"s"}`);
  return shown.length<2?shown.join(""):shown.slice(0,-1).join(", ")+" and "+shown[shown.length-1];
}

/* ---- Feeding: down the list, top first, each soul to their own share ---- */
function feedableAny(l,drink){
  const it=item(l.item);
  if(l.hid||l.sun||it.kind!=="food"||!(it.rat>0))return false;
  if(drink)return !!it.water;
  return !it.water&&FEED_FOOD_CATS.includes(it.cat);
}
function feedable(l,drink){return l.units>0&&feedableAny(l,drink);}
// Ladles out rations from the stores, opening a unit only when the last is used up.
function dispenser(drink){
  const pool={false:0,true:0},poolProps=new Set(),spItems=new Set();let total=0;
  const d={
    last:new Set(),spItems,
    give(want,sp){
      let got=0;d.last=new Set();
      while(got<want-1e-9){
        if(pool[sp]>1e-9){const t=Math.min(pool[sp],want-got);pool[sp]-=t;got+=t;if(sp)poolProps.forEach(x=>d.last.add(x));continue;}
        const lots=S.lots.filter(l=>feedableAny(l,drink)&&avail(l,sp)>0).sort((a,b)=>urgency(a)-urgency(b)||(a.form==="cargo")-(b.form==="cargo"));
        const l=lots[0];if(!l)break;
        const it=item(l.item);
        let n=unitsForRations(it,want-got);n=Math.min(n,avail(l,sp));if(n<=0)break;
        take(l,n,sp);jot("rem",l.item,n);ateRations(it,n);total+=n*it.rat;
        if(sp){poolProps.clear();if(it.spoil)poolProps.add(it.spoil);spItems.add(lc(it.name));}
        pool[sp]+=n*it.rat;
      }
      if(sp)poolProps.forEach(x=>d.last.add(x));
      return got;
    },
  };
  return d;
}
// Feed every soul who has not yet had their share today. Returns false if nothing was given.
function feedNow(){
  if(!S.bunks.length)return false;
  let gotF=0,gotW=0,water=false;const halfBy=[],shortOf=[],spoiled=[],spItems=new Set();
  for(const drink of [false,true]){
    const d=dispenser(drink);
    for(const x of people()){
      const p=x.p;if(p.ash)continue;
      const r=fedRec(p.id),want=(drink?wantW(p):wantF(p))-(drink?r.w:r.f);
      if(want<=1e-9)continue;
      let got=d.give(want,false);
      if(got<want-1e-9&&!p.nsp){
        const g2=d.give(want-got,true);
        if(g2>0){got+=g2;for(const pr of d.last)r.sp[pr]=1;if(!spoiled.includes(x))spoiled.push(x);if(drink)water=true;}
      }
      if(drink){r.w+=got;gotW+=got;}else{r.f+=got;gotF+=got;}
      if(got<want-1e-9){if(!shortOf.includes(x))shortOf.push(x);}
    }
    d.spItems.forEach(x=>spItems.add(x));
  }
  for(const x of people()){if(!x.p.ash&&(x.p.f==="half"||x.p.w==="half")&&!shortOf.includes(x))halfBy.push(x);}
  if(!gotF&&!gotW)return false;
  logLine(say("feed",gotF?`${fmt(gotF)} food ration${gotF===1?"":"s"}`:"",gotW?`${fmt(gotW)} water ration${gotW===1?"":"s"}`:"",!shortOf.length));
  if(halfBy.length)logLine(say("shortFeed",whoList(halfBy),shipName(SHIPID)));
  if(spoiled.length)logLine(say("ateSpoiled",whoList(spoiled),shipName(SHIPID),[...spItems].join(" and ")||"stores",water),true);
  if(shortOf.length)logLine(line("shortRan",{who:whoList(shortOf)}),true);
}
// What is still owed today, counted in souls.
function hunger(){
  let food=0,water=0,crew=0;
  for(const {p} of people()){crew++;if(p.ash)continue;const r=fedNow(p.id);if(r.f<wantF(p)-1e-9)food++;if(r.w<wantW(p)-1e-9)water++;}
  return {crew,food,water};
}
// Rations eaten by hand: given to one soul, or shared down the list to those still owed.
function shareRations(drink,amount,pid,sp,prop){
  if(!S.bunks.length||amount<=0)return;
  const give=(p,a)=>{const r=fedRec(p.id);if(drink)r.w+=a;else r.f+=a;if(sp&&prop)r.sp[prop]=1;};
  if(pid){const x=findP(pid);if(x)give(x.p,amount);return;}
  let left=amount;
  for(const {p} of people()){
    if(left<=1e-9)break;if(p.ash)continue;
    const r=fedNow(p.id),want=(drink?wantW(p):wantF(p))-(drink?r.w:r.f);if(want<=1e-9)continue;
    const a=Math.min(want,left);give(p,a);left-=a;
  }
}

/* ---- The day's reckoning for one soul ---- */
function dayOf(p){
  const r=fedNow(p.id),need=waterNeed(p);
  if(p.ash)return {fl:"full",wl:"full",ate:true,props:[]};
  const F=p.rot&&!p.ease?0:r.f,W=r.w;
  const fl=F>=1-1e-9?"full":F>=0.5-1e-9?"half":"none";
  const wl=W>=need-1e-9?"full":W>=need/2-1e-9?"half":"none";
  return {fl,wl,ate:r.f>0,props:Object.keys(r.sp||{}).filter(k=>SPOIL[k])};
}
// Every save owed at the coming sunrise, without rolling any of them.
function savesOwed(shore){
  const out=[];
  for(const x of people()){
    const p=x.p,d=dayOf(p);
    for(const k of ["flux","rot","fever"])if(p[k]){
      if(p.ther){out.push({x,k,kind:"dis",dc:DIS[k].dc,ther:true});continue;}
      out.push({x,k,kind:"dis",dc:DIS[k].dc,adv:!!(p.adv||p.tend),auto:!!p.rd,five:k==="fever"});
    }
    if(shore)continue; // ashore only sickness is reckoned: meals are bought, not drawn from a hold
    if(d.fl!=="none"&&d.wl!=="none"&&(d.fl==="half"||d.wl==="half"))out.push({x,k:"r",kind:"short",dc:SHORT_DC(d.fl,d.wl),why:d.fl==="half"&&d.wl==="half"?"half food and half water":d.fl==="half"?"half food":"half water",adv:!!p.adv,auto:!!p.re});
    for(const pr of d.props)out.push({x,k:"s_"+pr,kind:"spoil",prop:pr,dc:SPOIL[pr].dc,adv:!!p.adv,auto:!!p.rd});
  }
  return out;
}
function rollSave(p,dc,adv){
  const a=rnd(20),b=adv?rnd(20):0,die=Math.max(a,b),tot=die+(+p.con||0);
  return {die,tot,pass:tot>=dc,by5:tot<=dc-5};
}
// At sunrise: the reckoning is made, exhaustion is laid on, ills take hold or let go.
function reckonBunks(marks,shore){
  if(!S.bunks.length)return;
  marks=marks||{};
  const without={food:[],water:[]},failed=[],rolledFail=[],worse={},better={},caught={},poisoned=[],dead=[];
  const add=(x,n)=>{const p=x.p,was=p.ex||0;p.ex=Math.min(6,was+n);if(p.ex>=6&&was<6)dead.push(x);};
  const owed=savesOwed(shore),DAY=new Map(people().map(x=>[x.p,dayOf(x.p)]));
  const result=(o)=>{
    const p=o.x.p;
    if(o.ther)return {pass:true};
    if(o.auto){const r=rollSave(p,o.dc,o.adv);if(!r.pass)rolledFail.push(`${pname(p,o.x.row)} ${r.tot} vs DC ${o.dc}`);return r;}
    const m=(marks[p.id]||{})[o.k];
    // A save no one marked is rolled for them (the dawn asks first, naming who)
    if(!m){const r=rollSave(p,o.dc,o.adv);if(!r.pass)rolledFail.push(`${pname(p,o.x.row)} ${r.tot} vs DC ${o.dc}`);return r;}
    return {pass:m==="p",by5:m==="f5"};
  };
  // The ills first: the night's short rest is when a sickness is fought.
  for(const o of owed.filter(o=>o.kind==="dis")){
    const p=o.x.p,k=o.k,r=result(o);
    if(o.ther)delete p.ther;
    if(k==="flux"){
      if(r.pass){if((p.fluxLv||0)>0){p.fluxLv--;p.ex=Math.max(0,(p.ex||0)-1);}else{delete p.flux;delete p.fluxLv;(better.flux=better.flux||[]).push(o.x);}}
      else{p.fluxLv=(p.fluxLv||0)+1;add(o.x,1);(worse.flux=worse.flux||[]).push(o.x);if(!o.auto)failed.push(o.x);}
    }else if(k==="rot"){
      if(r.pass&&(shore||DAY.get(p).ate)){delete p.rot;(better.rot=better.rot||[]).push(o.x);}
      else if(!r.pass){add(o.x,1);(worse.rot=worse.rot||[]).push(o.x);if(!o.auto)failed.push(o.x);}
    }else if(k==="fever"){
      if(r.pass){p.feverP=(p.feverP||0)+1;if(p.feverP>=2){delete p.fever;delete p.feverP;(better.fever=better.fever||[]).push(o.x);}}
      else if(r.by5){add(o.x,1);(worse.fever=worse.fever||[]).push(o.x);if(!o.auto)failed.push(o.x);}
    }
  }
  // Hunger and thirst: one level at most in a day, whether gone without or failed on short rations.
  if(!shore)for(const x of people()){
    const d=DAY.get(x.p)||dayOf(x.p);
    if(!x.p.ash&&(d.fl!=="full"||d.wl!=="full"))x.p.wshort=true;else delete x.p.wshort; // a long rest needs a full day's food and water
    if(d.fl==="none")without.food.push(x);
    if(d.wl==="none")without.water.push(x);
    if(d.fl==="none"||d.wl==="none")add(x,1);
  }
  for(const o of owed.filter(o=>o.kind==="short")){const r=result(o);if(!r.pass){add(o.x,1);if(!o.auto)failed.push(o.x);}}
  // Spoiled stores: poisoned until the next sunrise, and the sickness they carry.
  for(const o of owed.filter(o=>o.kind==="spoil")){
    const p=o.x.p,r=result(o);if(r.pass)continue;
    p.pois=S.day+1;if(!poisoned.includes(o.x))poisoned.push(o.x);
    const dn=SPOIL[o.prop].dis,k=DIS_OF[dn];
    if(k&&!p[k]){p[k]=true;if(k==="fever")p.feverP=0;(caught[k]=caught[k]||[]).push(o.x);}
    if(!o.auto&&!failed.includes(o.x))failed.push(o.x);
  }
  // Remedies last only until this sunrise.
  for(const {p} of people()){delete p.ease;delete p.tend;}
  // The log, one line to a kind.
  if(without.food.length||without.water.length)logLine(say("without",without.food.length?whoList(without.food):"",without.water.length?whoList(without.water):""),true);
  if(rolledFail.length)logLine(line("rolledLost",{list:rolledFail.slice(0,5).join("; ")+(rolledFail.length>5?`; and ${rolledFail.length-5} more`:"")}),true);
  if(failed.length)logLine(line("tableFailed",{who:whoList(failed)}),true);
  for(const k of Object.keys(DIS)){
    if(worse[k])logLine(say("disWorsen",whoList(worse[k]),DIS[k].name),true);
    if(better[k])logLine(say("disRecover",whoList(better[k]),DIS[k].name,better[k].length));
    if(caught[k])logLine(say("disCaught",whoList(caught[k]),DIS[k].name,shipName(SHIPID),Object.keys(SPOIL).filter(pr=>SPOIL[pr].dis===DIS[k].name).map(pr=>({Stagnant:"water",Rancid:"stores",Fishy:"fish"}[pr]||"stores"))[0]),true);
  }
  if(poisoned.length&&!Object.keys(caught).length)logLine(line("poisoned",{who:whoList(poisoned)}),true);
  for(const x of dead)logLine(line("sixLevels",{name:pname(x.p,x.row)}),true);
}

/* ---- Supplies, counted by the bunks ---- */
function rationNeeds(){
  let F=0,W=0,cf=0,cw=0;
  for(const {p} of people()){if(p.ash)continue;F++;W+=waterNeed(p);cf+=wantF(p);cw+=wantW(p);}
  return {full:{f:F,w:W},cur:{f:cf,w:cw},half:{f:F/2,w:W/2}};
}

/* ---- The Bunks tab ---- */

/* ---- The dawn report for one place's bunks. Marks are the table's passes and failures. ---- */
let DMARKS={};
function bunkReport(id,feedAll){
  if(!S.bunks.length)return "";
  if(feedAll)feedNow();
  const ps=people(),bits=[];
  const by=f=>ps.filter(f);
  const full=by(x=>!x.p.ash&&dayOf(x.p).fl==="full"&&dayOf(x.p).wl==="full");
  const hf=by(x=>!x.p.ash&&dayOf(x.p).fl==="half"),hw=by(x=>!x.p.ash&&dayOf(x.p).wl==="half");
  const ash=by(x=>x.p.ash),wf=by(x=>dayOf(x.p).fl==="none"),ww=by(x=>dayOf(x.p).wl==="none");
  const list=xs=>esc(whoList(xs));
  const fed=[];
  if(full.length)fed.push(`${full.length} full`);
  if(hf.length)fed.push(`half food: ${list(hf)}`);
  if(hw.length)fed.push(`half water: ${list(hw)}`);
  if(ash.length)fed.push(`fed ashore: ${list(ash)}`);
  bits.push(`<p><b>Fed${feedAll?", once the stores are shared out":" so far"}:</b> ${fed.join("; ")||"no one yet"}.</p>`);
  if(wf.length||ww.length)bits.push(`<p class="warn"><b>Going without:</b> ${[wf.length&&"no food for "+list(wf),ww.length&&"no water for "+list(ww)].filter(Boolean).join("; ")}. A level of exhaustion each at sunrise.</p>`);
  bits.push(...saveLines(id,savesOwed(),list));
  const shortN=ps.filter(x=>{const d=dayOf(x.p);return !x.p.ash&&(d.fl==="half"||d.wl==="half");});
  if(shortN.length)bits.push(`<p class="note">On short rations today: hunger and thirst exhaustion won't clear on a short rest for ${list(shortN)}.</p>`);
  const flux=ps.filter(x=>x.p.flux);if(flux.length)bits.push(`<p class="note">Bilge Flux: ${list(flux)} ${flux.length===1?"needs":"need"} double water, and ${flux.length===1?"saves":"save"} DC 13 at each short rest.</p>`);
  if(ash.length)bits.push(`<p class="note">Still eating ashore: ${list(ash)}. Untick them once you sail.</p>`);
  const edge=ps.filter(x=>(x.p.ex||0)>=5);if(edge.length)bits.push(`<p class="warn">${edge.map(x=>`${esc(pname(x.p,x.row))} has ${x.p.ex} level${x.p.ex===1?"":"s"} of exhaustion${x.p.ex>=6?"":": one more is death"}.`).join(" ")}</p>`);
  return `<div class="bunkrep">${bits.join("")}</div>`;
}
// Saves still unmarked among the places that wake.
function unmarkedList(ids){const out=[];dform.querySelectorAll(".mk").forEach(b=>{if(ids.includes(b.dataset.place)&&!((DMARKS[b.dataset.place]||{})[b.dataset.pid]||{})[b.dataset.k]){const line=b.closest(".saveline"),head=line?(line.querySelector("b")||{}).textContent||"":"";out.push(`${b.textContent.replace(/ [\u2713\u2717].*$/,"").trim()}: ${head.replace(/:$/,"")}`);}});return out;}
function unmarked(ids){let n=0;dform.querySelectorAll(".mk").forEach(b=>{if(ids.includes(b.dataset.place)&&!((DMARKS[b.dataset.place]||{})[b.dataset.pid]||{})[b.dataset.k])n++;});return n;}
function wireMarks(){
  const paint=b=>{const m=((DMARKS[b.dataset.place]||{})[b.dataset.pid]||{})[b.dataset.k]||"";b.className="mk"+(m?" mk-"+m:"");const base=b.textContent.replace(/ [✓✗].*$/,"");b.textContent=base+(m==="p"?" ✓":m==="f"?" ✗":m==="f5"?" ✗ 5+":"");};
  const set=(b,m)=>{const pl=DMARKS[b.dataset.place]=DMARKS[b.dataset.place]||{},pm=pl[b.dataset.pid]=pl[b.dataset.pid]||{};if(m)pm[b.dataset.k]=m;else delete pm[b.dataset.k];paint(b);};
  dform.querySelectorAll(".mk").forEach(b=>b.onclick=ev=>{
    ev.preventDefault();
    const m=((DMARKS[b.dataset.place]||{})[b.dataset.pid]||{})[b.dataset.k]||"";
    const order=b.dataset.five?["","p","f","f5"]:["","p","f"];
    set(b,order[(order.indexOf(m)+1)%order.length]);
  });
  dform.querySelectorAll(".saveline button[data-all]").forEach(a=>a.onclick=ev=>{ev.preventDefault();a.closest(".saveline").querySelectorAll(".mk").forEach(b=>set(b,a.dataset.all));});
}

/* ---- What arrives at a storehouse on its own ---- */
const EVERY={1:"daily",5:"weekly",25:"monthly"};
function projF(){ // the hold's weight once the loose stores are packed at dawn
  let f=0;const loose={};
  for(const l of S.lots){
    const it=item(l.item);
    if(l.form==="loose"&&it.per){const k=lotKey(l);const g=loose[k]||(loose[k]={u:0,s:0,it});g.u+=l.units||0;g.s+=l.spoiled||0;}
    else f+=lotF(l);
  }
  for(const g of Object.values(loose))f+=(Math.floor(g.u/g.it.per)+Math.floor(g.s/g.it.per))*(g.it.f||0);
  return f;
}
function produce(){
  const s=ship();if(!isStore(s))return;
  const M=maxF();
  for(const p of toArr(s.production).filter(Boolean)){
    const it=item(p.item);if(!it||!CAT[p.item]&&!S.custom[p.item])continue;
    const every=+p.every||1,start=+p.start||0;
    if(S.day<=start||(S.day-start)%every!==0)continue;
    const form=it.solo?"solo":(p.form==="cargo"&&it.per?"cargo":"loose");
    const qty=Math.max(1,+p.qty||1);
    const die=it.kind!=="food"?"never":(it.keep==="perish"?"perish":(it.keep||"never"));
    const words=form==="cargo"?camt(it,qty):amt(it,qty);
    const f0=projF();
    const l=addLot(p.item,form,qty,die,true);
    if(M!=null&&projF()>M&&projF()>f0){S.lots=S.lots.filter(x=>x!==l);logLine(say("noroom",words,dispName(it)));continue;}
    toCold(l,"deed:"+p.item);
    logLine(say("produce",words,dispName(it)));jot("add",p.item,lotSingles(l,qty));
  }
}

/* ---- What beasts and things produce, each dawn (or each week or month) ---- */
function rollDice(t){t=String(t||"1").trim();const m=t.match(/^(\d*)d(\d+)(?:\s*([+-])\s*(\d+))?$/i);if(!m)return Math.max(0,parseInt(t)||0);let n=0;for(let i=0;i<(+m[1]||1);i++)n+=rnd(+m[2]);if(m[3])n+=(m[3]==="-"?-1:1)*(+m[4]);return Math.max(0,n);}
function yieldAll(){
  if(S.eggs){S.bank=S.bank||{};S.bank["live-chicken"]=(S.bank["live-chicken"]||0)+S.eggs;S.eggs=0;} // holds kept before producing was general
  for(const it of CATALOG.concat(Object.values(S.custom))){
    const p=it.produces;if(!p||!item(p.item)||(!CAT[p.item]&&!S.custom[p.item]))continue;
    const every=+p.every||1;if(every>1&&S.day%every!==0)continue;
    const count=S.lots.filter(l=>l.item===it.id&&!l.sun).reduce((a,l)=>a+avail(l,false),0);if(count<=0)continue;
    let made=0;for(let i=0;i<count;i++)made+=rollDice(p.dice);
    const out=item(p.item),make=Math.max(1,+p.make||1);
    S.bank=S.bank||{};const bank=(S.bank[it.id]||0)+made;const whole=Math.floor(bank/make);S.bank[it.id]=bank%make;
    if(it.id==="live-chicken"&&p.item==="eggs"&&make===12){ // the hens keep their own words
      logLine(say("eggs",made));
      if(whole>0){toCold(addLot("eggs","loose",whole,out.keep==="perish"?"perish":(out.keep||"d8"),true),it.id);jot("add","eggs",whole);logLine(say("dozen",amt(out,whole)+" of eggs",S.bank[it.id]));}
      continue;
    }
    if(whole<=0)continue;
    const die=out.kind!=="food"?"never":(out.keep==="perish"?"perish":(out.keep||"never"));
    toCold(addLot(p.item,out.solo?"solo":"loose",whole,die,true),it.id);jot("add",p.item,whole);
    logLine(say("yields",dispName(it).replace(/^live /,""),amt(out,whole),lc(out.name)));
  }
}
// The saves owed, one line to a kind, each name a button to mark passed or failed.
function saveLines(id,owed,list){
  const bits=[];
  const table=owed.filter(o=>!o.auto&&!o.ther),auto=owed.filter(o=>o.auto);
  const lines=new Map();
  for(const o of table){
    const key=o.kind==="short"?`r|${o.dc}|${o.why}`:o.kind==="dis"?`d|${o.k}`:`s|${o.prop}`;
    const head=o.kind==="short"?`Short rations, ${o.why} (DC ${o.dc})`:o.kind==="dis"?`${DIS[o.k].name} (DC ${o.dc}${o.k==="fever"?", fails by 5 or more for a level":""})`:`Ate spoiled stores, ${o.prop} (DC ${o.dc}, or poisoned${SPOIL[o.prop].dis?" and "+SPOIL[o.prop].dis:""})`;
    if(!lines.has(key))lines.set(key,{head,os:[]});lines.get(key).os.push(o);
  }
  const marks=DMARKS[id]||{};
  let li=0;
  for(const [,L] of lines){
    const lid=`${id}-${li++}`;
    bits.push(`<div class="saveline" data-line="${esc(lid)}"><b>${esc(L.head)}:</b> ${L.os.map(o=>{const m=(marks[o.x.p.id]||{})[o.k]||"";return `<button type="button" class="mk${m?" mk-"+m:""}" data-place="${esc(id)}" data-pid="${esc(o.x.p.id)}" data-k="${esc(o.k)}" ${o.five?'data-five="1"':""}>${esc(pname(o.x.p,o.x.row))}${o.adv?" (adv)":""}${m==="p"?" &#10003;":m==="f"?" &#10007;":m==="f5"?" &#10007; 5+":""}</button>`;}).join(" ")} <button type="button" class="sm" data-all="p">All passed</button> <button type="button" class="sm" data-all="f">All failed</button></div>`);
  }
  if(auto.length)bits.push(`<p><b>The larder rolls at sunrise for:</b> ${list([...new Set(auto.map(o=>o.x))])}.</p>`);
  const ther=owed.filter(o=>o.ther);if(ther.length)bits.push(`<p class="tag">Theriac carries ${list(ther.map(o=>o.x))} through their next save.</p>`);
  return bits;
}
// Ashore no hold is kept, but sickness is still fought at each short rest.
const shoreSick=pid=>{const p=store.get("places/"+pid);return !!p&&p.kind==="ashore"&&peopleAt(pid).some(x=>x.flux||x.rot||x.fever);};
function shoreReport(id){
  let h="";stage(id,()=>{const list=xs=>esc(whoList(xs));const bits=saveLines(id,savesOwed(true),list);if(bits.length)h=`<div class="bunkrep">${bits.join("")}</div>`;return false;});
  return h;
}
/* ---- One place's dawn. Runs inside onHold or act, standing in that hold. ---- */
function dawnHere(seen,burn,marks){
  if(S.day!==seen)return false; // a shipmate already greeted this dawn
  // The bunks are reckoned: who ate, who went short, who rolls, who sickens and who mends.
  reckonBunks(marks);
  if(!coldOn())warmAll();
  S.day++;
  S.lastDawn={at:Date.now(),by:DEVICE,day:S.day};
  logLine(say(here()?"storeDawn":"dawn"),false,true);
  const shared={},thumbed=new Set();let quiet=0;
  for(const l of S.lots){
    const it=item(l.item);
    if(it.kind!=="food"||l.units<=0||l.die==="never"||l.sun)continue;
    if(l.die==="perish"){
      l.fp=(l.fp||0)-(l.cold?1:FP);
      if(l.fp<=0){l.fp=0;const n=l.units;l.spoiled+=n;l.units=0;logLine(say("perish",lc(it.name),lotAmt(l,n)),true);}
      else quiet++;
      continue;
    }
    if(l.die==="turning"){const x=loseFrac(l,10);logLine(say("turning",it.name,lc(it.name),x.roll,x.pct,lotAmt(l,x.lost)),true);continue;}
    // Behind the curtain: a lot that just stepped down skips the next morning's roll (not at d4),
    // so bad luck can't strip a lot two days running. The Keeper's thumb still rules.
    if(l.rest&&!l.fate){delete l.rest;quiet++;continue;}
    let v;
    if(l.fate)thumbed.add(l.die);
    if(l.fate==="down")v=1;               // the Keeper's thumb, never shown
    else if(l.fate==="hold")v=0;
    else if(S.shared){if(!shared[l.die])shared[l.die]=rnd(parseInt(l.die.slice(1)));v=shared[l.die];}
    else v=rnd(parseInt(l.die.slice(1)));
    if(v===1&&l.cold&&!l.fate)v=rnd(parseInt(l.die.slice(1))); // the cold rolls at advantage: both must come up 1
    if(l.fate&&!l.fateAll){delete l.fate;delete l.fateAll;}
    if(v===1){doStep(l);if(!DICE.includes(l.die)){delete l.fate;delete l.fateAll;}else if(l.die!=="d4")l.rest=1;}else quiet++;
  }
  // A die the Keeper's thumb pressed on is left out of the shared tally, so the log never contradicts itself.
  const told=Object.entries(shared).filter(([d])=>!thumbed.has(d));
  if(S.shared&&told.length)logLine("Shared dice cast: "+told.map(([d,v])=>d+" "+v).join(", ")+".");
  if(quiet)logLine(say("quiet",quiet));
  // Hens lay, cows give milk: whatever produces, produces.
  yieldAll();
  // Fruit laid out in the sun comes in dried.
  for(const l of S.lots){
    if(!l.sun||S.day<l.dryOn)continue;
    const to=DRIES[l.item];delete l.sun;delete l.dryOn;if(!to)continue;
    const n=(l.units||0)+(l.spoiled||0),from=l.item;
    const words=amt(item(from),n);
    l.item=to;l.die=item(to).keep||"d20";delete l.fate;delete l.fateAll;
    jot("add",to,lotSingles(l,n));
    logLine(say("dryDone",words,lc(item(from).name)));
  }
  // Charcoal laid out on deck dries.
  for(const l of S.lots){
    if(l.wet&&l.dryOn&&S.day>=l.dryOn){l.wet=false;delete l.dryOn;logLine(say("dried",lotAmt(l,(l.units||0))));}
  }
  // The furnaces, if the quartermaster said so.
  if(burn)burnFuel();
  // Storehouses take in what they produce.
  produce();
  // The quartermaster packs loose goods away.
  const M0=maxF(),fBefore=holdF();
  repack();
  if(M0!=null&&holdF()>M0&&holdF()>fBefore)logLine(here()?"The loose stores, packed away at last, fill the storehouse past its walls. It is Overfilled!":say("overload"),true);
}
function fuelInfo(s,hold){ // for the dawn list: days of fuel left in a given hold
  const need=FUEL_NEED[s.size||"Medium"]||8;
  const lots=toArr(hold.lots).filter(l=>l&&isFuel(l.item)&&!l.hid);
  const dry=lots.filter(l=>!l.wet).reduce((a,l)=>a+(l.units||0)*(l.form==="cargo"?CAT[l.item].per:1),0);
  return {need,dry,days:Math.floor(dry/need)};
}
function burnFuel(){
  const s=ship();if(!s.fuel||isStore(s))return;
  let need=FUEL_NEED[s.size||"Medium"]||8;
  for(const id of FUELS){
    if(need<=0)break;
    const f=CAT[id],want=Math.min(need,itemAvail(id,true));if(want<=0)continue;
    takeAcross(id,want,true);jot("rem",id,want);need-=want;
    logLine(say("burn",want%f.per===0&&want>=f.per?camt(f,want/f.per):amt(f,want),lc(f.name)));
  }
}

/* ---- The dawn list: every ship and storehouse, wake the ones you choose ---- */
const PICK_KEY="oceana-larder-dawn-pick";
function summaryHtml(id,hold,feedAll){
  const s=SHIPS[id]||{};
  const sv=S,si=SHIPID,sq=LOGQ;S=loadHold(id,storeGet);SHIPID=id;LOGQ=[]; // read it as though standing in it; a look ahead writes nothing
  try{
    const j=jour();
    const list=(o)=>Object.entries(o).map(([k,n])=>tidy(listOne(k,n))).join(", ");
    const listOne=(k,n)=>{const it=item(k),q=qtyWords(it,n),nm=lc(it.name);
      if(it.kind==="live"&&/ \(live\)$/.test(nm)&&!/ (coops?|pairs?)$/.test(q)){const base=nm.replace(/ \(live\)$/,"");const pl=base===it.w||base===it.wp?(n===1?it.w:it.wp):(n===1?base:base+"s");return esc(`${fmt(n)} live ${pl}`);}if(/ dozen$/.test(q))return esc(q+" "+nm);
      return esc(/ (cargo units?|barrels?|crates?|bales?|sacks?|casks?|chests?|coops?|pairs?)$/.test(q)||![it.w,it.wp].includes(nm)?q+" of "+nm:q);};
    const bits=[];
    if(Object.keys(j.add).length)bits.push(`<b>Added:</b> ${list(j.add)}`);
    if(Object.keys(j.rem).length)bits.push(`<b>Removed:</b> ${list(j.rem)}`);
    if(Object.keys(j.stash).length)bits.push(`<b>Stashed:</b> ${list(j.stash)}`);
    if(Object.keys(j.unstash).length)bits.push(`<b>Brought out:</b> ${list(j.unstash)}`);
    if(!bits.length)bits.push(`<span class="tag">Nothing came or went today.</span>`);
    const crew=bunkReport(id,feedAll);
    const hh=hunger();
    const feedB=!feedAll&&(hh.food||hh.water)?`<p><button class="sm" type="submit" value="x-feed-${esc(id)}">Feed the Crew</button></p>`:"";
    let fuel="";
    if(s.fuel&&!isStore(s)){const f=fuelInfo(s,S);fuel=f.dry>0?`<label class="inline"><input type="checkbox" name="fuel-${esc(id)}" checked> Burn fuel (${f.days} day${f.days===1?"":"s"} left${f.dry<f.need?", not enough for a full day":""})</label>`:`<p class="tag">The furnaces are cold: no dry charcoal aboard.</p>`;}
    return `<div class="dsum">${bits.map(x=>`<p>${x}</p>`).join("")}${crew}${feedB}${fuel}</div>`;
  }finally{S=sv;SHIPID=si;LOGQ=sq;}
}

/* ---- Dawn: the tools' Dawn Breaks dialog shows each hold's day under its name, with the saves
   to mark at the table; the hold's own reckoning runs as the place's first dawn step. ---- */
const hasHold = pid => { const p = store.get("places/" + pid); return !!p && (p.kind === "ship" || p.kind === "store"); };
const DAWN_PICK = {
  top(state) {
    if (state.form.feedall === undefined) state.form.feedall = true;
    return `<label class="inline feedall"><input type="checkbox" name="feedall" data-dawn="1" ${state.form.feedall ? "checked" : ""}> Feed every place that wakes from its own stores first</label>
      <p class="note">${state.form.feedall ? "The bunks below are counted as though the stores were shared out first, so only those whose stores truly run out go without." : "The bunks below are counted as things stand now."} Tap a name to mark a save passed or failed at the table. Anyone left unmarked is rolled for at sunrise.</p>`;
  },
  html(pid, state) {
    if (shoreSick(pid)) { if (!state.form._fresh) { DMARKS = {}; state.form._fresh = true; } const r = shoreReport(pid); return r ? `<h3 class="sub3">Sickness ashore at ${esc((store.get("places/" + pid) || {}).name || "")}</h3>` + r : ""; }
    if (!hasHold(pid) || (!store.get("holds/" + pid) && !peopleAt(pid).length)) return ""; // an empty place with no one in it has nothing to reckon; people in an empty hold go without
    if (state.form.feedall === undefined) state.form.feedall = true;
    if (!state.form._fresh) { DMARKS = {}; state.form._fresh = true; }
    const s = SHIPS[pid] || {}, fuelKey = "fuel-" + pid;
    let h = summaryHtml(pid, null, !!state.form.feedall);
    if (state.form[fuelKey] === false) h = h.replace(`name="${fuelKey}" checked`, `name="${fuelKey}"`);
    return h.replace(`name="${fuelKey}"`, `name="${fuelKey}" data-dawn="1"`);
  },
  wire(form, state, reopen) {
    wireMarks();
    const fa = form.querySelector("input[name=feedall]"); if (fa) fa.onchange = () => reopen();
    form.querySelectorAll("button[value^=x-feed-]").forEach(b => b.onclick = async ev => {
      ev.preventDefault();
      const id = b.value.slice(7);
      const r = await onHold(id, () => feedNow());
      if (!r || !r.committed) toast("There is nothing there the crew can eat or drink.");
      reopen();
    });
  },
  confirm(ids, state, back) {
    state.form.marks = clone(DMARKS);
    const left = unmarkedList(ids), n = left.length;
    if (!n) return Promise.resolve(true);
    return new Promise(res => {
      const h = coreAsk(`<h2>Roll These for Them?</h2><p class="sub">${n} save${n === 1 ? " isn't" : "s aren't"} marked, so the tools will roll ${n === 1 ? "it" : "them"} at sunrise:</p><ul>${left.map(x => `<li>${esc(x)}</li>`).join("")}</ul><div class="row"><button class="sm" type="submit" value="x-back">Go back and mark them</button></div>`, () => res(true), "Roll them", { noCancel: true });
      h.pop.querySelector("button[value=x-back]").onclick = ev => { ev.preventDefault(); h.close(); res(false); back(); };
    });
  },
};
function larderDawn(ctx, pid) {
  if (shoreSick(pid)) {
    const marks = ((ctx.form || {}).marks || {})[pid] || {};
    const res = stage(pid, () => { reckonBunks(marks, true); }, p => ctx.get(p));
    if (res) { for (const k in res.people) ctx.set(k, res.people[k]); for (const l of res.logs) ctx.line(l.t, { place: pid, bad: l.b || undefined, kind: "larder" }); }
    return;
  }
  if (!hasHold(pid) || (!ctx.get("holds/" + pid) && !peopleAt(pid).length)) return;
  const form = ctx.form || {};
  const feedAll = form.feedall !== false;
  const burn = form["fuel-" + pid] !== false;
  const marks = (form.marks || {})[pid] || {};
  const get = p => ctx.get(p);
  const res = stage(pid, () => { const seen = S.day; if (feedAll) feedNow(); return dawnHere(seen, burn, marks); }, get);
  if (!res) return;
  ctx.set("holds/" + pid, res.hold);
  for (const k in res.people) ctx.set(k, res.people[k]);
  for (const l of res.logs) ctx.line(l.t, { place: pid, bad: l.b || undefined, flour: l.f || undefined, day: l.d, kind: "larder" });
}


$("feedBtn").onclick=()=>{
  const h=hunger();
  if(!h.crew){toast("There is no one in the bunks to feed. Take someone aboard on the Bunks tab.");return;}
  if(!h.food&&!h.water){toast("Everyone has already had their share today.");return;}
  if(!S.lots.some(l=>(h.food&&feedableAny(l,false)&&(l.units>0||l.spoiled>0))||(h.water&&feedableAny(l,true)&&(l.units>0||l.spoiled>0)))){toast("There is nothing here the crew can eat or drink.");return;}
  act(()=>feedNow(),()=>{const x=hunger();if(x.food||x.water)toast(`The stores ran short: ${[x.food&&`${x.food} still short of food`,x.water&&`${x.water} still short of water`].filter(Boolean).join(", ")}.`);});
};
function damage(){
  confirmBox("The Hold Is Struck","Has the hold flooded, or the ship been badly hurt? Every lot of provisions steps down one die, and charcoal not wrapped in oilskin is soaked.","Alas, it has",()=>act(struckBody));
}
/* The Keeper's Cabin strikes a hold by name, without opening the Larder. */
export async function strikeHold(pid){ return onHold(pid,()=>{struckBody();}); }
function struckBody(){
  {
    logLine(say("struck"),true,true);
    for(const l of S.lots){
      const it=item(l.item);
      if(isFuel(l.item)&&!l.oil&&!l.wet&&l.units>0){l.wet=true;delete l.dryOn;logLine(say("soaked",lotAmt(l,l.units),lc(it.name)),true);continue;}
      if(it.kind!=="food"||l.units<=0||l.die==="never"||l.die==="perish")continue;
      if(l.die==="turning"){const x=loseFrac(l,10);logLine(line("turningAgain",{lot:lotName(l),n:lc(it.name),roll:x.roll,pct:x.pct,lost:lotAmt(l,x.lost),count:x.lost}),true);}
      else doStep(l,"seawater and ruin");
    }
  }
}

/* ---------------- Stowing ---------------- */
function addLot(id,form,qty,die,silent,spoiled,fp){
  const it=item(id);
  const l={id:S.seq++,item:id,form,units:qty,spoiled:spoiled||0,die};
  if(die==="perish")l.fp=fp!=null?fp:keepDays(it)*FP;
  S.lots.push(l);
  if(!silent){logLine(say(here()?"storeStow":"stow",form==="cargo"?camt(it,qty):amt(it,qty),lc(it.name)));jot("add",id,lotSingles(l,qty));}
  return l;
}

/* ---------------- Rendering the hold ---------------- */
function rationsOf(l,n){const it=item(l.item);return n*(l.form==="cargo"?(it.per||1)*(it.rat||0):(it.rat||0));}
function setIfIdle(el,v){if(document.activeElement!==el)el.value=v;}
const DRAWN=new Map();
function setHtml(id,html){if(DRAWN.get(id)===html&&$(id).innerHTML!=="")return;DRAWN.set(id,html);$(id).innerHTML=html;}
function render(){
  if(!SHIPID)return;
  setIfIdle($("dayIn"),S.day);
  $("shipTitle").textContent=shipName(SHIPID);document.title=shipName(SHIPID)+" | The Ship's Larder";
  fillPay();
  $("sharedIn").checked=!!S.shared;
  const ck=Object.keys(S.custom).sort().join("|");
  if(ck!==lastCustomKeys){lastCustomKeys=ck;fillItems(true);}
  let food=0,water=0,sfood=0,swater=0,live=0;
  for(const l of S.lots){
    const it=item(l.item);
    if(it.kind==="live"){live+=avail(l,false);continue;}
    if(it.kind!=="food")continue;
    const g=rationsOf(l,l.units),b=rationsOf(l,l.spoiled);
    if(it.water){water+=g;swater+=b;}else{food+=g;sfood+=b;}
  }
  const crew=people().length,need=rationNeeds();
  const days=(v,n)=>n>0?fmt(Math.floor(v/n+1e-9)):"-";
  const three=(v,k)=>`<span class="three"><span>at half <em>${days(v,need.half[k])}</em></span><span class="cur">at current <em>${days(v,need.cur[k])}</em></span><span>at full <em>${days(v,need.full[k])}</em></span></span>`;
  // The place itself: a ship or a storehouse
  const F=holdF(),M=maxF(),s=ship(),st=isStore(s);
  $("kicker").textContent=st?"The Storehouse Ledger":"The Ship's Larder";
  $("holdSub").textContent=st?"Wherein every barrel, crate and bale ashore is counted, and the slow, patient hunger of time is reckoned each morning.":"Wherein every barrel, crate and bale is counted, and the slow, patient hunger of the sea is reckoned each morning.";
  $("papersBtn").textContent=st?"Storehouse Deeds":"Ship's Papers";
  $("dayLbl").textContent=st?"Day":"Day of the voyage";
  $("dmgBtn").hidden=st;$("rainBtn").hidden=st;$("cookBtn").hidden=st&&!s.hearth;
  $("addBtn").textContent=itemSel.value==="__new"?"Write Something New":(st?"Store It":"Stow It Below");
  let tl;
  if(st)tl=M==null?`<b>Stored:</b> ${tonsW(F)} <span class="tag">(no limit to its space)</span>`:`<b>Stored:</b> ${tonsText(F)} of ${tonsW(M)}`+(F>M?` <span class="over">Overfilled!</span>`:"");
  else tl=M==null?`<b>Tonnage:</b> ${tonsW(F)} aboard <span class="tag">(no limit set; see the Ship's Papers)</span>`
    :`<b>Tonnage:</b> ${tonsText(F)} of ${tonsW(M)}`+(F>M?` <span class="over">Overloaded: Sinking!</span>`:"");
  if(s.fuel&&!st){const need=FUEL_NEED[s.size||"Medium"]||8;const dry=FUELS.reduce((a,id)=>a+itemAvail(id,true),0);tl+=` <span class="sep">·</span> <b>Fuel:</b> ${Math.floor(dry/need)} day${Math.floor(dry/need)===1?"":"s"}`;}
  setHtml("tonLine",tl);
  $("tonLine").className="tonline"+(M!=null&&F>M?" sinking":"");
  setHtml("stats",[
    [fmt(food),"food ration"+(food===1?"":"s")+", sound"+(sfood?` <span class="spoiled">(+${fmt(sfood)} spoiled)</span>`:"")],
    [fmt(water),"water ration"+(water===1?"":"s")+", sound"+(swater?` <span class="spoiled">(+${fmt(swater)} spoiled)</span>`:"")],
    [three(food,"f"),"days of food"],
    [three(water,"w"),"days of water"],
    [fmt(crew),`soul${crew===1?"":"s"} ${st?"kept here":"aboard"}${people().some(x=>x.p.ash)?`, ${people().filter(x=>x.p.ash).length} fed ashore`:""}`],
    ...(live?[[live,live===1?"living beast aboard":"living beasts aboard"]]:[]),
  ].map(([b,t])=>`<div class="stat"><b>${b}</b><span>${t}</span></div>`).join(""));

  // The hold, by section, and the smuggler's hold beneath it
  const smug=!!s.smuggler&&!st;
  const mainLots=S.lots.filter(l=>!l.hid&&!l.cold),hidLots=S.lots.filter(l=>l.hid),coldLots=S.lots.filter(l=>l.cold);
  setHtml("holdBody",mainLots.length?rowsHtml(mainLots,false,smug):`<tr class="empty"><td colspan="7">The hold lies empty and echoing. Not a crumb, not a cask.</td></tr>`);
  const showSmug=smug||hidLots.length||(S.seized.length&&!st);
  $("smugCard").hidden=!showSmug;
  if(showSmug){
    const H=hidMaxF(),h=hidF();
    $("smugLine").innerHTML=!smug?`<span class="tag">No smuggler's hold is fitted, yet cargo lingers here.</span>`
      :H==null?`<b>Hidden:</b> ${tonsW(h)} <span class="tag">(set her Tonnage in the Ship's Papers to size the smuggler's hold)</span>`
      :H===0?`<span class="tag">She is too small to hide anything worth counting.</span>`
      :`<b>Hidden:</b> ${tonsText(h)} of ${tonsW(H)}`+(h>H?` <span class="over">Overstuffed!</span>`:"");
    setHtml("smugBody",hidLots.length?rowsHtml(hidLots,true,smug):`<tr class="empty"><td colspan="7">Nothing hidden. Nothing at all, inspector.</td></tr>`);
    $("seizedList").innerHTML=S.seized.length?`<h3 class="sub3">Seized Cargo</h3><table><tbody>${S.seized.map(z=>{
      const rows=z.lots.map(l=>{if(l.id==null)return "";return `<tr><td class="tag" style="padding-left:16px">${esc(tidy(lotAmt(l,(l.units||0)+(l.spoiled||0))+" of "+lc(item(l.item).name)))}</td><td style="text-align:right"><button class="sm" data-recover-lot="${z.id}:${l.id}">Recover</button></td></tr>`;}).join("");
      return `<tr><td><b>Seized on day ${z.day}</b></td><td style="text-align:right">${z.lots.length>1?`<button class="sm" data-recover="${z.id}">Recover All</button>`:""}</td></tr>${rows||`<tr><td class="tag" colspan="2">nothing at all</td></tr>`}`;}).join("")}</tbody></table>`:"";
  }
  const cold=coldOn(s),P=coldPlace(s);
  const showCold=cold||coldLots.length;
  $("coldCard").hidden=!showCold;
  if(showCold){
    $("coldTitle").textContent=st?"The Cold Cellar":"The Cold Hold";
    const C=coldMaxF(),c=coldF();
    $("coldLine").innerHTML=!cold?`<span class="tag">No ${P} is kept here any longer, yet something lingers in it.</span>`
      :C==null?`<b>Cold:</b> ${tonsW(c)} <span class="tag">(${st?"no limit to its space":"set her Tonnage in the Ship's Papers to size the cold hold"})</span>`
      :C===0?`<span class="tag">The ${P} has no room worth counting.</span>`
      :`<b>Cold:</b> ${tonsText(c)} of ${tonsW(C)}`+(c>C?` <span class="over">Overfilled!</span>`:"");
    setHtml("coldBody",coldLots.length?rowsHtml(coldLots,false,smug):`<tr class="empty"><td colspan="7">Nothing in the cold but the chill.</td></tr>`);
    // What is made here may go straight into the cold.
    const makers=[];
    if(st)for(const p of toArr(s.production).filter(Boolean)){const it=item(p.item);if(it.kind==="food"&&!makers.some(x=>x.k==="deed:"+p.item))makers.push({k:"deed:"+p.item,t:`${cap(lc(it.name))} from the deeds`});}
    for(const it of CATALOG.concat(Object.values(S.custom))){const p=it.produces;if(!p||!S.lots.some(l=>l.item===it.id))continue;const o=item(p.item);if(o.kind!=="food")continue;makers.push({k:it.id,t:`${cap(lc(o.name))} from the ${dispName(it).replace(/^live /,"")}`});}
    setHtml("coldMake",cold&&makers.length?`<div class="tag" style="margin-top:8px">Send straight into the cold when made:</div>${makers.map(x=>`<label class="inline" style="margin-right:14px"><input type="checkbox" data-make="${esc(x.k)}" ${S.coldMake&&S.coldMake[x.k]?"checked":""}> ${esc(x.t)}</label>`).join("")}`:"");
  }
  // Where new cargo goes: the hold, the smuggler's hold, or the cold.
  const into=[["hold",st?"Into the storehouse":"Into the hold"]];
  if(smug)into.push(["hid","Into the smuggler's hold"]);
  if(cold)into.push(["cold","Into the "+P]);
  const was=$("intoSel").value,ih=into.map(([v,t])=>`<option value="${v}">${t}</option>`).join("");
  if($("intoSel").innerHTML!==ih){$("intoSel").innerHTML=ih;if(into.some(x=>x[0]===was))$("intoSel").value=was;}
  $("intoWrap").hidden=into.length<2;
  renderFire();
  drawBunks($("bunkList"),SHIPID,{inLarder:true});
  syncTabs();
  const groups=[];
  for(const e of entries({place:SHIPID}).slice(0,300).reverse()){const d=e.day!=null?e.day:"";if(!groups.length||groups[groups.length-1].d!==d)groups.push({d,es:[]});groups[groups.length-1].es.push({t:e.text,b:e.bad,f:e.flour});}
  let lh="";
  for(let i=groups.length-1;i>=0;i--){
    lh+=`<div class="day">${groups[i].d!==""?"Day "+groups[i].d:"Elsewhere"}</div>`;
    for(const e of groups[i].es)lh+=e.f?`<div class="flour">${esc(e.t)}</div>`:`<p class="${e.b?"bad":""}">${esc(e.t)}</p>`;
  }
  setHtml("log",lh||`<p class="note">The log's pages are clean and waiting for ink.</p>`);
}
const btn=(a,l,t)=>`<button class="sm" data-a="${a}" data-id="${l.id}">${t}</button>`;
const canFire=()=>!here()||!!ship().battery;
function pickleable(l){return !!PICKLES[l.item]&&l.units>0&&DICE.includes(l.die)&&!l.sun;}
function dryable(l){return !!DRIES[l.item]&&l.units>0&&DICE.includes(l.die)&&!l.sun;}
function preserveHow(l){return saltable(l)?"salt":pickleable(l)?"pickle":dryable(l)?"dry":null;}
// Fresher pickles keep better: a lot still on the Keep it came with gives a d20, one that has slipped a d12.
function pickleKeep(l){const it=item(l.item);if(l.die==="perish")return saltKeep(l,PICKLES);return DICE.indexOf(l.die)<=DICE.indexOf(it.keep)?"d20":"d12";}
// Salted (or pickled from fresh) with more than a day's freshness left, it takes the best Keep of what it becomes; with less, one lower.
function saltKeep(l,map){const to=item((map||SALTS)[l.item]);const best=DICE.includes(to.keep)?to.keep:"d20";return (l.fp||0)>FP?best:stepDown(best);}
const vinPer=it=>it.rat>0?it.rat:1; // a flask of vinegar for every ration, or every unit of things that are not a meal
function saltable(l){return !!SALTS[l.item]&&l.die==="perish"&&l.units>0&&(l.fp||0)>0;}
function rowsHtml(list,hidden,smug){
  const sect=it=>it.cat==="Custom"?"Custom Cargo":{food:"Provisions",live:"Livestock",supply:"Ship Supplies",goods:"Trade Goods"}[it.kind]||"Cargo";
  const order=["Provisions","Livestock","Ship Supplies","Trade Goods","Custom Cargo","Cargo"];
  const lots=[...list].sort((a,b)=>{const A=item(a.item),B=item(b.item);return order.indexOf(sect(A))-order.indexOf(sect(B))||CATS.indexOf(A.cat)-CATS.indexOf(B.cat)||A.name.localeCompare(B.name)||(a.form>b.form?1:-1);});
  let html="",cur="";
  for(const l of lots){
    const it=item(l.item);
    if(sect(it)!==cur){cur=sect(it);html+=`<tr class="sect"><td colspan="7">${cur}</td></tr>`;}
    let keep;
    if(l.sun)keep=`<span class="die never">In the sun</span>`;
    else if(l.wet)keep=`<span class="die turn">${l.dryOn?"Drying":"Wet"}</span>`;
    else if(it.kind!=="food")keep=it.kind==="live"?`<span class="die never">Alive</span>`:(l.oil?`<span class="die never">Oilskin</span>`:"");
    else if(l.die==="never")keep=`<span class="die never">Never</span>`;
    else if(l.die==="perish")keep=`<span class="die perish">${expires(l)}</span>`;
    else if(l.die==="turning")keep=`<span class="die turn">Turning</span>`;
    else keep=`<span class="die">${l.die}</span>`;
    if(isKeeper()&&l.fate)keep+=` <span class="fate" title="The Keeper's thumb: ${l.fate==="down"?"steps down":"holds fast"} at ${l.fateAll?"every dawn":"the next dawn"}">${l.fate==="down"?"▼":"■"}${l.fateAll?"∞":""}</span>`;
    const nature=it.kind==="food"?[it.how,it.spoil,l.out?OUT_WORD[l.out]:""].filter(Boolean).join(", "):(it.ammo?"Ammunition":"");
    let stowed;
    if(l.form==="cargo")stowed=`${esc(it.cargo||"Cargo unit")} <span class="tag">(${esc(amt(it,it.per))} each, ${tonsText(it.f||0)} ton)</span>`;
    else if(l.form==="solo")stowed=`Single <span class="tag">${it.f?`(${tonsText(it.f)} ton each)`:"(no weight)"}</span>`;
    else stowed=`Loose <span class="tag">${esc(it.useMult?"uses":(it.single||""))}</span>`;
    const show=n=>l.form==="cargo"?fmt(n):(it.useMult?esc(amt(it,n)):fmt(n));
    const acts=[];
    if(l.units>0){
      if(it.kind==="live")acts.push(btn("eat",l,"Butcher"));
      else if(it.ammo){if(!hidden&&canFire())acts.push(btn("fire",l,"Fire"));}
      else if(it.kind==="food")acts.push(btn("eat",l,it.water?"Drink":(it.rat?"Eat":"Use")));
      else if(it.kind==="supply"&&!l.wet)acts.push(btn("use",l,"Use"));
    }
    if(l.spoiled>0)acts.push(btn("spoil",l,"Spoiled..."));
    if(l.form==="cargo"&&it.per&&(l.units>0||l.spoiled>0))acts.push(btn("open",l,"Open"));
    if(isFuel(l.item)&&l.wet&&!l.dryOn)acts.push(btn("dry",l,"Lay Out to Dry"));
    if(isFuel(l.item)&&!l.wet&&!l.oil)acts.push(btn("oil",l,"Wrap in Oilskin"));
    if(preserveHow(l))acts.push(btn("preserve",l,"Preserve"));
    if(hidden&&(l.units>0||l.spoiled>0))acts.push(`<button class="sm danger" data-a="seize" data-id="${l.id}">Seize</button>`);
    if(l.units>0||l.spoiled>0)acts.push(btn("move",l,"Move…"));
    if(l.sun)acts.length=0; // laid out on deck: nothing to do but wait for dawn
    acts.push(btn("edit",l,"Amend"));
    html+=`<tr><td>${esc(it.name)}${it.cat==="Custom"?' <span class="tag">(custom)</span>':""}</td><td>${stowed}</td><td>${show(l.units)}</td><td class="${l.spoiled?"spoiled":""}">${show(l.spoiled)}</td><td>${keep}</td><td class="tag">${esc(nature)}</td><td><div class="acts">${acts.join("")}</div></td></tr>`;
  }
  return html;
}

/* ---------------- Fire the Weapons ---------------- */
function renderFire(){
  const ammo=canFire()?CATALOG.concat(Object.values(S.custom)).filter(it=>it.ammo&&itemAvail(it.id)>0):[];
  const wet=Object.entries(S.inWater||{}).filter(([,n])=>n>0);
  $("fireCard").hidden=!ammo.length&&!wet.length;
  setHtml("fireList",ammo.length?`<table><tbody>${ammo.map(it=>`<tr><td><b>${esc(it.name)}</b><div class="tag">${esc(amt(it,itemAvail(it.id)))} aboard</div></td><td style="text-align:right"><div class="acts" style="justify-content:flex-end;align-items:center"><input type="number" min="1" value="1" data-shots="${esc(it.id)}" style="width:70px" aria-label="${esc(it.useMult?"uses":"shots")}"><span class="tag">${it.useMult?"uses":"shots"}</span><button class="sm primary-sm" data-fire="${esc(it.id)}">Fire!</button></div></td></tr>`).join("")}</tbody></table>`:`<p class="note">No shot aboard.</p>`);
  $("waterList").innerHTML=wet.length?`<h3 class="sub3">In the Water</h3><table><tbody>${wet.map(([id,n])=>`<tr><td><b>${esc(firePhrase(item(id),n))}</b><div class="tag">${id==="boarding-plank"?"still laid across":"still on the line"}</div></td><td style="text-align:right"><div class="acts" style="justify-content:flex-end"><button class="sm" data-haul="${esc(id)}">Haul Back</button><button class="sm danger" data-cut="${esc(id)}">Cut Free</button></div></td></tr>`).join("")}</tbody></table>`:"";
}
function fireItem(id,want){
  const it=item(id);
  act(()=>{
    const have=itemAvail(id);if(have<=0)return false;
    const n=Math.min(want,have);
    const x=takeAcross(id,n);
    if(x.opened)logLine(say("open",camt(it,x.opened),lc(it.name)));
    logLine(say(id==="signal-flare"?"flare":id==="boarding-plank"?"plankOut":"fire",firePhrase(it,n)));jot("rem",id,n);
    if(it.retrieve){S.inWater[id]=(S.inWater[id]||0)+n;}
  });
}
$("fireList").onclick=e=>{
  const b=e.target.closest("button[data-fire]");if(!b)return;
  const inp=$("fireList").querySelector(`input[data-shots="${b.dataset.fire}"]`);
  const n=Math.max(1,parseInt(inp&&inp.value)||1);
  fireItem(b.dataset.fire,n);
};
$("waterList").onclick=e=>{
  const b=e.target.closest("button");if(!b)return;
  const id=b.dataset.haul||b.dataset.cut;const it=item(id);const n=(S.inWater||{})[id]||0;if(!n)return;
  const haul=!!b.dataset.haul;
  ask(`<h2>${haul?"Haul It Back":"Cut It Free"}</h2><p class="sub">${esc(cap(firePhrase(it,n)))} ${id==="boarding-plank"?"still laid across":"still on the line"}.</p><div class="grid"><label>How many</label><input type="number" name="n" min="1" max="${n}" value="${n}"></div>`,fd=>{
    const want=Math.max(1,parseInt(fd.get("n"))||1);
    act(()=>{
      const have=(S.inWater||{})[id]||0;if(!have)return false;const k=Math.min(want,have);
      S.inWater[id]=have-k;if(!S.inWater[id])delete S.inWater[id];
      const plank=id==="boarding-plank";
      if(haul){addLot(id,it.solo?"solo":"loose",k,"never",true);jot("add",id,k);logLine(say(plank?"plankBack":"haul",firePhrase(it,k)));}
      else logLine(say(plank?"plankCut":"cut",firePhrase(it,k)));
    },null,{guard:haul});
  },haul?"Haul Back":"Cut Free");
};

/* ---------------- Stowing panel ---------------- */
const catSel=$("catSel"),itemSel=$("itemSel"),formSel=$("formSel"),dieSel=$("dieSel");
function fillCats(){if(!catSel.options.length)catSel.innerHTML=CATS.map(c=>`<option>${c}</option>`).join("");}
function fillItems(keep){
  const c=catSel.value,was=itemSel.value;
  const list=CATALOG.concat(Object.values(S.custom)).filter(i=>i.cat===c&&!i.gone);
  itemSel.innerHTML=list.map(i=>`<option value="${esc(i.id)}">${esc(i.name)}</option>`).join("")+(c==="Custom"?`<option value="__new">+ Write something new...</option>`:"");
  if(keep&&was&&list.some(i=>i.id===was))itemSel.value=was;
  else if(c==="Custom"&&!list.length)itemSel.value="__new";
  fillItem();
}
function fillItem(){
  const id=itemSel.value;
  if(id==="__new"){
    formSel.innerHTML=`<option>—</option>`;formSel.disabled=true;$("dieWrap").hidden=true;$("outWrap").hidden=true;$("freshWrap").hidden=true;
    $("addBtn").textContent="Write Something New";
    $("itemNote").textContent="Write a cargo of your own: a catch of the day, a recipe's leftovers, monster parts, salvage, or anything the Bazaar never knew.";
    return;
  }
  $("addBtn").textContent=here()?"Store It":"Stow It Below";
  const it=CAT[id]||S.custom[id];
  if(!it){$("itemNote").textContent="";return;}
  formSel.disabled=false;
  if(it.solo){formSel.innerHTML=`<option value="solo">Single</option>`;}
  else{
    const loose=it.useMult?`Loose (loads of ${it.useMult} uses)`:`Loose (${it.single})`;
    formSel.innerHTML=`<option value="loose">${esc(loose)}</option>`+(it.per?`<option value="cargo">${esc(`${it.cargo||"Cargo unit"} (${amt(it,it.per)}, ${tonsText(it.f||0)} ton)`)}</option>`:"");
    if(it.per&&!it.useMult)formSel.value="cargo";
  }
  const isFood=it.kind==="food";
  const perish=isFood&&it.keep==="perish";
  $("dieWrap").hidden=!isFood||perish;
  $("freshWrap").hidden=!perish;
  if(perish)$("freshIn").value=keepDays(it);
  const dish=it.cat==="Galley Fare";
  if($("outWrap").hidden===dish)$("outSel").value="none";
  $("outWrap").hidden=!dish;
  const opts=!isFood||it.keep==="never"?[["never","Never spoils"]]:it.keep==="perish"?[["perish","Perishable"]]:DICE.slice(Math.max(0,DICE.indexOf(it.keep))).map(d=>[d,d]).concat([["turning","Turning"]]);
  dieSel.innerHTML=opts.map(([v,t])=>`<option value="${v}">${t}</option>`).join("");
  let note;
  if(it.kind==="live")note=`${it.name}: ${fmt(it.meat)} rations of meat each when butchered. ${it.solo?`Each takes ${tonsText(it.f)} ton.`:`A ${lc(it.cargo)} of ${amt(it,it.per)} takes ${tonsText(it.f)} ton.`}`;
  else if(isFood){
    const rat=it.rat?`${fmt(it.rat)} ${it.water?"water ":""}ration${it.rat===1?"":"s"} per ${it.w}`:"adds flavor, not food";
    const sp=it.spoil?` Spoiled, it is ${it.spoil}: DC ${SPOIL[it.spoil].dc} Constitution${SPOIL[it.spoil].dis?", or catch "+SPOIL[it.spoil].dis:", or be poisoned"}.`:"";
    note=`${it.name}: ${rat}.${sp}${opts.length>1?" Bought already aging? Choose a lower Keep.":""}`;
  }else{
    note=`${it.name}: `+(it.solo?(it.f?`takes ${tonsText(it.f)} ton of the hold on its own.`:`takes no room worth counting.`):`${amt(it,it.per)} to a ${lc(it.cargo||"cargo unit")} of ${tonsText(it.f||0)} ton.`)+(it.useMult?` Bought by the load, ${it.useMult} uses to a load.`:"")+(it.retrieve?" Can be hauled back after firing.":"");
  }
  if(it.controversial)note+=" Controversial: it sells in most ports, but not all, and not to everyone.";
  $("itemNote").textContent=note;
}
catSel.onchange=()=>fillItems(false);
itemSel.onchange=()=>fillItem();
$("addBtn").onclick=()=>{
  const id=itemSel.value;
  const payFrom=$("paySel").value,priceTxt=String($("priceIn").value||"").trim(),paid=Math.max(0,parseInt(priceTxt)||0);
  if(id==="__new"){newCustom();return;}
  if(payFrom&&(!/^\d+$/.test(priceTxt)||paid<1)){toast("Enter what was paid in whole shells, or choose Not bought here.");$("priceIn").focus();return;}
  const it=CAT[id]||S.custom[id];if(!it)return;
  const q=Math.max(1,parseInt($("qtyIn").value)||1),form=it.solo?"solo":formSel.value,die=it.kind==="food"?dieSel.value:"never";
  const units=form==="loose"&&it.useMult?q*it.useMult:q;
  const hide=ship().smuggler&&!here()&&$("intoSel").value==="hid";
  const out=it.cat==="Galley Fare"?$("outSel").value:null;
  const fp=die==="perish"?Math.max(1,parseInt($("freshIn").value)||keepDays(it))*FP:undefined;
  const into=$("intoWrap").hidden?"hold":($("intoSel").value==="cold"&&it.kind!=="food"?"hold":$("intoSel").value);
  const stow=()=>{
    if(into==="cold"){
      const l=addLot(id,form,units,die,true,0,fp);l.cold=true;if(out)l.out=out;
      jot("add",id,lotSingles(l,units));
      logLine(say("coldIn",form==="cargo"?camt(it,units):amt(it,units),lc(it.name),coldPlace()));return;
    }
    if(!hide){const l=addLot(id,form,units,die,false,0,fp);if(out)l.out=out;return;}
    const l=addLot(id,form,units,die,true,0,fp);l.hid=true;if(out)l.out=out;
    jot("add",id,lotSingles(l,units));
    logLine(say("stash",form==="cargo"?camt(it,units):amt(it,units),lc(it.name)));
  };
  if(!payFrom||!paid)return act(stow,null,{guard:true,label:"stowing "+lc(it.name)});
  // Paid for: the coin goes only once the hold has room, and the stores come aboard only once it's paid.
  const room=stage(SHIPID,()=>{stow();const M=maxF();if(M!=null&&holdF()>M)return false;});
  if(!room){act(stow,null,{guard:true});return;}
  payDialog(paid,payFrom,`${form==="cargo"?camt(it,q):amt(it,units)} of ${lc(it.name)}`,()=>act(stow,null,{guard:true,force:true,label:"stowing "+lc(it.name)}));
};

/* ---------------- Using, eating, selling and the rest ---------------- */
function portionDialog(lid,mode){ // mode: eat | use | spoil | sell
  const l=lotById(lid);if(!l)return;const it=item(l.item);
  const sp=mode==="spoil";
  const max=avail(l,sp);
  const byRation=it.kind==="food"&&it.rat>0&&(mode==="eat"||mode==="spoil");
  const sellCargo=mode==="sell"&&l.form==="cargo";
  const unitMax=sellCargo?l.units:(byRation?max*it.rat:max);
  const one=unitMax===1;
  const unitName=sellCargo?(one?lc(it.cargo||"cargo unit"):(it.cargoPl||"cargo units")):byRation?(it.water?(one?"water ration":"water rations"):(one?"ration":"rations")):(it.useMult?(one?"use":"uses"):(one?it.w:it.wp));
  const def=sp||mode==="sell"?unitMax:Math.min(unitMax,byRation?Math.max(1,people().filter(x=>!x.p.ash).length||1):1);
  const s=it.spoil&&SPOIL[it.spoil];
  const risk=sp&&s?`<p>Whoever eats or drinks it must make a <b>DC ${s.dc} Constitution save</b>, or be poisoned for 24 hours${s.dis?" and catch <b>"+s.dis+"</b>":""}.</p>`:"";
  const heads={eat:it.water?"Drawing from the Cask":"To the Galley",use:"Put to Use",spoil:"The Spoiled Portion",sell:"Down the Gangplank"};
  const lead=sp?`${fmt(unitMax)} spoiled ${esc(unitName)}${unitName.includes(lc(it.name))?"":" of "+esc(lc(it.name))}, sour-smelling and sorry. It still counts as a ration, at a price.`
    :`${esc(lotName(l))}: ${fmt(unitMax)} ${esc(unitName)} on hand.`;
  const each=byRation?`Each ${esc(it.w)} is ${fmt(it.rat)} ${it.water?"water ":""}ration${it.rat===1?"":"s"}; a part-eaten one is used up whole. `:"";
  const opening=l.form==="cargo"&&!sellCargo?`${esc(cap(it.cargoPl||"cargo units"))} are opened only as needed, and the rest join the loose stores.`:"";
  const whoPick=byRation&&S.bunks.length?`<label>${it.water?"Drunk by":"Eaten by"}</label><select name="who"><option value="">The crew, down the list</option>${people().map(x=>`<option value="${esc(x.p.id)}">${esc(pname(x.p,x.row))}</option>`).join("")}</select>`:"";
  ask(`<h2>${heads[mode]}</h2><p class="sub">${lead}</p>${risk}<div class="grid"><label>${esc(cap(unitName))}</label><input type="number" name="n" min="0" step="${byRation?0.5:sellCargo?1:stepOf(l)}" max="${unitMax}" value="${def}">${sp?`<label>Fate</label><select name="how"><option value="toss">Cast overboard</option><option value="eat">${it.water?"Drink":"Eat"} it anyway</option></select>`:""}${whoPick}${mode==="sell"?sellFields(it,l):""}</div><p class="note">${each}${opening}${whoPick?" Rations given to the crew go to those still owed their share, top of the list first. Choose one soul to give them more than their share.":""}</p>`,fd=>{
    const who=fd.get("who")||null;
    const purseTo=fd.get("purse")||"",got=Math.max(0,parseInt(fd.get("got"))||0);
    const a=Math.max(0,parseFloat(fd.get("n"))||0);if(!a)return;
    const how=sp?fd.get("how"):mode;
    let flavor=null;
    act(()=>{
      const l=lotById(lid);if(!l)return false;
      if(sellCargo){const k=Math.min(l.units,Math.ceil(a));if(!k)return false;l.units-=k;jot("rem",l.item,lotSingles(l,k));flavor=deal("sell",sellLines());logLine(line("sold",{a:camt(it,k),n:lc(it.name),farewell:flavor}));return;}
      const have=avail(l,sp);if(have<=0)return false;
      const n=Math.min(have,byRation?unitsForRations(it,a):(halfOK(l)?r6(Math.ceil(a/unitStep(it)-1e-9)*unitStep(it)):Math.ceil(a)));
      const opened=take(l,n,sp);
      if(opened)logLine(say("open",camt(it,opened),lc(it.name)));
      const A=amt(it,n),N=lc(it.name),R=rationWords(it,n);
      jot("rem",l.item,n);
      if(how==="sell"){flavor=deal("sell",sellLines());logLine(line("sold",{a:A,n:N,farewell:flavor}));}
      else if(how==="use")logLine(say("use",A,N));
      else if(how==="toss")logLine(say("toss",A,N));
      else if(sp){ateRations(it,n);shareRations(!!it.water,Math.min(a,n*it.rat),who,true,it.spoil);logLine(say("eatSpoiled",A,N,R,s?`DC ${s.dc} Con${s.dis?", or "+s.dis:", or poisoned"}`:"none needed"),true);}
      else if(it.rat){ateRations(it,n);shareRations(!!it.water,Math.min(a,n*it.rat),who,false);logLine(say(it.water?"drink":"eat",A,N,R));}
      else logLine(say("use",A,N));
    },()=>{if(flavor)toast(flavor);if(mode==="sell"&&purseTo&&got)addCoins(purseTo,COINS.standard(got),"from selling "+lc(it.name));});
  },{eat:it.water?"Drink":(it.rat?"Eat":"Use"),use:"Use",spoil:"Done",sell:"Sell"}[mode]);
  // Selling: the price box holds what buyers usually pay (rules.txt [selling] goods) for the count, and follows it until typed over
  if(mode==="sell"){const pops=document.querySelectorAll("form.pop"),f=pops[pops.length-1],got=f&&f.querySelector("[name=got]"),n=f&&f.querySelector("[name=n]");const each=l.form==="cargo"?it.cargoPrice:it.price;
    if(got&&n&&each!=null){const fill=()=>{if(!got.dataset.touched)got.value=Math.floor(each*(parseFloat(n.value)||0)*ruleNum("selling","goods",0.95));};got.oninput=()=>{got.dataset.touched="1";};n.addEventListener("input",fill);fill();}}
}

let amendWas={};
function onLotClick(e){const b=e.target.closest("button[data-a]");if(!b)return;lotAction(b.dataset.a,+b.dataset.id);}
function lotAction(a,lid){
  const l=lotById(lid);if(!l)return;const it=item(l.item);
  if(a==="move")return moveMenu(lid);
  if(a==="salt")return saltDialog(lid);
  if(a==="preserve"){const h=preserveHow(l);return h==="salt"?saltDialog(lid):h==="pickle"?pickleDialog(lid):h==="dry"?dryDialog(lid):undefined;}
  if(a==="seize")return seizeOne(lid);
  if(a==="unload"||a==="tossGood")return dropDialog(lid,a);
  if(a==="transfer")return transferDialog(lid);
  if(a==="eat"&&it.kind==="live"){
    const max=avail(l,false);
    ask(`<h2>To the Butcher's Block</h2><p class="sub">How many of the ${esc(it.wp)} meet their end today?</p><div class="grid"><label>Beasts</label><input type="number" name="n" min="1" max="${max}" value="1"></div><p class="note">Each yields ${fmt(it.meat)} rations of fresh, perishable meat, sound until the end of tomorrow.</p>`,fd=>{
      const want=Math.max(1,parseInt(fd.get("n"))||1);
      act(()=>{
        const l=lotById(lid);if(!l)return false;
        const n=Math.min(want,avail(l,false));if(n<=0)return false;
        take(l,n,false);
        const meat=CAT[it.meatOf]?it.meatOf:(item(it.meatOf).id);
        addLot(meat,"loose",n*it.meat,item(meat).keep==="perish"?"perish":(item(meat).keep||"never"),true);
        jot("rem",l.item,n);jot("add",meat,n*it.meat);
        logLine(say("butcher",amt(it,n),`${fmt(n*it.meat)} ration${n*it.meat===1?"":"s"}`,lc(item(meat).name)));
      });
    },"Butcher");
  }
  else if(a==="eat")portionDialog(lid,"eat");
  else if(a==="use")portionDialog(lid,"use");
  else if(a==="spoil")portionDialog(lid,"spoil");
  else if(a==="sell")portionDialog(lid,"sell");
  else if(a==="fire"){
    const have=itemAvail(it.id);
    ask(`<h2>Fire!</h2><p class="sub">${esc(amt(it,have))} of ${esc(lc(it.name))} aboard.</p><div class="grid"><label>${it.useMult?"Uses":"Shots"}</label><input type="number" name="n" min="1" max="${have}" value="1"></div>`,fd=>fireItem(it.id,Math.max(1,parseInt(fd.get("n"))||1)),"Fire!");
  }
  else if(a==="open"){
    const cw=esc(lc(it.cargo||"cargo unit")),cwp=esc(it.cargoPl||"cargo units");
    ask(`<h2>Breaking the Seal</h2><p class="sub">Pry open ${cwp} of ${esc(lc(it.name))}, and their contents spill into the loose stores at the same Keep, until the next dawn packs them away again. Spoiled ${cwp} stay spoiled once opened.</p><div class="grid">${l.units>0?`<label>Sound ${cwp}</label><input type="number" name="n" min="0" step="${stepOf(l)}" max="${l.units}" value="1">`:""}${l.spoiled>0?`<label>Spoiled ${cwp}</label><input type="number" name="s" min="0" step="${stepOf(l)}" max="${l.spoiled}" value="${l.units>0?0:1}">`:""}</div>`,fd=>{
      const wn=cnt(l,fd.get("n")),ws=cnt(l,fd.get("s"));
      if(!wn&&!ws)return;
      act(()=>{
        const l=lotById(lid);if(!l)return false;
        const n=Math.min(l.units,wn),s=Math.min(l.spoiled,ws);if(!n&&!s)return false;
        l.units-=n;l.spoiled-=s;
        const nl={id:S.seq++,item:l.item,form:"loose",units:n*it.per,spoiled:s*it.per,die:l.die};
        for(const p of CARRY)if(l[p]!==undefined)nl[p]=l[p];
        S.lots.push(nl);
        logLine(say("open",camt(it,n+s),lc(it.name)));
      });
    },"Open");
  }
  else if(a==="dry"){
    act(()=>{const l=lotById(lid);if(!l||!l.wet)return false;l.dryOn=S.day+1;logLine(say("layout",lotAmt(l,l.units)));});
  }
  else if(a==="oil"){
    act(()=>{const l=lotById(lid);if(!l||l.wet||l.oil)return false;l.oil=true;logLine(say("oil",lotAmt(l,l.units),lc(item(l.item).name)));});
  }
  else if(a==="stash"||a==="unstash"){
    const into=a==="stash";
    const unit=l.form==="cargo"?esc(it.cargoPl||"cargo units"):esc(it.useMult?"uses":it.wp);
    ask(`<h2>${into?"Into Hiding":"Out of Hiding"}</h2><p class="sub">${into?`Slip ${esc(lc(lotName(l)))} into the smuggler's hold, where only a sharp-eyed inspector will ever find it.`:`Bring ${esc(lc(lotName(l)))} out of the smuggler's hold and back among the honest cargo.`}</p><div class="grid">${l.units>0?`<label>Sound ${unit}</label><input type="number" name="n" min="0" step="${stepOf(l)}" max="${l.units}" value="${l.units}">`:""}${l.spoiled>0?`<label>Spoiled ${unit}</label><input type="number" name="s" min="0" step="${stepOf(l)}" max="${l.spoiled}" value="${l.spoiled}">`:""}</div>`,fd=>{
      const wn=cnt(l,fd.get("n")),ws=cnt(l,fd.get("s"));
      if(!wn&&!ws)return;
      act(()=>{
        const l=lotById(lid);if(!l)return false;
        const n=Math.min(l.units,wn),s=Math.min(l.spoiled,ws);if(!n&&!s)return false;
        l.units-=n;l.spoiled-=s;
        const nl={id:S.seq++,item:l.item,form:l.form,units:n,spoiled:s,die:l.die};
        for(const p of CARRY)if(p!=="hid"&&!(into&&p==="cold")&&l[p]!==undefined)nl[p]=l[p];
        if(into)nl.hid=true;
        S.lots.push(nl);
        jot(into?"stash":"unstash",l.item,lotSingles(l,n+s));
        logLine(say(into?"stash":"unstash",lotAmt(l,n+s),lc(it.name)));
      },null,{guard:into});
    },into?"Stash It":"Bring It Out");
  }
  else if(a==="chill"||a==="warm"){
    const into=a==="chill",P=coldPlace();
    const unit=l.form==="cargo"?esc(it.cargoPl||"cargo units"):esc(it.useMult?"uses":it.wp);
    const lead=into?`Carry ${esc(lc(lotName(l)))} down into the ${P}, where the cold keeps it.`:`Bring ${esc(lc(lotName(l)))} up out of the ${P}${l.die==="perish"?`. Out of the cold it keeps only ${daysLeft(Object.assign({},l,{cold:false}))<=1?"until tonight":daysLeft(Object.assign({},l,{cold:false}))+" days"}`:""}.`;
    ask(`<h2>${into?"Into the Cold":"Out of the Cold"}</h2><p class="sub">${lead}</p><div class="grid">${l.units>0?`<label>Sound ${unit}</label><input type="number" name="n" min="0" step="${stepOf(l)}" max="${l.units}" value="${l.units}">`:""}${l.spoiled>0?`<label>Spoiled ${unit}</label><input type="number" name="s" min="0" step="${stepOf(l)}" max="${l.spoiled}" value="${l.spoiled}">`:""}</div>`,fd=>{
      const wn=cnt(l,fd.get("n")),ws=cnt(l,fd.get("s"));
      if(!wn&&!ws)return;
      act(()=>{
        const l=lotById(lid);if(!l)return false;
        const n=Math.min(l.units,wn),s=Math.min(l.spoiled,ws);if(!n&&!s)return false;
        l.units-=n;l.spoiled-=s;
        const nl={id:S.seq++,item:l.item,form:l.form,units:n,spoiled:s,die:l.die};
        for(const p of CARRY)if(p!=="cold"&&l[p]!==undefined)nl[p]=l[p];
        if(into)nl.cold=true;
        S.lots.push(nl);
        logLine(say(into?"coldIn":"coldOut",lotAmt(l,n+s),lc(it.name),P));
      },null,{guard:into});
    },into?"Into the Cold":"Bring It Out");
  }
  else if(a==="edit"){
    const food=it.kind==="food";
    const keepOpts=(!food||it.keep==="never"?["never"]:it.keep==="perish"?["perish"]:DICE.concat(["turning"])).map(d=>`<option value="${d}" ${d===l.die?"selected":""}>${d==="never"?(it.kind==="live"?"Alive":"Never spoils"):d==="perish"?"Perishable":d==="turning"?"Turning":d}</option>`).join("");
    const char=isFuel(l.item);
    const dish=it.cat==="Galley Fare";
    amendWas={u:l.units,s:l.spoiled,d:l.die,p:l.die==="perish"?daysLeft(l):NaN,c:l.wet?"wet":l.oil?"oil":"dry",o:l.out||"none"};
    const outPick=dish?`<label>Turned out</label><select name="o">${Object.entries({none:"Not recorded","1":"Effect 1","2":"Effect 2","3":"Effect 3",short:"Short",bust:"Bust"}).map(([v,t])=>`<option value="${v}" ${v===(l.out||"none")?"selected":""}>${t}</option>`).join("")}</select>`:"";
    const thumb=isKeeper()&&food&&DICE.includes(l.die)?`<label>Next dawn</label><select name="fate"><option value="" ${!l.fate?"selected":""}>Roll as normal</option><option value="down" ${l.fate==="down"?"selected":""}>Force it to step down</option><option value="hold" ${l.fate==="hold"?"selected":""}>Let it hold fast</option></select><label></label><label class="inline"><input type="checkbox" name="fateAll" ${l.fateAll?"checked":""}> Every dawn until I change it</label>`:"";
    ask(`<h2>Amending the Ledger</h2><p class="sub">${esc(lotName(l))}. For the honest corrections every quartermaster must sometimes make.</p><div class="grid"><label>Sound</label><input type="number" name="u" min="0" step="${stepOf(l)}" value="${l.units}">${food?`<label>Spoiled</label><input type="number" name="s" min="0" step="${stepOf(l)}" value="${l.spoiled}">`:""}${food?`<label>Keep</label><select name="d">${keepOpts}</select>`:""}${l.die==="perish"?`<label>Days fresh${l.cold?" (cold)":""}</label><input type="number" name="p" min="0" value="${daysLeft(l)}">`:""}${char?`<label>Charcoal</label><select name="c"><option value="dry" ${!l.wet&&!l.oil?"selected":""}>Dry</option><option value="oil" ${l.oil?"selected":""}>Dry, in oilskin</option><option value="wet" ${l.wet?"selected":""}>Wet</option></select>`:""}${outPick}${thumb}<label>Strike it out</label><label class="inline"><input type="checkbox" name="del"> Remove this lot entirely</label></div>${thumb?`<p class="note">Only the Keeper sees the thumb on the scale. At dawn the lot reads exactly as though the dice fell that way.</p>`:""}`,fd=>{
      const fate=fd.get("fate"),fateAll=!!fd.get("fateAll"),hasThumb=fd.has("fate");
      const del=!!fd.get("del"),u=cnt(l,fd.get("u")),sv=cnt(l,fd.get("s")),d=fd.get("d")||l.die,p=parseInt(fd.get("p")),c=fd.get("c"),o=fd.get("o");
      // Only what was actually changed in the form is written, so a shipmate's meal or a dawn
      // that came in while the form was open is never quietly undone.
      const was=amendWas;
      act(()=>{
        const l=lotById(lid);if(!l)return false;
        if(del){S.lots=S.lots.filter(x=>x!==l);logLine(say("amend",lc(lotName(l))));return;}
        if(u!==was.u)l.units=u;
        if(food&&sv!==was.s)l.spoiled=sv;
        if(d!==was.d)l.die=d;
        if(l.die==="perish"&&(d!==was.d||p!==was.p))l.fp=Math.max(0,p||0)*(l.cold?1:FP);
        if(c&&c!==was.c){l.wet=c==="wet";l.oil=c==="oil";if(!l.wet)delete l.dryOn;}
        if(o&&o!==was.o)l.out=o;
        if(hasThumb){if(fate&&DICE.includes(l.die)){l.fate=fate;l.fateAll=fateAll;}else{delete l.fate;delete l.fateAll;}}
        logLine(say("amend",lc(lotName(l))));
      },null,{guard:true});
    },"Amend");
  }
}
/* ---------------- The Move menu ---------------- */
function moveMenu(lid){
  const l=lotById(lid);if(!l)return;const it=item(l.item);const st=here();
  const opts=[];
  if(l.units>0)opts.push(["sell","Sell"],["unload",st?"Take It Out":"Unload to the Dock"],["tossGood",st?"Throw It Out":"Toss Overboard"]);
  opts.push(["transfer","Transfer to Another Ship or Storehouse"]);
  if(!st&&ship().smuggler&&!l.hid)opts.push(["stash","Stash in the Smuggler's Hold"]);
  if(coldOn()&&!l.hid&&!l.cold&&it.kind==="food")opts.push(["chill","Into the "+(st?"Cold Cellar":"Cold Hold")]);
  if(l.cold)opts.push(["warm","Out of the "+(st?"Cold Cellar":"Cold Hold")]);
  if(l.hid)opts.push(["unstash","Bring Out of the Smuggler's Hold"]);
  ask(`<h2>Move ${esc(lotName(l))}</h2><p class="sub">Where is it bound?</p><div class="choices">${opts.map(([v,t],i)=>`<label class="inline choice"><input type="radio" name="dest" value="${v}" ${i===0?"checked":""}> ${esc(t)}</label>`).join("")}</div>`,fd=>{
    const v=fd.get("dest");if(!v)return;
    if(v==="sell")return portionDialog(lid,"sell");
    lotAction(v,lid);
  },"Onward");
}
// Feeding can leave half a ration in a loose lot of food or water. Those lots, and only those,
// may be counted in halves anywhere a number is asked for; everything else stays whole.
function halfOK(l){const it=item(l.item);return !!l&&l.form==="loose"&&it.kind==="food"&&it.rat>0;}
const stepOf=l=>halfOK(l)?String(unitStep(item(l.item))):"1";
function cnt(l,v){const x=parseFloat(v);if(!(x>0))return 0;if(!halfOK(l))return Math.floor(x+1e-9);const st=unitStep(item(l.item));return r6(Math.floor(x/st+1e-9)*st);}
function countFields(l,defAll){
  const it=item(l.item);const unit=l.form==="cargo"?esc(it.cargoPl||"cargo units"):esc(it.useMult?"uses":it.wp);
  return `${l.units>0?`<label>Sound ${unit}</label><input type="number" name="n" min="0" step="${stepOf(l)}" max="${l.units}" value="${defAll?l.units:Math.min(1,l.units)}">`:""}${l.spoiled>0?`<label>Spoiled ${unit}</label><input type="number" name="s" min="0" step="${stepOf(l)}" max="${l.spoiled}" value="${defAll||!l.units?l.spoiled:0}">`:""}`;
}
function dropDialog(lid,mode){
  const l=lotById(lid);if(!l)return;const it=item(l.item);const st=here();
  const head=mode==="unload"?(st?"Taking It Out":"Down the Gangplank"):(st?"Out It Goes":"Over the Side");
  const lead=mode==="unload"?(st?"Carry it out of the storehouse, with no shells changing hands.":"Set it ashore on the dock, with no shells changing hands."):(st?"Throw it out for good.":"Give it to the sea for good.");
  ask(`<h2>${head}</h2><p class="sub">${esc(lotName(l))}. ${lead}</p><div class="grid">${countFields(l,true)}</div>`,fd=>{
    const wn=cnt(l,fd.get("n")),ws=cnt(l,fd.get("s"));if(!wn&&!ws)return;
    act(()=>{
      const l=lotById(lid);if(!l)return false;
      const n=Math.min(l.units,wn),s=Math.min(l.spoiled,ws);if(!n&&!s)return false;
      l.units-=n;l.spoiled-=s;jot("rem",l.item,lotSingles(l,n+s));
      const A=lotAmt(l,n+s),N=lc(it.name);
      logLine(say(st?(mode==="unload"?"storeUnload":"storeToss"):(mode==="unload"?"unload":"tossGood"),A,N));
    });
  },mode==="unload"?(st?"Take It Out":"Unload"):(st?"Throw It Out":"Toss It"));
}
function transferDialog(lid){
  const l=lotById(lid);if(!l)return;const it=item(l.item);
  const dests=Object.keys(SHIPS).filter(id=>id!==SHIPID).sort((a,b)=>(isStore(SHIPS[a])-isStore(SHIPS[b]))||shipName(a).localeCompare(shipName(b)));
  if(!dests.length){toast("There is nowhere else in the Register to send it.");return;}
  ask(`<h2>Across to Another</h2><p class="sub">${esc(lotName(l))}. Send it to another ship or storehouse in the Register. Once sent, it cannot be undone from here.</p><div class="grid"><label>Bound for</label><select name="to">${dests.map(id=>`<option value="${esc(id)}">${esc(shipName(id))}${isStore(SHIPS[id])?" (storehouse)":""}${coldOn(SHIPS[id])?" (cold)":""}</option>`).join("")}</select>${countFields(l,true)}${it.kind==="food"&&dests.some(id=>coldOn(SHIPS[id]))?`<label>The cold</label><label class="inline"><input type="checkbox" name="cold" ${l.cold?"checked":""}> Into their cold hold or cold cellar, if they keep one</label>`:""}</div>`,async fd=>{
    const to=fd.get("to"),wn=cnt(l,fd.get("n")),ws=cnt(l,fd.get("s"));if(!to||(!wn&&!ws))return;
    sendAcross(lid,to,wn,ws,false,!!fd.get("cold"));
  },"Send It");
}

async function sendAcross(lid, to, wn, ws, force, cold) {
  const l0 = lotById(lid); if (!l0) return; const it = item(l0.item);
  const ds = SHIPS[to];
  if (!ds) { toast(shipName(to) + " is no longer in the Register."); return; }
  const n0 = Math.min(l0.units, wn), s0 = Math.min(l0.spoiled, ws);
  const add = (l0.form === "cargo" || l0.form === "solo") ? (n0 + s0) * (it.f || 0) : 0;
  const sv = S, si = SHIPID; S = loadHold(to, storeGet); SHIPID = to; const destF = holdF(); S = sv; SHIPID = si;
  const DM = typeof ds.maxTons === "number" ? Math.round(ds.maxTons * 5) : null;
  if (!force && DM != null && add > 0 && destF + add > DM) {
    if (isKeeper()) confirmBox((isStore(ds) ? "Overfill " : "Overload ") + shipName(to) + "?", "This would bring " + shipName(to) + " to " + tonsText(destF + add) + " of " + tonsW(DM) + ". Send it anyway?", "Send it anyway", () => sendAcross(lid, to, wn, ws, true, cold));
    else snark(isStore(ds) ? "storeFull" : "overload", "Room left in " + shipName(to) + ": " + tonsW(Math.max(0, DM - destF)) + ".");
    return;
  }
  let moved = null, srcDay = 0, def = null, coldMissed = false, full = false; const src = SHIPID, from = shipName(src), toName = shipName(to);
  // Out of this hold and into the other, saved as one: it can never be in both, or in neither.
  const a = stage(src, () => {
    const l = lotById(lid); if (!l) return false;
    const n = Math.min(l.units, wn), s = Math.min(l.spoiled, ws); if (!n && !s) return false;
    l.units -= n; l.spoiled -= s;
    moved = { item: l.item, form: l.form, units: n, spoiled: s, die: l.die };
    for (const p of ["fp", "wet", "dryOn", "oil", "out"]) if (l[p] !== undefined) moved[p] = l[p];
    srcDay = S.day; def = S.custom[l.item] ? clone(S.custom[l.item]) : null;
    jot("rem", l.item, lotSingles(l, n + s));
    logLine(say("transferOut", lotAmt(l, n + s), lc(it.name), toName));
  });
  if (!a) return;
  const m = moved;
  const b = stage(to, () => {
    let x = m; // what lands, perhaps renamed
    if (def) {
      const same = (p, q) => { const u = Object.assign({}, p), v = Object.assign({}, q); delete u.id; delete v.id; return JSON.stringify(u) === JSON.stringify(v); };
      if (!S.custom[x.item]) S.custom[x.item] = def;
      else if (!same(S.custom[x.item], def)) { const nid = x.item + "-" + (S.seq++); S.custom[nid] = Object.assign({}, def, { id: nid }); x = Object.assign({}, x, { item: nid }); }
    }
    const nl = Object.assign({}, x, { id: S.seq++ });
    if (nl.dryOn !== undefined) nl.dryOn = S.day + (m.dryOn - srcDay);
    delete nl.cold;
    const f0 = holdF(); S.lots.push(nl);
    if (!force && DM != null && holdF() > DM && holdF() > f0) { full = true; return false; }
    // Into the cold if asked and there is room; otherwise it waits in the open hold.
    if (cold && coldOn()) { const C = coldMaxF(), c0 = coldF(); nl.cold = true; if (C != null && coldF() > C && coldF() > c0) { delete nl.cold; coldMissed = true; } }
    jot("add", x.item, lotSingles(nl, m.units + m.spoiled));
    logLine(say("transferIn", lotAmt(nl, m.units + m.spoiled), lc(item(x.item).name), from));
  });
  if (!b) { toast(full ? toName + " has no room for it, so it stays aboard." : "It could not reach " + toName + ", so it stays aboard."); return; }
  S = a.S; render();
  await commitStaged([[src, a], [to, b]], { label: "sending " + lc(it.name) + " to " + toName });
  toast("Sent across to " + toName + "." + (coldMissed ? " Their cold was full, so it waits in the open." : ""));
}


/* ---------------- Catching rain ---------------- */
const CANVAS={Small:1,Medium:2,Large:3,Huge:4};
$("rainBtn").onclick=()=>{
  const max=CANVAS[ship().size||"Medium"]||2;
  ask(`<h2>Set Out the Canvases</h2><p class="sub">Stretch the rain canvases across the deck and let the sky fill the barrels.</p><div class="grid"><label>The rain</label><select name="str"><option value="light">Light rain (1d4 a canvas)</option><option value="medium">Medium rain (2d4 a canvas)</option><option value="heavy">Heavy rain (4d4 a canvas)</option></select><label>Canvases</label><input type="number" name="c" min="1" max="${max}" value="${max}"></div><p class="note">A ${esc((ship().size||"Medium").toLowerCase())} ship can rig ${max} canvas${max===1?"":"es"}. Caught rainwater keeps on a d8, Hardy and Stagnant.</p>`,fd=>{
    const str=fd.get("str"),c=Math.min(max,Math.max(1,parseInt(fd.get("c"))||1));
    const dice={light:1,medium:2,heavy:4}[str]||1;
    act(()=>{
      let g=0;for(let i=0;i<c*dice;i++)g+=rnd(4);
      addLot("water","loose",g,"d8",true);jot("add","water",g);
      logLine(say("rain",str,amt(CAT.water,g)));
    },()=>toast("The canvases caught the rain."));
  },"Catch It");
};

/* ---------------- Salting meat ---------------- */
// What preserving a lot costs: an item from the hold, by the ration or by the single, as the Preserving table says.
function useFor(from,method){return PRESERVE_USE[from]!==undefined?PRESERVE_USE[from]:METHOD_USE[method];}
function usePer(it,u){return u&&u.amt?u.amt*(u.basis==="ration"&&it.rat>0?it.rat:1):0;} // of the ingredient, for each single
function useWords(it,u){if(!u||!u.amt)return "It costs nothing but a day.";const ui=item(u.item);return `Each ${u.basis==="ration"&&it.rat>0?"ration":esc(it.w)} takes ${esc(amt(ui,u.amt))} of ${esc(lc(ui.name))}.`;}
function preserveDialog(lid,method){
  const l=lotById(lid);if(!l)return;const it=item(l.item);
  const map=method==="salt"?SALTS:method==="pickle"?PICKLES:DRIES,to=item(map[l.item]);
  const ok=method==="salt"?saltable:method==="pickle"?pickleable:dryable;
  const u=useFor(l.item,method),per=usePer(it,u),ui=u&&u.amt?item(u.item):null;
  const have=avail(l,false),stock=ui?itemAvail(u.item):Infinity,max=Math.min(have,per?Math.floor(stock/per+1e-9):have);
  const place=here()?"storehouse":"hold";
  const keep=method==="salt"?saltKeep(l):method==="pickle"?pickleKeep(l):"d20";
  const head={salt:"Into the Salt",pickle:"Into the Brine",dry:"Out in the Sun"}[method];
  if(max<=0){ask(`<h2>${ui?`Not Enough ${esc(cap(lc(ui.name)))}`:"Nothing to Do"}</h2><p class="sub">${useWords(it,u)} There is not enough in the ${place}.</p>`,()=>{},"Understood",true);return;}
  const when=method==="salt"?((l.fp||0)>FP?"Salted while it's fresh":"Salted as it nears its end"):method==="pickle"?(keep==="d20"?"Pickled while it's fresh":"Pickled after it has begun to slip"):"Laid out on deck, it dries by the next dawn and";
  const units=it.rat>0&&method==="salt"?(n=>`ration${n===1?"":"s"}`):(n=>n===1?it.w:it.wp);
  ask(`<h2>${head}</h2><p class="sub">${esc(lotName(l))}: ${fmt(have)} ${esc(units(have))} on hand${ui?`, and ${esc(amt(ui,stock))} of ${esc(lc(ui.name))} to hand`:""}. ${useWords(it,u)}</p><div class="grid"><label>${esc(cap(units(2)))} to ${method==="salt"?"salt":method==="pickle"?"pickle":"dry"}</label><input type="number" name="n" min="${halfOK(l)?0.5:1}" step="${stepOf(l)}" max="${max}" value="${max}"></div><p class="note">${when} ${method==="dry"?"comes in as":"becomes"} ${esc(lc(to.name))} that keeps on a ${keep}, Preserved.${method==="dry"?" While it dries it cannot be eaten, cooked or spoiled.":""}</p>`,fd=>{
    const want=Math.max(halfOK(l)?0.5:1,cnt(l,fd.get("n")));
    act(()=>{
      const l=lotById(lid);if(!l||!ok(l))return false;
      const n=Math.min(want,avail(l,false),per?Math.floor(itemAvail(u.item)/per+1e-9):Infinity);if(n<=0)return false;
      const cost=per?Math.ceil(n*per-1e-9):0;
      take(l,n,false);if(cost){takeAcross(u.item,cost);jot("rem",u.item,cost);}
      if(method!=="dry")jot("rem",l.item,n);
      const spent=ui?amt(ui,cost):"";
      if(method==="dry"){
        const nl={id:S.seq++,item:l.item,form:"loose",units:n,spoiled:0,die:l.die,sun:true,dryOn:S.day+1};if(l.hid)nl.hid=true;
        S.lots.push(nl); // it is still aboard, only laid out
        logLine(say("dryOut",amt(it,n),lc(it.name)));return;
      }
      const k=method==="salt"?saltKeep(l):pickleKeep(l);
      const nl=addLot(map[l.item],"loose",n,k,true);if(l.hid)nl.hid=true;if(l.cold)nl.cold=true;jot("add",map[l.item],n);
      if(method==="salt")logLine(say("salt",units(n)==="ration"||units(n)==="rations"?`${fmt(n)} ${units(n)}`:amt(it,n),lc(it.name),spent));
      else logLine(say("pickle",amt(it,n),lc(it.name),spent));
    });
  },{salt:"Salt It",pickle:"Pickle It",dry:"Lay It Out"}[method]);
}
function saltDialog(lid){return preserveDialog(lid,"salt");}
function pickleDialog(lid){return preserveDialog(lid,"pickle");}
function dryDialog(lid){return preserveDialog(lid,"dry");}

$("holdBody").onclick=onLotClick;
$("smugBody").onclick=onLotClick;
$("coldBody").onclick=onLotClick;
$("coldMake").onchange=e=>{
  const c=e.target.closest("input[data-make]");if(!c)return;const k=c.dataset.make,on=c.checked;
  act(()=>{S.coldMake=S.coldMake||{};if(!!S.coldMake[k]===on)return false;if(on)S.coldMake[k]=true;else delete S.coldMake[k];});
};

/* ---------------- Seizing and recovering the hidden cargo ---------------- */
$("seizeBtn").onclick=()=>{
  if(!canKeep()){snark("seize");return;}
  if(!S.lots.some(l=>l.hid)){toast("There is nothing in the smuggler's hold to seize.");return;}
  confirmBox("Seize the Hidden Cargo","The inspectors have found the smuggler's hold. Take everything in it? It is set aside, not lost, and can be recovered if the crew wins it back.","Seize it",()=>act(()=>{
    const hid=S.lots.filter(l=>l.hid);if(!hid.length)return false;
    S.lots=S.lots.filter(l=>!l.hid);
    S.seized.push({id:S.seq++,at:Date.now(),day:S.day,lots:hid});
    for(const l of hid)jot("rem",l.item,lotSingles(l,(l.units||0)+(l.spoiled||0)));
    const list=hid.map(l=>lotAmt(l,(l.units||0)+(l.spoiled||0))+" of "+lc(item(l.item).name));
    logLine(say("seize",list.length>1?list.slice(0,-1).join(", ")+" and "+list[list.length-1]:list[0]),true);
  }));
};
function seizeOne(lid){
  if(!canKeep()){snark("seize");return;}
  const l=lotById(lid);if(!l||!l.hid)return;
  ask(`<h2>Seize It</h2><p class="sub">${esc(lotName(l))}. The inspector's hand falls on this and this alone. It is set aside, not lost, and can be recovered.</p><div class="grid">${countFields(l,true)}</div>`,fd=>{
    const wn=cnt(l,fd.get("n")),ws=cnt(l,fd.get("s"));if(!wn&&!ws)return;
    act(()=>{
      const l=lotById(lid);if(!l||!l.hid)return false;
      const n=Math.min(l.units,wn),s=Math.min(l.spoiled,ws);if(!n&&!s)return false;
      l.units-=n;l.spoiled-=s;
      const piece={id:S.seq++,item:l.item,form:l.form,units:n,spoiled:s,die:l.die,hid:true};
      for(const p of CARRY)if(p!=="hid"&&l[p]!==undefined)piece[p]=l[p];
      let z=S.seized.find(x=>x.day===S.day);
      if(!z){z={id:S.seq++,at:Date.now(),day:S.day,lots:[]};S.seized.push(z);}
      z.lots.push(piece);
      jot("rem",l.item,lotSingles(l,n+s));
      logLine(say("seize",lotAmt(l,n+s)+" of "+lc(item(l.item).name)),true);
    });
  },"Seize It");
}
$("seizedList").onclick=e=>{
  const one=e.target.closest("button[data-recover-lot]");
  if(one){
    if(!canKeep()){snark("recover");return;}
    const [zid,pid]=one.dataset.recoverLot.split(":").map(Number);
    act(()=>{
      const z=S.seized.find(x=>x.id===zid);if(!z)return false;
      const i=z.lots.findIndex(x=>x.id===pid);if(i<0)return false;
      const l=z.lots[i];z.lots.splice(i,1);
      S.lots.push(Object.assign({},l,{id:S.seq++,hid:true}));jot("add",l.item,lotSingles(l,(l.units||0)+(l.spoiled||0)));
      if(!z.lots.length)S.seized=S.seized.filter(x=>x.id!==zid);
      logLine(say("recover"));
    },null,{guard:true});
    return;
  }
  const b=e.target.closest("button[data-recover]");if(!b)return;
  if(!canKeep()){snark("recover");return;}
  const zid=+b.dataset.recover;
  confirmBox("Recover the Seized Cargo","Return everything seized on that day to the smuggler's hold, as though it had never left?","Recover it",()=>act(()=>{
    const z=S.seized.find(x=>x.id===zid);if(!z)return false;
    for(const l of z.lots){S.lots.push(Object.assign({},l,{id:S.seq++,hid:true}));jot("add",l.item,lotSingles(l,(l.units||0)+(l.spoiled||0)));}
    S.seized=S.seized.filter(x=>x.id!==zid);
    logLine(say("recover"));
  },null,{guard:true}));
};

/* ---------------- Cooking from the Recipe Book on the site ---------------- */
// The larder reads the site itself: the Bazaar for what can be stowed, and the Recipe Book for what can be cooked.
// A recipe appears here as soon as it is published and linked in the Recipe Book, and a Bazaar row as soon as it is deployed.
const SITE_BASE=(()=>{const p=location.pathname,i=p.lastIndexOf("/static/");return location.protocol.startsWith("http")&&i>=0?location.origin+p.slice(0,i+1):null;})();
const BUILTIN_ALIASES={"dried figs":["dried-figs-or-raisins"],"raisins":["dried-figs-or-raisins"],"dried beans":["dried-beans-lentils-or-chickpeas"],"dried lentils":["dried-beans-lentils-or-chickpeas"],"lentils":["dried-beans-lentils-or-chickpeas"],"chickpeas":["dried-beans-lentils-or-chickpeas"],"barley":["wheat-or-barley"],"wheat":["wheat-or-barley"],"dried squid":["dried-squid-or-cuttlefish"],"dried cuttlefish":["dried-squid-or-cuttlefish"],"coffee beans":["coffee"],"tea leaves":["tea"],"salted beef or fish":["salted-beef","salted-or-smoked-fish"],"salted fish":["salted-or-smoked-fish"],"smoked fish":["salted-or-smoked-fish"],"pig":["live-pig"],"pigs":["live-pig"],"water":["water"]};
let ALIASES=clone(BUILTIN_ALIASES);
const BUILTIN_DIFFICULTY={Easy:[10,15,19],Normal:[12,16,20],Hard:[17,19,21],Master:[18,20,21]};
let DIFFICULTY=clone(BUILTIN_DIFFICULTY);
let RECIPES=[]; // {name,difficulty,servings,brew,drink,spoil,lines}
let BAZAAR={at:0,report:[],sig:"",slugs:{},items:{},recipes:[]};
const BUILTIN_CATS=CATS.slice();
const straight=t=>String(t).replace(/[‘’ʼ]/g,"'").replace(/[“”]/g,'"');
const clean=t=>straight(t).replace(/\s+/g," ").trim();
function findItems(name){
  name=straight(lc(name)).trim().replace(/\.$/,"");
  if(ALIASES[name])return ALIASES[name].filter(id=>CAT[id]||S.custom[id]);
  const all=CATALOG.concat(Object.values(S.custom));
  const forms=[name,name.replace(/ies$/,"y"),name.replace(/es$/,""),name.replace(/s$/,"")];
  for(const f of forms){const hit=all.filter(i=>lc(i.name)===f&&i.kind!=="live"&&!i.dish);if(hit.length)return hit.map(i=>i.id);}
  for(const f of forms){const hit=all.filter(i=>lc(i.name)===f||lc(i.name)===f+" (live)");if(hit.length)return hit.map(i=>i.id);}
  return [];
}
function parseIngredient(raw){
  const s=straight(raw).replace(/\s+/g," ").trim().replace(/^\d+\)\s*/,"").replace(/\.$/,"");
  let qty,unit="",name,m;
  if((m=s.match(/^(\d+(?:\.\d+)?)\s+water rations?$/i))){qty=+m[1];unit="rations";name="water";}
  else if((m=s.match(/^(\d+(?:\.\d+)?)\s+([^()]+?)\s*\(([^)]*)\)$/))&&!/\sof\s/i.test(m[2])){qty=+m[1];name=m[2];}
  else if((m=s.match(/^(\d+(?:\.\d+)?)\s+(.+?)\s+of\s+(.+)$/i))){qty=+m[1];unit=lc(m[2]);name=m[3];}
  else if((m=s.match(/^(\d+(?:\.\d+)?)\s+dozen\s+(.+)$/i))){qty=+m[1];unit="dozen";name=m[2];}
  else if((m=s.match(/^(\d+(?:\.\d+)?)\s+([^(]+?)\s*(?:\((.*)\))?$/))){qty=+m[1];name=m[2];}
  else return {text:s,alts:[]};
  const alts=[];
  for(const id of findItems(name)){
    const it=item(id);
    const n=/^rations?$/.test(unit)&&it.rat>0?Math.ceil(qty/it.rat-1e-9):qty;
    alts.push({id,n});
    if(it.kind==="live"&&it.meatOf&&item(it.meatOf))alts.push({id:it.meatOf,n:qty*(it.meat||0)});
  }
  return {text:s,alts};
}
function parseRecipe(name,doc,text){
  let lines=[];
  if(doc){
    const hs=[...doc.querySelectorAll("h1,h2,h3,h4")];
    const h=hs.find(x=>/^\s*ingredients\s*$/i.test(x.textContent));
    for(let el=h&&h.nextElementSibling;el&&!/^H[1-4]$/.test(el.tagName);el=el.nextElementSibling){
      el.querySelectorAll("li").forEach(li=>lines.push(li.textContent));
      if(el.tagName==="P")el.textContent.split("\n").forEach(x=>{if(/^\s*\d+\)\s/.test(x))lines.push(x);});
    }
    text=(doc.querySelector("article")||doc.body).textContent;
  }
  text=String(text||"");
  if(!lines.length){
    const i=text.search(/ingredients/i),j=text.search(/makes\s+\d/i);
    if(i>=0)lines=text.slice(i+11,j>i?j:undefined).split(/\s*\d+\)\s+/).map(x=>x.trim()).filter(Boolean);
  }
  const mk=text.match(/Makes\s+(\d+)\s+(servings?|pots?)/i),mugs=text.match(/\((\d+)\s+mugs?\)/i);
  const props=(text.match(/Properties:\**\s*([A-Za-z ,]+)/i)||[])[1]||"";
  const spoil=["Fishy","Rancid","Stagnant","Sour"].find(p=>new RegExp(p,"i").test(props))||"Rancid";
  const diff=((text.match(/Difficulty:\**\s*([A-Za-z]+)/i)||[])[1])||"";
  const brew=!!mugs;
  // How long it keeps: "Keeps: 3 days" or "Keeps: d12". Without it, 2 days.
  const kraw=(text.match(/Keeps:\**\s*([^\n*]{0,20})/i)||[])[1];
  let keep="perish",keepDays=2,keepBad=null;
  if(kraw!=null){const kk=lc(kraw.trim()),dm=kk.match(/^(d(?:20|12|10|8|6|4))\b/),dd=kk.match(/^(\d+)\s*days?\b/);
    if(dm)keep=dm[1];else if(dd)keepDays=Math.max(1,+dd[1]);else keepBad=kraw.trim();}
  const how=keep==="perish"?"Perishable":(["Hardy","Delicate","Preserved"].find(x=>new RegExp(x,"i").test(props))||"Hardy");
  return {name,keep,keepDays,how,keepBad,difficulty:diff,servings:brew?+mugs[1]:(mk?+mk[1]:1),brew,drink:brew||spoil==="Stagnant"||spoil==="Sour",spoil,lines:lines.map(x=>clean(x))};
}
const withIngredients=r=>Object.assign({},r,{ingredients:(r.lines||[]).map(parseIngredient)});

/* ---- Reading the Bazaar's tables ---- */
const PAGES={provisions:/(^|\/)the bazaar\/provisions\.md$/i,supplies:/(^|\/)the bazaar\/ship supplies\.md$/i,goods:/(^|\/)the bazaar\/raw goods\.md$/i,recipes:/(^|\/)recipe book\/index\.md$/i};
const PAGE_NAME={provisions:"Provisions",supplies:"Ship Supplies",goods:"Raw Goods",recipes:"Recipe Book"};
const KIND_OF={provisions:"food",supplies:"supply",goods:"goods"};
const RENAMED={"coffee-beans":"coffee","tea-leaves":"tea"}; // rows renamed on the site, kept as the same goods aboard
function hashText(t){let h=2166136261;for(let i=0;i<t.length;i++){h^=t.charCodeAt(i);h=Math.imul(h,16777619);}return (h>>>0).toString(36);}
async function fetchPage(path){
  for(const u of [SITE_BASE+path+".html",SITE_BASE+path]){
    try{const r=await fetch(encodeURI(u).replace(/'/g,"%27"),{cache:"no-cache"});if(r.ok){const html=await r.text();return {doc:new DOMParser().parseFromString(html,"text/html"),html};}}catch(x){}
  }
  return null;
}
function tablesOf(doc){
  const root=doc.querySelector("article")||doc.body,out=[];let h1="",h2="";
  root.querySelectorAll("h1,h2,h3,table").forEach(el=>{
    if(el.tagName==="H1"){h1=clean(el.textContent);h2="";}
    else if(el.tagName==="H2"||el.tagName==="H3")h2=clean(el.textContent);
    else{const rows=[...el.querySelectorAll("tr")].map(tr=>[...tr.children].map(td=>clean(td.textContent)));if(rows.length)out.push({h1,h2,head:rows[0].map(lc),rows:rows.slice(1)});}
  });
  return out;
}
const num=t=>{t=String(t).replace(/,/g,"").trim();let v=0;for(const p of t.split(/\s+/)){const f=p.match(/^(\d+)\/(\d+)$/);if(f)v+=f[1]/f[2];else if(/^\d+(\.\d+)?$/.test(p))v+=+p;else return NaN;}return v;};
function tonsToFifths(t){const v=num(String(t).replace(/tons?/i,"").trim());return isNaN(v)?NaN:Math.round(v*5);}
const MEASURE={lb:"pound",lbs:"pound",pound:"pound",pounds:"pound",oz:"ounce",ounce:"ounce",ounces:"ounce",gallon:"gallon",gallons:"gallon"};
function plural(w){if(/(s|x|ch|sh)$/.test(w))return w+"es";if(/[^aeiou]y$/.test(w))return w.slice(0,-1)+"ies";if(/(loaf|leaf|half|calf|wolf|shelf)$/.test(w))return w.slice(0,-1)+"ves";if(/^(sheep|fish|dozen|fruit|deer|swine)$/.test(w))return w;return w+"s";}
function readCargo(t){ // "Crate (150 rations)" | "25 rounds" | "8 loads (24 uses)" | "400 lb" | "-"
  t=clean(t);if(!t||t==="-")return {solo:true};
  let m=t.match(/^([A-Za-z][A-Za-z ]*?)\s*\(([\d,]+)\s*([^)]*)\)$/);
  if(m)return {cargo:m[1],per:num(m[2]),noun:lc(m[3]).trim()};
  m=t.match(/^([\d,]+)\s*([^(]*?)\s*(?:\(([^)]*)\))?$/);
  if(m){const pm=(m[3]||"").match(/^([\d,]+)\s*(.*)$/); // a count in brackets (24 uses) wins; any other aside is just an aside
    return pm?{cargo:"Cargo unit",per:num(pm[1]),noun:lc(pm[2]).trim()}:{cargo:"Cargo unit",per:num(m[1]),noun:lc(m[2]).trim()};}
  return null;
}
function readSingle(t){ // "2 lb (1 ration)" | "1 bird (1 ration of meat)" | "Bottle" | "1 load (3 uses)" | "Sack (50 lb)"
  t=clean(t);let base=t,paren="",m=t.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
  if(m&&/ration|use|meat/i.test(m[2])){base=m[1];paren=m[2];}
  let rat=0,water=false,meat=0;
  const rm=paren.match(/^([\d\/ .]+)\s*(water\s+)?rations?(\s+of\s+meat)?$/i);
  if(rm){if(rm[3])meat=num(rm[1]);else{rat=num(rm[1]);water=!!rm[2];}}
  else if(!paren){const bm=base.match(/^([\d\/ .]+)\s+(water\s+)?rations?$/i);if(bm){rat=num(bm[1]);water=!!bm[2];}}
  let word=lc(base.replace(/^[\d\/ .,]+/,"").replace(/\s*\(.*\)\s*$/,"").split(/[,(]/)[0].trim().split(/\s+or\s+/)[0]);
  const lead=num((base.match(/^[\d\/ .]+/)||[""])[0].trim()||"1");
  if(MEASURE[word]){word=lead!==1?"portion":MEASURE[word];} // "2 lb" is a portion, "1 gallon" a gallon
  if(/^rations?$/.test(word))word="ration";
  if(/^\d*$/.test(word))word="";
  return {single:base||t,rat:isNaN(rat)?0:rat,water,meat:isNaN(meat)?0:meat,word};
}
function splitTags(t){const out=[];for(const p of String(t||"").split(/[;,]/).map(x=>clean(x)).filter(Boolean)){if(/^\d+\s+make\s+1$/i.test(p)&&out.length)out[out.length-1]+=", "+p;else out.push(p);}return out;}
function readTags(t,def,problem){
  for(const raw of splitTags(t)){
    let m;
    if((m=raw.match(/^weight\s*:\s*(.+)$/i))){const f=tonsToFifths(m[1]);if(isNaN(f))problem(`the weight "${m[1]}" could not be read`);else def.f=f;}
    else if(/^retrievable$/i.test(raw))def.retrieve=true;
    else if(/^controversial$/i.test(raw))def.controversial=true;
    else if((m=raw.match(/^loads\s*:\s*(\d+)$/i)))def.useMult=+m[1];
    else if(/^fuel$/i.test(raw))def.fuel=true;
    else if(/^lays eggs$/i.test(raw))def.produces={itemName:"eggs",dice:"1d4",every:1,make:12};
    else if((m=raw.match(/^produces\s*:\s*(\d+(?:d\d+(?:\s*[+-]\s*\d+)?)?|d\d+)\s+(.+?)\s+(?:a|per|each)\s+(day|week|month)\s*(?:,\s*(\d+)\s+make\s+1)?$/i)))def.produces={itemName:clean(m[2]),dice:m[1],every:{day:1,week:5,month:25}[lc(m[3])],make:m[4]?+m[4]:1};
    else if((m=raw.match(/^meat\s*:\s*(.+)$/i)))def.meatName=clean(m[1]);
    else problem(`the tag "${raw}" is not one the larder knows`);
  }
}
const col=(head,re)=>head.findIndex(h=>re.test(h));
function readItemTable(page,t,out,report){
  const H=t.head,ci={name:0,price:col(H,/^price$/),cprice:col(H,/^cargo price$/),single:col(H,/^single$/),cargo:col(H,/^cargo|^bulk$/),keep:col(H,/^keep$/),props:col(H,/^properties$/),tags:col(H,/^tags$/),tons:col(H,/^tonnage$/)};
  const live=/^livestock$/i.test(t.h1),ammo=/^ammunition$/i.test(t.h1);
  if(page==="provisions"&&!live&&ci.keep<0&&t.rows.length)report.push({where:`${PAGE_NAME[page]}, ${t.h1}`,why:"the table has no Keep column, so its food was taken never to spoil"});
  for(const cells of t.rows){
    const name=cells[0];if(!name)continue;
    const where=`${PAGE_NAME[page]}, ${t.h1}: ${name}`;let bad=null;const problem=w=>{report.push({where,why:w});};
    const sg=readSingle(cells[ci.single]||"");
    const cg=readCargo(ci.cargo>=0?cells[ci.cargo]:"-");
    if(!cg){report.push({where,why:`the cargo "${cells[ci.cargo]}" could not be read, so the row was skipped`});continue;}
    if(cg.per!==undefined&&!(cg.per>0)){report.push({where,why:`the cargo count could not be read, so the row was skipped`});continue;}
    const id=live?"live-"+slug(name):(RENAMED[slug(name)]||slug(name));
    const def={id,name:live?name+" (live)":name,cat:t.h1,kind:live?"live":KIND_OF[page],single:sg.single};
    let w=sg.word||lc(name);
    let tableWp=null;
    if(cg.per&&cg.per>1&&cg.noun){const n=cg.noun.replace(/\s*\(.*$/,"");if(n&&!/^(ration|rations|lb|pounds?|ounces?|gallons?|uses?|loads?|days?)$/.test(n)){tableWp=n;if(!sg.word)w=n.replace(/ies$/,"y").replace(/s$/,"");}}
    def.w=w;def.wp=tableWp||plural(w);
    if(cg.solo){def.solo=true;def.f=0;}else{def.cargo=cg.cargo;def.cargoPl=plural(lc(cg.cargo));def.per=cg.per;def.f=1;}
    if(live){
      def.meat=sg.meat||0;def.keep="never";
      const tf=ci.tons>=0?tonsToFifths(cells[ci.tons]):1;def.f=isNaN(tf)?1:tf;
      if(def.per===1){delete def.cargo;delete def.cargoPl;delete def.per;def.solo=true;}
      else if(def.cargo==="Cargo unit"){def.cargo=def.per===2?"Pair":"Pen";def.cargoPl=plural(lc(def.cargo));}
    }else if(def.kind==="food"){
      def.rat=sg.rat;def.water=sg.water||/^drink$/i.test(t.h1);
      const k=lc(ci.keep>=0?cells[ci.keep]:"never spoils"),pr=ci.props>=0?cells[ci.props]:"";
      const kd=k.match(/^(\d+)\s*days?$/);
      if(/^d(20|12|10|8|6|4)$/.test(k))def.keep=k;
      else if(kd){def.keep="perish";def.keepDays=Math.max(1,+kd[1]);}
      else if(k==="-"||k===""||/perishable/i.test(pr)){def.keep="perish";def.keepDays=2;problem(`no days are written in its Keep, so it keeps 2 days`);}else if(/never/.test(k))def.keep="never";else{problem(`the Keep "${cells[ci.keep]}" could not be read; it was taken to never spoil`);def.keep="never";}
      def.how=def.keep==="perish"?"Perishable":def.keep==="never"?null:(["Hardy","Delicate","Preserved"].find(x=>new RegExp(x,"i").test(pr))||"Hardy");
      def.spoil=def.keep==="never"?null:(["Rancid","Fishy","Stagnant","Sour"].find(x=>new RegExp(x,"i").test(pr))||"Rancid");
    }else def.keep="never";
    if(ammo)def.ammo=true;
    const pr=x=>{const v=parseFloat(String(x||"").replace(/[^0-9.]/g,""));return isNaN(v)?undefined:v;};
    if(ci.price>=0&&pr(cells[ci.price])!==undefined)def.price=pr(cells[ci.price]);
    if(ci.cprice>=0&&pr(cells[ci.cprice])!==undefined)def.cargoPrice=pr(cells[ci.cprice]);
    if(ci.tags>=0)readTags(cells[ci.tags],def,problem);
    if(def.useMult&&sg.word==="load")def.w="use",def.wp="uses",def.single="Use";
    out.push(def);
  }
}
function readPreserving(t,out,report){
  const H=t.head,c={from:0,method:col(H,/^method$/),uses:col(H,/^uses$/),to:col(H,/^becomes$/)};
  for(const cells of t.rows){
    const where=`Provisions, Preserving: ${cells[0]}`,method=lc(cells[c.method]||"");
    if(!/^(salt|pickle|dry)$/.test(method)){report.push({where,why:`the method "${cells[c.method]}" is not Salt, Pickle or Dry`});continue;}
    const u=clean(cells[c.uses]||""),m=u.match(/^([\d\/ .]+)\s+(?:(?:lb|lbs|pounds?|flasks?|oz|ounces?|jars?|gallons?|pinch(?:es)?|bundles?|sacks?|handfuls?)\s+)?(?:of\s+)?(.+?)\s+(?:per|a|each)\s+(\w+)$/i);
    let use=null;
    if(!/^(nothing|none|-)?$/i.test(u)){if(!m){report.push({where,why:`what it uses, "${u}", could not be read`});continue;}use={itemName:clean(m[2]),amt:num(m[1]),basis:/^rations?$/i.test(m[3])?"ration":"unit"};}
    out.push({from:cells[0],method,use,to:cells[c.to]});
  }
}
function readDifficulty(t,out){for(const cells of t.rows){const mins=cells.slice(1,4).map(x=>parseInt(String(x).split(/[-–]/)[0]));if(cells[0]&&mins.length===3&&mins.every(n=>n>0))out[cap(lc(cells[0]))]=mins;}}
function readAliases(t,out){for(const cells of t.rows)if(cells[0]&&cells[1])out.push([lc(straight(cells[0])),cells[1].split(/\s*;\s*/).map(clean).filter(Boolean)]);}

/* ---- The whole reading, from the site's page index down ---- */
async function readSite(){
  const res=await fetch(SITE_BASE+"static/contentIndex.json",{cache:"no-cache"});
  if(!res.ok)throw new Error("The site's page index could not be read.");
  const ci=await res.json(),entries=Object.entries(ci),slugs={};
  for(const k in PAGES){const e=entries.find(([,v])=>v&&PAGES[k].test(v.filePath||""));if(e)slugs[k]=e[0];}
  const B={at:Date.now(),slugs,items:{},order:[],cats:[],preserve:[],aliases:[],difficulty:{},recipes:[],report:[],pages:{}};
  const sigs=[];
  for(const k of ["provisions","supplies","goods","recipes"]){
    if(!slugs[k]){B.report.push({where:PAGE_NAME[k],why:"the page was not found on the site"});B.failed=(B.failed||[]).concat(k);continue;}
    const pg=await fetchPage(slugs[k]);if(!pg){B.report.push({where:PAGE_NAME[k],why:"the page could not be fetched"});B.failed=(B.failed||[]).concat(k);continue;}
    const art=(pg.doc.querySelector("article")||pg.doc.body).textContent;sigs.push(hashText(art));
    for(const t of tablesOf(pg.doc)){
      if(k==="recipes"){if(col(t.head,/^effect 1$/)>=0)readDifficulty(t,B.difficulty);else if(col(t.head,/^means$/)>=0)readAliases(t,B.aliases);continue;}
      if(col(t.head,/^becomes$/)>=0){readPreserving(t,B.preserve,B.report);continue;}
      if(col(t.head,/^single$/)<0||col(t.head,/^cargo|^bulk$/)<0)continue; // not a table of goods
      const defs=[];readItemTable(k,t,defs,B.report);
      if(defs.length&&!B.cats.includes(t.h1))B.cats.push(t.h1);
      for(const d of defs){d.src=k;if(B.items[d.id])B.report.push({where:`${PAGE_NAME[k]}, ${t.h1}: ${d.name}`,why:"it is listed more than once; the later row was used"});B.items[d.id]=d;if(!B.order.includes(d.id))B.order.push(d.id);}
    }
  }
  B.sig=sigs.join(".");
  // The recipes themselves: published and linked from the Recipe Book's index.
  if(slugs.recipes){
    const idx=ci[slugs.recipes],dir=idx.filePath.replace(/index\.md$/i,"");
    const norm=x=>lc(decodeURIComponent(String(x||""))).replace(/^\.?\//,"").replace(/#.*$/,"").replace(/\.html$/,"");
    const links=(idx.links||[]).map(norm);
    const list=entries.filter(([k,e])=>e&&e.filePath&&e.filePath.startsWith(dir)&&e.filePath!==idx.filePath&&(!links.length||links.includes(norm(k))||links.includes(norm(e.slug))));
    for(const [k,e] of list){
      const name=clean(e.title||e.filePath.split("/").pop().replace(/\.md$/,""));
      const pg=await fetchPage(k);
      const r=parseRecipe(name,pg&&pg.doc,e.content);
      if(r.lines.length)B.recipes.push(r);else B.report.push({where:`Recipe Book: ${name}`,why:"no ingredients could be found under an Ingredients heading"});
    }
    B.recipes.sort((a,b)=>a.name.localeCompare(b.name));
  }
  return B;
}
// Lay a reading of the site over the catalog the larder was built with.
function applyBazaar(B){
  B=Object.assign({items:{},order:[],cats:[],preserve:[],aliases:[],difficulty:{},recipes:[],report:[],slugs:{}},B||{});
  const report=(B.report||[]).slice(),byId={},order=[];
  const forgot=new Set(toArr(B.forgot).filter(id=>!(B.items||{})[id]));
  for(const c of BUILTIN){if(!forgot.has(c.id))byId[c.id]=clone(c);}
  const WORDS=["single","w","wp"];
  for(const id of toArr(B.order).concat(Object.keys(B.items))){
    const d=B.items[id];if(!d||order.includes(id))continue;order.push(id);
    const b=byId[id];
    if(b){const keep={};for(const k of WORDS)keep[k]=b[k];if(b.meatOf&&!d.meatName)keep.meatOf=b.meatOf;byId[id]=Object.assign({},clone(d),keep);}
    else byId[id]=clone(d);
  }
  for(const r of toArr(B.recipes)){
    const id="dish-"+slug(r.name);
    byId[id]={id,name:r.name,cat:"Galley Fare",kind:"food",dish:true,single:r.brew?"Mug":"Serving",w:r.brew?"mug":"serving",wp:r.brew?"mugs":"servings",rat:r.brew?0:1,water:!!r.drink,keep:r.keep||"perish",keepDays:r.keepDays||2,how:r.how||"Perishable",spoil:r.spoil||"Rancid",f:0};
    if(!order.includes(id))order.push(id);
  }
  // A dish may share its name with what it is made from (Coffee the brew, coffee the beans): goods win.
  const nameId={};for(const c of Object.values(byId))if(!c.dish&&!c.gone)nameId[lc(c.name)]=c.id;for(const c of Object.values(byId))if(c.dish&&!nameId[lc(c.name)])nameId[lc(c.name)]=c.id;
  const idOf=n=>nameId[lc(clean(n))]||nameId[lc(clean(n))+" (live)"]||null;
  for(const c of Object.values(byId)){
    if(c.gone){if(c.produces&&c.produces.itemName){const id=idOf(c.produces.itemName);if(id)c.produces=Object.assign({},c.produces,{item:id});else delete c.produces;}delete c.meatName;continue;}
    if(c.produces&&c.produces.itemName){const id=idOf(c.produces.itemName)||(lc(c.produces.itemName)==="eggs"?"eggs":null);if(id&&byId[id])c.produces=Object.assign({},c.produces,{item:id});else{report.push({where:c.name,why:`it produces "${c.produces.itemName}", which no one sells in the Bazaar`});delete c.produces;}}
    if(c.meatName){const id=idOf(c.meatName);if(id)c.meatOf=id;else report.push({where:c.name,why:`its meat "${c.meatName}" is not sold in the Bazaar`});delete c.meatName;}
    if(c.kind==="live"&&!c.meatOf){const id=idOf(c.name.replace(/ \(live\)$/,""));if(id&&byId[id]&&byId[id].kind==="food")c.meatOf=id;else report.push({where:c.name,why:"no fresh meat of the same name is sold, so butchering it gives nothing"});}
  }
  // the catalog, in the order the site lists it, then whatever the larder already knew
  const ids=order.concat(BUILTIN.map(c=>c.id).filter(id=>!order.includes(id)&&byId[id]));
  CATALOG.length=0;for(const id of ids)CATALOG.push(byId[id]);
  for(const k of Object.keys(CAT))delete CAT[k];for(const c of CATALOG)CAT[c.id]=c;
  const cats=toArr(B.cats).slice();
  if(toArr(B.recipes).length&&!cats.includes("Galley Fare")){const i=cats.indexOf("Stores");cats.splice(i>=0?i+1:cats.length,0,"Galley Fare");}
  for(const c of BUILTIN_CATS)if(!cats.includes(c)&&c!=="Custom"&&CATALOG.some(x=>x.cat===c))cats.push(c);
  for(const c of CATALOG)if(!cats.includes(c.cat)&&c.cat!=="Custom")cats.push(c.cat);
  cats.push("Custom");CATS=cats;
  // preserving, from the table when there is one
  if(toArr(B.preserve).length){
    SALTS={};PICKLES={};DRIES={};PRESERVE_USE={};
    for(const p of toArr(B.preserve)){
      const from=idOf(p.from),to=idOf(p.to),where=`Provisions, Preserving: ${p.from}`;
      if(!from){report.push({where,why:`"${p.from}" is not sold in the Bazaar`});continue;}
      if(!to){report.push({where,why:`it becomes "${p.to}", which is not sold in the Bazaar`});continue;}
      ({salt:SALTS,pickle:PICKLES,dry:DRIES})[p.method][from]=to;
      if(!p.use)PRESERVE_USE[from]=null;
      else{const ui=idOf(p.use.itemName);if(!ui){report.push({where,why:`it uses "${p.use.itemName}", which is not sold in the Bazaar`});delete SALTS[from];delete PICKLES[from];delete DRIES[from];continue;}PRESERVE_USE[from]={item:ui,amt:p.use.amt,basis:p.use.basis};}
    }
  }
  FUELS=CATALOG.filter(c=>c.fuel).map(c=>c.id);
  ALIASES=clone(BUILTIN_ALIASES);
  for(const [k,names] of toArr(B.aliases)){const got=names.map(idOf);if(got.some(x=>!x))report.push({where:`Recipe Book, shorthand: ${k}`,why:`"${names.filter((n,i)=>!got[i]).join("; ")}" is not sold in the Bazaar`});const ok=got.filter(Boolean);if(ok.length)ALIASES[k]=ok;}
  DIFFICULTY=Object.assign(clone(BUILTIN_DIFFICULTY),B.difficulty||{});
  RECIPES=toArr(B.recipes);
  for(const r of RECIPES){
    for(const g of withIngredients(r).ingredients)if(!g.alts.length||g.alts.every(a=>CAT[a.id]&&CAT[a.id].gone))report.push({where:`Recipe Book: ${r.name}`,why:`the ingredient "${g.text}" matches nothing sold in the Bazaar`});
    if(r.keepBad)report.push({where:`Recipe Book: ${r.name}`,why:`its Keeps "${r.keepBad}" could not be read, so it keeps 2 days`});
    if(r.difficulty&&!DIFFICULTY[cap(lc(r.difficulty))])report.push({where:`Recipe Book: ${r.name}`,why:`its difficulty "${r.difficulty}" is not in the Difficulty table, so it cooks as Normal`});
  }
  for(const c of Object.keys(B.newCats||{}))if(toArr(B.cats).includes(c))report.push({where:`Bazaar heading "${c}"`,why:"it is new since an earlier reading. If an old heading was renamed, its rows now sit in this new category, and any cargo of the old rows is listed under Struck Goods"});
  B.fullReport=report;BAZAAR=B;
  // show it
  const keepCat=catSel.value,keepItem=itemSel.value;
  catSel.innerHTML="";fillCats();
  if(keepCat&&CATS.includes(keepCat))catSel.value=keepCat;
  fillItems(false);if(keepItem&&[...itemSel.options].some(o=>o.value===keepItem)){itemSel.value=keepItem;fillItem();}
  if(SHIPID)render();
  if(isKeeper())struckTally(true);
  renderBazaar();
}
function last3am(){const d=new Date();d.setHours(3,0,0,0);if(Date.now()<d.getTime())d.setDate(d.getDate()-1);return d.getTime();}
let bazaarBusy=null;
function refreshBazaar(){
  if(!SITE_BASE)return Promise.resolve(false);
  if(bazaarBusy)return bazaarBusy;
  bazaarBusy=(async()=>{
    try{const B=await readSite();
      // what the site no longer lists is remembered for cargo aboard; a page that could not be read strikes nothing
      const failed=toArr(B.failed);
      for(const [id,d] of Object.entries((BAZAAR&&BAZAAR.items)||{}))if(!B.items[id]){B.items[id]=failed.includes(d.src)?Object.assign({},d):Object.assign({},d,{gone:true});if(failed.includes(d.src)&&!B.order.includes(id))B.order.push(id);}
      if(failed.includes("recipes")&&!B.recipes.length)B.recipes=toArr(BAZAAR&&BAZAAR.recipes);
      B.forgot=toArr(BAZAAR&&BAZAAR.forgot).filter(id=>!B.items[id]); // forgotten stays forgotten, unless the Bazaar sells it again
      // a heading the last reading never saw may be a renamed one
      if(BAZAAR&&BAZAAR.at&&toArr(BAZAAR.cats).length){
        const was=new Set(toArr(BAZAAR.cats).concat(Object.keys(BAZAAR.newCats||{}))),week=Date.now()-7*864e5;
        B.newCats={};
        for(const [c,at] of Object.entries(BAZAAR.newCats||{}))if(at>week&&B.cats.includes(c))B.newCats[c]=at;
        for(const c of B.cats)if(!was.has(c))B.newCats[c]=Date.now();
      }
      applyBazaar(B);try{await DB.set("catalog",JSON.parse(JSON.stringify(Object.assign({},B,{fullReport:null}))));}catch(e){console.error(e);}return true;}
    catch(e){console.error(e);if(BAZAAR)BAZAAR.failed=String(e.message||e);renderBazaar();return false;}
    finally{bazaarBusy=null;}
  })();
  return bazaarBusy;
}
async function quickSig(){
  const sigs=[];
  for(const k of ["provisions","supplies","goods","recipes"]){const sl=BAZAAR.slugs&&BAZAAR.slugs[k];if(!sl)return "";const pg=await fetchPage(sl);if(!pg)return "";sigs.push(hashText((pg.doc.querySelector("article")||pg.doc.body).textContent));}
  return sigs.join(".");
}
async function bazaarStartup(){
  try{const saved=await DB.get("catalog");if(saved&&saved.items)applyBazaar(saved);}catch(e){}
  try{DB.on("catalog",v=>{if(v&&v.items&&v.at&&(v.at!==BAZAAR.at||(v.rev||0)!==(BAZAAR.rev||0)))applyBazaar(v);});}catch(e){}
  if(!SITE_BASE)return;
  if(!BAZAAR.at||BAZAAR.at<last3am())return refreshBazaar(); // a fresh reading every day after 3 in the morning
  try{const sig=await quickSig();if(sig&&sig!==BAZAAR.sig)refreshBazaar();}catch(e){} // and whenever a deploy has changed a page
}

$("rereadBtn").onclick=async()=>{
  if(!isKeeper())return;
  if(!SITE_BASE){toast("The larder is not opened from the site, so there is nothing to reread.");return;}
  toast("Reading the Bazaar and the Recipe Book...");
  const ok=await refreshBazaar();
  toast(ok?"The Bazaar is read afresh.":"The site could not be read just now.");
};
setInterval(()=>{if(SITE_BASE&&BAZAAR&&BAZAAR.at&&BAZAAR.at<last3am())refreshBazaar();},15*60*1000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&SITE_BASE&&BAZAAR&&BAZAAR.at&&BAZAAR.at<last3am())refreshBazaar();});
function renderBazaar(){
  const card=$("bazaarCard");if(!card)return;
  card.hidden=!isKeeper();if(!isKeeper())return;
  const B=BAZAAR||{},rep=B.fullReport||[];
  const items=Object.values(B.items||{}).filter(d=>!d.gone).length,recs=toArr(B.recipes).length;
  $("bazaarInfo").innerHTML=!SITE_BASE?`The larder is not opened from the site, so it uses the catalog it was built with.`
    :B.at?`Last read from the site ${esc(when(B.at))}: ${items} item${items===1?"":"s"} and ${recs} recipe${recs===1?"":"s"}.${B.failed?` <span class="over">The last attempt failed: ${esc(B.failed)}</span>`:""}`
    :`The site has not been read yet.${B.failed?` <span class="over">${esc(B.failed)}</span>`:""}`;
  renderStruck();
  $("bazaarReport").innerHTML=rep.length?`<p class="note">${rep.length} thing${rep.length===1?"":"s"} the larder could not use:</p><ul class="ings">${rep.map(r=>`<li class="no">${esc(r.where)}: ${esc(r.why)}.</li>`).join("")}</ul>`:(B.at?`<p class="note">Every row and recipe was read without trouble.</p>`:"");
}

/* ---- Struck goods and custom entries: fold them into another item, or forget them ---- */
let STRUCK={at:0,holds:null,busy:false};
function struckTally(force){
  if(STRUCK.busy||(!force&&STRUCK.holds&&Date.now()-STRUCK.at<5000))return;
  STRUCK.busy=true;
  Promise.resolve(allHolds()).then(h=>{STRUCK={at:Date.now(),holds:h||{},busy:false};renderStruck();}).catch(()=>{STRUCK.busy=false;});
}
function lotsOf(hold,id){
  const all=toArr(hold&&hold.lots).filter(Boolean);
  for(const z of toArr(hold&&hold.seized).filter(Boolean))all.push(...toArr(z.lots).filter(Boolean));
  return all.filter(l=>l.item===id);
}
function struckList(){
  const out=[],H=STRUCK.holds||{};
  for(const c of CATALOG.filter(c=>c.gone)){
    const where=Object.keys(H).filter(id=>lotsOf(H[id],c.id).length);
    out.push({id:c.id,name:c.name,kind:"gone",where});
  }
  for(const [hid,h] of Object.entries(H)){
    for(const c of Object.values((h&&h.custom)||{})){
      if(!c||c.dish||CAT[c.id])continue;
      out.push({id:c.id,name:c.name,kind:"custom",hold:hid,where:lotsOf(h,c.id).length?[hid]:[]});
    }
  }
  return out;
}
function renderStruck(){
  const el=$("bazaarStruck");if(!el)return;
  if(!isKeeper()){el.innerHTML="";return;}
  if(!STRUCK.holds){el.innerHTML=`<p class="note">Counting the struck goods and custom entries...</p>`;struckTally();return;}
  struckTally();
  const list=struckList();
  const row=x=>{
    const n=x.where.length,place=x.kind==="custom"?`custom, on ${esc(shipName(x.hold))}`:"struck from the Bazaar";
    const tail=n?`still aboard ${n===1?esc(shipName(x.where[0])):n+" places"}`:"none left anywhere";
    return `<tr><td><b>${esc(x.name)}</b><div class="tag">${place} · ${tail}</div></td><td style="text-align:right"><div class="acts" style="justify-content:flex-end">${n?`<button class="sm" data-fold="${esc(x.kind)}|${esc(x.id)}|${esc(x.hold||"")}">Fold Into...</button>`:""}<button class="sm danger" data-forget="${esc(x.kind)}|${esc(x.id)}|${esc(x.hold||"")}" ${n?"disabled":""}>Forget</button></div></td></tr>`;
  };
  setHtml("bazaarStruck",list.length?`<h3 class="sub3">Struck Goods and Custom Entries</h3><p class="note">Fold an old entry into another item to carry its cargo over everywhere, or forget it once none is left. Neither can be undone.</p><table><tbody>${list.map(row).join("")}</tbody></table>`:"");
}
$("bazaarStruck").onclick=e=>{
  const b=e.target.closest("button");if(!b||!isKeeper())return;
  if(b.dataset.fold){const [kind,id,hold]=b.dataset.fold.split("|");foldDialog(kind,id,hold);}
  if(b.dataset.forget){const [kind,id,hold]=b.dataset.forget.split("|");forgetEntry(kind,id,hold);}
};
function foldDialog(kind,id,hold){
  const old=kind==="custom"?((STRUCK.holds[hold]||{}).custom||{})[id]:CAT[id];if(!old)return;
  const items=CATALOG.filter(c=>!c.gone&&c.id!==id);
  const opts=CATS.filter(c=>items.some(i=>i.cat===c)).map(c=>`<optgroup label="${esc(c)}">${items.filter(i=>i.cat===c).map(i=>`<option value="${esc(i.id)}" ${lc(i.name).startsWith(lc(old.name))||lc(old.name).startsWith(lc(i.name))?"selected":""}>${esc(i.name)}</option>`).join("")}</optgroup>`).join("");
  ask(`<h2>Fold Into Another</h2><p class="sub">Every lot of ${esc(old.name)}${kind==="custom"?` on ${esc(shipName(hold))}`:", on every ship and in every storehouse,"} becomes the item you choose, keeping its amount, its Keep and its freshness. This cannot be undone.</p><div class="grid"><label>Becomes</label><select name="to">${opts}</select></div>`,async fd=>{
    const to=fd.get("to");if(!to||!CAT[to])return;
    const ids=kind==="custom"?[hold]:Object.keys(STRUCK.holds).filter(h=>lotsOf(STRUCK.holds[h],id).length);
    let n=0,bad=0;
    for(const h of ids){
      try{const r=await onHold(h,()=>foldHere(id,to,kind==="custom"));if(r&&r.committed)n++;}catch(e){console.error(e);bad++;}
    }
    if(ids.includes(SHIPID))
    toast(bad?`Folded in ${n} place${n===1?"":"s"}, but ${bad} could not be reached.`:`${old.name} is now ${CAT[to].name} in ${n} place${n===1?"":"s"}.`);
    struckTally(true);
  },"Fold It");
}
// Runs inside onHold, standing in that hold.
function foldHere(from,to,dropCustom){
  const T=CAT[to],F=item(from);let n=0;
  const fix=l=>{
    if(!l||l.item!==from)return;n++;
    if(T.solo)l.form="solo";
    else if(l.form==="cargo"&&!T.per){const k=F.per||1;l.units=(l.units||0)*k;l.spoiled=(l.spoiled||0)*k;l.form="loose";}
    l.item=to;
    if(T.kind!=="food"){l.die="never";delete l.fp;}
    else if(T.keep==="perish"){if(l.die!=="perish"){l.die="perish";l.fp=keepDays(T)*FP;}}
    else if(l.die==="perish"||l.die==="never"){l.die=T.keep||"never";delete l.fp;}
  };
  const words=[];
  for(const l of S.lots){if(l&&l.item===from)words.push(lotAmt(l,(l.units||0)+(l.spoiled||0)));fix(l);}
  for(const z of S.seized)for(const l of z.lots)fix(l);
  if(S.bank&&S.bank[from]!=null){S.bank[to]=(S.bank[to]||0)+S.bank[from];delete S.bank[from];}
  if(S.coldMake&&S.coldMake[from]){S.coldMake[to]=true;delete S.coldMake[from];}
  if(dropCustom)delete S.custom[from];
  if(!n&&!dropCustom)return false;
  for(const w of words)logLine(say("fold",w,lc(F.name),lc(T.name)));
}
async function forgetEntry(kind,id,hold){
  const name=kind==="custom"?(((STRUCK.holds[hold]||{}).custom||{})[id]||{}).name:(CAT[id]||{}).name;
  confirmBox("Forget "+(name||id),"Strike "+(name||id)+" from the larder's memory for good? None of it is left anywhere.","Forget it",async()=>{
    try{
      if(kind==="custom"){
        const r=await onHold(hold,()=>{if(S.lots.some(l=>l.item===id)||S.seized.some(z=>z.lots.some(l=>l.item===id)))return false;delete S.custom[id];});
        toast(r&&r.committed?(name||id)+" is forgotten.":"Some of it is still aboard, so it stays.");
      }else{
        const all=allHolds();
        if(Object.values(all).some(h=>lotsOf(h,id).length)){toast("Some of it is still aboard somewhere, so it stays.");STRUCK={at:Date.now(),holds:all,busy:false};renderStruck();return;}
        const r=await DB.tx("catalog",cur=>{if(!cur||!cur.items)return;delete cur.items[id];cur.order=toArr(cur.order).filter(x=>x!==id);cur.forgot=toArr(cur.forgot).filter(x=>x!==id).concat([id]);cur.rev=(cur.rev||0)+1;return cur;});
        if(r.committed&&r.val)applyBazaar(r.val);
        toast((name||id)+" is forgotten.");
      }
    }catch(e){console.error(e);toast("The ledger could not be reached.");}
    struckTally(true);
  });
}

/* ---- Cooking ---- */
function bestAlt(ing){
  for(const a of ing.alts)if(itemAvail(a.id)>=a.n)return a;
  return null;
}
function takeUrgent(id,n){
  let got=0;
  const lots=S.lots.filter(l=>l.item===id&&l.units>0&&!l.hid&&!l.sun).sort((a,b)=>urgency(a)-urgency(b)||(a.form==="cargo")-(b.form==="cargo"));
  for(const l of lots){if(got>=n)break;const k=Math.min(avail(l,false),n-got);take(l,k,false);got+=k;}
  return got;
}
// A cook's total and the dish's difficulty decide how it turned out.
function outcomeOf(total,difficulty,makedo){
  if(!(total>0))return null;
  if(total>21)return "bust";
  const m=DIFFICULTY[cap(lc(difficulty||""))]||DIFFICULTY.Normal;
  let o=total>=m[2]?"3":total>=m[1]?"2":total>=m[0]?"1":"short";
  if(makedo&&o==="3")o="2";
  return o;
}
const OUT_WORD={"1":"Effect 1","2":"Effect 2","3":"Effect 3",short:"Short",bust:"Bust",none:"Not recorded"};
$("cookBtn").onclick=async()=>{
  if(!SITE_BASE&&!RECIPES.length){ask(`<h2>The Recipe Book Is Closed</h2><p class="sub">The Recipe Book can only be read when the larder is opened from the site.</p>`,()=>{},"Understood",true);return;}
  if(SITE_BASE&&(!RECIPES.length||Date.now()-(BAZAAR.at||0)>10*60*1000)){toast("Opening the Recipe Book...");await refreshBazaar();}
  const recs=RECIPES.map(withIngredients);
  if(!recs.length){ask(`<h2>No Recipes Yet</h2><p class="sub">No published recipe could be read from the Recipe Book.</p>`,()=>{},"Understood",true);return;}
  ask(`<h2>To the Galley</h2><p class="sub">Choose a recipe from the Recipe Book. Ingredients come from the ${here()?"storehouse":"main hold"}, whatever is closest to spoiling first.</p>
    <div class="grid"><label>Recipe</label><select name="r">${recs.map((r,i)=>`<option value="${i}">${esc(r.name)}${r.difficulty?` (${esc(r.difficulty)})`:""}</option>`).join("")}</select></div>
    <div id="cookInfo"></div>
    <div class="grid"><label>Big Pot</label><label class="inline"><input type="checkbox" name="big"> Half again as many servings</label>
    <label>Make Do</label><label class="inline"><input type="checkbox" name="makedo"> Cook with one ingredient missing (no third effect)</label>
    <label>Your total</label><input type="number" name="total" min="0" max="60" placeholder="the dice, added up">
    <label>Or how it turned out</label><select name="out"><option value="">Not recorded</option><option value="1">Effect 1</option><option value="2">Effect 2</option><option value="3">Effect 3</option><option value="short">Short</option><option value="bust">Bust</option></select></div>
    <p class="note" id="cookOut"></p>`,fd=>{
    const r=recs[+fd.get("r")];if(!r)return;
    const big=!!fd.get("big"),makedo=!!fd.get("makedo");
    let out=outcomeOf(parseInt(fd.get("total")),r.difficulty,makedo)||fd.get("out")||"none";
    if(makedo&&out==="3")out="2";
    const missing=r.ingredients.filter(g=>!bestAlt(g));
    if(missing.length>(makedo?1:0)){
      ask(`<h2>Not Enough in the Larder</h2><p class="sub">${esc(r.name)} still wants: ${esc(missing.map(g=>g.text).join("; "))}.${missing.length===1&&!makedo?" Tick Make Do to cook without it.":""}</p>`,()=>{},"Understood",true);return;
    }
    act(()=>{
      for(const g of r.ingredients){const a=bestAlt(g);if(!a)continue;takeUrgent(a.id,a.n);jot("rem",a.id,a.n);}
      const id="dish-"+slug(r.name);
      if(!CAT[id]&&(!S.custom[id]||!S.custom[id].dish))S.custom[id]={id,name:r.name,cat:"Galley Fare",kind:"food",dish:true,single:r.brew?"Mug":"Serving",w:r.brew?"mug":"serving",wp:r.brew?"mugs":"servings",rat:r.brew?0:1,water:r.drink,keep:r.keep||"perish",keepDays:r.keepDays||2,how:r.how||"Perishable",spoil:r.spoil,f:0};
      const n=big?Math.floor(r.servings*1.5):r.servings;
      const dk=item(id).keep||"perish";
      const l=addLot(id,"loose",n,dk==="perish"?"perish":dk,true);l.out=out;jot("add",id,n);
      logLine(say("cook",amt(item(id),n),r.name)+(cookEnd(out)?" "+cookEnd(out):""));
    },()=>toast("Something good is coming off the stove."));
  },"Cook It");
  const show=()=>{
    const r=recs[+dform.querySelector("select[name=r]").value];if(!r)return;
    $("cookInfo").innerHTML=`<ul class="ings">${r.ingredients.map(g=>{const a=bestAlt(g);const it=a&&item(a.id);return `<li class="${a?"ok":"no"}">${a?"✓":"✗"} ${esc(g.text)}${!g.alts.length?' <span class="tag">(not in the ledger)</span>':a?` <span class="tag">(${esc(lc(it.name))}, ${fmt(itemAvail(a.id))} on hand)</span>`:` <span class="tag">(not enough aboard)</span>`}</li>`;}).join("")}</ul><p class="note">Makes ${r.servings} ${r.brew?"mugs":"servings"}${r.brew?", which don't count as rations":r.drink?", each a water ration":", each a food ration"}. Perishable and ${esc(r.spoil)}.</p>`;
    showOut();
    if(panelMode())placePanel();
  };
  const showOut=()=>{
    const r=recs[+dform.querySelector("select[name=r]").value];if(!r)return;
    const t=parseInt(dform.querySelector("input[name=total]").value),o=outcomeOf(t,r.difficulty,dform.querySelector("input[name=makedo]").checked);
    const m=DIFFICULTY[cap(lc(r.difficulty||""))]||DIFFICULTY.Normal;
    $("cookOut").textContent=o?`A total of ${t} on ${/^[aeiou]/i.test(r.difficulty||"Normal")?"an":"a"} ${r.difficulty||"Normal"} recipe: ${OUT_WORD[o]}.`:`${r.difficulty||"Normal"}: Effect 1 from ${m[0]}, Effect 2 from ${m[1]}, Effect 3 from ${m[2]}. Over 21 busts.`;
  };
  dform.querySelector("select[name=r]").onchange=show;
  dform.querySelector("input[name=total]").oninput=showOut;
  dform.querySelector("input[name=makedo]").onchange=showOut;
  show();
};

/* ---------------- Writing something new ---------------- */
function newCustom(){
  const meats=CATALOG.filter(c=>c.cat==="Fresh Food"&&c.keep==="perish");
  ask(`<h2>Something of Your Own</h2><p class="sub">For the catch of the day, a recipe's leftovers, monster parts, salvage, or some strange island cargo the Bazaar never knew.</p>
  <div class="grid">
   <label>Name</label><input type="text" name="name" maxlength="60" required>
   <label>Kind</label><select name="kind"><option value="food">Provision</option><option value="supply">Ship supply</option><option value="goods">Trade good</option><option value="live">Livestock</option></select>
   <label>Stowed as</label><select name="stow"><option value="cargo">Loose, packing into cargo units</option><option value="solo">Single items, each with its own weight</option></select>
   <label>One unit is</label><input type="text" name="single" value="Unit" maxlength="30">
   <label data-s="cargo">Cargo unit name</label><input data-s="cargo" type="text" name="cargo" value="Crate" maxlength="20">
   <label data-s="cargo">Units per cargo unit</label><input data-s="cargo" type="number" name="per" min="1" value="100">
   <label>Tonnage</label><input type="number" name="tons" min="0" step="0.2" value="0.2"><span></span><span class="note" data-s="cargo" style="margin-top:-6px">tons per cargo unit</span><span class="note" data-s="solo" style="margin-top:-6px">tons per single item</span>
   <label data-k="food">Rations per unit</label><input data-k="food" type="number" name="rat" step="0.125" min="0" value="1">
   <label data-k="food">Drink</label><label data-k="food" class="inline"><input type="checkbox" name="water"> Counts as water rations</label>
   <label data-k="food">Keep</label><select data-k="food" name="keep">${DICE.map(d=>`<option>${d}</option>`).join("")}<option value="perish">Perishable</option><option value="never">Never spoils</option></select>
   <label data-k="food">How it spoils</label><select data-k="food" name="how"><option>Hardy</option><option>Delicate</option><option>Preserved</option></select>
   <label data-k="food">When spoiled</label><select data-k="food" name="spoil"><option>Rancid</option><option>Fishy</option><option>Stagnant</option><option>Sour</option></select>
   <label data-k="supply">Ammunition</label><label data-k="supply" class="inline"><input type="checkbox" name="ammo"> Fired from the ship's weapons</label>
   <label data-k="supply">On a line</label><label data-k="supply" class="inline"><input type="checkbox" name="retrieve"> Can be hauled back after firing</label>
   <label data-k="live">Meat per head</label><input data-k="live" type="number" name="meat" min="0" value="20">
   <label data-k="live">Butchers into</label><select data-k="live" name="meatOf">${meats.map(m=>`<option value="${m.id}">${esc(m.name)}</option>`).join("")}</select>
  </div><p class="note" data-k="food">Fishy for any animal flesh, Rancid for other food.</p>`,fd=>{
    const name=String(fd.get("name")||"").trim();if(!name)return;
    const kind=fd.get("kind"),solo=fd.get("stow")==="solo";
    const single=String(fd.get("single")||"Unit").trim()||"Unit";
    const w=lc(single),wp=/s$/.test(w)?w:w+"s";
    const f=Math.max(0,Math.round((parseFloat(fd.get("tons"))||0)*5));
    const def={name,cat:"Custom",kind,single,w,wp,f};
    if(solo)def.solo=true;else{const c=String(fd.get("cargo")||"Crate").trim()||"Crate";def.cargo=c;def.cargoPl=/s$/i.test(c)?lc(c):lc(c)+"s";def.per=Math.max(1,parseInt(fd.get("per"))||1);}
    if(kind==="food"){const keep=fd.get("keep");Object.assign(def,{rat:parseFloat(fd.get("rat"))||0,water:!!fd.get("water"),keep,how:keep==="perish"?"Perishable":keep==="never"?null:fd.get("how"),spoil:keep==="never"?null:fd.get("spoil")});}
    else def.keep="never";
    if(kind==="supply"){if(fd.get("ammo"))def.ammo=true;if(fd.get("retrieve"))def.retrieve=true;}
    if(kind==="live"){def.meat=Math.max(0,parseInt(fd.get("meat"))||0);def.meatOf=fd.get("meatOf");}
    let newId=null;
    act(()=>{newId="custom-"+slug(name)+"-"+(S.seq++)+Math.random().toString(36).slice(2,6);S.custom[newId]=Object.assign({id:newId},def);},()=>{fillItems(true);if(newId&&S.custom[newId]){itemSel.value=newId;fillItem();toast(name+" is written into the catalog. Choose how many, and stow it below.");}});
  },"Add to the Catalog");
  const sync=()=>{
    const k=dform.querySelector("select[name=kind]").value,s=dform.querySelector("select[name=stow]").value;
    dform.querySelectorAll("[data-k]").forEach(el=>el.hidden=el.dataset.k!==k);
    dform.querySelectorAll("[data-s]").forEach(el=>el.hidden=el.dataset.s!==s);
  };
  dform.querySelector("select[name=kind]").onchange=sync;dform.querySelector("select[name=stow]").onchange=sync;sync();
}

/* ---------------- The Storehouse Deeds ---------------- */
function deedsDialog(){
  const s=ship();
  const prod=toArr(s.production).filter(Boolean);
  ask(`<h2>The Storehouse Deeds</h2><p class="sub">${esc(shipFacts(s))}${s.test?" · a test storehouse":""} · ${tonsW(holdF())} stored</p>
    ${prod.length?`<p class="note">It produces: ${esc(prod.map(p=>prodWords(p)).join("; "))}.</p>`:""}
    <div class="grid"><label>Its name</label><div class="row"><input type="text" name="rename" data-enter="button[value=x-rename]" maxlength="70" value="${esc(shipName(SHIPID))}"><button class="sm" type="submit" value="x-rename">Rename It</button></div></div>
    <div class="row"><button class="sm" type="submit" value="x-adv">Advanced Options</button></div>`,()=>{},"Close",true);
  dform.querySelector("button[value=x-rename]").onclick=async ev=>{
    ev.preventDefault();
    if(!canKeep()){dlg.close();snark("deeds");return;}
    const v=dform.querySelector("input[name=rename]").value.trim();if(!v){toast("A storehouse must have a name.");return;}
    try{await regUpdate({[`places/${SHIPID}/name`]:v});dlg.close();toast("It shall be known as "+v+".");}catch(e){console.error(e);toast("The Register would not take the new name.");}
  };
  dform.querySelector("button[value=x-adv]").onclick=ev=>{ev.preventDefault();dlg.close();advancedDeeds();};
}
function prodWords(p){const it=item(p.item);const q=Math.max(1,+p.qty||1);return `${p.form==="cargo"&&it.per?camt(it,q):amt(it,q)} of ${lc(it.name)}, ${EVERY[+p.every||1]||"daily"}`;}
function advancedDeeds(){
  const s=ship();
  if(!canKeep()){snark("deeds");return;}
  const prod=toArr(s.production).filter(Boolean);
  const items=CATALOG.concat(Object.values(S.custom).filter(c=>!c.dish));
  const opts=CATS.filter(c=>items.some(i=>i.cat===c)).map(c=>`<optgroup label="${esc(c)}">${items.filter(i=>i.cat===c).map(i=>`<option value="${esc(i.id)}">${esc(i.name)}</option>`).join("")}</optgroup>`).join("");
  ask(`<h2>Advanced Options</h2><p class="sub">The particulars of ${esc(shipName(SHIPID))}, as written in the Register.</p>${storeFields(s,false)}
    <h3 class="sub3">What It Produces</h3>
    ${prod.length?`<table><tbody>${prod.map((p,i)=>`<tr><td>${esc(prodWords(p))}</td><td style="text-align:right"><button class="sm danger" type="submit" value="x-delprod-${i}">Remove</button></td></tr>`).join("")}</tbody></table>`:`<p class="note">Nothing yet.</p>`}
    <div class="grid"><label>Add</label><select name="pitem">${opts}</select><label>How much</label><div class="row"><input type="number" name="pqty" min="1" value="1" style="width:80px"><select name="pform"><option value="loose">loose</option><option value="cargo">cargo units</option></select><select name="pevery"><option value="1">daily</option><option value="5">weekly (5 days)</option><option value="25">monthly (25 days)</option></select><button class="sm" type="submit" value="x-addprod">Add It</button></div></div>
    <div class="grid"><label>Test storehouse</label><div class="row"><span class="tag">${s.test?"It is a test storehouse.":"It is a real storehouse."}</span><button class="sm" type="submit" value="x-test">${s.test?"Make It Real":"Make It a Test Storehouse"}</button></div></div>`,async fd=>{
    const v=readStore(fd);const id=SHIPID;
    const up={[`places/${id}/port`]:v.port,[`places/${id}/hearth`]:v.hearth,[`places/${id}/battery`]:v.battery,[`places/${id}/cellar`]:v.cellar,[`places/${id}/cellarTons`]:v.cellarTons!==undefined?v.cellarTons:null};
    if(v.maxTons!==undefined)up[`places/${id}/maxTons`]=v.maxTons;
    else up[`places/${id}/maxTons`]=null;
    const wasCold=!!s.cellar;
    try{await regUpdate(up);toast("Its deeds are amended.");if(wasCold&&!v.cellar)act(()=>{if(!warmAll())return false;});}catch(e){console.error(e);toast("The Register would not accept those deeds.");}
  },"Save the Deeds");
  // Production is changed against the Register as it stands now, so a shipmate's line is never lost,
  // and only the particulars you actually changed in the form are written with it.
  const v0=readStore(new FormData(dform));
  const saveProd=async change=>{
    const v=readStore(new FormData(dform)),id=SHIPID;
    let cur;try{cur=toArr(storeGet(`places/${id}/production`)).filter(Boolean);}catch(e){cur=prod;}
    const list=change(cur);
    const up={[`places/${id}/production`]:list.length?list:null};
    for(const k of ["port","hearth","battery","cellar"])if(v[k]!==v0[k])up[`places/${id}/${k}`]=v[k];
    if(v.cellarTons!==v0.cellarTons)up[`places/${id}/cellarTons`]=v.cellarTons!==undefined?v.cellarTons:null;
    if(v.maxTons!==v0.maxTons)up[`places/${id}/maxTons`]=v.maxTons!==undefined?v.maxTons:null;
    try{await regUpdate(up);dlg.close();advancedDeeds();}catch(e){console.error(e);toast("The Register would not accept that.");}};
  dform.querySelector("button[value=x-addprod]").onclick=ev=>{
    ev.preventDefault();
    const id=dform.querySelector("select[name=pitem]").value;if(!id)return;
    const it=item(id);
    const p={item:id,qty:Math.max(1,parseInt(dform.querySelector("input[name=pqty]").value)||1),form:dform.querySelector("select[name=pform]").value==="cargo"&&it.per?"cargo":"loose",every:+dform.querySelector("select[name=pevery]").value||1,start:S.day};
    saveProd(cur=>cur.concat([p]));
  };
  dform.querySelectorAll("button[value^=x-delprod-]").forEach(b=>b.onclick=ev=>{ev.preventDefault();const gone=JSON.stringify(prod[+b.value.slice(10)]);saveProd(cur=>{const i=cur.findIndex(x=>JSON.stringify(x)===gone);return i<0?cur:cur.filter((_,k)=>k!==i);});});
  dform.querySelector("button[value=x-test]").onclick=async ev=>{
    ev.preventDefault();
    if(!isKeeper()){dlg.close();snark("deeds");return;}
    try{await regUpdate({[`places/${SHIPID}/test`]:!s.test});dlg.close();toast(s.test?"It is a real storehouse now.":"It is a test storehouse now.");}catch(e){toast("Only the Keeper may do this.");}
  };
}

/* ---------------- The Ship's Papers ---------------- */
$("papersBtn").onclick=()=>{
  if(here())return deedsDialog();
  const s=ship();
  ask(`<h2>The Ship's Papers</h2><p class="sub">${esc(shipFacts(s))}${s.test?" · a test ship":""} · ${tonsW(holdF())} aboard</p>
    <div class="grid"><label>Her name</label><div class="row"><input type="text" name="rename" data-enter="button[value=x-rename]" maxlength="70" value="${esc(shipName(SHIPID))}"><button class="sm" type="submit" value="x-rename">Rename Her</button></div></div>
    <div class="row"><button class="sm" type="submit" value="x-adv">Advanced Options</button></div>`,()=>{},"Close",true);
  dform.querySelector("button[value=x-rename]").onclick=async ev=>{
    ev.preventDefault();
    if(!canKeep()){dlg.close();snark("papers");return;}
    const v=dform.querySelector("input[name=rename]").value.trim();if(!v){toast("A ship must have a name.");return;}
    try{await regUpdate({[`places/${SHIPID}/name`]:v});dlg.close();toast("She sails on as "+v+".");}catch(e){console.error(e);toast("The Register would not take her new name.");}
  };
  dform.querySelector("button[value=x-adv]").onclick=ev=>{ev.preventDefault();dlg.close();advancedPapers();};
};
function advancedPapers(){
  const s=ship();
  if(!canKeep()){snark("papers");return;}
  ask(`<h2>Advanced Options</h2><p class="sub">The particulars of ${esc(shipName(SHIPID))}, as written in the Register.</p>${shipFields(s,false)}
    <div class="grid"><label>Test ship</label><div class="row"><span class="tag">${s.test?"She is a test ship.":"She is a real ship."}</span><button class="sm" type="submit" value="x-test">${s.test?"Make Her a Real Ship":"Make Her a Test Ship"}</button></div></div>`,async fd=>{
    const v=readShip(fd);const id=SHIPID;
    const up={[`places/${id}/fuel`]:v.fuel,[`places/${id}/size`]:v.size,[`places/${id}/smuggler`]:v.smuggler,[`places/${id}/cold`]:v.cold,[`places/${id}/kind`]:"ship"};
    if(v.maxTons!==undefined)up[`places/${id}/maxTons`]=v.maxTons;
    else up[`places/${id}/maxTons`]=null;
    const wasCold=!!s.cold;
    try{await regUpdate(up);toast("Her papers are amended.");if(wasCold&&!v.cold)act(()=>{if(!warmAll())return false;});}catch(e){console.error(e);toast("The Register would not accept those papers.");}
  },"Save Her Papers");
  wireTypeFill();
  dform.querySelector("button[value=x-test]").onclick=async ev=>{
    ev.preventDefault();
    if(!isKeeper()){dlg.close();snark("papers");return;}
    try{await regUpdate({[`places/${SHIPID}/test`]:!s.test});dlg.close();toast(s.test?"She is a real ship now.":"She is a test ship now.");}catch(e){toast("Only the Keeper may do this.");}
  };
}


/* ---------------- Bottles and emptying ---------------- */
$("shareBtn").onclick = () => exportPlace(SHIPID, shipName(SHIPID));
$("loadBtn").onclick = () => {
  if (!isKeeper()) { snark("chest"); return; }
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".json,application/json";
  inp.onchange = async () => {
    let obj; try { obj = JSON.parse(await inp.files[0].text()); } catch (e) { toast("The message is smudged beyond reading."); return; }
    if (!obj || obj.kind !== "bottle") { toast("That isn't a Message in a Bottle."); return; }
    confirmBox("A Message in a Bottle", "Uncork it, putting " + shipName(obj.place) + " back as it stood when it was corked? Everything as it is now is laid away in the Keeper's Chest first.", "Uncork it", async () => { await restoreFile(obj); toast("The bottle is opened; the place is restored."); });
  };
  inp.click();
};
$("wipeBtn").onclick = () => {
  if (!canKeep()) { snark("chest"); return; }
  confirmBox("Empty the Hold", "Empty the hold entirely and begin anew at day 1? Custom cargo is kept, the bunks keep their souls, and everything as it is now is laid away in the Keeper's Chest.", "Empty it", () => backup("Before the hold of " + shipName(SHIPID) + " was emptied").then(() => act(() => { const c = S.custom, seq = S.seq, b = S.bunks; S = fresh(); S.custom = c; S.seq = seq; S.bunks = b; }, null, { label: "emptying the hold" })));
};

/* ---------------- Opening a hold ---------------- */
function showHold(id) {
  SHIPID = id; S = loadHold(id, storeGet); lastCustomKeys = "~"; DRAWN.clear(); $("intoSel").value = "hold";
  $("harborView").hidden = true; $("holdView").hidden = false;
  const sa = $("shipActLink"); sa.hidden = isStore(SHIPS[id]); sa.href = "#/ship/" + encodeURIComponent(id);
  $("bunksLink").href = "#/place/" + encodeURIComponent(id); $("bunksLink").textContent = isStore(SHIPS[id]) ? "Who's Kept Here" : "The Bunks";
  dockLabel();
  fillCats(); fillItems(false); render();
}
function refreshHold() { if (!SHIPID) return; S = loadHold(SHIPID, storeGet); render(); dockLabel(); }
function dockLabel() { const b = $("dockBtn"); if (!b || !SHIPID) return; const pl = store.get("places/" + SHIPID) || {}; b.hidden = pl.kind !== "ship" || !peopleAt(SHIPID).length; b.textContent = docked(SHIPID) ? "Cast Off (all back aboard)" : "Dock (whole crew ashore)"; }

/* ---------------- Wiring ---------------- */
$("dawnBtn").onclick = () => dawnDialog(SHIPID);
$("dockBtn").onclick = () => { if (SHIPID) dockToggle(SHIPID).then(dockLabel); };
$("dmgBtn").onclick = damage;
$("harborBtn").onclick = () => appGo("larder");
$("dayIn").onchange = e => { const v = Math.max(1, parseInt(e.target.value) || 1); act(() => { S.day = v; }, null, { label: "the day of the voyage" }); };

/* ---------------- Paying for what comes aboard ---------------- */
function fillPay() {
  const sel = $("paySel"); if (!sel) return;
  const opts = `<option value="">Not bought here</option>` + allPurses().map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("");
  if (sel.__opts !== opts) { const was = sel.value; sel.innerHTML = opts; sel.__opts = opts; if ([...sel.options].some(o => o.value === was)) sel.value = was; }
  priceHint();
}
function priceHint() {
  const sel = $("paySel"), it = CAT[itemSel.value] || S.custom[itemSel.value];
  $("priceWrap").hidden = !sel.value;
  if (!sel.value || !it) return;
  const q = Math.max(1, parseInt($("qtyIn").value) || 1), cargo = !it.solo && formSel.value === "cargo";
  const each = cargo ? it.cargoPrice : it.price;
  const inp = $("priceIn");
  if (each != null && document.activeElement !== inp && !inp.dataset.touched) inp.value = Math.round(each * q);
  inp.title = each != null ? "Market price: " + fmt(each * q) + " SH" : "";
}
$("paySel").onchange = () => { $("priceIn").dataset.touched = ""; priceHint(); };
$("qtyIn").addEventListener("input", () => { $("priceIn").dataset.touched = ""; priceHint(); });
formSel.addEventListener("change", () => { $("priceIn").dataset.touched = ""; priceHint(); });
itemSel.addEventListener("change", () => { $("priceIn").dataset.touched = ""; priceHint(); });
$("priceIn").addEventListener("input", () => { $("priceIn").dataset.touched = "1"; });

function sellFields(it, l) {
  const each = l.form === "cargo" ? it.cargoPrice : it.price, sel = COINS.total ? allPurses() : [];
  const hint = "";   // the box is filled in after it opens
  const note = each != null ? `<p class="mini" style="grid-column:1/-1">Market ${fmt(each)} SH each; what buyers usually pay is filled in.</p>` : "";
  return `<label>Coin goes to</label><select name="purse"><option value="">Nowhere (bartered or given)</option>${sel.map(([k, n], i) => `<option value="${esc(k)}" ${k === "party" ? "selected" : ""}>${esc(n)}</option>`).join("")}</select><label>Received (SH)</label><input type="number" name="got" min="0" style="min-width:9em"${hint}>${note}`;
}


/* ---------------- Bringing in the old Ship's Larder ----------------
   The old ledger, as exported from the Firebase console (or the old local copy): ships, holds,
   trash and catalog. Every ship and storehouse becomes a place with its hold; every bunk row and
   soul comes across to People, ids made new and today's meals following them; a hold from before
   the bunks gets its crew as one row, as the old larder did; the Bazaar's struck items stay struck.
   Nothing already here is touched unless it has the same id. */
function convertOldLedger(old) {
  const ships = old.ships || {}, holds = old.holds || {}, u = {}, report = [];
  const ids = new Set(Object.keys(ships).concat(Object.keys(holds)));
  for (const id of ids) {
    const s = ships[id] || { name: id.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase()), created: Date.now() };
    const h = normalize(clone(holds[id] || {}));
    const pid = "old-" + id;
    const place = Object.assign({}, s, { kind: s.kind === "store" ? "store" : "ship", order: s.created || 0 });
    u["places/" + pid] = place;
    const idMap = {};
    let order = 1, souls = 0;
    for (const row of h.bunks) {
      const rid = "old-" + id + "-" + row.id;
      u["rows/" + rid] = { place: pid, name: row.name || "Crew", order: order++ };
      row.people.forEach((p, i) => {
        const nid = "old-" + id + "-" + p.id; idMap[p.id] = nid; souls++;
        const rec = { row: rid, place: pid, no: p.no || i + 1, rested: true };
        if (p.name) rec.name = p.name;
        for (const [a, b] of PF) if (p[a] != null && p[a] !== false) rec[b] = p[a];
        rec.food = rec.food || "full"; rec.water = rec.water || "full";
        u["people/" + nid] = rec;
      });
    }
    if (h.jour && h.jour.fed) { const f = {}; for (const k in h.jour.fed) if (idMap[k]) f[idMap[k]] = h.jour.fed[k]; h.jour.fed = f; }
    const out = clone(h); for (const k of ["bunks", "log", "crew", "pseq", "bunksSet"]) delete out[k];
    u["holds/" + pid] = out;
    report.push(`${place.name}: ${toArr(h.lots).length} lot${toArr(h.lots).length === 1 ? "" : "s"}, ${souls} soul${souls === 1 ? "" : "s"}${s.test ? " (a test " + (place.kind === "store" ? "storehouse" : "ship") + ")" : ""}`);
  }
  return { u, report, forgot: toArr((old.catalog || {}).forgot), trash: old.trash || {} };
}
async function importOldLedger(old) {
  const { u, report, forgot, trash } = convertOldLedger(old);
  await layAway("Before the old Ship's Larder was brought in");
  await store.commit(u, { undo: false, log: { kind: "place", text: "The old Ship's Larder was brought across: " + report.join("; ") + "." } });
  if (forgot.length) { const c = (await DB.get("catalog")) || {}; c.forgot = toArr(c.forgot).concat(forgot.filter(x => !toArr(c.forgot).includes(x))); await DB.set("catalog", c); }
  // Scuttled ships and closed storehouses wait in the Keeper's Chest here too.
  for (const id in trash) { const t = trash[id]; if (!t) continue; const c = convertOldLedger({ ships: { [id]: t.ship || { name: id } }, holds: { [id]: t.hold || {} } }); await store.raw.set("trash/old-" + id, { parts: partsOut(c.u), name: (t.ship && t.ship.name) || id, store: (t.ship || {}).kind === "store", deletedAt: t.deletedAt || Date.now() }); }
  return report;
}
$("importOldBtn").onclick = () => {
  if (!isKeeper()) { snark("chest"); return; }
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".json,application/json";
  inp.onchange = async () => {
    let obj; try { obj = JSON.parse(await inp.files[0].text()); } catch (e) { toast("That file couldn't be read."); return; }
    if (obj && !obj.ships && !obj.holds && obj["oceana-larder-db"]) obj = obj["oceana-larder-db"];
    if (!obj || (!obj.ships && !obj.holds)) { toast("That doesn't look like the old Ship's Larder."); return; }
    const pre = convertOldLedger(obj);
    ask(`<h2>Bring In the Old Larder</h2><p class="sub">This brings across, as they stand in the file:</p><ul>${pre.report.map(r => `<li>${esc(r)}</li>`).join("")}</ul><p class="note">Everything here now is laid away in the Keeper's Chest first. The old Larder itself is not touched.</p>`, async () => { const r = await importOldLedger(obj); toast("Brought across: " + r.length + " place" + (r.length === 1 ? "" : "s") + "."); }, "Bring them across");
  };
  inp.click();
};


/* ---- Tabs: each device remembers the last one opened ---- */
const TAB_KEY="oceana-larder-tab";
let TAB="hold";try{TAB=localStorage.getItem(TAB_KEY)||"hold";}catch(e){}
function syncTabs(){
  const st=here();
  $("tabCold").textContent=st?"Cold Cellar":"Cold Hold";
  const panes=[...LV.querySelectorAll("#tabCard .pane")];
  const ok=t=>panes.some(p=>p.dataset.tab===t&&!p.hidden);
  const cur=ok(TAB)?TAB:"hold";
  for(const p of panes)p.classList.toggle("off",p.dataset.tab!==cur);
  LV.querySelectorAll("#tabs button").forEach(b=>{b.hidden=!ok(b.dataset.tab);b.classList.toggle("on",b.dataset.tab===cur);b.setAttribute("aria-selected",b.dataset.tab===cur?"true":"false");});
}
$("tabs").onclick=e=>{const b=e.target.closest("button[data-tab]");if(!b)return;TAB=b.dataset.tab;try{localStorage.setItem(TAB_KEY,TAB);}catch(x){}syncTabs();fitFrame();};
$("sharedIn").onchange=e=>{const v=e.target.checked;act(()=>{S.shared=v;});};

/* ---------------- The Larder's pages ---------------- */
function larderPage(arg, el) {
  if (LV.parentNode !== el) { el.innerHTML = ""; el.append(LV); }
  if (arg) {
    if (!hasHold(arg)) { SHIPID = null; showHarbor(); toast("That ship or storehouse isn't in the Register. She may have been scuttled."); return; }
    if (arg !== SHIPID) showHold(arg); else refreshHold();
  } else showHarbor();
}
register({
  id: "larder",
  home: [{ label: "The Larder", route: "larder", note: "Holds, stores, the galley and the guns", order: 25 }],
  routes: { larder: larderPage, hold: larderPage },
  dawnPick: [DAWN_PICK],
  dawnPlace: [Object.assign(larderDawn, { order: 10 })],
  placeParts: [pid => store.get("holds/" + pid) ? ["holds/" + pid] : []],
  start: () => { bazaarStartup(); },
});
PLACE_EXTRAS.push(pid => hasHold(pid) ? `<p><a class="sm" href="#/hold/${esc(pid)}">Open the ${isStore(SHIPS[pid]) ? "storehouse" : "hold"} &rarr;</a></p>` : "");
/* For the tests. */
export const _test = { convertOldLedger, importOldLedger, stage, loadHold, feedNow, hunger, people: () => people(), get S() { return S; }, get SHIPID() { return SHIPID; }, summaryHtml, savesOwed, item, refreshBazaar, get BAZAAR() { return BAZAAR; }, get CATALOG() { return CATALOG; } };
/* ---------------- For the ship actions: what can be fired, and firing it ---------------- */
function standing(pid, fn) { const sv = S, si = SHIPID; S = loadHold(pid, storeGet); SHIPID = pid; try { return fn(); } finally { S = sv; SHIPID = si; } }
/* The hold's item for an ammunition name from a weapon's stat block ("Cannonball", "Bolt", "Grappling Hook"). */
export function ammoItem(pid, name) {
  return standing(pid, () => {
    const all = CATALOG.concat(Object.values(S.custom || {})).filter(it => it.ammo), n = lc(name).replace(/\s*\(.*\)\s*$/, "").trim(), sl = slug(n);
    return (all.find(it => lc(it.name) === n) || all.find(it => it.id === sl) || all.find(it => it.id.startsWith(sl)) || all.find(it => lc(it.name).startsWith(n)) || all.find(it => it.id.endsWith("-" + sl)) || {}).id || null;
  });
}
export const ammoAboard = (pid, id) => id ? standing(pid, () => itemAvail(id)) : 0;
/* ---------------- For harvesting: goods and meat into a place's hold ---------------- */
/* goods: [{name, n, unit}], the unit being the word after the number in Monster Parts ("barrels",
   "lb", "flasks"). A unit that names the item's cargo (a barrel of whale oil) stows it as cargo;
   anything else is counted in singles. Returns what was stowed and what the Bazaar doesn't sell. */
export const holdItem = (pid, name) => standing(pid, () => { const id = findItems(name)[0]; return id ? Object.assign({}, item(id)) : null; });
export async function stowHarvest(pid, goods, opts = {}) {
  const out = { stowed: [], missing: [], warm: [] };
  await onHold(pid, () => {
    for (const g of goods) {
      const id = findItems(g.name)[0]; if (!id) { out.missing.push(g.name); continue; }
      const it = item(id), u = lc(String(g.unit || "")).replace(/s$/, ""), cw = lc(String(it.cargo || "")).split(/[\s(]/)[0].replace(/s$/, "");
      const form = it.solo ? "solo" : (u && cw && u === cw) ? "cargo" : "loose";
      const die = it.kind === "food" ? (it.keep === "perish" ? "perish" : (it.keep || "never")) : "never";
      const l = addLot(id, form, g.n, die, true); jot("add", id, lotSingles(l, g.n));
      // fresh food into the cold, when asked and there's room
      if (opts.cold && die === "perish" && coldOn()) { const C = coldMaxF(), f0 = projColdF(); l.cold = true; if (C != null && projColdF() > C && projColdF() > f0) { delete l.cold; out.warm.push(it.name); } }
      out.stowed.push({ id, name: it.name, n: g.n, form });
    }
    return out.stowed.length ? undefined : false;
  });
  return out;
}
/* Fire n rounds of an item from a place's hold, as the old Weapons tab did. Returns how many went. */
/* Rations packed out of the hold for someone to carry (food, or water for skins): taken from the
   lots the crew would eat first. Returns how many rations came out and what they were. */
export async function packRations(pid, drink, n, who, spoiled = false) {
  let got = 0; const names = new Set(), props = new Set(), parts = [];
  await onHold(pid, () => {
    while (got < n - 1e-9) {
      const lots = S.lots.filter(l => feedableAny(l, drink) && avail(l, spoiled) > 0).sort((a, b) => urgency(a) - urgency(b) || (a.form === "cargo") - (b.form === "cargo"));
      const l = lots[0]; if (!l) break;
      const it = item(l.item);
      let k = unitsForRations(it, n - got); k = Math.min(k, avail(l, spoiled)); if (k <= 0) break;
      take(l, k, spoiled); jot("rem", l.item, k); got += k * it.rat; names.add(lc(it.name)); if (spoiled) props.add(it.spoil || "Sour");
      // What each share was, so packed food keeps its Keep Die and can go back to the stores
      parts.push({ src: l.item, rations: k * it.rat, die: l.die, days: l.die === "perish" ? Math.max(1, Math.ceil((l.fp || 0) / FP)) : null, spoil: it.spoil || "Sour", how: it.how || "", name: it.name });
    }
    if (!got) return false;
    logLine(`${who || "Someone"} packs ${fmt(Math.floor(got + 1e-9))} ${spoiled ? "spoiled " : ""}${drink ? "water " : ""}ration${Math.floor(got + 1e-9) === 1 ? "" : "s"} out of the stores (${[...names].join(", ")}).`, spoiled || undefined);
  });
  return { got: Math.floor(got + 1e-9), names: [...names], props: [...props], parts };
}
/* Packed rations put back into the stores, at the Keep Die they've reached. */
export async function returnRations(pid, parts, who) {
  let back = 0;
  await onHold(pid, () => {
    for (const p of parts) {
      const it = item(p.src); if (!it || !it.rat) continue;
      const units = p.rations / it.rat, die = p.die === "perish" ? "perish" : (p.die || it.keep || "d20");
      addLot(p.src, "loose", p.spoiled ? 0 : units, die, true, p.spoiled ? units : 0, die === "perish" ? (p.days || 1) * FP : undefined);
      jot("add", p.src, units); back += p.rations;
    }
    if (!back) return false;
    logLine(`${who || "Someone"} puts ${fmt(Math.floor(back + 1e-9))} packed ration${Math.floor(back + 1e-9) === 1 ? "" : "s"} back into the stores.`);
  });
  return back;
}
/* The save a spoiled ration owes, by its spoilage: its DC, and the sickness a failure brings. */
export const SPOIL_SAVE = { Stagnant: { dc: 13, dis: "flux" }, Rancid: { dc: 12, dis: "rot" }, Fishy: { dc: 14, dis: "fever" }, Sour: { dc: 10, dis: null } };
/* How many days the stores would feed everyone at this place as they're set to eat now. */
export function storeDays(pid) {
  if (!store.get("holds/" + pid)) return null;
  return standing(pid, () => {
    let food = 0, water = 0, nf = 0, nw = 0;
    for (const l of S.lots) { const it = item(l.item); if (!it) continue; if (feedableAny(l, false)) food += avail(l, false) * it.rat; if (feedableAny(l, true)) water += avail(l, false) * it.rat; }
    for (const x of people()) { if (x.p.ash) continue; nf += wantF(x.p) || 0; nw += wantW(x.p) || 0; }
    return { food, water, perDayFood: nf, perDayWater: nw, foodDays: nf ? Math.floor(food / nf + 1e-9) : null, waterDays: nw ? Math.floor(water / nw + 1e-9) : null };
  });
}
export const hasLarder = pid => hasHold(pid) && !!store.get("holds/" + pid);
/* Spend n of an item from a place's hold (repair stores and the like); returns how many were there. */
export async function useFromHold(pid, id, n) {
  let got = 0;
  await onHold(pid, () => {
    const have = itemAvail(id); if (have <= 0) return false;
    const k = Math.min(n, have); takeAcross(id, k); jot("rem", id, k); got = k;
  });
  return got;
}
export async function fireFromHold(pid, id, n) {
  let got = 0;
  await onHold(pid, () => {
    const it = item(id), have = itemAvail(id); if (have <= 0) return false;
    const k = Math.min(n, have), x = takeAcross(id, k);
    if (x.opened) logLine(say("open", camt(it, x.opened), lc(it.name)));
    logLine(say(id === "signal-flare" ? "flare" : "fire", firePhrase(it, k))); jot("rem", id, k);
    if (it.retrieve) S.inWater[id] = (S.inWater[id] || 0) + k;
    got = k;
  });
  return got;
}
