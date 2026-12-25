import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor, TREE_WORK_SCOPE_KEY } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { holdItem, recordFact } from './case-file';
import { createCaseFile, openEnquiryJob, saveCaseFile } from './database-store';
import {
  projectedWork,
  projectEnquiry,
  recordServiceAddress,
  serviceAddressNeed,
  serviceAddressOf,
} from './enquiry-projection';
import { missingFor } from './hold-reasons';
import { openConversation } from './testing';

const BY = systemActor('test');
let t: TestDatabase;
let businesses: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  businesses = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function enquiry() {
  const { file, turn } = openConversation(
    { personId: businesses.first.parties.customer, text: 'Please repair the kitchen tap.' },
    { newId: () => randomUUID() },
  );
  const fact = (key: string, value: string) =>
    recordFact(file, { key, value, source: { kind: 'thread', turnId: turn.id }, by: 'scoping' });
  fact('job_type', 'Repair the kitchen tap');
  fact('location', 'NG1 1AA');
  const { jobId } = await withBusiness(t.db, businesses.first, (scope) =>
    openEnquiryJob(scope, { customerPartyId: businesses.first.parties.customer, by: BY }),
  );
  const project = (
    lines = [
      {
        lineId: 'tap',
        title: 'Repair the kitchen tap',
        detail: 'Customer supplies the tap',
        assumptions: ['isolation works'],
        notIncluded: ['pipe replacement'],
      },
    ],
  ) =>
    withBusiness(t.db, businesses.first, (scope) =>
      projectEnquiry(scope, { jobId, file, by: BY, lines, location: { latitude: 52.95, longitude: -1.15 } }),
    );
  return { file, jobId, fact, project };
}

it('projects a provisional postcode property, then a volunteered full address, once per change', async () => {
  const { jobId, fact, project } = await enquiry();
  await project();
  expect(await withBusiness(t.db, businesses.first, (scope) => serviceAddressOf(scope, jobId))).toBeNull();
  fact(
    'service_address',
    JSON.stringify({ line1: '24 Fiction Lane', town: 'Nottingham', postcode: 'NG1 1AA' }),
  );
  await project();
  const read = () =>
    t.admin<{ property_id: string; scope: unknown; title: string }>(
      `select j.property_id,j.scope,o.title from jobs j join objectives o on o.business_id=j.business_id and o.id=j.objective_id where j.business_id=$1 and j.id=$2`,
      [businesses.first.businessId, jobId],
    );
  const [first] = await read();
  expect(first).toMatchObject({
    title: 'Repair the kitchen tap',
    scope: {
      summary: 'Repair the kitchen tap: Customer supplies the tap',
      lines: [{ assumptions: ['isolation works'], notIncluded: ['pipe replacement'] }],
    },
  });
  const events = () =>
    t.admin(`select type,payload from events where business_id=$1 and job_id=$2 order by seq`, [
      businesses.first.businessId,
      jobId,
    ]);
  const before = await events();
  await project();
  expect(await read()).toEqual([first]);
  expect(await events()).toEqual(before);
  expect(JSON.stringify(before)).not.toContain('Fiction');
  expect(await withBusiness(t.db, businesses.first, (scope) => serviceAddressOf(scope, jobId))).toEqual({
    line1: '24 Fiction Lane',
    town: 'Nottingham',
    postcode: 'NG1 1AA',
  });
});

