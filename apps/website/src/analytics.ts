/**
 * Visit counting: PostHog on every page from the first visit, in the project the old site used.
 *
 * No banner. The footer and the privacy page say what is counted and offer an opt-out, which the
 * page honours before PostHog loads at all: a visitor who chose it, or whose browser sends the Global
 * Privacy Control or Do Not Track signal, loads nothing. Screen recordings stay off (they need the
 * visitor's agreement, which the website never asks for), and the project key comes from the
 * deployment, never from page code.
 */
import { site } from './config';

/** The stub PostHog's own snippet installs; it fetches the library from PostHog's asset host. */
const SNIPPET =
  '!function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o="init capture register register_once unregister identify reset opt_in_capturing opt_out_capturing has_opted_out_capturing set_config".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);';

/** The key the visitor chose to stop being counted under, in this browser only. */
export const OPT_OUT_KEY = 'hs_visits_off';

/** The script in the page's head, or nothing while no project key is set. */
export function analyticsHead(): string {
  const { indexable, posthogKey, posthogHost } = site();
  // Visits are counted on the live site only: a staging build never loads PostHog, whatever key it was given.
  if (!posthogKey || !indexable) return '';
  const config = JSON.stringify({
    api_host: posthogHost,
    person_profiles: 'identified_only',
    capture_pageview: true,
    capture_pageleave: true,
    autocapture: true,
    disable_session_recording: true,
    enable_heatmaps: false,
  });
  const key = JSON.stringify(posthogKey);
  return (
    `    <script>(function(){var off=false;try{off=localStorage.getItem(${JSON.stringify(OPT_OUT_KEY)})==='1'` +
    `||navigator.globalPrivacyControl===true||navigator.doNotTrack==='1'||window.doNotTrack==='1'}catch(e){}` +
    `if(off)return;${SNIPPET}var cfg=${config};` +
    // The version of a tested page rides every event (the first pageview too), so visits are counted per version.
    `cfg.before_send=function(e){var m=document.querySelector('meta[name="hs-page-version"]'),v=m&&m.getAttribute('content');` +
    `if(v&&e&&e.properties)e.properties.page_test_version=v;return e};` +
    `posthog.init(${key},cfg)})();</script>`
  );
}

/** The footer's statement and the opt-out switch. */
export function analyticsFooter(): string {
  if (!site().posthogKey || !site().indexable) return '';
  const key = JSON.stringify(OPT_OUT_KEY);
  return (
    '            <p class="futil" id="visit-note">We count visits to this site, without recording your screen, to see which pages help. ' +
    `<a href="/privacy">What is counted</a> &middot; <button type="button" id="visit-toggle" class="linkbtn">Stop counting my visits</button></p>
            <script>(function(){var b=document.getElementById('visit-toggle');if(!b)return;var k=${key};` +
    `function off(){try{return localStorage.getItem(k)==='1'}catch(e){return false}}` +
    `function show(){b.textContent=off()?'Count my visits again':'Stop counting my visits'}show();` +
    `b.addEventListener('click',function(){try{if(off()){localStorage.removeItem(k)}else{localStorage.setItem(k,'1');if(window.posthog&&posthog.opt_out_capturing)posthog.opt_out_capturing()}}catch(e){}show()})})();</script>`
  );
}
