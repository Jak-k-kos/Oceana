/* Looks and talk: the site's light/dark mode, pop-ups, toasts, and the frame that fits its content. */
import { $, esc, deal } from "./util.js";
import { say, hasWords } from "./text.js";

/* ---------------- Theme: follow the Quartz site's light/dark toggle ---------------- */
export function followTheme() {
  const root = document.documentElement;
  const parentTheme = () => { try { if (window.parent !== window) return window.parent.document.documentElement.getAttribute("saved-theme"); } catch (e) { } return null; };
  const siteTheme = () => { try { return localStorage.getItem("theme"); } catch (e) { return null; } };
  const apply = () => { const t = parentTheme() || siteTheme() || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"); root.setAttribute("data-theme", t === "dark" ? "dark" : "light"); };
  apply();
  try { if (window.parent !== window) new MutationObserver(apply).observe(window.parent.document.documentElement, { attributes: true, attributeFilter: ["saved-theme"] }); } catch (e) { }
  try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", apply); } catch (e) { }
  addEventListener("storage", e => { if (e.key === "theme") apply(); });
}

/* ---------------- Embedded or on its own page ---------------- */
export const EMBEDDED = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
const SAME_SITE_FRAME = (() => { try { return !!window.frameElement; } catch (e) { return false; } })();

/* On the site, the tools size their own frame to their content, so there is never a scrollbar
   inside a scrollbar. The old larder sat in a fixed 1400-tall frame; when its page was nearly
   that tall, the outer page's scrollbar came and went, the width changed, and the page shook
   from side to side. Here the frame always fits, and a back-and-forth between two heights is
   caught and settled on the taller one. */
const H = [];
let settleUntil = 0;
export function contentHeight() {
  let h = 0;
  for (const el of document.body.children) {
    if (el.hidden || el.tagName === "SCRIPT" || el.classList.contains("toast")) continue;
    const r = el.getBoundingClientRect(); if (r.height) h = Math.max(h, r.bottom + window.scrollY);
  }
  return Math.ceil(h + 24);
}
export function fitFrame() {
  if (!SAME_SITE_FRAME) return;
  try {
    const fe = window.frameElement; let h = contentHeight();
    if (Date.now() < settleUntil) h = Math.max(h, fe.offsetHeight);
    H.push(h); if (H.length > 4) H.shift();
    if (H.length >= 3 && H[H.length - 1] === H[H.length - 3] && H[H.length - 1] !== H[H.length - 2]) { h = Math.max(...H); settleUntil = Date.now() + 1500; }
    if (h > 40 && Math.abs(fe.offsetHeight - h) > 2) { fe.style.height = h + "px"; fe.setAttribute("scrolling", "no"); fe.style.overflow = "hidden"; }
  } catch (e) { }
}
export function startFrameFitting() {
  if (!SAME_SITE_FRAME) return;
  document.documentElement.classList.add("framed");
  let raf = 0; const go = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fitFrame); };
  try { new ResizeObserver(go).observe(document.body); } catch (e) { }
  addEventListener("load", go);
}

/* ---------------- Toasts ---------------- */
let tt = 0;
export function toast(m) {
  const t = $("toast"); if (!t) return;
  t.textContent = m;
  if (EMBEDDED) { t.classList.add("near"); t.style.top = Math.max(8, tapY - 70) + "px"; } else { t.classList.remove("near"); t.style.top = ""; }
  t.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("on"), 3400);
}

/* ---------------- Pop-ups ----------------
   On a page of its own, a pop-up sits in the middle of the screen. Inside an embed (or on a
   narrow screen) it opens as a panel right where you tapped, and the page grows beneath it
   if it needs to, so it can never open out of sight. */