it('records that a point is the district centre, and never lets one replace the postcode point', async () => {
  const placement = (jobId: string) =>
    t.admin(
      `select p.latitude, p.longitude, p.location_source from properties p join jobs j on j.property_id = p.id where j.id = $1`,
      [jobId],
    );
  const centre = { latitude: 52.9536, longitude: -1.1505, source: 'district' as const };
  const exact = { latitude: 52.95, longitude: -1.15 };
  const projectAt = (jobId: string, file: Awaited<ReturnType<typeof enquiry>>['file'], location: object) =>
    withBusiness(t.db, businesses.first, (scope) =>
      projectEnquiry(scope, { jobId, file, by: BY, location: location as typeof exact }),
    );

  // Not in the directory: the property holds the district's centre, marked as such.
  const approximate = await enquiry();
  await projectAt(approximate.jobId, approximate.file, centre);
  expect(await placement(approximate.jobId)).toEqual([
    { latitude: 52.9536, longitude: -1.1505, location_source: 'district' },
  ]);
  // The postcode is listed later: its own point replaces the approximation.
  await projectAt(approximate.jobId, approximate.file, exact);
  expect(await placement(approximate.jobId)).toEqual([
    { latitude: 52.95, longitude: -1.15, location_source: 'postcode' },
  ]);
  // And a district centre offered after that changes nothing.
  await projectAt(approximate.jobId, approximate.file, centre);
  expect(await placement(approximate.jobId)).toEqual([
    { latitude: 52.95, longitude: -1.15, location_source: 'postcode' },
  ]);
});

it('refuses an address at a different postcode and never projects another business job', async () => {
  const { jobId, file, fact, project } = await enquiry();
  fact(
    'service_address',
    JSON.stringify({ line1: '24 Fiction Lane', town: 'Nottingham', postcode: 'NG2 2AA' }),
  );
  await project();
  expect(await withBusiness(t.db, businesses.first, (scope) => serviceAddressOf(scope, jobId))).toBeNull();
  await withBusiness(t.db, businesses.second, (scope) =>
    projectEnquiry(scope, {
      jobId,
      file,
      by: BY,
      lines: [{ lineId: 'wrong', title: 'Wrong business title' }],
    }),
  );
  expect(await withBusiness(t.db, businesses.second, (scope) => serviceAddressOf(scope, jobId))).toBeNull();
  const [objective] = await t.admin<{ title: string }>(
    `select o.title from objectives o join jobs j on j.business_id=o.business_id and j.objective_id=o.id where j.business_id=$1 and j.id=$2`,
    [businesses.first.businessId, jobId],
  );
  expect(objective!.title).toBe('Repair the kitchen tap');
});

it('changing the door inside one postcode creates a different property and preserves the earlier address', async () => {
  const { jobId, fact, project } = await enquiry();
  const address = (line1: string) => JSON.stringify({ line1, town: 'Nottingham', postcode: 'NG1 1AA' });
  fact('service_address', address('24 Fiction Lane'));
  await project();
  const [old] = await t.admin<{ property_id: string }>(
    `select property_id from jobs where business_id=$1 and id=$2`,
    [businesses.first.businessId, jobId],
  );
  fact('service_address', address('26 Fiction Lane'));
  await project();
  const [current] = await t.admin<{ property_id: string }>(
    `select property_id from jobs where business_id=$1 and id=$2`,
    [businesses.first.businessId, jobId],
  );
  expect(current!.property_id).not.toBe(old!.property_id);
  const [property] = await t.admin<{ address: { line1: string } }>(
    `select address from properties where business_id=$1 and id=$2`,
    [businesses.first.businessId, old!.property_id],
  );
  expect(property!.address.line1).toBe('24 Fiction Lane');
});

it('reuses the confirmed property across two fresh enquiries at the same full address', async () => {
  const first = await enquiry();
  const second = await enquiry();
  for (const item of [first, second]) {
    item.fact(
      'service_address',
      JSON.stringify({ line1: '24 Fiction Lane', town: 'Nottingham', postcode: 'NG1 1AA' }),
    );
    await item.project();
  }
  const rows = await t.admin<{ property_id: string }>(
    `select property_id from jobs where business_id=$1 and id in ($2,$3)`,
    [businesses.first.businessId, first.jobId, second.jobId],
  );
  expect(rows).toHaveLength(2);
  expect(rows[0]!.property_id).toBe(rows[1]!.property_id);
});

