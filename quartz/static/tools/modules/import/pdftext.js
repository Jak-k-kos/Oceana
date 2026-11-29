/* Reading a PDF into plain pieces: every bit of text with where it sits, and any form fields.
   Works in the browser (vendored pdf.js) and in Node (the tests hand in their own pdf.js). */

let LIB = null;
export async function pdfLib() {
  if (LIB) return LIB;
  const url = new URL("../../vendor/pdfjs/pdf.min.js", import.meta.url).href;
  LIB = await import(url);
  LIB.GlobalWorkerOptions.workerSrc = new URL("../../vendor/pdfjs/pdf.worker.min.js", import.meta.url).href;
  return LIB;
}

// pages: [{ w, h, items: [{ s, x, y, h, w, f }] }]   y measured from the top of the page
// fields: { name: value }   (checkboxes come back true/false)
// rects:  { name: { page, x, y, w, h } }
export async function readPdf(data, lib) {
  lib = lib || await pdfLib();
  const doc = await lib.getDocument({ data, verbosity: 0, isEvalSupported: false }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const [, , , , x, y] = it.transform;
      items.push({ s: it.str, x: Math.round(x * 10) / 10, y: Math.round((vp.height - y) * 10) / 10, h: Math.round(it.height * 10) / 10, w: Math.round(it.width * 10) / 10, f: it.fontName });
    }
    pages.push({ w: vp.width, h: vp.height, items });
  }
  const fields = {}, rects = {};
  try {
    const fo = await doc.getFieldObjects();
    for (const [name, list] of Object.entries(fo || {})) {
      for (const o of list) {
        let v = o.value;
        if (o.type === "checkbox") v = v != null && v !== "Off" && v !== false && v !== "";
        if (v == null || v === "") { if (!(name in fields)) fields[name] = o.type === "checkbox" ? false : ""; continue; }
        fields[name] = v;
        if (o.rect) rects[name] = { page: o.page, x: o.rect[0], y: o.rect[1], w: o.rect[2] - o.rect[0], h: o.rect[3] - o.rect[1] };
      }
    }
  } catch (e) { }
  return { pages, fields, rects, numPages: doc.numPages };
}

/* ---------- Helpers for the readers ---------- */
export const has = (page, s) => page.items.some(i => i.s.trim() === s);
export const find = (page, s) => page.items.find(i => i.s.trim() === s);
export const inBox = (page, x0, y0, x1, y1) => page.items.filter(i => i.x >= x0 && i.x < x1 && i.y >= y0 && i.y < y1);
// Items into lines (top to bottom), each line's items left to right
export function lines(items, tol = 2) {
  const sorted = items.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const out = [];
  for (const it of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - it.y) <= tol) last.items.push(it);
    else out.push({ y: it.y, items: [it] });
  }
  for (const l of out) { l.items.sort((a, b) => a.x - b.x); l.x = l.items[0].x; l.text = joinItems(l.items); }
  return out;
}
export function joinItems(items) {
  let s = "";
  for (let i = 0; i < items.length; i++) {
    const it = items[i], prev = items[i - 1];
    if (prev && !/\s$/.test(s) && !/^\s/.test(it.s) && it.x - (prev.x + prev.w) > 1) s += " ";
    s += it.s;
  }
  return s.replace(/\s+/g, " ").trim();
}
// Join wrapped lines into running text
export function flow(texts) {
  let s = "";
  for (const t of texts) {
    if (!t) continue;
    if (!s) s = t;
    else if (/-$/.test(s) && /^[a-z]/.test(t)) s = s.slice(0, -1) + t;
    else s += " " + t;
  }
  return s.replace(/\.(?=[A-Z][a-z])/g, ". ").trim();
}
export const ascii = s => String(s == null ? "" : s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...").replace(/ /g, " ").replace(/\r/g, "");
