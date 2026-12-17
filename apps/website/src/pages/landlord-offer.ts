/**
 * The landlord offer page, /landlords: React components (`../landing`) drawn into the HTML at build
 * time as the city pages are, then the join form and the footer, which no script takes over.
 *
 * The join form posts a name, a mobile, how many homes and whether the person
 * lets or manages to the offer route, which makes the landlord and lists them on Ben's Landlords
 * page. The page then has them confirm the number by sending a code on WhatsApp, asks every few
 * seconds whether it arrived, and carries on into their own page in the app. The count of founding
 * homes left is read from the same route when the page opens; until it answers, the page says only
 * what the offer is.
 */
import {
  FOUNDING_OFFER,
  LANDLORD_TAG_PATTERN,
  landlordFormPath,
  landlordOfferPath,
} from '@handy-os/contracts';
import { analyticsFooter } from '../analytics';
import { site } from '../config';
import { landlordOffer } from '../content/property-managers';
import { BRAND_FACTS } from '../facts';
import { escapeHtml, jsonLd } from '../html';
import type { OfferConfig } from '../landing/config';
import { renderHead } from '../seo/layout';
import { landingBundle, sharedConfig } from './city-landing';
import { field, HONEYPOT, PRIVACY_NOTE } from './forms';
import { fillTokens } from './landing';

