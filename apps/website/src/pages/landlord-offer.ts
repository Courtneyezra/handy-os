/**
 * The landlord offer's join form. It posts a name, a mobile, how many homes and whether the person
 * lets or manages to the offer route, which makes the landlord, texts their own link and lists them
 * on Ben's Landlords page. The count of founding homes left is read from the same route when the
 * page opens; until it answers, the page says only what the offer is.
 */
import { FOUNDING_OFFER, landlordOfferPath } from '@handy-os/contracts';
import { site } from '../config';
import { escapeHtml } from '../html';
import { field, HONEYPOT, PRIVACY_NOTE } from './forms';

export function landlordOfferForm(): string {
  const path = landlordOfferPath(site().businessId);
  const kind = field(
    'You are a',
    '<select name="kind"><option value="landlord">Landlord</option><option value="manager">Letting agent or manager</option></select>',
  );
  return `<section class="block soft" id="join"><div class="container">
<form class="enquiry" data-landlord-offer aria-label="Join the landlord plan" novalidate>
<h2>Join in two minutes</h2>
<p class="section-lead">Tell us who you are. We text you your own page, where you add your homes and tenants. Nothing is charged on this form.</p>
<p class="form-status" data-founding role="status">${escapeHtml(`The first ${FOUNDING_OFFER.homes} homes get their first month free.`)}</p>
<div class="form-grid">
${field('Your name', '<input name="name" autocomplete="name" maxlength="120" required>')}
${field('Mobile number', '<input name="phone" type="tel" autocomplete="tel" maxlength="40" required>')}
${field('How many homes?', '<input name="homes" type="number" inputmode="numeric" min="1" max="500" value="1" required>')}
${kind}
</div>
<label class="field" style="grid-auto-flow:column;justify-content:start;align-items:center;gap:10px"><input type="checkbox" name="callFirst" style="width:auto"><span>Call me first, before you text me anything</span></label>
${HONEYPOT}
<button class="btn btn-amber" type="submit">Join the plan</button>
<p data-status role="status" class="form-status"></p>
${PRIVACY_NOTE}
</form>
<script>(function(){
var PATH=${JSON.stringify(path)};
var form=document.querySelector('form[data-landlord-offer]');if(!form)return;
function uuid(){if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();var b=new Uint8Array(16);crypto.getRandomValues(b);b[6]=b[6]&15|64;b[8]=b[8]&63|128;var h=Array.prototype.map.call(b,function(x){return('0'+x.toString(16)).slice(-2)}).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20)}
var opened=Date.now(),sid=uuid(),status=form.querySelector('[data-status]'),button=form.querySelector('button[type=submit]');
function say(t,bad){status.textContent=t;status.className=bad?'form-status bad':'form-status'}
fetch(PATH,{headers:{accept:'application/json'}}).then(function(r){return r.ok?r.json():null}).then(function(d){
if(!d)return;var n=form.querySelector('[data-founding]');
if(d.foundingLeft===d.foundingTotal)return;
n.textContent=d.foundingLeft>0?d.foundingLeft+' of the first '+d.foundingTotal+' homes still get their first month free.':'The first '+d.foundingTotal+' homes have all joined, so the free first month is over.'}).catch(function(){});
form.addEventListener('submit',function(ev){
ev.preventDefault();
var el=form.elements,name=el.name.value.trim(),phone=el.phone.value.trim(),homes=parseInt(el.homes.value,10);
if(!name)return say('Add your name.',true);
if(!phone)return say('Add your mobile number.',true);
if(!(homes>=1&&homes<=500))return say('Say how many homes, from 1 to 500.',true);
var body={submissionId:sid,name:name,mobile:phone,kind:el.kind.value,homes:homes,callFirst:el.callFirst.checked,elapsedMs:Date.now()-opened};
if(el.hp.value)body.honeypot=el.hp.value;
button.disabled=true;say('Sending...',false);
fetch(PATH,{method:'POST',headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify(body)})
.then(function(r){if(r.status===422)return r.json().then(function(j){throw new Error(j&&j.error==='phone_invalid'?'phone':'other')});if(!r.ok)throw new Error('send');return r.json()})
.then(function(j){form.setAttribute('data-sent','1');say(j.callFirst?'Thank you. We will call you before we text anything.':'Thank you. Your own page is on its way by text.',false)})
.catch(function(e){button.disabled=false;say(e.message==='phone'?'That does not look like a UK mobile number. Please check it.':'That did not send. Please try again, or call us.',true)})
})})();</script>
</div></section>`;
}
