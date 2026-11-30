/* Harvesting: the creatures of Monster Parts, one roll, and what they give.
   Read from the published Monster Parts note: every ## heading with a "Harvest:" line under it,
   and its Part | Yield | Price | Tags table. House Rules: one Wisdom (Survival) check with skinner's
   tools takes everything; on a failure every part is lost and half the meat spoils.
   Meat by size is in rules.txt [harvest]; every 2 lb is a ration of the creature's meat. */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { esc, uid, fmt, roll, rnd, toArr, lc, clean } from "../core/util.js";
import { say, rule, ruleNum } from "../core/text.js";
import { ask, toast } from "../core/ui.js";
import { readSite, price } from "../core/bazaar.js";
import { places, place } from "./people.js";
import { sheets, ownerName } from "./inventory.js";
import { sheetOf, skillBonus, mod, prof } from "./sheet.js";
import { stowHarvest, holdItem } from "./larder.js";

let CREATURES = null, READ_AT = 0;
const SIZES = ["Tiny", "Small", "Medium", "Large", "Huge", "Gargantuan"];

/* "2d6 + 4 barrels", "4d6 x 50 lb", "1d6 dozen, from a nest", "1 set (the strongest voices)". */
export function readYield(t) {
  const s = clean(t);
  const m = s.match(/^(\d+d\d+|\d+)(\s*\+\s*\d+)?(\s*x\s*([\d,]+))?\s*(.*)$/i);
  if (!m) return { dice: "1", times: 1, unit: "", cond: s, text: s };
  let rest = m[5] || "", cond = "";
  const pm = rest.match(/\(([^)]*)\)/); if (pm) { cond = pm[1]; rest = rest.replace(pm[0], ""); }
  const cm = rest.match(/,\s*(.+)$/); if (cm) { cond = cond ? cond + ", " + cm[1] : cm[1]; rest = rest.replace(cm[0], ""); }
  return { dice: m[1] + (m[2] ? m[2].replace(/\s+/g, "") : ""), times: m[4] ? +m[4].replace(/,/g, "") : 1, unit: rest.trim(), cond: cond.trim(), text: s };
}
/* A part taken only now and then: from a nest, from a nesting female, from the strongest voices. */
const sometimes = c => /\bfrom a\b|\bnest|strongest|\bsome\b|\brare/i.test(c || "");

export async function loadCreatures(force) {
  if (CREATURES && !force && Date.now() - READ_AT < 10 * 60e3) return CREATURES;
  const site = await readSite({ only: ["monsters"] });
  const pg = site.pages.monsters; if (!pg) throw new Error("The Monster Parts page couldn't be read from the site. Is it published (draft: false)?");
  const out = [];
  for (const t of pg.tables) {
    if (!/^part$/.test(t.head[0] || "") || !t.head.includes("yield")) continue;
    const info = toArr(t.lead).find(x => /harvest:/i.test(x)); if (!info || !t.h2) continue;
    const dc = info.match(/Harvest:\s*DC\s*(\d+),\s*([^.]+)\./i), meat = info.match(/Meat:\s*([^.]+)\./i), size = info.match(/\b(Tiny|Small|Medium|Large|Huge|Gargantuan)\b/);
    const yi = t.head.indexOf("yield"), pi = t.head.indexOf("price"), ti = t.head.indexOf("tags");
    const parts = t.rows.filter(r => r[0]).map(r => {
      const y = readYield(r[yi]);
      return Object.assign(y, { name: r[0], price: price(r[pi]), each: /each/i.test(r[pi] || ""), tags: ti >= 0 ? r[ti] : "", controversial: /controversial/i.test(ti >= 0 ? r[ti] : ""), usually: !sometimes(y.cond) });
    });
    const note = toArr(t.after).join(" ");
    out.push({ name: t.h2, group: t.h1, dc: dc ? +dc[1] : null, time: dc ? dc[2].trim() : "", size: size ? size[1] : "", meat: meat && !/^none$/i.test(meat[1].trim()) ? meat[1].trim() : null, parts, note, noCheck: /no check needed/i.test(note) });
  }
  CREATURES = out; READ_AT = Date.now();
  return out;
}

/* The roll: Wisdom (Survival); proficiency from Survival or from skinner's or leatherworker's tools,
   and with both, advantage. */
