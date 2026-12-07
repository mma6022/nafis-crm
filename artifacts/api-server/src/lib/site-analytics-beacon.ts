/**
 * t1042 first-party beacon served at GET /api/public/site-analytics/beacon.js and loaded by nafisvam.com.
 * ~3 KB, no dependencies, no third party. Sends text/plain via navigator.sendBeacon (no CORS preflight).
 *  - pv: one per page load (and per history navigation)
 *  - hb: every 30 s while the tab is visible + on hide (engaged ms, max scroll %) → live visitors and time on page
 *  - c : clicks on a, button, [role=button], [data-nv-track]; label = data-nv-track | aria-label | text;
 *        section = closest [data-nv-section] | <section> (aria-label / its heading / id) | header | nav | footer
 * Never reads input values. ?nv_optout=1 (persisted in localStorage) opts a staff device out; ?nv_optout=0 undoes it.
 */
export const BEACON_JS = String.raw`(function(){
"use strict";
try{
var d=document,w=window,n=navigator;
if(w.__nvsa)return;w.__nvsa=1;
if(n.webdriver)return;
var s=d.currentScript&&d.currentScript.src;if(!s)return;
var E=s.replace(/\/beacon\.js.*$/,"/e");
var ls=w.localStorage;
try{if(/[?&]nv_optout=1/.test(location.search))ls.setItem("nv_optout","1");if(/[?&]nv_optout=0/.test(location.search))ls.removeItem("nv_optout");if(ls.getItem("nv_optout")==="1")return;}catch(_){}
function rid(){var a=new Uint8Array(15);(w.crypto||w.msCrypto).getRandomValues(a);var t="";for(var i=0;i<a.length;i++)t+=("0"+a[i].toString(16)).slice(-2);return t.slice(0,24);}
function gc(k){var m=d.cookie.match(new RegExp("(?:^|; )"+k+"=([^;]*)"));return m?m[1]:null;}
function sc(k,v,sec){d.cookie=k+"="+v+"; Max-Age="+sec+"; Path=/; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"");}
var V=gc("_nv_vid");if(!V||!/^[A-Za-z0-9_-]{8,40}$/.test(V))V=rid();sc("_nv_vid",V,31536000);
var S=gc("_nv_sid");if(!S||!/^[A-Za-z0-9_-]{8,40}$/.test(S))S=rid();
function touch(){sc("_nv_sid",S,1800);}touch();
var PV=null,P=null,eng=0,since=0,maxSc=0,q=[],qt=null;
function path(){return location.pathname||"/";}
function send(force){if(!q.length)return;var b=JSON.stringify(q.splice(0,20));var ok=false;try{ok=n.sendBeacon&&n.sendBeacon(E,new Blob([b],{type:"text/plain"}));}catch(_){}
if(!ok){try{fetch(E,{method:"POST",body:b,keepalive:true,credentials:"include",headers:{"Content-Type":"text/plain"}});}catch(_){}}
if(q.length)send(force);}
function push(ev,now){ev.v=V;ev.s=S;ev.pv=PV;ev.p=P;q.push(ev);touch();if(now){send(true);}else{clearTimeout(qt);qt=setTimeout(send,1500);}}
function engaged(){return eng+(since?Date.now()-since:0);}
function scroll(){var h=d.documentElement,b=d.body;var st=w.pageYOffset||h.scrollTop||0;var sh=Math.max(h.scrollHeight,b?b.scrollHeight:0)-w.innerHeight;var p=sh>0?Math.round(st/sh*100):100;if(p>maxSc)maxSc=Math.min(100,p);}
function utm(){var r={},u=new URLSearchParams(location.search);["source","medium","campaign"].forEach(function(k){var v=u.get("utm_"+k);if(v)r[k]=v.slice(0,80);});return r;}
function pv(){if(PV&&P===path())return;if(PV)push({t:"hb",d:engaged(),sc:maxSc},true);PV=rid();P=path();eng=0;maxSc=0;since=d.visibilityState==="visible"?Date.now():0;
var ref=d.referrer||"";push({t:"pv",ti:(d.title||"").slice(0,120),r:ref,u:utm(),sw:w.screen?w.screen.width:0},true);scroll();}
pv();
var hp=history.pushState;if(hp){history.pushState=function(){var r=hp.apply(this,arguments);setTimeout(pv,0);return r;};w.addEventListener("popstate",function(){setTimeout(pv,0);});}
setInterval(function(){if(d.visibilityState==="visible")push({t:"hb",d:engaged(),sc:maxSc},true);},30000);
d.addEventListener("visibilitychange",function(){if(d.visibilityState==="hidden"){if(since){eng+=Date.now()-since;since=0;}push({t:"hb",d:engaged(),sc:maxSc,hidden:true},true);}else{if(!since)since=Date.now();push({t:"hb",d:engaged(),sc:maxSc},true);}});
w.addEventListener("pagehide",function(){if(since){eng+=Date.now()-since;since=0;}push({t:"hb",d:engaged(),sc:maxSc,hidden:true},true);});
w.addEventListener("scroll",function(){scroll();},{passive:true});
function txt(el){return (el.innerText||el.textContent||"").replace(/\s+/g," ").trim();}
function secOf(el){var x=el.closest("[data-nv-section]");if(x)return[x.getAttribute("data-nv-section"),x.getAttribute("data-nv-section")];
x=el.closest("section,header,footer,nav,aside,dialog,form");if(!x)return[null,null];
var t=x.tagName.toLowerCase();var key=x.id||null,lab=x.getAttribute("aria-label");
var lb=x.getAttribute("aria-labelledby");if(!lab&&lb){var h=d.getElementById(lb.split(" ")[0]);if(h)lab=txt(h);if(!key)key=lb;}
if(!lab){var hh=x.querySelector("h1,h2,h3");if(hh)lab=txt(hh);}
if(t==="header"){key=key||"header";lab=lab||"سربرگ";}if(t==="footer"){key=key||"footer";lab=lab||"پاورقی";}
if(t==="nav"){var pn=x.closest("header,footer");key=(pn?pn.tagName.toLowerCase()+":":"")+"nav"+(x.className?"."+String(x.className).split(" ")[0]:"");lab=lab||"منو";}
return[(key||t).slice(0,60),(lab||key||t).slice(0,80)];}
function kind(el,h){if(el.hasAttribute("data-nv-kind"))return el.getAttribute("data-nv-kind");if(/^tel:/.test(h))return"tel";if(/ble\.ir|bale\.ai/.test(h))return"bale";if(/wa\.me|whatsapp/.test(h))return"whatsapp";if(/t\.me|telegram/.test(h))return"telegram";if(/instagram/.test(h))return"instagram";
if(el.hasAttribute("data-request-cta")||/\/request\b/.test(h))return"cta";if(el.tagName==="BUTTON"&&el.type==="submit")return"form";if(h&&/^https?:/.test(h)&&h.indexOf(location.host)<0)return"outbound";return el.tagName==="A"?"link":"button";}
d.addEventListener("click",function(e){try{var el=e.target&&e.target.closest&&e.target.closest("[data-nv-track],a,button,[role=button],summary");if(!el||el.closest("[data-nv-ignore]"))return;
var h=el.getAttribute("href")||"";var l=el.getAttribute("data-nv-track")||el.getAttribute("aria-label")||txt(el)||el.getAttribute("title")||(el.querySelector("img")&&el.querySelector("img").alt)||"";l=l.slice(0,80);if(!l)return;
var sc2=secOf(el);var nav=el.tagName==="A"&&h&&h.charAt(0)!=="#";push({t:"c",l:l,h:h.slice(0,300),k:kind(el,h),sk:sc2[0],sl:sc2[1]},!nav);if(nav&&!/^(tel:|mailto:)/.test(h))push({t:"hb",d:engaged(),sc:maxSc},true);else if(nav)send(true);}catch(_){}},true);
}catch(_){}
})();`;