it('records the address the customer gives on the quote page once, through the same property path', async () => {
  const { jobId, project } = await enquiry();
  await project();
  const inFirst = <T>(work: Parameters<typeof withBusiness<T>>[2]) =>
    withBusiness(t.db, businesses.first, work);
  expect(await inFirst((scope) => serviceAddressNeed(scope, jobId))).toEqual({
    needed: true,
    postcode: 'NG1 1AA',
  });
  const give = (postcode: string, line1 = '31 Fiction Lane') =>
    inFirst((scope) =>
      recordServiceAddress(scope, { jobId, address: { line1, town: ' Nottingham ', postcode }, by: BY }),
    );
  expect(await give('NG2 2AA')).toEqual({ refused: 'address_outside_quote' });
  expect(await give('NG1 1A')).toEqual({ refused: 'postcode_invalid' });
  expect(await give('NG1 1AAX')).toEqual({ refused: 'postcode_invalid' });
  const recorded = () =>
    t.admin<{ type: string; payload: unknown }>(
      `select type, payload from events where business_id=$1 and job_id=$2 and actor=$3 order by seq`,
      [businesses.first.businessId, jobId, BY],
    );
  const before = (await recorded()).length;
  expect(await give('ng11aa')).toEqual({ recorded: true });
  expect(await give('NG1 1AA')).toEqual({ recorded: true });
  const after = await recorded();
  expect(after.slice(before)).toEqual([{ type: 'property.address_recorded', payload: {} }]);
  expect(JSON.stringify(after)).not.toContain('Fiction');
  expect(await inFirst((scope) => serviceAddressOf(scope, jobId))).toEqual({
    line1: '31 Fiction Lane',
    town: 'Nottingham',
    postcode: 'NG1 1AA',
  });
  expect(await inFirst((scope) => serviceAddressNeed(scope, jobId))).toEqual({
    needed: false,
    postcode: 'NG1 1AA',
  });
  expect(await give('NG1 1AA', '33 Fiction Lane')).toEqual({ refused: 'address_on_record' });
  // Another business cannot reach the job at all.
  expect(
    await withBusiness(t.db, businesses.second, (scope) =>
      recordServiceAddress(scope, {
        jobId,
        address: { line1: '1 Elsewhere', town: 'Leeds', postcode: 'NG1 1AA' },
        by: BY,
      }),
    ),
  ).toEqual({ refused: 'not_open' });
});

it('writes the sub-categories the intake filed a line to onto the job scope, and nothing for a line with none', () => {
  const { lines } = projectedWork([
    {
      lineId: 'a',
      title: 'Replace one ceiling light fitting',
      category: 'electrical_minor',
      subcategories: ['light_fittings'],
    },
    { lineId: 'b', title: 'Fit a shelf', category: 'shelving' },
  ]);
  expect(lines[0]).toMatchObject({ subcategories: ['light_fittings'] });
  expect(lines[1]).not.toHaveProperty('subcategories');
});

it('marks the job as tree work as soon as the tree hold is on the case, before it reads as ready', async () => {
  const { file } = openConversation(
    { personId: businesses.first.parties.customer, text: 'Tree work: please take down my ash' },
    { newId: () => randomUUID() },
  );
  const held = holdItem(file, {
    approver: { kind: 'human', id: 'ben' },
    asked: 'Tree work: please take down my ash',
    reason: 'tree_work_priced_by_hand: the enquiry is marked as tree work',
    missing: missingFor('tree_work_priced_by_hand'),
  });
  if (!held.ok) throw new Error(held.reason);
  const { jobId } = await withBusiness(t.db, businesses.first, (scope) =>
    openEnquiryJob(scope, { customerPartyId: businesses.first.parties.customer, by: BY }),
  );
  const scopeOf = () =>
    withBusiness(t.db, businesses.first, async (scope) => {
      const [job] = await scope.tx
        .select({ scope: schema.jobs.scope })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      return job!.scope as Record<string, unknown> | null;
    });
  expect((await scopeOf())?.[TREE_WORK_SCOPE_KEY]).toBeUndefined();

  await withBusiness(t.db, businesses.first, (scope) => projectEnquiry(scope, { jobId, file, by: BY }));

  expect((await scopeOf())?.[TREE_WORK_SCOPE_KEY]).toBe(true);
});

