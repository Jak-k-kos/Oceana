/* The Rules Index: looking things up, the Keeper's Index Builder, homebrew, and the spell picker
   the sheet calls on. The index itself is in modules/index/. */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, toArr, lc } from "../core/util.js";
import { ask, toast, tell, confirmBox, fitFrame } from "../core/ui.js";
import { isKeeper } from "../core/keeper.js";
import { go } from "../core/app.js";
import { convert, wantFile, want2024, plain } from "./index/aurora.js";
import * as IX from "./index/index.js";
import { setSpellPicker, slotMax, pact, addIndexArms } from "./sheet.js";
import { render } from "../core/app.js";

/* ---------- The password, asked once per device ---------- */
IX.setPasswordAsker(again => new Promise(res => {
  ask(`<h2>The Rules Index</h2><p class="sub">${again ? "That word didn't turn the key. Try once more." : "The index is under lock. Ask the Keeper for the word, and this device will remember it."}</p>
    <div class="grid"><label>Password</label><input type="password" name="p" autocomplete="off" required></div>`,
    fd => res(String(fd.get("p") || "")), "Unlock", { onCancel: () => res(null) });
}));

/* ---------- Showing an entry ---------- */
const tagLine = r => [r.t, r.s].filter(Boolean).join(" · ");
function spellMeta(r) {
  return `<p class="mini">${r.lv ? `Level ${r.lv} ${esc(r.sch)}` : `${esc(r.sch)} cantrip`}${r.rit ? " (ritual)" : ""} &middot; ${esc(r.time)} &middot; ${esc(r.rng)} &middot; ${esc(r.cmp)}${r.mat ? ` (${esc(r.mat)})` : ""} &middot; ${esc(r.dur)}</p>
    ${r.cls && r.cls.length ? `<p class="mini">${esc(r.cls.join(", "))}</p>` : ""}`;
}
// Index text is a small safe subset of HTML (no attributes), built by the converter.
const safe = html => String(html || "").replace(/<(?!\/?(p|b|i|strong|em|ul|ol|li|table|thead|tbody|tr|td|th|br)>)[^>]*>/g, "");
export async function showEntry(kind, id) {
  try {
    if (kind === "spell") { const r = (await IX.spellsAll())[id]; return tell(r.n, `<p class="sub">${esc(r.s)}</p>${spellMeta(r)}<div class="ftext">${safe(r.x)}</div>`); }
    if (kind === "item") { const r = (await IX.itemsAll())[id]; return tell(r.n, `<p class="sub">${esc(tagLine(r))}</p>${itemMeta(r)}<div class="ftext">${safe(r.x)}</div>`); }
    const r = (await IX.coreAll())[id];
    let lore = "";
    if (!r.x) { try { lore = (await IX.loadPart("lore")).el[id] || ""; } catch (e) { } }
    tell(r.n, `<p class="sub">${esc(tagLine(r))}${r.pre ? " · needs " + esc(r.pre) : ""}</p><div class="ftext">${safe(r.x || lore) || esc((r.sh || {}).d || "")}</div>`);
  } catch (e) { toast(e.message); }
}
function itemMeta(r) {
  const bits = [];
  if (r.cost) bits.push(`${r.cost.v} ${r.cost.c}`);
  if (r.wt != null) bits.push(`${r.wt} lb`);
  if (r.dmg) bits.push(`${r.dmg.d} ${r.dmg.t || ""}`);
  if (r.vers) bits.push(`versatile ${r.vers}`);
  if (r.ac) bits.push(`AC ${r.ac}`);
  if (r.sup) bits.push(r.sup.join(", ").replace(/_/g, " "));
  return bits.length ? `<p class="mini">${esc(bits.join(" · "))}</p>` : "";
}

