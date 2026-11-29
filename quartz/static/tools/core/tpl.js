/* The words file's little language, shared by every log line.
   {x}            a value
   {^ ...}        the same, with a capital first letter ({^x}, {^{eggs k}})
   {x: one | many}    one form or the other, by how many x is ("1 barrel", "olives", 3)
   {x? yes | no}      if x is there (and not 0 or false); "| no" may be left off
   {x = Turning? yes | no}   if x is exactly that word
   {eggs k} "1 egg" / "4 eggs"   {both f w} "f and w"   {lower x} first letter small
   {keepon to n}  "it keeps on a d8" / "they are turning"
   One space after ":" "?" or "|", and one before "|", are trimmed; any more are kept. */
export const oneOf = v => {
  if (typeof v === "number") return v === 1;
  const s = String(v == null ? "" : v).trim();
  if (/^(\d|half\b|a half\b|\.\d)/i.test(s)) return /^1 /.test(s) && !/ and \d/.test(s);   // an amount: "1 barrel", "half a ration"
  return !(/s$/i.test(s) && !/(ss|us|molasses)$/i.test(s));
};
const capF = s => { s = String(s); return s.charAt(0).toUpperCase() + s.slice(1); };
const FN = {
  eggs: (v, k) => `${v[k]} egg${+v[k] === 1 ? "" : "s"}`,
  both: (v, f, w) => [v[f], v[w]].filter(Boolean).join(" and "),
  lower: (v, x) => { const s = String(v[x] ?? ""); return s.charAt(0).toLowerCase() + s.slice(1); },
  keepon: (v, to, n) => v[to] === "Turning" ? `${oneOf(v[n]) ? "it is" : "they are"} turning` : `${oneOf(v[n]) ? "it keeps" : "they keep"} on a ${v[to]}`,
};
// the matching close brace of the open one at i
function close(s, i) { let d = 0; for (let j = i; j < s.length; j++) { if (s[j] === "{") d++; else if (s[j] === "}") { d--; if (!d) return j; } } return -1; }
// split on top-level "|"
function branches(s) {
  const out = []; let d = 0, cur = "";
  for (const c of s) { if (c === "{") d++; if (c === "}") d--; if (c === "|" && !d) { out.push(cur); cur = ""; } else cur += c; }
  out.push(cur);
  return out.map((b, i) => { if (b.startsWith(" ")) b = b.slice(1); if (i < out.length - 1 && b.endsWith(" ")) b = b.slice(0, -1); return b; });
}
export function tpl(s, v = {}) {
  s = String(s); let out = "";
  for (let i = 0; i < s.length;) {
    if (s[i] !== "{") { out += s[i++]; continue; }
    const j = close(s, i);
    if (j < 0) { out += s.slice(i); break; }
    out += piece(s.slice(i + 1, j), v, "{" + s.slice(i + 1, j) + "}");
    i = j + 1;
  }
  return out;
}
const has = (v, k) => v[k] !== undefined && v[k] !== null && v[k] !== false && v[k] !== 0 && v[k] !== "";
function piece(inner, v, raw) {
  if (inner.startsWith("^")) return capF(tpl(inner.slice(1).trim().startsWith("{") ? inner.slice(1).trim() : "{" + inner.slice(1).trim() + "}", v));
  let m = inner.match(/^(\w+)\s*=\s*([^?]*?)\?([\s\S]*)$/);
  if (m) { const b = branches(m[3]); return tpl(String(v[m[1]]) === m[2].trim() ? b[0] : (b[1] || ""), v); }
  m = inner.match(/^(\w+)\?([\s\S]*)$/);
  if (m) { const b = branches(m[2]); return tpl(has(v, m[1]) ? b[0] : (b[1] || ""), v); }
  m = inner.match(/^(\w+):([\s\S]*)$/);
  if (m) { const b = branches(m[2]); return tpl(oneOf(v[m[1]]) ? b[0] : (b[1] || ""), v); }
  m = inner.match(/^(\w+)((?:\s+\w+)+)$/);
  if (m && FN[m[1]]) return FN[m[1]](v, ...m[2].trim().split(/\s+/));
  if (/^\w+$/.test(inner)) return inner in v && v[inner] !== undefined ? String(v[inner]) : raw;
  return raw;
}