let tapY = 0;
document.addEventListener("pointerdown", e => { if (!e.target.closest || !e.target.closest(".pop")) tapY = e.pageY; }, true);
const panelMode = () => EMBEDDED || innerWidth < 700;
const STACK = [];
export function ask(html, onOk, okText = "So be it", { noCancel = false, cancelText = "Never mind", wide = false, onCancel = null, extraButtons = "" } = {}) {
  const shade = document.createElement("div"); shade.className = "shade";
  const pop = document.createElement("form"); pop.className = "pop card" + (wide ? " wide" : ""); pop.noValidate = false;
  pop.innerHTML = html + `<div class="row popbtns">${extraButtons}${noCancel ? "" : `<button type="button" value="cancel" class="cancel">${esc(cancelText)}</button>`}<button class="primary" value="ok">${esc(okText)}</button></div>`;
  const close = () => { shade.remove(); pop.remove(); STACK.splice(STACK.indexOf(close), 1); document.body.style.minHeight = ""; fitFrame(); };
  STACK.push(close);
  pop.addEventListener("submit", e => {
    e.preventDefault();
    const v = e.submitter ? e.submitter.value : "ok";
    if (v && v.startsWith("x-")) return; // inner buttons handle themselves
    // a required box holding only spaces is still empty
    const blank = [...pop.querySelectorAll("input[required]:not([type=checkbox]):not([type=radio]):not([type=number]),textarea[required]")].find(i => !i.value.trim());
    if (blank) { blank.value = ""; blank.reportValidity(); return; }
    const fd = new FormData(pop); close();
    if (onOk) onOk(fd, v);
  });
  pop.querySelector("button.cancel")?.addEventListener("click", () => { close(); if (onCancel) onCancel(); });
  pop.addEventListener("keydown", e => {
    if (e.key === "Escape") { close(); if (onCancel) onCancel(); }
    if (e.key === "Enter" && e.target.tagName === "INPUT" && e.target.type !== "checkbox") { e.preventDefault(); pop.querySelector("button.primary")?.click(); }
  });
  document.body.append(shade, pop);
  if (panelMode()) {
    pop.classList.add("panel"); shade.classList.add("panelshade");
    const top = Math.max(8, tapY - 40); pop.style.top = top + "px";
    shade.style.height = Math.max(document.documentElement.scrollHeight, top + pop.offsetHeight + 24) + "px";
    document.body.style.minHeight = (top + pop.offsetHeight + 24) + "px";
    fitFrame();
    if (!EMBEDDED) { const r = pop.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) scrollTo({ top: Math.max(0, pop.offsetTop - 8) }); }
  }
  const first = pop.querySelector("input:not([type=checkbox]):not([readonly]):not([type=radio]):not([type=hidden]),select,textarea");
  if (first) try { first.focus({ preventScroll: true }); } catch (e) { }
  return { pop, close };
}
export function closeAll() { while (STACK.length) STACK[STACK.length - 1](); }
export const confirmBox = (title, text, yes, onYes, opts) => ask(`<h2>${esc(title)}</h2><p class="sub">${esc(text)}</p>`, () => onYes(), yes, opts);
/* Important things ask twice. */
export function confirmTwice(title, text, yes, onYes) {
  confirmBox(title, text, yes, () => confirmBox("Truly?", "This one is marked Important. Are you certain?", "I am certain", onYes));
}
/* A message with only one button. */
export const tell = (title, html, btn = "Aye") => ask(`<h2>${esc(title)}</h2>${html}`, () => { }, btn, { noCancel: true });

/* The teasing toast-in-a-box for players pressing Keeper-only buttons. */
export function snark(kind, head = "Avast, Sailor!", btn = "I back away slowly", extra = "") {
  const line = hasWords("snark." + kind) ? say("snark." + kind) : say("snark.general");
  ask(`<h2>${esc(head)}</h2><p class="snark">${esc(line).replace(/\*([^*]+)\*/g, "<i>$1</i>")}</p>${extra ? `<p class="note">${esc(extra)}</p>` : ""}`, () => { }, btn, { noCancel: true });
}

/* Two devices changed the same thing while one was offline: show both and let the table choose. */
export function resolveConflict(op, clashes, describe) {
  return new Promise(res => {
    const rows = clashes.map(c => `<div class="drow"><div class="dhead">${esc(describe ? describe(c.record, c.mine || c.theirs) : c.record)}</div>
      <p class="note">Changed on another device while this one was away.</p></div>`).join("");
    ask(`<h2>Two Hands on One Rope</h2><p class="sub">While this device was offline, someone else changed the same thing. Which should stand?</p><div class="dlist">${rows}</div>`,
      (fd, v) => res(v === "theirs" ? "theirs" : "mine"), "Keep mine",
      { noCancel: true, extraButtons: `<button value="theirs">Keep theirs</button>` });
  });
}

/* Shared little formatters for numbers in forms. */
export const num = (fd, k, d = 0) => { const v = parseFloat(fd.get(k)); return isNaN(v) ? d : v; };
export { deal };

/* Pages re-draw when anything in the store changes; a half-filled form survives it. */
export function formSnap(form) {
  if (!form) return null;
  const snap = [];
  form.querySelectorAll("input,select,textarea").forEach(e => { if (e.name || e.dataset) snap.push(e.type === "checkbox" || e.type === "radio" ? [e.name, e.value, e.checked, keyOf(e)] : [e.name, e.value, null, keyOf(e)]); });
  return snap;
}
const keyOf = e => e.name ? e.name + "|" + (e.type === "radio" || e.type === "checkbox" ? e.value : "") : Object.entries(e.dataset).map(([k, v]) => k + "=" + v).join("&");
export function formRestore(form, snap) {
  if (!form || !snap) return;
  const by = new Map(snap.map(s => [s[3], s]));
  form.querySelectorAll("input,select,textarea").forEach(e => { const s = by.get(keyOf(e)); if (!s) return; if (s[2] != null) e.checked = s[2]; else e.value = s[1]; });
}
