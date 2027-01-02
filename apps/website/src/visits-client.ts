/// <reference lib="dom" />
/** The counting script the pages load when the visitor is not out: one page view for the page opened. */
import { count } from './visits';

const given = (window as { hsVisits?: { key: string; host: string } }).hsVisits;
if (given) count(given.key, given.host);
