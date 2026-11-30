/* The level-up assistant: one more level in a class, worked out from the rules index.
   Hit points at the maximum, the level's features written in, and every choice as a pick list.
   Anything the index can't untangle falls back to writing it in by hand. */
import { register } from "../core/registry.js";
import { store } from "../core/store.js";
import { $, esc, uid, toArr, lc } from "../core/util.js";
import { toast, fitFrame, formSnap, formRestore } from "../core/ui.js";
import { go } from "../core/app.js";
import * as IX from "./index/index.js";
import { sheetOf, ABIL, ABIL_NAME, mod, slotMax, pact, pron } from "./sheet.js";
import { say, hasWords } from "../core/text.js";
import { showEntry } from "./compendium.js";

const HD = { barbarian: 12, fighter: 10, paladin: 10, ranger: 10, "blood hunter": 10, sorcerer: 6, wizard: 6 };
const KNOWN_CASTERS = ["bard", "sorcerer", "warlock", "ranger", "blood hunter"];
const PREPARED_CASTERS = ["cleric", "druid", "paladin", "wizard", "artificer"];
const dieNum = (c, rec) => parseInt(String(c.die || (rec && rec.set && rec.set.hd) || "").replace(/\D/g, "")) || HD[lc(c.name)] || 8;

let LV = null;   // { id, cls (sheet class or new), rec, sub, level, gains, choices }

function owned(s) {
  const o = new Set();
  for (const f of toArr(s.features)) if (f.src) o.add(f.src);
  for (const sp of toArr(s.spells)) if (sp.src) o.add(sp.src);
  return o;
}
function ctxFor(s, core, extraLevels = {}) {
  const levels = {}; for (const c of toArr(s.classes)) levels[lc(c.name)] = +c.level || 0;
  Object.assign(levels, extraLevels);
  const level = Object.values(levels).reduce((a, b) => a + b, 0) || 1;
  return { core, owned: owned(s), levels, level, scores: s.scores };
}

