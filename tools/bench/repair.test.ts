/**
 * The playground's property repair (HAO-1855, part playground-property-flow): the links a party was sent
 * read as pages, and Play whole repair runs the plan card's ten steps in order and stops at the first that
 * fails, naming it (acceptance 1 and 4). The server test plays them on a running bench.
 */
import { describe, expect, it } from 'vitest';
import type { BenchWriter } from './household';
import { landlordPages, linksIn, loginOf, playRepair, REPAIR_STEPS, type RepairDeps } from './repair';

const ORIGIN = 'http://127.0.0.1:4396';
const PICK = `${ORIGIN}/pick-a-day/${'a'.repeat(38)}`;
const RECAP = `${ORIGIN}/landlord-recap/${'b'.repeat(44)}`;
const PRICE = `${ORIGIN}/q/${'c'.repeat(38)}`;

describe('the links a message carries', () => {
  it('reads the price link as the quote page, and the day pick and the recap as the pages at their own addresses', () => {
    const body = `Here is the fixed price to approve: ${PRICE}. Also ${PICK} and ${RECAP}`;
    expect(linksIn(body).map(({ kind, page }) => ({ kind, page }))).toEqual([
      { kind: 'price', page: `/quote/${'c'.repeat(38)}` },
      { kind: 'days', page: `/pick-a-day/${'a'.repeat(38)}` },
      { kind: 'recap', page: `/landlord-recap/${'b'.repeat(44)}` },
    ]);
  });

  it("opens no address that is not one of the desk's pages, whatever host it names", () => {
    expect(linksIn('See https://example.invalid/somewhere and https://example.invalid/q/short?x=1')).toEqual(
      [],
    );
    expect(linksIn('no link here')).toEqual([]);
  });

  it('gives a landlord their homes, a home and visits, and signs them in by a credential of their own number', () => {
    expect(landlordPages('3b1c9a6e-0000-4000-8000-000000000001').map((p) => p.page)).toEqual([
      '/my-homes/homes',
      '/my-homes/homes/3b1c9a6e-0000-4000-8000-000000000001',
      '/my-homes/visits',
    ]);
    expect(landlordPages(null).map((p) => p.label)).toEqual(['Homes', 'Visits']);
    expect(loginOf('+447700900701')).toBe('landlord-447700900701');
  });
});

const tenant: BenchWriter = {
  phone: '+447700900702',
  role: 'tenant',
  label: 'Tenant Maya',
  home: '10 Test Road',
};
const landlord: BenchWriter = {
  phone: '+447700900701',
  role: 'landlord',
  label: 'Landlord Robin',
  home: null,
};

/** A bench whose every step works, recording the order it was asked in; one step can be made to fail. */
function bench(failAt?: string, recap = true) {
  const asked: string[] = [];
  const thread: Record<string, string[]> = { [tenant.phone]: [], [landlord.phone]: [] };
  const grow = (phone: string, body: string) => thread[phone]!.push(body);
  const guard = (id: string) => {
    asked.push(id);
    if (id === failAt) throw new Error(`${id} went wrong`);
  };
  const deps: RepairDeps = {
    tenant,
    landlord,
    say: async (turn) => {
      guard(turn === 1 ? 'report' : 'days');
      grow(tenant.phone, 'Handy: noted');
      if (turn === 2) grow(landlord.phone, `The fixed price: ${PRICE}`);
    },
    sentTo: async (phone, n, until = () => true) => {
      if (thread[phone]!.length < n || !until(thread[phone]!)) throw new Error('nothing more was sent');
      return thread[phone]!;
    },
    open: async () => {
      guard('price_page');
      return 200;
    },
    approve: async () => {
      guard('approve');
      grow(tenant.phone, 'Your visit is booked with Sam on Tuesday 8 December 2026.');
      grow(landlord.phone, 'The repair your tenant reported is booked for Tuesday 8 December 2026.');
      return 'paid on the fake card';
    },
    booking: async () => {
      guard('booked');
      return { booked: true, paid: true };
    },
    step: async (step) => {
      guard(step === 'on_my_way' ? 'on_the_way' : step);
      const said = {
        on_my_way: 'Sam is on the way.',
        arrived: 'Sam has arrived.',
        done: 'Sam has finished.',
      }[step];
      grow(tenant.phone, said);
      // The landlord hears of the visit only once it is finished, with the words asking it to confirm the work.
      if (step === 'done')
        grow(
          landlord.phone,
          recap
            ? `${said} The repair your tenant reported is finished. See the photos, confirm the work and pay anything left here: ${PRICE}`
            : said,
        );
      return step;
    },
  };
  return { deps, asked };
}

describe('Play whole repair', () => {
  it('runs the ten steps of the plan card in order, each passing', async () => {
    const { deps, asked } = bench();
    const results = await playRepair(deps);
    expect(results.map((r) => r.id)).toEqual(REPAIR_STEPS.map(([id]) => id));
    expect(results.map((r) => r.ok)).toEqual(Array(10).fill(true));
    expect(asked).toEqual([
      'report',
      'days',
      'price_page',
      'approve',
      'booked',
      'on_the_way',
      'arrived',
      'done',
    ]);
  });

  it('stops at the first step that fails and names it, running none after it', async () => {
    const { deps, asked } = bench('approve');
    const results = await playRepair(deps);
    expect(results.map((r) => [r.id, r.ok])).toEqual([
      ['report', true],
      ['days', true],
      ['price_sent', true],
      ['price_page', true],
      ['approve', false],
    ]);
    expect(results.at(-1)!.detail).toBe('approve went wrong');
    expect(asked).not.toContain('booked');
  });

  it('fails at the last step, naming the missing finished notice, when the landlord is never sent its link', async () => {
    const results = await playRepair(bench(undefined, false).deps);
    expect(results.slice(0, 9).every((r) => r.ok)).toBe(true);
    expect(results[9]).toMatchObject({ id: 'done', ok: false });
    expect(results[9]!.detail).toMatch(/^no message to the landlord says .*finished/);
  });
});