export function landlordOfferForm(): string {
  const { businessId, appOrigin, brandName } = site();
  const path = landlordOfferPath(businessId);
  const kind = field(
    'You are a',
    '<select name="kind"><option value="landlord">Landlord</option><option value="manager">Letting agent or manager</option></select>',
  );
  return `<form class="enquiry" data-landlord-offer aria-label="Join the landlord plan" novalidate>
<h2>Join in two minutes</h2>
<p class="section-lead">Tell us who you are. Confirm on WhatsApp and carry on here, in your own page, where you add your homes and tenants. Nothing is charged on this form.</p>
<p class="form-status" data-founding role="status">${escapeHtml(`The first ${FOUNDING_OFFER.homes} homes get their first month free.`)}</p>
<div class="form-grid">
${field('Your name', '<input name="name" autocomplete="name" maxlength="120" required>')}
${field('WhatsApp number', '<input name="phone" type="tel" autocomplete="tel" maxlength="40" required>')}
${field('How many homes?', '<input name="homes" type="number" inputmode="numeric" min="1" max="500" value="1" required>')}
${kind}
</div>
<label class="field" style="grid-auto-flow:column;justify-content:start;align-items:center;gap:10px"><input type="checkbox" name="callFirst" style="width:auto"><span>Call me first, before you text me anything</span></label>
<label class="field" style="grid-auto-flow:column;justify-content:start;align-items:center;gap:10px"><input type="checkbox" name="marketingConsent" style="width:auto"><span>Send me offers and news from ${escapeHtml(brandName)}. You can stop any time by replying STOP.</span></label>
${HONEYPOT}
<button class="btn btn-amber" type="submit">Join the plan</button>
<p data-status role="status" class="form-status"></p>
${PRIVACY_NOTE}
</form>
<div data-confirm hidden>
<h2 data-heading>Confirm your number on WhatsApp</h2>
<div data-waiting>
<p class="section-lead">Send us the message that is typed for you, from the number you gave. This page then carries on by itself.</p>
<a class="btn" data-open target="_blank" rel="noopener">Open WhatsApp</a>
<p class="form-note">The message: <b data-message></b></p>
<div class="confirm-qr"><div data-qr></div><p class="form-note">On a computer? Scan this with your phone's camera.</p></div>
<button class="link-btn" type="button" data-text>Text me my link instead</button>
</div>
<button class="btn" type="button" data-again hidden>Send again</button>
<p data-confirm-status role="status" class="form-status"></p>
</div>
<script>(function(){
var PATH=${JSON.stringify(path)},PAGE=${JSON.stringify(`${appOrigin}${landlordFormPath('')}`)},KEY='handy-landlord-confirm';
var form=document.querySelector('form[data-landlord-offer]');if(!form)return;
function uuid(){if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();var b=new Uint8Array(16);crypto.getRandomValues(b);b[6]=b[6]&15|64;b[8]=b[8]&63|128;var h=Array.prototype.map.call(b,function(x){return('0'+x.toString(16)).slice(-2)}).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20)}
var from=(new URLSearchParams(location.search).get('from')||'').trim().toLowerCase();
if(!${LANDLORD_TAG_PATTERN}.test(from))from='';
function count(name){if(window.posthog&&posthog.capture)posthog.capture(name,{variant:'landlords',from:from||'none'})}
count('landlord_page_view');
var opened=Date.now(),sid=uuid(),status=form.querySelector('[data-status]'),button=form.querySelector('button[type=submit]');
function say(t,bad){status.textContent=t;status.className=bad?'form-status bad':'form-status'}
fetch(PATH,{headers:{accept:'application/json'}}).then(function(r){return r.ok?r.json():null}).then(function(d){
if(!d)return;var n=form.querySelector('[data-founding]');
if(d.foundingLeft===d.foundingTotal)return;
n.textContent=d.foundingLeft>0?d.foundingLeft+' of the first '+d.foundingTotal+' homes still get their first month free.':'The first '+d.foundingTotal+' homes have all joined, so the free first month is over.'}).catch(function(){});
function post(url,body){return fetch(url,{method:'POST',headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify(body)})}
var panel=document.querySelector('[data-confirm]'),part=function(name){return panel.querySelector('[data-'+name+']')},pending=null,timer,asking=false;
function note(t,bad){var n=part('confirm-status');n.textContent=t;n.className=bad?'form-status bad':'form-status'}
function forget(){pending=null;clearTimeout(timer);try{sessionStorage.removeItem(KEY)}catch(e){}}
function check(){clearTimeout(timer);if(!pending||asking)return;var asked=pending;asking=true;
post(PATH+'/confirmation',{token:asked.token}).then(function(r){if(!r.ok)throw new Error('check');return r.json()}).then(function(d){
asking=false;if(pending!==asked)return check();
if(d.state==='confirmed'){forget();part('waiting').hidden=true;note('Confirmed. Opening your homes...',false);return window.location.assign(PAGE+asked.token)}
if(d.state==='expired'){forget();part('waiting').hidden=true;part('again').hidden=false;return note('That code has run out. Send again for a new one.',false)}
timer=setTimeout(check,3000)}).catch(function(){asking=false;timer=setTimeout(check,3000)})}
function confirm(c){pending=c;try{sessionStorage.setItem(KEY,JSON.stringify(c))}catch(e){}
part('open').href=c.url;part('message').textContent=c.message;part('heading').textContent='Confirm your number on WhatsApp';part('waiting').hidden=false;part('again').hidden=true;part('text').disabled=false;note('',false);
form.hidden=true;panel.hidden=false;
document.dispatchEvent(new CustomEvent('handy:qr',{detail:{element:part('qr'),url:c.url}}));timer=setTimeout(check,3000)}
document.addEventListener('visibilitychange',function(){if(!document.hidden)check()});
document.addEventListener('DOMContentLoaded',function(){var c=null;try{c=JSON.parse(sessionStorage.getItem(KEY))}catch(e){}if(c&&c.token){confirm(c);check()}});
part('text').addEventListener('click',function(){if(!pending)return;var asked=pending;part('text').disabled=true;
post(PATH+'/text-link',{token:asked.token}).then(function(r){if(!r.ok)throw new Error('send');forget();part('waiting').hidden=true;part('heading').textContent='Check your texts';note('Your own page is on its way by text. We send one at most once an hour.',false)})
.catch(function(){part('text').disabled=false;note('That did not send. Please try again, or call us.',true)})});
part('again').addEventListener('click',function(){panel.hidden=true;form.hidden=false;form.removeAttribute('data-sent');button.disabled=false;say('',false);
var el=form.elements;if(el.name.value&&el.phone.value)form.requestSubmit()});
form.addEventListener('submit',function(ev){
ev.preventDefault();
var el=form.elements,name=el.name.value.trim(),phone=el.phone.value.trim(),homes=parseInt(el.homes.value,10);
if(!name)return say('Add your name.',true);
if(!phone)return say('Add your WhatsApp number.',true);
if(!(homes>=1&&homes<=500))return say('Say how many homes, from 1 to 500.',true);
var body={submissionId:sid,name:name,mobile:phone,kind:el.kind.value,homes:homes,callFirst:el.callFirst.checked,elapsedMs:Date.now()-opened};
if(el.marketingConsent.checked)body.marketingConsent=true;
if(el.hp.value)body.honeypot=el.hp.value;
if(from)body.from=from;
button.disabled=true;say('Sending...',false);
post(PATH,body)
.then(function(r){if(r.status===422)return r.json().then(function(j){var code=j&&j.error;throw new Error(code==='phone_invalid'?'phone':code==='held_by_team'?'team':'other')});if(!r.ok)throw new Error('send');return r.json()})
.then(function(j){count('landlord_form_sent');form.setAttribute('data-sent','1');if(j.confirm)return confirm(j.confirm);say(j.callFirst?'Thank you. We will call you before we text anything.':'Thank you. Your own page is on its way by text.',false)})
.catch(function(e){button.disabled=false;say(e.message==='phone'?'That does not look like a UK mobile number. Please check it.':e.message==='team'?'We cannot sign this number up here. Please call us.':'That did not send. Please try again, or call us.',true)})
})})();</script>`;
}

