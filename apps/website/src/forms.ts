/**
 * The one script the website's forms share. A form marked `data-handy-form` posts JSON to the
 * business's existing form route on the same address (`/v1/forms/<business>/enquiry`), with its
 * hidden bot field and how long the form was open, as the app's own enquiry page does.
 *
 *   data-kind="enquiry"      the message is the textarea named `message`
 *   data-kind="application"  the message lists each field marked `data-label`, and the post says it
 *                            is a handyman's application, so it reaches Ben's queue
 */
import { formEnquiryPath } from '@handy-os/contracts';
import { site } from './config';

export function formsScript(): string {
  const path = formEnquiryPath(site().businessId);
  return `<script>(function(){
var POST=${JSON.stringify(path)};
function uuid(){if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();var b=new Uint8Array(16);crypto.getRandomValues(b);b[6]=b[6]&15|64;b[8]=b[8]&63|128;var h=Array.prototype.map.call(b,function(x){return('0'+x.toString(16)).slice(-2)}).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20)}
Array.prototype.forEach.call(document.querySelectorAll('form[data-handy-form]'),function(form){
var opened=Date.now(),sid=uuid(),status=form.querySelector('[data-status]'),button=form.querySelector('button[type=submit]');
function say(text,bad){status.textContent=text;status.className=bad?'form-status bad':'form-status'}
function val(name){var el=form.elements[name];return el&&el.value?el.value.trim():''}
form.addEventListener('submit',function(ev){
ev.preventDefault();
var kind=form.getAttribute('data-kind'),phone=val('phone'),email=val('email'),message=val('message');
if(kind==='application'){message=['Handyman application']
.concat(Array.prototype.map.call(form.querySelectorAll('[data-label]'),function(el){var v=(el.value||'').trim();return v?el.getAttribute('data-label')+': '+v:''}).filter(Boolean)).join('\\n')}
if(!phone&&!email)return say('Add a phone number or an email address, so we can reply.',true);
if(kind==='enquiry'&&!message)return say('Tell us what the work is.',true);
var body={submissionId:sid,message:message,elapsedMs:Date.now()-opened};
if(val('name'))body.name=val('name');if(phone)body.phone=phone;if(email)body.email=email;
if(val('postcode'))body.postcode=val('postcode');
if(val('hp'))body.honeypot=val('hp');
if(kind==='application')body.kind='application';
button.disabled=true;say('Sending...',false);
fetch(POST,{method:'POST',headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify(body)})
.then(function(r){if(!r.ok)throw new Error(String(r.status));form.setAttribute('data-sent','1');
say(kind==='application'?'Thank you. We have your application and will be in touch.':phone?'We have it. We will reply on WhatsApp, and if we cannot reach you there someone will be in touch.':'We have it. We will reply by email.',false);form.reset()})
.catch(function(){button.disabled=false;say('That did not send. Please try again, or message us on WhatsApp.',true)})
})})})();</script>`;
}
