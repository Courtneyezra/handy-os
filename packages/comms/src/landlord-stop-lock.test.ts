/**
 * A STOP and the landlord's number confirmation arriving together (review of the consent capture,
 * rule O6): both take the person's lock before the landlord's row, so neither waits on the other for
 * ever, and the STOP wins whichever commits first. Two sessions on a real PostgreSQL; the STOP holds
 * the person's lock first, so a confirmation that took the landlord's row before the person would wait
 * on the STOP while the STOP waited on it. Everyone is invented, on Ofcom's drama numbers.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, and } from 'drizzle-orm';
import { partyActor, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import {
  addLandlord,
  confirmLandlordCode,
  hasMarketingConsent,
  recordOptOut,
  startLandlordConfirmation,
} from '@handy-os/identity';

const NOW = new Date('2026-10-06T12:00:00Z');
/** Longest the test waits for the confirmation to queue behind the STOP's lock. */
const LOCK_WAIT_MS = 10_000;

let pg: RealPostgres;
let business: SeededBusiness;
beforeAll(async () => {
  pg = await realPostgres('landlord_stop_lock');
  business = (await seedTestBusinesses(pg.db)).first;
}, 120_000);
afterAll(async () => {
  if (pg) await pg.close();
});

it('finishes both a STOP and the number confirmation that meet on the person, leaving no tick', async () => {
  const phone = '+447700900821';
  const by = systemActor('test');
  const { partyId, code, identifierId } = await withBusiness(pg.db, business, async (scope) => {
    const landlord = await addLandlord(scope, {
      by,
      createdFrom: 'web_form',
      name: 'Sam Example',
      phone,
      kind: 'landlord',
    });
    const [identifier] = await scope.tx
      .select({ id: schema.partyIdentifiers.id })
      .from(schema.partyIdentifiers)
      .where(
        and(
          eq(schema.partyIdentifiers.businessId, scope.businessId),
          eq(schema.partyIdentifiers.partyId, landlord.partyId),
        ),
      );
    const started = await startLandlordConfirmation(scope, {
      landlordId: landlord.landlordId,
      by,
      now: NOW,
      marketingConsentIdentifierId: identifier!.id,
    });
    return { partyId: landlord.partyId, code: started.code, identifierId: identifier!.id };
  });

  let stopHolds = () => {};
  let stopGoes = () => {};
  const holding = new Promise<void>((resolve) => (stopHolds = resolve));
  const go = new Promise<void>((resolve) => (stopGoes = resolve));
  const stopping = withBusiness(pg.db, business, async (scope) => {
    await scope.tx
      .select({ id: schema.parties.id })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, partyId)))
      .for('update');
    stopHolds();
    await go;
    await recordOptOut(scope, {
      identifierId,
      partyId,
      scope: 'marketing',
      channel: 'whatsapp',
      by: partyActor(partyId),
    });
  });
  const stopped = stopping.catch((error: unknown) => error);
  try {
    await Promise.race([holding, stopped]);
    const confirming = withBusiness(pg.db, business, (scope) =>
      confirmLandlordCode(scope, { partyId, code, by, now: NOW, identifierId }),
    );
    const confirmed = confirming.catch((error: unknown) => error);

    // The confirmation reaches the lock the STOP holds; only then does the STOP go on.
    const deadline = Date.now() + LOCK_WAIT_MS;
    let queued = false;
    while (!queued && Date.now() < deadline) {
      const [waiting] = await pg.admin<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`,
      );
      queued = waiting!.n > 0;
      if (!queued) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    stopGoes();
    expect(queued).toBe(true);
    expect(await stopped).toBeUndefined();
    expect(await confirmed).toMatchObject({ partyId });
  } finally {
    // Both sessions end however the test goes.
    stopGoes();
    await Promise.allSettled([stopping]);
  }

  expect(await withBusiness(pg.db, business, (scope) => hasMarketingConsent(scope, partyId))).toBe(false);
  expect(
    await pg.admin(`select id from consents where business_id = $1 and kind = 'consent'`, [
      business.businessId,
    ]),
  ).toEqual([]);
}, 120_000);
