/**
 * The playground's New household (HAO-1855, part playground-property-chats): an invented landlord with
 * three homes and the people who write from them, described as the `setup.property` a golden
 * conversation uses, so `buildHousehold` (../conversations/household.ts) puts it on record.
 */
import type { PropertySetup } from '../conversations/scenario';

/** Who a number writes as in the playground's Write as switch. */
export interface BenchWriter {
  phone: string;
  role: 'landlord' | 'tenant';
  label: string;
  /** The home a tenant rents; null for the landlord. */
  home: string | null;
}

/**
 * Three homes: let and on the plan with a saved card; let and off the plan; the landlord's own with no
 * tenant. `n` numbers the household (its addresses and labels differ); `phone` hands out the next
 * invented number, so no household shares one with another. All names and addresses are invented.
 */
export function benchHousehold(
  n: number,
  phone: () => string,
): { setup: PropertySetup; writers: BenchWriter[] } {
  const landlord = { name: `Robin Example ${n}`, phone: phone(), email: `robin${n}@example.invalid` };
  const planTenant = { name: `Maya Example ${n}`, phone: phone() };
  const offPlanTenant = { name: `Sam Example ${n}`, phone: phone() };
  const planHome = `${n}0 Test Road, Beeston, NG9 2AB`;
  const offPlanHome = `${n}1 Test Road, Beeston, NG9 2AB`;
  const ownHome = `${n}2 Test Road, Beeston, NG9 2AB`;
  return {
    setup: {
      landlord,
      homes: [
        { address: planHome, tenant: planTenant, on_plan: true },
        { address: offPlanHome, tenant: offPlanTenant, on_plan: false },
        { address: ownHome, on_plan: false },
      ],
      handyman: { skills: ['door_fitting', 'plumbing'] },
    },
    writers: [
      { phone: landlord.phone, role: 'landlord', label: `Landlord ${landlord.name}`, home: null },
      { phone: planTenant.phone, role: 'tenant', label: `Tenant ${planTenant.name}`, home: planHome },
      {
        phone: offPlanTenant.phone,
        role: 'tenant',
        label: `Tenant ${offPlanTenant.name}`,
        home: offPlanHome,
      },
    ],
  };
}

/** One number in the Write as switch: who it writes as, and how many messages Handy has sent it. */
export interface BenchParty {
  phone: string;
  role: 'customer' | 'landlord' | 'tenant';
  label: string;
  home: string | null;
  /** Messages Handy has sent this number; the page counts what it has not shown yet. */
  sent: number;
}

/** Every number that can write, each with what Handy sent it: a party's thread holds only its own. */
export function partiesOf(
  customers: string[],
  writers: BenchWriter[],
  outbound: { to: string }[],
): BenchParty[] {
  const sentTo = (phone: string) =>
    outbound.filter((m) => m.to === phone || m.to === `whatsapp:${phone}`).length;
  return [
    ...customers.map((phone, i) => ({
      phone,
      role: 'customer' as const,
      label: `Customer ${i + 1}`,
      home: null,
    })),
    ...writers,
  ].map((w) => ({ ...w, sent: sentTo(w.phone) }));
}

/** One party's thread: what it wrote and what Handy sent its number, oldest first. Another party's thread never holds these. */
export function threadOf<I extends { phone: string; at: string }, O extends { to: string; at: string }>(
  phone: string,
  inbound: I[],
  outbound: O[],
): ((I & { from: 'customer' }) | (O & { from: 'handy' }))[] {
  return [
    ...inbound.filter((m) => m.phone === phone).map((m) => ({ ...m, from: 'customer' as const })),
    ...outbound
      .filter((m) => m.to === `whatsapp:${phone}` || m.to === phone)
      .map((m) => ({ ...m, from: 'handy' as const })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}
