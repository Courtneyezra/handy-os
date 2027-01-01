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

/**
 * The visitor's choice to stop being counted, kept in one place: a cookie of this name on the website.
 * PostHog holds no opt-out state of its own; each event checks the cookie as it leaves.
 */
export const OPT_OUT_KEY = 'hs_visits_off';

/** The visitor's own choice, without the browser signals: what the footer's switch shows. */
const CHOSEN_OUT_JS = `document.cookie.indexOf(${JSON.stringify(`${OPT_OUT_KEY}=1`)})>-1`;

/**
 * The browser-side test that a visitor must not be counted: their choice (the cookie), Global
 * Privacy Control or Do Not Track. An expression for a script in a page, run inside a `try`.
 */
export const OPTED_OUT_JS = `${CHOSEN_OUT_JS}||navigator.globalPrivacyControl===true||navigator.doNotTrack==='1'||window.doNotTrack==='1'`;

/**
 * PostHog's settings. Only the capture of page views, page leaves and clicks is on: the library's
 * feature-flag and remote-config requests, surveys, recordings, heatmaps and error capture are off, so
 * nothing but the events themselves leaves the page.
 */
export function posthogSettings(host: string) {
  return {
    api_host: host,
    person_profiles: 'identified_only',
    capture_pageview: true,
    capture_pageleave: true,
    autocapture: true,
    advanced_disable_flags: true,
    disable_surveys: true,
    disable_session_recording: true,
    enable_heatmaps: false,
    capture_exceptions: false,
  } as const;
}

/** The script in the page's head, or nothing while no project key is set. */
export function analyticsHead(): string {
  const { indexable, posthogKey, posthogHost } = site();
  // Visits are counted on the live site only: a staging build never loads PostHog, whatever key it was given.
  if (!posthogKey || !indexable) return '';
  const config = JSON.stringify(posthogSettings(posthogHost));
  const key = JSON.stringify(posthogKey);
  return (
    `    <script>(function(){var off=false;try{off=${OPTED_OUT_JS}}catch(e){}` +
    `if(off)return;${SNIPPET}var cfg=${config};` +
    // The version of a tested page rides every event (the first pageview too), so visits are counted per version.
    `cfg.before_send=function(e){var m=document.querySelector('meta[name="hs-page-version"]'),v=m&&m.getAttribute('content');` +
    `if(v&&e&&e.properties)e.properties.page_test_version=v;` +
    // A choice made after the page loaded stops the next event.
    `try{if(${CHOSEN_OUT_JS})return null}catch(x){}` +
    // An address goes without its query and fragment, wherever the library puts one (`$current_url`, `$session_entry_url`, a referrer).
    `function clean(o){for(var k in o){var v=o[k];if(typeof v==='string'&&/(url|pathname|referrer)$/.test(k))o[k]=v.split('#')[0].split('?')[0];else if(v&&typeof v==='object'&&!Array.isArray(v))clean(v)}}` +
    `if(e&&e.properties)clean(e.properties);return e};` +
    `posthog.init(${key},cfg)})();</script>`
  );
}

/** The statement and the opt-out switch. The page's one script (`analyticsFooter`) brings every switch on the page to life. */
export function analyticsNote(): string {
  if (!site().posthogKey || !site().indexable) return '';
  return (
    '            <p class="futil visit-note">We count visits to this site, without recording your screen, to see which pages help. ' +
    '<a href="/privacy#counting">What is counted</a> &middot; <button type="button" class="linkbtn visit-toggle">Stop counting my visits</button></p>'
  );
}

/**
 * The footer's statement and the one script behind every switch on the page. The state is the cookie on
 * this website; PostHog holds no opt-out state of its own, so each event checks the cookie as it leaves.
 */
export function analyticsFooter(): string {
  if (!site().posthogKey || !site().indexable) return '';
  const key = JSON.stringify(OPT_OUT_KEY);
  const attributes = JSON.stringify('; Path=/; SameSite=Lax; Secure');
  return (
    analyticsNote() +
    `
            <script>(function(){var k=${key},a=${attributes};` +
    `function off(){try{return ${CHOSEN_OUT_JS}}catch(e){return false}}` +
    `function set(on){try{document.cookie=on?k+'=1; Max-Age=31536000'+a:k+'=; Max-Age=0'+a}catch(e){}}` +
    `var bs=document.querySelectorAll('.visit-toggle');` +
    `function show(){for(var i=0;i<bs.length;i++)bs[i].textContent=off()?'Count my visits again':'Stop counting my visits'}show();` +
    `for(var i=0;i<bs.length;i++)bs[i].addEventListener('click',function(){set(!off());show()})})();</script>`
  );
}
