/** The counting script the pages load when the visitor is not out: the pinned library, started with the page's key. */
import posthog from 'posthog-js/dist/module.no-external';
import { start } from './visits';

const given = (window as { hsVisits?: { key: string; host: string } }).hsVisits;
if (given) start(posthog, given.key, given.host);