/** Intent: K9, the tree pages' marker does not make a plainly named ordinary job tree work. */
it.each([
  'Tree work: mow the lawn at the back',
  'Tree work: trim the low hedge, no ladder needed',
  'Tree work: trim the low hedge, a ladder is not needed',
  'Tree work: trim the low hedge, a ladder isn\u2019t needed',
])('does not mark a job as tree work when the marked message names an ordinary job: %s', async (text) => {
  const { file } = openConversation(
    { personId: businesses.first.parties.customer, text },
    { newId: () => randomUUID() },
  );
  const { jobId } = await withBusiness(t.db, businesses.first, (scope) =>
    openEnquiryJob(scope, { customerPartyId: businesses.first.parties.customer, by: BY }),
  );
  await withBusiness(t.db, businesses.first, (scope) => projectEnquiry(scope, { jobId, file, by: BY }));
  const [row] = await t.admin<{ scope: Record<string, unknown> | null }>(
    'select scope from jobs where business_id = $1 and id = $2',
    [businesses.first.businessId, jobId],
  );
  expect(row?.scope?.[TREE_WORK_SCOPE_KEY]).toBeUndefined();
});

/** Intent: a marked tree enquiry has no job-type fact, yet its confirmed postcode reaches the property before Ben places a team. */
it('places the service property from a marked tree enquiry saved through the case store, with no job type', async () => {
  const { file, turn } = openConversation(
    { personId: businesses.first.parties.customer, text: 'Tree work: take down the ash at the back' },
    { newId: () => randomUUID() },
  );
  const fact = recordFact(file, {
    key: 'location',
    value: 'NG1 1AA',
    source: { kind: 'thread', turnId: turn.id },
    by: 'scoping',
  });
  if (!fact.ok) throw new Error(fact.reason);
  const held = holdItem(file, {
    approver: { kind: 'human', id: 'ben' },
    asked: 'Tree work: take down the ash at the back',
    reason: 'tree_work_priced_by_hand: the enquiry is marked as tree work',
    missing: missingFor('tree_work_priced_by_hand'),
  });
  if (!held.ok) throw new Error(held.reason);
  const { jobId } = await withBusiness(t.db, businesses.first, (scope) =>
    openEnquiryJob(scope, { customerPartyId: businesses.first.parties.customer, by: BY }),
  );

  await withBusiness(t.db, businesses.first, async (scope) => {
    const created = await createCaseFile(scope, {
      file,
      conversationId: businesses.first.conversationId,
      partyId: businesses.first.parties.customer,
      jobId,
      by: BY,
    });
    await saveCaseFile(scope, created, { by: BY });
  });

  const [placed] = await t.admin<{
    postcode: string;
    scope: Record<string, unknown>;
    latitude: number | null;
    location_source: string | null;
  }>(
    `select p.postcode, p.latitude, p.location_source, j.scope from jobs j join properties p on p.business_id = j.business_id and p.id = j.property_id where j.business_id = $1 and j.id = $2`,
    [businesses.first.businessId, jobId],
  );
  expect(placed?.postcode.replace(/\s/g, '')).toBe('NG11AA');
  expect(placed?.scope[TREE_WORK_SCOPE_KEY]).toBe(true);
  // The point is what matching reads to keep a team out of range off the job.
  expect(Number(placed?.latitude)).toBeCloseTo(52.9536, 3);
  expect(placed?.location_source).toBe('district');
});
