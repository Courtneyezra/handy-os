import { QUOTE_LINK_KEY_SUFFIXES } from '@handy-os/contracts';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/**
 * `column` is the recorded key of a quote link send for the version `versionId` names: any of the
 * keys in QUOTE_LINK_KEY_SUFFIXES, first try or retry, session text, template, text or email.
 */
export const quoteLinkKeyIn = (column: SQLWrapper, versionId: SQL): SQL =>
  sql`${column} in (${sql.join(
    QUOTE_LINK_KEY_SUFFIXES.map(
      (suffix) => sql`'turn.recorded:send:quote.link:' || ${versionId} || ${suffix}::text`,
    ),
    sql`, `,
  )})`;
