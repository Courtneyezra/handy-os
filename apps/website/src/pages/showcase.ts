/**
 * Reviews, work photos, the team and videos, read from the desk's Quote page settings through the
 * public read. The slot is empty in the written page and stays hidden unless the business has set
 * something: no fallback reviews are written into the page.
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
if(r&&r.reviews&&r.reviews.length){shown=true;body.appendChild(el('h2',null,'What customers say'));
body.appendChild(el('p','section-lead',r.rating+' out of 5 from '+r.count+' Google reviews'));
var list=el('div','reviews');r.reviews.forEach(function(x){var c=el('div','rev');c.appendChild(el('div','rstars',new Array(x.stars+1).join('\\u2605')));c.appendChild(el('blockquote',null,x.text));c.appendChild(el('div','nm',x.author));list.appendChild(c)});body.appendChild(list);
var a=el('a','grev-btn','Read our Google reviews');a.href=r.url;a.rel='noopener';body.appendChild(a)}
var g=d.workGallery;
if(g&&g.length){shown=true;body.appendChild(el('h2',null,'Examples of our work'));var w=el('div','gallery');
g.forEach(function(x){var u=x.url||x.posterUrl;if(!u)return;if(x.media==='video'&&x.url){var v=document.createElement('video');v.src=x.url;v.controls=true;v.preload='none';if(x.posterUrl)v.poster=x.posterUrl;v.setAttribute('aria-label',x.caption||'');w.appendChild(v)}else{var i=document.createElement('img');i.src=u;i.alt=x.caption||'';i.loading='lazy';w.appendChild(i)}});
body.appendChild(w)}
if(shown)section.hidden=false}).catch(function(){})})();</script>`;
}
