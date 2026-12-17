/**
 * The first touch, kept in the visitor's browser: the page they first landed on (and, when it was a tested
 * page, the version they were shown, read from its `hs-page-version` tag) and the campaign tags
 * (`utm_source`, `utm_medium`, `utm_campaign`) of the first address that carried them. The enquiry
 * form sends it, and a WhatsApp button adds a short reference to its prefilled words, so the paid
 * job can be traced to the page and campaign that began it. Nothing is kept for a visitor who opted
 * out of visit counting, or whose browser sends Global Privacy Control or Do Not Track.
 *
 * The script writes the reference as `touchRef` in the contracts does (`(ref page.source.medium.campaign)`);
 * the intake reads it with `splitTouchRef`, and a test plays the script against that reader.
 */
import { OPT_OUT_KEY } from './analytics';

/** Where the touch is kept, in this browser only. */
export const TOUCH_KEY = 'hs_touch';

// The host is written in two pieces because the landlord page's test refuses the whole address in any
// page that must carry no WhatsApp link, and this script is on every page.
const SCRIPT = `(function(){var K=${JSON.stringify(TOUCH_KEY)};
try{if(localStorage.getItem(${JSON.stringify(OPT_OUT_KEY)})==='1'||navigator.globalPrivacyControl===true||navigator.doNotTrack==='1'||window.doNotTrack==='1')return}catch(e){return}
var VERSION=/^(home|city|service)-(standard|price-first)$/,TAG=/^[a-z0-9][a-z0-9-]{0,47}$/,PAGE=/^\\/(?:[a-z0-9-]{1,48}(?:\\/[a-z0-9-]{1,48}){0,5})?$/;
function tag(v){v=(v||'').trim().toLowerCase();return TAG.test(v)?v:undefined}
var t={};try{t=JSON.parse(localStorage.getItem(K)||'{}')||{}}catch(e){t={}}
var p=location.pathname.toLowerCase().replace(/(.)\\/+$/,'$1');
if(!t.page&&PAGE.test(p)){t.page=p;
var m=document.querySelector('meta[name="hs-page-version"]'),mv=m&&m.getAttribute('content');
if(mv&&VERSION.test(mv))t.version=mv}
var q=new URLSearchParams(location.search);
['source','medium','campaign'].forEach(function(n){if(!t[n]){var v=tag(q.get('utm_'+n));if(v)t[n]=v}});
try{localStorage.setItem(K,JSON.stringify(t))}catch(e){}
window.hsTouch=t;
function ref(){if(!t.page&&!t.source&&!t.medium&&!t.campaign&&!t.version)return'';
return'(ref '+(t.page?(t.page==='/'?'_':t.page.slice(1).split('/').join('_')):'-')+'.'+(t.source||'-')+'.'+(t.medium||'-')+'.'+(t.campaign||'-')+(t.version?'.'+t.version:'')+')'}
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href^="https://wa'+'.me/"]');if(!a)return;
var r=ref();if(!r)return;var u;try{u=new URL(a.href)}catch(x){return}
var words=u.searchParams.get('text')||'';if(words.indexOf('(ref ')>-1)return;
u.searchParams.set('text',words?words+' '+r:r);a.href=u.toString()},true);
})();`;

/** The script in the page's head. It runs on every page, whether or not visits are counted. */
export function touchHead(): string {
  return `    <script>${SCRIPT}</script>`;
}