/* ---------- The look-up page ---------- */
const KINDS = [["spell", "Spells"], ["feat", "Feats"], ["feature", "Features"], ["class", "Classes"], ["species", "Species"], ["background", "Backgrounds"], ["item", "Gear"]];
const CORE_TYPES = { feat: ["Feat"], feature: ["Class Feature", "Archetype Feature", "Racial Trait", "Background Feature", "Feat Feature"], class: ["Class", "Archetype"], species: ["Race", "Sub Race", "Race Variant"], background: ["Background"] };
let LOOK = { kind: "spell", q: "" };
async function rulesPage(arg, el) {
  el.innerHTML = `<div class="card"><div class="titlerow"><h2>The Rules Index</h2>${isKeeper() ? `<div class="row"><button class="sm" id="hb">Homebrew</button><button class="sm" id="builder">Index Builder</button></div>` : ""}</div>
    <p class="sub">Spells, feats, features, species, backgrounds and plain gear, from the books the Keeper allows.</p>
    <div class="row"><select id="lk">${KINDS.map(([k, l]) => `<option value="${k}" ${LOOK.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      <input type="search" id="lq" placeholder="Search by name" value="${esc(LOOK.q)}" style="flex:1;min-width:160px"></div>
    <div id="lres" class="dlist"><p class="note">Opening the index...</p></div></div>`;
  if ($("hb")) $("hb").onclick = () => go("homebrew");
  if ($("builder")) $("builder").onclick = () => go("indexbuilder");
  const draw = async () => {
    LOOK = { kind: $("lk").value, q: $("lq").value };
    const q = IX.norm(LOOK.q), res = $("lres");
    try {
      let rows = [];
      if (LOOK.kind === "spell") rows = Object.entries(await IX.spellsAll()).map(([id, r]) => [id, r, `${r.lv ? "Level " + r.lv : "Cantrip"} · ${(r.cls || []).join(", ")}`]);
      else if (LOOK.kind === "item") rows = Object.entries(await IX.itemsAll()).map(([id, r]) => [id, r, r.cat || r.t]);
      else { const T = CORE_TYPES[LOOK.kind]; rows = Object.entries(await IX.coreAll()).filter(([, r]) => T.includes(r.t) && !(r.hide && !r.x && r.t !== "Class" && r.t !== "Race" && r.t !== "Background" && r.t !== "Archetype")).map(([id, r]) => [id, r, `${r.t} · ${r.s}`]); }
      if (q) rows = rows.filter(([, r]) => IX.norm(r.n).includes(q));
      rows.sort((a, b) => a[1].n.localeCompare(b[1].n));
      const total = rows.length; rows = rows.slice(0, 150);
      res.innerHTML = rows.map(([id, r, sub]) => `<div class="drow"><a href="#" data-open="${esc(id)}">${esc(r.n)}</a> <span class="tag">${esc(sub)}</span></div>`).join("") + (total > 150 ? `<p class="note">${total - 150} more; narrow the search.</p>` : "") || `<p class="note">Nothing by that name.</p>`;
      res.querySelectorAll("[data-open]").forEach(a => a.onclick = e => { e.preventDefault(); showEntry(LOOK.kind === "spell" ? "spell" : LOOK.kind === "item" ? "item" : "core", a.dataset.open); });
    } catch (e) { res.innerHTML = `<p class="warn">${esc(e.message)}</p>`; }
    fitFrame();
  };
  $("lk").onchange = draw;
  let t; $("lq").oninput = () => { clearTimeout(t); t = setTimeout(draw, 200); };
  draw();
}

/* ---------- The Index Builder (Keeper) ---------- */
let BUILT = null;
function builderPage(arg, el) {
  if (!isKeeper()) { el.innerHTML = `<div class="card"><p class="note">The Index Builder is the Keeper's.</p></div>`; return; }
  const locked = IX.indexLocked();
  el.innerHTML = `<div class="card"><h2>The Index Builder</h2>
    <p class="sub">Choose the Aurora <b>custom</b> folder (5e Character Builder &rsaquo; custom). Everything is read here in the browser; nothing leaves this device until you place the files yourself.</p>
    <p class="mini">Only the allowed books are taken: the older (2014) rules and their supplements, the Mariner style, Odyssey of the Dragonlords without its siren, the six Arcane Artillery feats, Mage Hand Press, the Blood Hunter, and Expanded Racial Feats without the four Genasi feats, Triton Deep Magic and Urd Wings. The 2024 books, magic items, Locathah and everything else are left out.</p>
    <div class="row"><input type="file" id="dir" webkitdirectory directory multiple></div>
    <div id="bout"></div>
    <h3 class="sub3">The Lock</h3>
    <p class="sub">The index is <b>${locked ? "locked" : "open"}</b>. Locked, the site reads the <code>.lock</code> files and asks each device once for the password; open, it reads the <code>.json</code> files. Changing this needs the matching files placed in <code>static/tools/index/</code>.</p>
    <div class="row"><button id="lockT">${locked ? "Open the index" : "Lock the index"}</button><button id="forget">Forget the password on this device</button></div>
    <h3 class="sub3">Books Set Aside</h3><p class="sub">Untick a book to keep its species, backgrounds and the rest out of every list. Setting books wait on your word.</p><div id="srcList"><p class="note">Opening the index...</p></div></div>`;
  (async () => {
    try {
      const raw = (await IX.loadPart("core")).el, hid = IX.hiddenSources(), count = {};
      for (const r of Object.values(raw)) if (["Race", "Sub Race", "Background", "Class", "Archetype", "Feat"].includes(r.t)) count[r.s] = (count[r.s] || 0) + 1;
      const srcs = Object.keys(count).sort();
      $("srcList").innerHTML = `<div class="dlist">${srcs.map(sn => `<label class="inline"><input type="checkbox" data-src="${esc(sn)}" ${hid[IX.srcKey(sn)] ? "" : "checked"}> ${esc(sn)} <span class="mini">(${count[sn]})</span></label><br>`).join("")}</div>`;
      $("srcList").querySelectorAll("[data-src]").forEach(c => c.onchange = () => store.commit({ ["meta/indexHidden/" + IX.srcKey(c.dataset.src)]: c.checked ? null : true }, { label: "the books allowed" }));
      fitFrame();
    } catch (e) { $("srcList").innerHTML = `<p class="note">${esc(e.message)}</p>`; }
  })();
  $("lockT").onclick = () => confirmBox(locked ? "Open the Index?" : "Lock the Index?", locked ? "The site will read the plain .json files. Make sure they're placed first." : "The site will read the .lock files and ask for the password. Make sure they're placed first.", locked ? "Open it" : "Lock it",
    () => store.commit({ "meta/indexLocked": !locked }, { label: "the index lock" }).then(() => builderPage(arg, el)));
  $("forget").onclick = () => { IX.forgetPass(); toast("Forgotten on this device."); };
  $("dir").onchange = async ev => {
    const files = [...ev.target.files].filter(f => wantFile(f.webkitRelativePath || f.name) || want2024(f.webkitRelativePath || f.name));
    const out = $("bout");
    if (!files.length) { out.innerHTML = `<p class="warn">No allowed Aurora files in that folder. Choose the folder named "custom".</p>`; return; }
    out.innerHTML = `<p class="note">Reading ${files.length} files...</p>`;
    const read = [];
    for (let i = 0; i < files.length; i++) {
      read.push({ path: files[i].webkitRelativePath || files[i].name, text: await files[i].text() });
      if (i % 40 === 0) { out.innerHTML = `<p class="note">Reading ${i} of ${files.length}...</p>`; await new Promise(r => setTimeout(r, 0)); }
    }
    const parser = new DOMParser();
    BUILT = convert(read, t => parser.parseFromString(t, "text/xml"));
    const r = BUILT.report, n = k => Object.keys(BUILT[k].el).length;
    const size = k => (JSON.stringify(BUILT[k]).length / 1048576).toFixed(1) + " MB";
    out.innerHTML = `<div class="block"><p><b>${r.files}</b> files read, <b>${r.elements}</b> entries (${r.leftOut} left out by ruling${r.dupes ? `, ${r.dupes} repeats merged` : ""}).</p>
      <p class="mini">Spells ${n("spells")} (${size("spells")}), rules ${n("core")} (${size("core")}), gear ${n("items")} (${size("items")}), lore ${n("lore")} (${size("lore")}).</p>
      ${r.errors.length ? `<p class="warn">${r.errors.length} files couldn't be read: ${esc(r.errors.slice(0, 5).join("; "))}</p>` : ""}
      <h3 class="sub3">Plain copy</h3><div class="row" id="plainDl"></div>
      <h3 class="sub3">Locked copy</h3><div class="row"><input type="password" id="pw1" placeholder="Password" autocomplete="new-password"><input type="password" id="pw2" placeholder="Once more" autocomplete="new-password"><button id="mkLock">Make the locked files</button></div><div class="row" id="lockDl"></div>
      <p class="note">Place the files in <code>static/tools/index/</code> of the site. Keep the plain .json files out of the site while the index is locked: anyone could read them.</p>
      <div class="row"><button id="tryIt">Try it here now</button></div></div>`;
    const link = (name, text, box) => { const a = document.createElement("a"); a.className = "button sm"; a.download = name; a.href = URL.createObjectURL(new Blob([text], { type: "application/json" })); a.textContent = name; $(box).append(a); };
    for (const k of ["core", "spells", "items", "lore"]) link("index-" + k + ".json", JSON.stringify(BUILT[k]), "plainDl");
    $("mkLock").onclick = async () => {
      const a = $("pw1").value, b = $("pw2").value;
      if (a.length < 6) return toast("Six letters at the least.");
      if (a !== b) return toast("The two don't match.");
      $("lockDl").innerHTML = "";
      for (const k of ["core", "spells", "items", "lore"]) link("index-" + k + ".lock", await IX.lockText(JSON.stringify(BUILT[k]), a), "lockDl");
      toast("Locked files ready.");
    };
    $("tryIt").onclick = () => { IX.useIndex({ core: BUILT.core, spells: BUILT.spells, items: BUILT.items, lore: BUILT.lore }); toast("This page now reads the new index until it reloads."); go("rules"); };
    fitFrame();
  };
}

/* ---------- Homebrew (Keeper) ---------- */
const HB_KINDS = [["spell", "A spell"], ["feature", "A feature"], ["feat", "A feat"], ["item", "A piece of gear"], ["species", "A species"], ["background", "A background"]];
function homebrewPage(arg, el) {
  const list = IX.homebrew();
  el.innerHTML = `<div class="card"><h2>Homebrew</h2><p class="sub">The Keeper's own entries, for one-offs and things Aurora never knew. They sit in the index beside the rest.</p>
    <div class="dlist">${list.map(h => `<div class="drow"><div class="row" style="justify-content:space-between"><span><b>${esc(h.n)}</b> <span class="tag">${esc((HB_KINDS.find(k => k[0] === h.kind) || [, h.kind])[1])}</span></span>${isKeeper() ? `<span class="row"><button class="sm" data-hbe="${esc(h.id)}">Edit</button><button class="sm danger" data-hbd="${esc(h.id)}">Remove</button></span>` : ""}</div></div>`).join("") || `<p class="note">None yet.</p>`}</div>
    ${isKeeper() ? `<div class="row"><select id="hbk">${HB_KINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select><button id="hbAdd">Write one</button></div>` : ""}</div>`;
  if (!isKeeper()) return;
  $("hbAdd").onclick = () => hbDialog({ kind: $("hbk").value });
  el.querySelectorAll("[data-hbe]").forEach(b => b.onclick = () => hbDialog(list.find(h => h.id === b.dataset.hbe)));
  el.querySelectorAll("[data-hbd]").forEach(b => b.onclick = () => { const h = list.find(x => x.id === b.dataset.hbd); confirmBox("Remove " + h.n + "?", "It leaves the index. Sheets that already carry it keep their copy.", "Remove it", () => store.commit({ ["index/homebrew/" + h.id]: null }, { label: "removing homebrew" })); });
}
function hbDialog(h) {
  const k = h.kind, v = x => esc(h[x] == null ? "" : h[x]);
  const extra = {
    spell: `<label>Level</label><input type="number" name="lv" min="0" max="9" value="${v("lv") || 0}"><label>School</label><input type="text" name="sch" value="${v("sch")}"><label>Casting time</label><input type="text" name="time" value="${v("time")}"><label>Range</label><input type="text" name="rng" value="${v("rng")}"><label>Components</label><input type="text" name="cmp" value="${v("cmp")}"><label>Duration</label><input type="text" name="dur" value="${v("dur")}"><label>Classes</label><input type="text" name="cls" value="${v("cls")}" placeholder="Bard, Wizard"><label>Concentration</label><input type="checkbox" name="conc" ${h.conc ? "checked" : ""}><label>Ritual</label><input type="checkbox" name="rit" ${h.rit ? "checked" : ""}>`,
    feature: `<label>Uses</label><input type="text" name="uses" value="${v("uses")}" placeholder="2/Long Rest"><label>Belongs to</label><input type="text" name="sup" value="${v("sup")}" placeholder="Paladin">`,
    feat: `<label>Needs</label><input type="text" name="pre" value="${v("pre")}" placeholder="Dexterity 13">`,
    item: `<label>Weight (lb)</label><input type="number" step="any" name="wt" value="${v("wt")}"><label>Cost (gp)</label><input type="number" step="any" name="cost" value="${v("cost")}">`,
    species: "", background: "",
  }[k] || "";
  ask(`<h2>${esc(h.n || (HB_KINDS.find(x => x[0] === k) || [])[1])}</h2><div class="grid"><label>Name</label><input type="text" name="n" value="${v("n")}" required>${extra}<label>Text</label><textarea name="x" rows="7">${esc(plain(h.x || ""))}</textarea></div>`, fd => {
    const rec = { kind: k, n: String(fd.get("n")).trim() };
    for (const f of ["lv", "sch", "time", "rng", "cmp", "dur", "cls", "uses", "sup", "pre", "wt", "cost"]) if (fd.has(f) && String(fd.get(f)).trim() !== "") rec[f] = String(fd.get(f)).trim();
    for (const f of ["conc", "rit"]) if (fd.has(f)) rec[f] = true;
    const text = String(fd.get("x") || "").trim();
    rec.x = text ? text.split(/\n{2,}/).map(p => "<p>" + esc(p).replace(/\n/g, "<br>") + "</p>").join("") : "";
    const id = h.id || uid("hb");
    store.commit({ ["index/homebrew/" + id]: rec }, { label: "homebrew" });
  }, "Keep it", { wide: true });
}

/* ---------- The spell picker on the sheet ---------- */
function castable(s, cls) {
  const isWarlock = lc(cls) === "warlock";
  if (isWarlock) { const p = pact(s); return p ? p.lv : 0; }
  return slotMax(s).length;
}
async function spellPicker(s, casting, byHand) {
  const sheetSave = (u, label) => store.commit(Object.fromEntries(Object.entries(u).map(([k, v]) => ["sheets/" + s.id + "/" + k, v])), { label });
  let list;
  try { await IX.spellsAll(); } catch (e) { toast(e.message); return byHand(); }
  // Their own classes first, then every other list: a feat like Magic Initiate, an item or a boon
  // can give a spell from anywhere, so nothing here keeps a spell out
  const classes = toArr(casting).map(c => c.cls).filter(Boolean);
  if (!classes.length) classes.push(...toArr(s.classes).map(c => c.name));
  for (const c of await IX.spellLists()) if (!classes.some(x => lc(x) === lc(c))) classes.push(c);
  classes.push("Every list");
  const have = new Set(toArr(s.spells).map(x => IX.norm(x.name)));
  const picked = new Map();   // spell id -> the class it's learned for; kept while searching and switching class
  const { pop } = ask(`<h2>Add Spells</h2><div class="row"><select name="cls">${classes.map(c => `<option>${esc(c)}</option>`).join("")}</select>
      <select name="lv"><option value="">Up to the castable level (any level from another list)</option>${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(l => `<option value="${l}">${l ? "Level " + l : "Cantrips"} only</option>`).join("")}</select>
      <input type="search" name="q" placeholder="Search" style="flex:1;min-width:120px"></div>
    <div class="dlist pickl" id="spl" style="max-height:50vh;overflow:auto"></div><p class="mini" id="spCount"></p>`, async fd => {
      if (!picked.size) return;
      const all = await IX.spellsAll();
      const add = [...picked].map(([id, cls]) => IX.spellForSheet(Object.assign({ id }, all[id]), cls));
      await sheetSave({ spells: toArr(s.spells).concat(add) }, "adding spells");
      toast(add.length === 1 ? add[0].name + " is written in." : add.length + " spells are written in.");
    }, "Add the ticked", { wide: true, extraButtons: `<button type="button" id="byHand">Write one by hand</button>` });
  pop.querySelector("#byHand").onclick = () => { pop.querySelector("button.cancel").click(); byHand(); };
  const draw = async () => {
    const cls = pop.querySelector("[name=cls]").value, lvSel = pop.querySelector("[name=lv]").value, q = IX.norm(pop.querySelector("[name=q]").value);
    const own = toArr(casting).some(c => lc(c.cls) === lc(cls)), max = lvSel === "" ? (own ? Math.max(castable(s, cls), 0) : 9) : 9;
    list = await IX.spellsFor(cls, max);
    if (lvSel !== "") list = list.filter(x => x.lv === +lvSel);
    if (q) list = list.filter(x => IX.norm(x.n).includes(q));
    pop.querySelector("#spl").innerHTML = list.map(r => `<div class="drow"><label class="inline"><input type="checkbox" name="sp" value="${esc(r.id)}" ${have.has(IX.norm(r.n)) ? "disabled" : picked.has(r.id) ? "checked" : ""}> <b>${esc(r.n)}</b></label> <span class="tag">${r.lv ? "Level " + r.lv : "cantrip"} ${esc(r.sch)}${r.conc ? " · concentration" : ""}${r.rit ? " · ritual" : ""}${have.has(IX.norm(r.n)) ? " · already known" : ""}</span> <a href="#" data-see="${esc(r.id)}" class="mini">read</a></div>`).join("") || `<p class="note">No spells on that list.</p>`;
    pop.querySelectorAll("[data-see]").forEach(a => a.onclick = e => { e.preventDefault(); showEntry("spell", a.dataset.see); });
    pop.querySelectorAll("input[name=sp]").forEach(c => c.onchange = () => { if (c.checked) picked.set(c.value, cls === "Every list" ? "" : cls); else picked.delete(c.value); const n = pop.querySelector("#spCount"); if (n) n.textContent = picked.size ? picked.size + " ticked" : ""; });
    fitFrame();
  };
  pop.querySelector("[name=cls]").onchange = draw; pop.querySelector("[name=lv]").onchange = draw;
  let t; pop.querySelector("[name=q]").oninput = () => { clearTimeout(t); t = setTimeout(draw, 150); };
  draw();
}
setSpellPicker(spellPicker);

/* Weapons from the index, for attacks the Bazaar can't work out. Only when the index opens
   without asking (unlocked, or this device already knows the word), so no page start nags. */
async function armsFromIndex() {
  let known = false; try { known = !!localStorage.getItem("oceana-tools-index-pass"); } catch (e) { }
  if (IX.indexLocked() && !known) return;
  try { addIndexArms(await IX.itemsAll()); render(); } catch (e) { }
}

register({
  id: "compendium",
  home: [{ label: "Rules Index", route: "rules", note: "Spells, feats, features and gear", order: 30 }],
  routes: { rules: rulesPage, indexbuilder: builderPage, homebrew: homebrewPage },
  start: () => setTimeout(armsFromIndex, 500),
});
