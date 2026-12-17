/**
 * A landlord's join message is a turn like any other, so it opens their WhatsApp window, but it is
 * answered by its own work and the desk never reads it. Whatever asks whether somebody has written
 * since, or still waits on the desk, leaves it out: nothing would ever mark it handled.
 */
import { sql, type SQL } from 'drizzle-orm';
import { events, turns } from './schema';

/** For a query over `turns`: every turn but a join message. */
export const notLandlordJoin: SQL = sql`not exists (
  select 1 from ${events}
  where ${events.businessId} = ${turns.businessId}
    and ${events.subjectTable} = 'turns'
    and ${events.subjectId} = ${turns.id}
    and ${events.type} = 'turn.recorded'
    and ${events.payload}->>'landlordJoin' = 'true'
)`;