/** The closing band: the plan in a line and the founding offer's terms beside the form. Its form's look is `.offer-join` in the landing's stylesheet. */
function joinSection(): string {
  const { eyebrow, cta, founding } = landlordOffer.content;
  return `<section id="join" class="relative overflow-hidden bg-slate-900 px-4 lg:px-8 py-16 lg:py-24 scroll-mt-16 font-medium">
<div class="absolute top-0 right-0 w-1/2 h-full bg-amber-500/10 blur-[120px] rounded-full pointer-events-none"></div>
<div class="absolute bottom-0 left-0 w-1/2 h-full bg-blue-500/5 blur-[120px] rounded-full pointer-events-none"></div>
<div class="relative max-w-6xl mx-auto grid lg:grid-cols-2 gap-10 lg:gap-16 items-center">
<div class="text-center lg:text-left">
<p class="text-amber-400 font-bold uppercase tracking-[0.14em] text-xs md:text-sm mb-3">${escapeHtml(eyebrow)}</p>
<h2 class="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-4 [text-wrap:balance]">${escapeHtml(cta.headline)}</h2>
<p class="text-white/70 text-lg mb-8">${escapeHtml(cta.sub)}</p>
<div class="rounded-3xl border border-amber-400/40 bg-amber-400/10 p-6 lg:p-8 text-left">
<h3 class="text-amber-400 font-bold text-xl lg:text-2xl mb-3">${escapeHtml(founding.heading)}</h3>
${founding.paragraphs.map((text) => `<p class="text-white/80 mt-3">${escapeHtml(text)}</p>`).join('\n')}
</div>
</div>
<div class="offer-join bg-white rounded-3xl p-6 md:p-8 lg:p-10 shadow-2xl">
${landlordOfferForm()}
</div>
</div>
</section>`;
}

/** The offer page, which the old address /property-managers serves too, naming /landlords as its canonical. */
export async function renderLandlordOffer(): Promise<string> {
  const { css, scriptPaths, renderOffer } = await landingBundle();
  const { origin, appOrigin, businessId } = site();
  const { content } = landlordOffer;
  const config: OfferConfig = {
    ...sharedConfig(),
    // The page is for both cities; the name is read only in the team photos' descriptions.
    city: 'nottingham',
    cityName: 'Nottingham & Derby',
    services: [],
    offer: { content, countPath: landlordOfferPath(businessId), appOrigin },
  };
  const title = fillTokens(landlordOffer.title);
  const canonical = `${origin}/${landlordOffer.path}`;
  return `<!doctype html>
<html lang="en-GB">
${renderHead({
  title,
  metaDescription: landlordOffer.description,
  canonicalUrl: canonical,
  jsonLdBlocks: [
    {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: title,
      description: landlordOffer.description,
      url: canonical,
      isPartOf: { '@type': 'WebSite', name: BRAND_FACTS.name, url: origin },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: content.faq.items.map(({ q, a }) => ({
        '@type': 'Question',
        name: q,
        acceptedAnswer: { '@type': 'Answer', text: a },
      })),
    },
  ],
  style: css,
})}
<body>
    <div id="landing">${renderOffer(config)}</div>
${joinSection()}
    <footer class="bg-slate-800 text-white/40 text-sm text-center px-4 py-10 [&_a]:underline [&_button]:underline">
            <p class="mb-2">&copy; ${config.year} ${escapeHtml(config.brandName)}. All rights reserved.</p>
            <p><a href="/cancellation-policy">Cancellation &amp; Deposit Policy</a> &middot; <a href="/privacy">Privacy</a> &middot; <a href="${escapeHtml(appOrigin)}">${escapeHtml(content.cta.signIn)}</a></p>
${analyticsFooter()}
    </footer>
    <script type="application/json" id="landing-config">${jsonLd(config)}</script>
    <script src="${scriptPaths.offer}" defer></script>
</body>
</html>`;
}