function harvestRoll(s) {
  const tools = toArr((s.profs || {}).tools).some(t => /skinner|leatherworker/i.test(t)), skill = (s.skills || {}).survival;
  const bonus = skill ? skillBonus(s, "survival") : mod((s.scores || {}).wis) + (tools ? prof(s) : 0);
  const a = rnd(20), b = rnd(20), adv = !!(skill && tools), d = adv ? Math.max(a, b) : a;
  return { total: d + bonus, d, bonus, adv };
}
const holdPlaces = () => places().filter(p => p.kind === "ship" || p.kind === "store");
const one = u => String(u).replace(/(ch|sh|x|s)es$/i, "$1").replace(/ies$/i, "y").replace(/([^s])s$/i, "$1");
const amount = (n, unit, name) => unit ? `${fmt(n)} ${n === 1 ? one(unit) : unit} of ${lc(name)}` : n === 1 ? lc(name) : `${fmt(n)} ${lc(name)}`;

export async function harvestDialog(opts = {}) {
  let list;
  try { list = await loadCreatures(); } catch (e) { return toast(String(e.message || e)); }
  if (!list.length) return toast("No creatures with a Harvest line were found in Monster Parts.");
  const groups = [...new Set(list.map(c => c.group))];
  const holds = holdPlaces(), invs = [...sheets().map(s => ["pc:" + s.id, s.name]), ["chest:party", "The Party Chest"]];
  const first = holds.find(p => p.id === opts.place) || holds[0];
  ask(`<h2>Harvest a Creature</h2><p class="sub">One Wisdom (Survival) check with skinner's tools takes everything. On a failure every part is lost, and half the meat spoils.</p>
    <div class="grid"><label>Creature</label><select name="c">${groups.map(g => `<optgroup label="${esc(g)}">${list.map((c, i) => c.group === g ? `<option value="${i}">${esc(c.name)}</option>` : "").join("")}</optgroup>`).join("")}</select></div>
    <div id="hvInfo"></div>
    <div class="grid"><label>Who harvests</label><select name="who">${sheets().map(s => `<option value="${esc(s.id)}" ${s.id === opts.who ? "selected" : ""}>${esc(s.name)}</option>`).join("")}<option value="">Someone else</option></select>
      <label>The roll</label><div class="choices"><label class="inline"><input type="radio" name="r" value="auto" checked> Roll it for me</label><label class="inline"><input type="radio" name="r" value="pass"> Passed at the table</label><label class="inline"><input type="radio" name="r" value="fail"> Failed at the table</label><label class="inline"><input type="radio" name="r" value="free"> No check needed</label></div>
      <label>Meat and cargo go to</label><select name="hold">${holds.map(p => `<option value="${esc(p.id)}" ${first && p.id === first.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}${holds.length ? "" : `<option value="">No ship or storehouse yet</option>`}</select>
      <label class="coldrow" hidden>Fresh meat goes to</label><select name="cold" class="coldrow" hidden><option value="1">The cold hold</option><option value="">The open hold</option></select>
      <label>Trophies and parts go to</label><select name="parts"><option value="hold">The same hold</option>${invs.map(([k, n]) => `<option value="${esc(k)}" ${k === opts.inv ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>`,
  async fd => {
    const c = list[+fd.get("c")]; if (!c) return;
    const picked = c.parts.filter((p, i) => fd.get("p" + i));
    const sid = fd.get("who"), s = sid ? sheetOf(sid) : null, who = s ? s.name : "A deckhand";
    const how = fd.get("r");
    let pass = how === "pass" || how === "free", note = "";
    if (how === "auto") {
      if (!s) return toast("Roll for someone with a sheet, or mark the roll from the table.");
      const r = harvestRoll(s); pass = r.total >= (c.dc || 10);
      note = ` (${r.total} vs DC ${c.dc}${r.adv ? ", with advantage" : ""})`;
    }
    const holdId = fd.get("hold"), toInv = fd.get("parts") !== "hold" ? fd.get("parts") : null;
    // Everything taken, rolled from its yield
    const got = pass ? picked.map(p => ({ p, n: Math.max(0, roll(p.dice).total * p.times) })).filter(x => x.n > 0) : [];
    // The meat: by size, halved on a failure
    let lb = 0, rations = 0;
    if (c.meat) { const sz = c.size === "Tiny" ? "tiny" : lc(c.size || "medium"); lb = Math.max(0, roll(rule("harvest", sz, "3d10+30")).total); if (!pass) lb = Math.floor(lb / 2); rations = Math.floor(lb / ruleNum("harvest", "lb_per_ration", 2)); }
    // Where each thing goes: the hold takes food, cargo and anything with weight; trophies may go to an inventory
    const toHold = [], toItems = [];
    for (const x of got) {
      const it = holdId ? holdItem(holdId, x.p.name) : null;
      const bulky = it && (it.kind === "food" || (it.f || 0) > 0 || (x.p.unit && lc(String(it.cargo || "")).startsWith(lc(x.p.unit).replace(/s$/, ""))));
      if (toInv && !bulky) toItems.push(x); else toHold.push(x);
    }
    if ((toHold.length || rations) && !holdId) return toast("The meat and the heavier goods need a ship or a storehouse to go into. Add one in Ships and Bunks first.");
    const meatGoods = rations ? [{ name: c.meat, n: rations, unit: "" }] : [];
    let res = { stowed: [], missing: [] };
    if (toHold.length || meatGoods.length) res = await stowHarvest(holdId, toHold.map(x => ({ name: x.p.name, n: x.n, unit: x.p.unit })).concat(meatGoods), { cold: !!fd.get("cold") });
    if (res && res.warm && res.warm.length) toast(`No room left in the cold, so ${res.warm.map(lc).join(", ")} went into the open hold.`);
    const u = {};
    for (const x of toItems) {
      const id = uid("i");
      u["items/" + id] = { name: x.p.name, qty: x.n, at: toInv, loc: "carried", worth: isNaN(x.p.price) ? null : x.p.price, notes: [x.p.controversial ? "Controversial: it sells in most ports, but not all, and not to everyone." : "", "Harvested from a " + lc(c.name) + "."].filter(Boolean).join(" "), ready: 0 };
    }
    const place1 = holdId ? (place(holdId) || {}).name : "";
    const lines = [];
    if (pass) lines.push(say("harvest.done", { who, creature: lc(c.name), parts: got.length ? got.map(x => amount(x.n, x.p.unit, x.p.name)).join(", ") : "nothing worth the keeping" }));
    else lines.push(say("harvest.failed", { who, creature: lc(c.name) }));
    if (rations) lines.push(say("harvest.meat", { rations: fmt(rations), meat: lc(c.meat), creature: lc(c.name), place: place1 }));
    await store.commit(u, { label: "harvesting a " + lc(c.name), log: { kind: "harvest", text: lines.join(" "), place: holdId || undefined } });
    const missing = res.missing.length ? ` The Bazaar sells no ${res.missing.join(", ")}, so the hold couldn't take ${res.missing.length === 1 ? "it" : "them"}.` : "";
    toast((pass ? "Harvested" + note + "." : "The harvest failed" + note + ".") + (c.meat ? ` ${fmt(lb)} lb of ${lc(c.meat)}: ${fmt(rations)} rations.` : "") + missing);
  }, "Harvest");
  const pops = document.querySelectorAll("form.pop"), form = pops[pops.length - 1];
  const sel = form.querySelector("select[name=c]"), info = form.querySelector("#hvInfo");
  const show = () => {
    const c = list[+sel.value]; if (!c) return;
    info.innerHTML = `<p class="mini">${esc(c.size)}. DC ${esc(c.dc)}, ${esc(c.time)}. Meat: ${esc(c.meat || "none")}.${c.note ? " " + esc(c.note) : ""}</p>
      <div class="choices">${c.parts.map((p, i) => `<label class="inline"><input type="checkbox" name="p${i}" ${p.usually ? "checked" : ""}> ${esc(p.name)} <span class="mini">(${esc(p.text)}${isNaN(p.price) ? "" : ", " + fmt(p.price) + " SH" + (p.each ? " each" : "")}${p.controversial ? ", Controversial" : ""})</span></label>`).join("")}</div>`;
    if (c.noCheck) { const f = form.querySelector("input[name=r][value=free]"); if (f) f.checked = true; }
  };
  // Ask about the cold only where there is one (a ship's Cold Hold, a storehouse's cold cellar)
  const hs = form.querySelector("select[name=hold]"), coldShow = () => { const pl = store.get("places/" + hs.value) || {}; const on = pl.kind === "store" ? !!pl.cellar : !!pl.cold; form.querySelectorAll(".coldrow").forEach(x => x.hidden = !on); if (!on) form.querySelector("select[name=cold]").value = ""; else form.querySelector("select[name=cold]").value = "1"; };
  hs.onchange = coldShow; coldShow();
  sel.onchange = show; if (opts.creature) { const i = list.findIndex(c => lc(c.name) === lc(opts.creature)); if (i >= 0) sel.value = i; } show();
}

register({
  id: "harvest",
  home: [{ label: "Harvest", route: "harvest", note: "Hides, teeth, oil and meat from the hunt", order: 27 }],
  routes: { harvest: (arg, el) => { el.innerHTML = `<div class="card"><h2>Harvest</h2><p class="sub">Choose a creature from Monster Parts, roll once, and the parts and meat go where you send them.</p><div class="row"><button class="primary" id="hvGo">Harvest a creature</button></div></div>`; el.querySelector("#hvGo").onclick = () => harvestDialog({ place: arg }); } },
});
