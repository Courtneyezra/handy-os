/**
 * A landlord with three homes, for the landlord's signed-in page journey: invented people on Ofcom's
 * drama numbers, written through the same services the desk uses. No model is called.
 */
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';

const BY = systemActor('e2e-landlord-fixtures');

export async function seedLandlordFixtures(db: Database, business: SeededBusiness, now: Date) {
  return withBusiness(db, business, async (scope) => {
    const writing = { by: BY, createdFrom: 'staff' as const, at: now };
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Priya Shah',
      phone: '07700 900810',
      kind: 'landlord',
    });
    const home = (address: string, tenants: { name: string; phone: string }[]) =>
      addHome(scope, { ...writing, landlordId: landlord.landlordId, address, tenants });
    const elm = await home('14 Elm Road, Nottingham, NG5 1AA', [
      { name: 'Maya Example', phone: '07700 900811' },
    ]);
    const oak = await home('3 Oak Street, Nottingham, NG5 1AB', [
      { name: 'Tom Example', phone: '07700 900812' },
    ]);
    const ash = await home('8 Ash Close, Nottingham, NG5 1AD', []);
    return { ...landlord, elm: elm.propertyId, oak: oak.propertyId, ash: ash.propertyId };
  });
}
