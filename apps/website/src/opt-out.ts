/** How a page and the counting script tell that a visitor must not be counted. Nothing here touches the site's configuration, so the browser bundle can hold it. */

/** The visitor's choice to stop being counted, kept in one place: a cookie of this name on the website. */
export const OPT_OUT_KEY = 'hs_visits_off';

// Each reading is tried on its own, so one the browser refuses never hides another.
const attempt = (reading: string) => `t(function(){return ${reading}})`;
const CHOSEN = attempt(`document.cookie.indexOf(${JSON.stringify(`${OPT_OUT_KEY}=1`)})>-1`);
const SIGNALS = [
  attempt('navigator.globalPrivacyControl===true'),
  attempt("navigator.doNotTrack==='1'"),
  attempt("window.doNotTrack==='1'"),
];
const wrap = (readings: string[]) =>
  `(function(){function t(f){try{return f()}catch(e){return false}}return ${readings.join('||')}})()`;

/** The visitor's own choice, without the browser signals: what the switch shows. */
export const CHOSEN_OUT_JS = wrap([CHOSEN]);
/** The browser's own signals: Global Privacy Control or Do Not Track. */
export const SIGNAL_JS = wrap(SIGNALS);
/** An expression for a page script: the visitor must not be counted. */
export const OPTED_OUT_JS = wrap([CHOSEN, ...SIGNALS]);
