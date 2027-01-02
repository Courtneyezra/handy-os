/**
 * Visit counting: page views only, into PostHog Cloud EU, on the public website alone.
 *
 * No banner. The footer and the privacy page say what is counted and offer an opt-out, which the
 * page honours before anything loads: a visitor who chose it, or whose browser sends the Global
 * Privacy Control or Do Not Track signal, loads nothing. The counting script is the site's own, served
 * from its own address (`visits.ts` says what it sends); no PostHog library is loaded, and the project
 * key comes from the deployment, never from page code.
 */
import { site } from './config';
import {
  CHOSEN_OUT_JS,
  MOVE_LEGACY_JS,
  OPTED_OUT_JS,
  OPT_OUT_ATTRIBUTES,
  OPT_OUT_KEY,
  OPT_OUT_SECONDS,
  VISIT_KEY,
  SIGNAL_JS,
} from './opt-out';

/** Where the counting script is served; the build gives the hashed address its file has. */
declare const __HS_VISITS_PATH__: string | undefined;
let scriptPath = typeof __HS_VISITS_PATH__ === 'string' ? __HS_VISITS_PATH__ : '/assets/visits.js';
export function useVisitsScript(path: string): void {
  scriptPath = path;
}

export { OPTED_OUT_JS, OPT_OUT_KEY, CHOSEN_OUT_JS, SIGNAL_JS };

/** The script in the page's head: loads the counter unless the visitor is out, or nothing with no key. */
export function analyticsHead(): string {
  const { indexable, posthogKey, posthogHost } = site();
  // Visits are counted on the live site only: a staging build loads nothing, whatever key it was given.
  if (!posthogKey || !indexable) return '';
  const given = JSON.stringify({ key: posthogKey, host: posthogHost });
  return (
    `    <script>(function(){${MOVE_LEGACY_JS}if(${OPTED_OUT_JS})return;window.hsVisits=${given};` +
    `var s=document.createElement('script');s.src=${JSON.stringify(scriptPath)};s.async=true;document.head.appendChild(s)})();</script>`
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
  const attributes = JSON.stringify(OPT_OUT_ATTRIBUTES);
  return (
    analyticsNote() +
    `
            <script>(function(){var k=${key},a=${attributes};` +
    `function off(){return ${CHOSEN_OUT_JS}}` +
    `function set(on){try{document.cookie=on?k+'=1; Max-Age=${OPT_OUT_SECONDS}'+a:k+'=; Max-Age=0'+a}catch(e){}try{if(on)localStorage.setItem(k,'1');else localStorage.removeItem(k)}catch(e){}if(on)try{sessionStorage.removeItem(${JSON.stringify(VISIT_KEY)})}catch(e){}}` +
    `var bs=document.querySelectorAll('.visit-toggle'),sig=${SIGNAL_JS};` +
    // What the switch says is what happens: a browser signal counts nothing whatever the cookie says.
    `function show(){for(var i=0;i<bs.length;i++){bs[i].disabled=sig;bs[i].textContent=sig?'Your browser setting is stopping counting':off()?'Count my visits again':'Stop counting my visits'}}show();` +
    `for(var i=0;i<bs.length;i++)bs[i].addEventListener('click',function(){set(!off());show()})})();</script>`
  );
}
