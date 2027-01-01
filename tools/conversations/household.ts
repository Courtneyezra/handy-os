/**
 * Puts a Handy Property household on record through the services the product uses: the one builder
 * behind a golden conversation's `setup.property` and the playground's New household
 * (HAO-1855, parts playground-property-setup and playground-property-chats).
 */
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import type { SeededBusiness, TestDatabase } from '@handy-os/db/testing';
import { addHome, addIdentifier, addLandlord, partyForTypedPhone } from '@handy-os/identity';
import type { createFakePaymentProvider } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { vetHandyman } from '@handy-os/orchestration';
import type { PropertySetup } from './scenario';

export interface HouseholdDeps {
  db: TestDatabase['db'];
  admin: TestDatabase['admin'];
  business: SeededBusiness;
  payments: ReturnType<typeof createFakePaymentProvider>;
  now: () => Date;
}

/**
 * The landlord, their homes and tenants, and the vetted handyman; a home on the plan is joined by a
 * landlord who has saved a card on the fake provider. Returns the line a run's notes keep.
 */
export async function buildHousehold(deps: HouseholdDeps, household: PropertySetup): Promise<string> {
  const { db, business, payments, now } = deps;
  const by = systemActor('conversations-setup');
  const staff = { by, createdFrom: 'staff' as const };
  const homes: { propertyId: string; address: string; onPlan: boolean }[] = [];
  const landlord = await withBusiness(db, business, async (scope) => {
    await vetHandyman(
      scope,
      {
        partyId: business.parties.contractor,
        approved: true,
        insuredUntil: `${now().getUTCFullYear() + 1}-12-31`,
        by,
      },
      now(),
    );
    const added = await addLandlord(scope, {
      ...staff,
      name: household.landlord.name,
      phone: household.landlord.phone,
      kind: 'landlord',
    });
    if (household.landlord.email)
      await addIdentifier(scope, {
        partyId: added.partyId,
        address: { kind: 'email', value: household.landlord.email },
        source: 'conversations-setup',
        by,
      });
    for (const home of household.homes) {
      const { propertyId } = await addHome(scope, {
        ...staff,
        landlordId: added.landlordId,
        address: home.address,
        tenants: home.tenant ? [home.tenant] : [],
      });
      if (home.tenant) await partyForTypedPhone(scope, { ...staff, ...home.tenant });
      homes.push({ propertyId, address: home.address, onPlan: home.on_plan });
    }
    return added;
  });
  const onPlan = homes.filter((h) => h.onPlan);
  if (onPlan.length)
    await joinedPlan(db, business, {
      landlordId: landlord.landlordId,
      propertyIds: onPlan.map((h) => h.propertyId),
      at: now(),
      provider: payments,
    });
  // The household's own events are setup, not a customer's action.
  await deps.admin(
    "update event_outbox set status='delivered', delivered_at=now() where business_id=$1 and status='pending'",
    [business.businessId],
  );
  return `property: landlord with ${homes.length} home${homes.length === 1 ? '' : 's'}, ${onPlan.length} on the plan with a saved card`;
}