let TOKEN = 0;
async function levelPage(id, el) {
  const my = ++TOKEN, stale = () => my !== TOKEN;
  const snap = formSnap(el.querySelector("#lvForm"));
  const s = sheetOf(id);
  if (!s) { el.innerHTML = `<div class="card"><p class="note">That character isn't here.</p></div>`; return; }
  if (!LV || LV.id !== id) LV = { id };
  const st = LV;
  let classes;
  try { classes = await IX.classes(); }
  catch (e) { el.innerHTML = `<div class="card"><h2>Level Up</h2><p class="warn">${esc(e.message)}</p><p class="sub">Without the index, add the level by hand: Edit on the sheet, then the new features under Features.</p><a href="#/sheet/${esc(id)}">Back to the sheet</a></div>`; return; }
  const mine = toArr(s.classes);
  const total = mine.reduce((a, c) => a + (+c.level || 0), 0);
  if (total >= 20) { el.innerHTML = `<div class="card"><h2>Level Up</h2><p class="sub">${esc(s.name)} stands at the twentieth level, the top of the ladder.</p></div>`; return; }
  // choosing the class
  if (stale()) return;
  if (!st.clsName) {
    const others = classes.filter(c => !mine.some(m => lc(m.name) === lc(c.n)) && !(c.n === "Artificer" && /eberron/i.test(c.s)));
    const ctx = ctxFor(s, await IX.coreAll());
    if (stale()) return;
    const mcOk = c => !c.mc || !c.mc.req || IX.meets(c.mc.req.replace(/\|\|ID_INTERNAL_GRANTS_MULTICLASS_UNLOCKER/g, "").replace(/,!\([^)]*\)/g, ""), ctx);
    const curOk = mine.every(m => { const r = classes.find(c => lc(c.n) === lc(m.name)); return !r || mcOk(r); });
    el.innerHTML = `<div class="card"><h2>Level Up ${esc(s.name)}</h2><p class="sub">Now level ${total}. Which class takes the new level?</p>
      <div class="dlist">${mine.map(m => `<div class="drow"><button data-lvc="${esc(m.name)}">${esc(m.name)} ${(+m.level || 0) + 1}</button> <span class="tag">${esc(m.sub || "")}</span></div>`).join("")}</div>
      <h3 class="sub3">Or begin another class</h3>
      ${mine.length && !curOk ? `<p class="mini warn">The classes already taken need their multiclass scores first.</p>` : ""}
      <div class="row">${others.map(c => `<button class="sm" data-lvc="${esc(c.n)}" ${mine.length && (!mcOk(c) || !curOk) ? `disabled title="Needs the scores to multiclass"` : ""}>${esc(c.n)}</button>`).join("")}</div>
      <p class="mini">Greyed classes need higher scores to take up (the multiclass rule).</p>
      <div class="row"><a href="#/sheet/${esc(id)}">Back to the sheet</a></div></div>`;
    el.querySelectorAll("[data-lvc]").forEach(b => b.onclick = () => { st.clsName = b.dataset.lvc; levelPage(id, el); });
    return;
  }
  const rec = await IX.classByName(st.clsName);
  const have = mine.find(m => lc(m.name) === lc(st.clsName));
  const level = have ? (+have.level || 0) + 1 : 1;
  const core = await IX.coreAll();
  if (stale()) return;
  let sub = have && have.sub ? await IX.subclassByName(rec, have.sub) : null;
  if (st.subId) sub = Object.assign({ id: st.subId }, core[st.subId]);
  const gains = rec ? await IX.gainsAt(rec, level, sub) : { feats: [], choices: [] };
  // at level 1 of a new class taken as a multiclass, only the multiclass proficiencies come
  const isMulti = !have && mine.length > 0;
  const subInfo = rec ? await IX.subclassesOf(rec) : { list: [] };
  const needSub = !(have && have.sub) && subInfo.list.length && (gains.choices.some(c => c.t === "Archetype"));
  const ctx = ctxFor(s, core, { [lc(st.clsName)]: level });
  for (const f of gains.feats) ctx.owned.add(f.id);
  const die = dieNum(have || { name: st.clsName }, rec), con = mod(s.scores.con);
  const hpGain = Math.max(1, die + con);
  // choices other than the subclass
  const choices = gains.choices.filter(c => c.t !== "Archetype" && c.t !== "Proficiency" && c.t !== "List");
  const choiceHtml = [];
  for (let i = 0; i < choices.length; i++) {
    const ch = choices[i];
    if (/Improvement Option/.test(ch.sup || "") || /Ability Score Improvement/i.test(ch.n)) { choiceHtml.push(asiHtml(i, s, ctx)); continue; }
    if (ch.t === "Spell") { choiceHtml.push(`<div class="drow"><b>${esc(ch.n)}</b><p class="mini">Choose it with "Add a spell" on the Spells tab once the level is kept.</p></div>`); continue; }
    const opts = await IX.optionsFor(ch, Object.assign({}, ctx, { vars: { "spellcasting:list": st.clsName } }));
    const k = Math.max(1, +ch.k || 1);
    if (!opts.length) { choiceHtml.push(`<div class="drow"><b>${esc(ch.n)}</b> <span class="tag">from ${esc(ch.from)}</span><p class="mini">The index has nothing to offer here; write the choice in by hand.</p><input type="text" name="hand${i}" placeholder="What was chosen"></div>`); continue; }
    choiceHtml.push(`<div class="drow"><b>${esc(ch.n)}</b> <span class="tag">from ${esc(ch.from)}${k > 1 ? ` · choose ${k}` : ""}</span><div class="dlist">${opts.map(o => `<label class="inline"><input type="${k > 1 ? "checkbox" : "radio"}" name="ch${i}" value="${esc(o.id)}" data-k="${k}" ${k > 1 ? "" : "required"}> ${esc(o.n)}</label> <a href="#" class="mini" data-see="${esc(o.id)}">read</a><br>`).join("")}</div></div>`);
  }
  if (stale()) return;
  const lc0 = lc(st.clsName);
  el.innerHTML = `<div class="card"><h2>${esc(s.name)}: ${esc(st.clsName)} ${level}</h2>
    ${!rec ? `<p class="warn">${esc(st.clsName)} isn't in the index, so only the hit points can be worked out. Write the level's features in by hand afterwards.</p>` : ""}
    <form id="lvForm">
    <h3 class="sub3">Hit Points</h3><p>+${hpGain} (the full d${die}${con ? (con > 0 ? " + " : " - ") + Math.abs(con) + " Constitution" : ""}), from ${+s.hpMax || 0} to ${(+s.hpMax || 0) + hpGain}.</p>
    ${needSub ? `<h3 class="sub3">${esc(subInfo.sup || "Subclass")}</h3><div class="dlist">${subInfo.list.map(o => `<label class="inline"><input type="radio" name="sub" value="${esc(o.id)}" ${st.subId === o.id ? "checked" : ""}> ${esc(o.n)}</label> <span class="tag">${esc(o.s)}</span> <a href="#" class="mini" data-see="${esc(o.id)}">read</a><br>`).join("")}</div>` : ""}
    <h3 class="sub3">New Features</h3><div class="dlist">${gains.feats.filter(f => !f.hide || f.x).map(f => `<div class="drow"><b>${esc(f.n)}</b>${(() => { const u = IX.usesOf(f, ctx); return u.max ? ` <span class="tag">${u.max} uses, ${u.refresh === "short" ? "short rest (dawn)" : "long rest"}</span>` : ""; })()}<div class="mini ftext">${esc(IX.featureForSheet(f.id, f, ctx).text.slice(0, 300))}${(f.x || "").length > 300 ? "..." : ""}</div></div>`).join("") || `<p class="note">${rec ? "Nothing new at this level beyond what's chosen below." : "Write them in by hand."}</p>`}</div>
    ${isMulti ? `<p class="mini">Taken as a second class, only the multiclass proficiencies come with it.</p>` : ""}
    ${choiceHtml.length ? `<h3 class="sub3">Choices</h3><div class="dlist">${choiceHtml.join("")}</div>` : ""}
    ${KNOWN_CASTERS.includes(lc0) ? `<p class="mini">${esc(st.clsName)}s learn spells as they rise: add any new ones on the Spells tab.</p>` : PREPARED_CASTERS.includes(lc0) ? `<p class="mini">The prepared list grows with the level; the Spells tab keeps count.</p>` : ""}
    <h3 class="sub3">Anything Else</h3><p class="mini">For what the index can't untangle, a feature written in by hand:</p>
    <div class="formgrid"><label>Name</label><input type="text" name="xName"><label>Text</label><input type="text" name="xText"></div>
    <div class="row"><button type="button" class="primary" id="lvKeep">Keep the new level</button><button type="button" id="lvBack">Another class</button><a href="#/sheet/${esc(id)}">Back to the sheet</a></div></form></div>`;
  el.querySelectorAll("[data-see]").forEach(a => a.onclick = e => { e.preventDefault(); showEntry("core", a.dataset.see); });
  el.querySelectorAll("input[name=sub]").forEach(r => r.onchange = () => { st.subId = r.value; levelPage(id, el); });
  el.querySelectorAll("input[type=checkbox][data-k]").forEach(c => c.onchange = () => { const k = +c.dataset.k, on = el.querySelectorAll(`input[name="${c.name}"]:checked`); if (on.length > k) { c.checked = false; toast("Only " + k + "."); } });
  el.querySelectorAll("[data-asi]").forEach(r => r.onchange = () => { const i = r.dataset.asi; el.querySelector(`#asiA${i}`).hidden = r.value !== "asi"; el.querySelector(`#asiF${i}`).hidden = r.value !== "feat"; fitFrame(); });
  $("lvBack").onclick = () => { LV = { id }; levelPage(id, el); };
  $("lvKeep").onclick = async () => {
    const f = $("lvForm");
    if (needSub && !f.querySelector("input[name=sub]:checked")) return toast("Choose the " + (subInfo.sup || "subclass") + " first.");
    if (!f.reportValidity()) return toast("A choice is still open.");
    const fd = new FormData(f);
    const u = {}, base = "sheets/" + id + "/";
    const scores = Object.assign({}, s.scores), saves = Object.assign({}, s.saves || {}), skills = Object.assign({}, s.skills || {}), capped = [];
    const newFeats = gains.feats.filter(x => !x.hide || x.x).map(x => IX.featureForSheet(x.id, x, ctx));
    for (let i = 0; i < choices.length; i++) {
      const ch = choices[i];
      if (/Improvement Option/.test(ch.sup || "") || /Ability Score Improvement/i.test(ch.n)) {
        const way = fd.get("asi" + i);
        if (way === "asi") {
          const a = fd.get("asi1-" + i), b = fd.get("asi2-" + i);
          if (!a) return toast("Choose the score to raise.");
          const up = (k, n) => { const nv = (+scores[k] || 10) + n; if (nv > 20) capped.push(k); scores[k] = Math.min(20, nv); };
          up(a, b && b !== a ? 1 : 2); if (b && b !== a) up(b, 1);
        } else if (way === "feat") {
          const fid = fd.get("feat" + i); if (!fid) return toast("Choose the feat.");
          const fr = core[fid]; newFeats.push(IX.featureForSheet(fid, fr, ctx));
          applyRec(fr, scores, saves, skills, capped);
          for (let j = 0; j < toArr(fr.sel).length; j++) { const sid = fd.get(`fs${i}-${j}`); if (!sid || !core[sid]) continue; const sr = core[sid]; if (sr.x || !sr.hide) newFeats.push(IX.featureForSheet(sid, sr, ctx)); applyRec(sr, scores, saves, skills, capped); }
        } else return toast("Choose scores or a feat.");
        continue;
      }
      if (fd.has("hand" + i)) { const v = String(fd.get("hand" + i) || "").trim(); if (v) newFeats.push({ id: uid("f"), name: ch.n + ": " + v, text: "" }); continue; }
      for (const oid of fd.getAll("ch" + i)) { const o = core[oid]; if (o) newFeats.push(IX.featureForSheet(oid, o, ctx)); }
    }
    let subName = have ? have.sub || "" : "";
    if (needSub) { const sid = fd.get("sub"), sr = core[sid]; subName = sr.n; if (sid !== (sub && sub.id)) { const sg = await IX.gainsAt(rec, level, Object.assign({ id: sid }, sr)); for (const x of sg.feats) if (!newFeats.some(n => n.src === x.id)) newFeats.push(IX.featureForSheet(x.id, x, ctx)); } }
    const xName = String(fd.get("xName") || "").trim();
    if (xName) newFeats.push({ id: uid("f"), name: xName, text: String(fd.get("xText") || "").trim() });
    // old features whose uses grow with the level, unless changed in play
    const feats = toArr(s.features).map(x => {
      if (!x.src || x.inPlay || !core[x.src]) return x;
      const nu = IX.usesOf(core[x.src], Object.assign({}, ctx, { scores }));
      return nu.max && nu.max !== x.max ? Object.assign({}, x, { max: nu.max }) : x;
    });
    for (const nf of newFeats) { nf.id = nf.id && !/^ID_/.test(nf.id) ? nf.id : uid("f"); if (!feats.some(x => x.src && x.src === nf.src)) feats.push(nf); }
    const cls = mine.map(c => lc(c.name) === lc(st.clsName) ? Object.assign({}, c, { level, sub: subName || c.sub || "" }) : c);
    if (!have) cls.push({ name: rec ? rec.n : st.clsName, sub: subName, level, die: "d" + die });
    // Pools that grow with the class level, for features the index couldn't match (an import made while it was locked)
    const lvOf = n => +((cls.find(c => lc(c.name) === n) || {}).level) || 0, mo = a => Math.floor(((+scores[a] || 10) - 10) / 2);
    const POOL = [[/^ki( points)?$/i, () => lvOf("monk") >= 2 ? lvOf("monk") : 0], [/^sorcery points|^font of magic/i, () => lvOf("sorcerer") >= 2 ? lvOf("sorcerer") : 0],
      [/^rage$/i, () => { const l = lvOf("barbarian"); return !l ? 0 : l >= 17 ? 6 : l >= 12 ? 5 : l >= 6 ? 4 : l >= 3 ? 3 : 2; }], [/^bardic inspiration/i, () => lvOf("bard") ? Math.max(1, mo("cha")) : 0],
      [/^channel divinity/i, () => { const c = lvOf("cleric"); return c >= 18 ? 3 : c >= 6 ? 2 : c >= 2 ? 1 : lvOf("paladin") >= 3 ? 1 : 0; }], [/^lay on hands/i, () => 5 * lvOf("paladin")],
      [/^superiority dice|^combat superiority/i, () => { const l = lvOf("fighter"); return l >= 15 ? 6 : l >= 7 ? 5 : l >= 3 ? 4 : 0; }], [/^action surge/i, () => lvOf("fighter") >= 17 ? 2 : lvOf("fighter") >= 2 ? 1 : 0]];
    for (let i = 0; i < feats.length; i++) {
      const x = feats[i]; if (x.inPlay || (x.src && core[x.src])) continue;
      const p = POOL.find(([re]) => re.test(String(x.name).trim())); if (!p) continue;
      const nmax = p[1](); if (!nmax || nmax === +x.max) continue;
      feats[i] = Object.assign({}, x, { max: nmax, refresh: x.refresh || (/^ki|^superiority|^action surge|^channel/i.test(x.name) ? "short" : "long"), text: String(x.text || "").replace(/\b\d+(\s+(ki|sorcery) points?)/i, nmax + "$1") });
    }
    u[base + "classes"] = cls; u[base + "features"] = feats; u[base + "scores"] = scores; u[base + "saves"] = saves; u[base + "skills"] = skills;
    u[base + "hpMax"] = (+s.hpMax || 0) + hpGain; u[base + "hp"] = (+s.hp || 0) + hpGain;
    const [He, is] = pron(s), clsWord = lc(rec ? rec.n : st.clsName);
    const line = hasWords("levelup.done") ? say("levelup.done", { name: s.name, He, is, level, class: clsWord }) : `${s.name}'s power has grown. ${He} ${is} now a level ${level} ${clsWord}.`;
    const pp = store.all("people").find(p => p.link && p.link.type === "pc" && p.link.id === id);
    await store.commit(u, { label: s.name + " gains a level", log: { kind: "level", text: line, person: pp ? pp.id : undefined } });
    toast(`${s.name} is now ${st.clsName} ${level}.` + (capped.length ? ` (${capped.map(a => ABIL_NAME[a]).join(" and ")} stops at 20; the rest of that increase is lost.)` : ""));
    LV = null; go("sheet", id);
  };
  await fillFeats(el, s);
  if (stale()) return;
  formRestore(el.querySelector("#lvForm"), snap);
  el.querySelectorAll("[data-asi]").forEach(r => { if (r.checked) r.onchange(); });
  for (const sel of el.querySelectorAll("[data-feats]")) if (sel.value) { await featSubs(el, sel, ctxFor(s, await IX.coreAll())); if (stale()) return; formRestore(el.querySelector("#lvForm"), snap); }
  fitFrame();
}
function asiHtml(i, s, ctx) {
  return `<div class="drow"><b>Ability Score Improvement</b> <span class="tag">or a feat</span>
    <div class="row"><label class="inline"><input type="radio" name="asi${i}" value="asi" data-asi="${i}" required> Raise scores</label><label class="inline"><input type="radio" name="asi${i}" value="feat" data-asi="${i}"> Take a feat</label></div>
    <div id="asiA${i}" hidden class="row"><select name="asi1-${i}"><option value="">+1 (or +2 alone) to...</option>${ABIL.map(a => `<option value="${a}">${ABIL_NAME[a]} (${s.scores[a]})</option>`).join("")}</select>
      <select name="asi2-${i}"><option value="">...and +1 to (or none: +2 to the first)</option>${ABIL.map(a => `<option value="${a}">${ABIL_NAME[a]} (${s.scores[a]})</option>`).join("")}</select></div>
    <div id="asiF${i}" hidden><select name="feat${i}" data-feats="${i}"><option value="">Choose a feat</option></select><div id="featSub${i}"></div></div></div>`;
}
// feats are filled after the page is drawn (the list is long)
async function fillFeats(el, s) {
  const sels = el.querySelectorAll("[data-feats]"); if (!sels.length) return;
  const ctx = ctxFor(s, await IX.coreAll());
  const list = (await IX.feats(ctx)).filter(f => !f.hide || f.x || f.sel);
  for (const sel of sels) {
    sel.innerHTML += list.map(f => `<option value="${esc(f.id)}">${esc(f.n)}${f.pre ? " (needs " + esc(lcFirst(f.pre)) + ")" : ""}</option>`).join("");
    sel.onchange = () => featSubs(el, sel, ctx);
  }
}
const lcFirst = t => String(t).charAt(0).toLowerCase() + String(t).slice(1);
// A feat's own choices (Resilient's ability, Observant's +1...)
async function featSubs(el, sel, ctx) {
  const i = sel.dataset.feats, box = el.querySelector("#featSub" + i); if (!box) return;
  const core = await IX.coreAll(), f = core[sel.value];
  if (!f || !f.sel) { box.innerHTML = ""; fitFrame(); return; }
  const parts = [];
  for (let j = 0; j < f.sel.length; j++) {
    const opts = await IX.optionsFor(f.sel[j], ctx);
    if (!opts.length) continue;
    parts.push(`<div class="drow"><b>${esc(f.sel[j].n)}</b><br>${opts.map(o => `<label class="inline"><input type="radio" name="fs${i}-${j}" value="${esc(o.id)}" required> ${esc(o.n)}</label>`).join(" ")}</div>`);
  }
  box.innerHTML = parts.join("");
  fitFrame();
}
// What a feat (or its chosen part) does to the numbers: scores, saving throws, skills
const ABL_WORD = { strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha" };
const SKILL_ID = id => (String(id).match(/^ID_PROFICIENCY_SKILL_(.+)$/) || [])[1];
function applyRec(r, scores, saves, skills, capped) {
  for (const st of toArr(r.st)) { const a = ABL_WORD[lc(st[0])]; if (a && typeof st[1] === "number" && !st[2]) { const nv = (+scores[a] || 10) + st[1]; if (nv > 20) capped.push(a); scores[a] = Math.min(20, nv); } }
  for (const g of toArr(r.g)) {
    if (g.t !== "Proficiency" || g.req) continue;
    const sv = (String(g.id).match(/^ID_PROFICIENCY_SAVINGTHROW_(.+)$/) || [])[1];
    if (sv && ABL_WORD[lc(sv)]) saves[ABL_WORD[lc(sv)]] = true;
    const sk = SKILL_ID(g.id); if (sk) { const k = lc(sk).replace(/_/g, " "); if (!skills[k]) skills[k] = 1; }
  }
}

register({
  id: "levelup",
  routes: { levelup: levelPage },
});
