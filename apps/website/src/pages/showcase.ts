/**
 * Reviews, work photos, the team and videos, read from the desk's Quote page settings through the
 * public read. A video is a poster that links to Wistia, so no player or its cookies load here. The slot is empty in the written page and stays hidden unless the business has set
 * something: no rating, count, link or review is written into any page, so they cannot drift from
 * the quote page's settings. `[data-review-*]` elements elsewhere on the page are filled from the same read.
 */
import { site } from '../config';

/** Where the public read answers, by the business. */
export const showcasePath = (businessId: string): string =>
  `/public/v1/showcase/${encodeURIComponent(businessId)}`;

export function showcaseSlot(): string {
  return `<section class="block" id="showcase" hidden><div class="container"><div id="showcase-body"></div></div></section>
<script>(function(){
var section=document.getElementById('showcase'),body=document.getElementById('showcase-body');
function el(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n}
fetch(${JSON.stringify(showcasePath(site().businessId))},{headers:{accept:'application/json'}}).then(function(r){return r.ok?r.json():null}).then(function(d){
if(!d)return;var shown=false,r=d.reviews;
if(r){var fill=function(sel,fn){Array.prototype.forEach.call(document.querySelectorAll(sel),fn)};
fill('[data-review-rating]',function(n){n.textContent=String(r.rating)});fill('[data-review-count]',function(n){n.textContent=r.count+'+'});fill('[data-review-link]',function(n){n.href=r.url});fill('[data-review-figures]',function(n){n.hidden=false})}
if(r&&r.reviews&&r.reviews.length){shown=true;body.appendChild(el('h2',null,'What customers say'));
body.appendChild(el('p','section-lead',r.rating+' out of 5 from '+r.count+' Google reviews'));
var list=el('div','reviews');r.reviews.forEach(function(x){var c=el('div','rev');c.appendChild(el('div','rstars',new Array(x.stars+1).join('\\u2605')));c.appendChild(el('blockquote',null,x.text));c.appendChild(el('div','nm',x.author));list.appendChild(c)});body.appendChild(list);
var a=el('a','grev-btn','Read our Google reviews');a.href=r.url;a.rel='noopener';body.appendChild(a)}
var g=d.workGallery;
if(g&&g.length){shown=true;body.appendChild(el('h2',null,'Examples of our work'));var w=el('div','gallery');
g.forEach(function(x){var u=x.url||x.posterUrl;if(!u)return;var f=el('figure');if(x.media==='video'&&x.url){var v=document.createElement('video');v.src=x.url;v.controls=true;v.preload='none';if(x.posterUrl)v.poster=x.posterUrl;v.setAttribute('aria-label',x.caption||'');f.appendChild(v)}else{var i=document.createElement('img');i.src=u;i.alt=x.caption||'';i.loading='lazy';f.appendChild(i)}
f.appendChild(el('figcaption',null,(x.real?'':'Example: ')+(x.caption||'')));w.appendChild(f)});
body.appendChild(w)}
var t=d.team;
if(t&&t.length){shown=true;body.appendChild(el('h2',null,'Meet the team'));var tm=el('div','team-list');
t.forEach(function(x){var f=el('figure');var i=document.createElement('img');i.src=x.photoUrl;i.alt=x.firstName;i.loading='lazy';f.appendChild(i);f.appendChild(el('figcaption',null,x.firstName+', '+x.role));tm.appendChild(f)});body.appendChild(tm)}
var vs=d.videos;
if(vs&&vs.length){shown=true;body.appendChild(el('h2',null,'Watch our work'));var vl=el('div','gallery');
vs.forEach(function(x){var f=el('figure');var a=el('a');a.href='https://fast.wistia.net/embed/iframe/'+x.wistiaId;a.rel='noopener';a.target='_blank';var i=document.createElement('img');i.src=x.posterUrl;i.alt=x.caption;i.loading='lazy';a.appendChild(i);f.appendChild(a);f.appendChild(el('figcaption',null,x.caption));vl.appendChild(f)});body.appendChild(vl)}
if(shown)section.hidden=false}).catch(function(){})})();</script>`;
}

/**
 * The cancellation terms, as the desk tells customers, read from the same public read. The words
 * written into the page say only where the terms are shown, so a page never states terms the
 * business has not set.
 */
export function cancellationTermsSlot(): string {
  return `<section class="block"><div class="container"><h2>Our cancellation terms</h2><p class="section-lead" id="cancellation-terms">Your cancellation terms are shown with your quote before you pay, and you can ask us for them on WhatsApp.</p></div></section>
<script>(function(){
fetch(${JSON.stringify(showcasePath(site().businessId))},{headers:{accept:'application/json'}}).then(function(r){return r.ok?r.json():null}).then(function(d){
if(!d||!d.cancellation)return;var t=d.cancellation.terms;
document.getElementById('cancellation-terms').textContent='If you need to cancel: '+t+'.'}).catch(function(){})})();</script>`;
}
