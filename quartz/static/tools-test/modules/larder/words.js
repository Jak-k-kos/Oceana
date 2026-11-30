/* The Larder's helpers. Its words are in words.txt (the [larder.*] headings); each list is dealt
   like a deck, so no line repeats until all are used. */
import { wordLines, wordParams, tpl } from "../../core/text.js";
export const cap=s=>{s=String(s);return s.charAt(0).toUpperCase()+s.slice(1);};
export const lc=s=>String(s).toLowerCase();
export const rnd=n=>1+Math.floor(Math.random()*n);
export const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
export const fmt=n=>{const v=Math.round(n*1000)/1000;return Number.isInteger(v)?v.toLocaleString():v.toLocaleString(undefined,{maximumFractionDigits:3});};
export const clone=v=>v==null?null:JSON.parse(JSON.stringify(v));
export const when=ts=>{try{return new Date(+ts).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});}catch(e){return "";}};
/* Tons are counted in fifths, so 18 1/5 tons is 91 fifths. */
export function tonsText(f){f=Math.round(f);const w=Math.floor(f/5),r=f%5;return w&&r?`${w} ${r}/5`:r?`${r}/5`:`${w}`;}
export const tonsW=f=>{f=Math.round(f);return tonsText(f)+(f>0&&f<=5?" ton":" tons");};
const DECKS={},LAST={};
export function deal(key,arr){
  if(!DECKS[key]||!DECKS[key].length){
    const d=arr.map((_,i)=>i);
    for(let i=d.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[d[i],d[j]]=[d[j],d[i]];}
    if(LAST[key]===d[d.length-1]&&d.length>1)d.unshift(d.pop());
    DECKS[key]=d;
  }
  const i=DECKS[key].pop();LAST[key]=i;return arr[i];
}
export const say=(key,...a)=>{const L=LOG[key];return L.length?deal("log-"+key,L)(...a):"";};

// Grammar helpers: one thing is, many things are; nobody is counted as zero.
export const one=a=>/^1 /.test(String(a))&&!/ and \d/.test(String(a)); // "1 hook of grappling hook and chain" is one; "1 barrel and 2 sacks" are not
export const vb=(a,sg,pl)=>one(a)?sg:pl;
export const pln=n=>/s$/i.test(String(n).trim())&&!/(ss|us|molasses)$/i.test(String(n).trim()); // eggs, olives: many
export const nv=(n,sg,pl)=>pln(n)?pl:sg;
export const keepOn=(to,n)=>to==="Turning"?`${nv(n,"it is","they are")} turning`:`${nv(n,"it keeps","they keep")} on a ${to}`;
export const both=(f,w)=>[f,w].filter(Boolean).join(" and ");
export const eg=k=>`${k} egg${k===1?"":"s"}`;
/* The lines themselves now live in words.txt, under the [larder.*] headings, where they can be
   changed and added to by hand. Each heading names the values its lines are handed, in order. */
const named=(key,args)=>{const ps=wordParams("larder."+key),v={};ps.forEach((p,i)=>v[p]=args[i]);return v;};
export const LOG=new Proxy({},{get:(t,key)=>wordLines("larder."+String(key)).map(line=>(...args)=>tpl(line,named(key,args)))});
export const sellLines=()=>wordLines("larder.sell");
export const cookEnd=out=>{const l=wordLines("larder.cookEnd."+out);return l.length?l[0]:"";};
/* a one-off line by name: line("shortRan",{who}) */
export const line=(key,vars)=>{const l=wordLines("larder."+key);return l.length?tpl(deal("log-"+key,l),vars):"";};
