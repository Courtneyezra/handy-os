/** How a page and the counting script tell that a visitor must not be counted. Nothing here touches the site's configuration, so the browser bundle can hold it. */

/** The visitor's choice to stop being counted, kept in one place: a cookie of this name on the website. */
export const OPT_OUT_KEY = 'hs_visits_off';
/** The tab's visit number, kept in session storage; a visitor who stops has it removed. */
export const VISIT_KEY = 'hs_visit_id';
/** A year, as the cookie's lifetime: a return visit stays out. */
export const OPT_OUT_SECONDS = 31_536_000;
/** What the cookie is set with, whichever script sets it. */
export const OPT_OUT_ATTRIBUTES = '; Path=/; SameSite=Lax; Secure';

// Each reading is tried on its own, so one the browser refuses never hides another.
const attempt = (reading: string) => `t(function(){return ${reading}})`;
const CHOSEN = attempt(`document.cookie.indexOf(${JSON.stringify(`${OPT_OUT_KEY}=1`)})>-1`);
/** The old website kept this choice in local storage under the same name; a visitor who chose it stays out. */
const LEGACY = attempt(`localStorage.getItem(${JSON.stringify(OPT_OUT_KEY)})==='1'`);
const SIGNALS = [
  attempt('navigator.globalPrivacyControl===true'),
  attempt("navigator.doNotTrack==='1'"),
  attempt("window.doNotTrack==='1'"),
];
const wrap = (readings: string[]) =>
  `(function(){function t(f){try{return f()}catch(e){return false}}return ${readings.join('||')}})()`;

/** The visitor's own choice, without the browser signals: what the switch shows. */
export const CHOSEN_OUT_JS = wrap([CHOSEN, LEGACY]);
/** The browser's own signals: Global Privacy Control or Do Not Track. */
export const SIGNAL_JS = wrap(SIGNALS);
/** An expression for a page script: the visitor must not be counted. */
export const OPTED_OUT_JS = wrap([CHOSEN, LEGACY, ...SIGNALS]);
/**
 * A statement for the page head, before the reading above: a choice kept by the old website is written as
 * the cookie, and the old copy goes only once the cookie is there, so one store holds the choice.
 */
export const MOVE_LEGACY_JS =
  `try{if(localStorage.getItem(${JSON.stringify(OPT_OUT_KEY)})==='1'){` +
  `document.cookie=${JSON.stringify(`${OPT_OUT_KEY}=1; Max-Age=${OPT_OUT_SECONDS}${OPT_OUT_ATTRIBUTES}`)};` +
  `if(document.cookie.indexOf(${JSON.stringify(`${OPT_OUT_KEY}=1`)})>-1)localStorage.removeItem(${JSON.stringify(OPT_OUT_KEY)})}}catch(e){}`;
