/**
 * `tsx tools/road-table/prove.ts <road table url> <routing sidecar url>` checks our own road table
 * (deploy/osrm) and the routing sidecar (deploy/vroom), both running on this machine, through the
 * app's own day, placer and quote-day code, on a throwaway database with invented handymen and jobs:
 *
 * 1. With no table named, the answers the app gives today: the straight-line estimate.
 * 2. With the table named and `allocation.strategy` at `as_built`, the same answers, and not one
 *    request reaches the table.
 * 3. Under `full_days`, the suggested day's legs, the placer's added drive and the sidecar's matrix
 *    are the table's own road times between the places' cells, asked of the table directly here, and
 *    nothing is kept in the drive cache. On the quote path (the quote agent's `suggest_slots`), every
 *    matrix the sidecar is sent is the table's road times, and the quote's days are the ones it placed.
 * 4. Back at `as_built`, the answers of 1 again, and not one request reaches the table.
 *
 * Both services are reached through a recording proxy, so a request is counted at the network, not
 * in the app. Prints what it saw as JSON; exits 1 on any miss.
 */
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import {
  configuredVroom,
  firstToPrice,
  placesFor,
  quoteAgentTools,
  setAllocationSetting,
  type PlacesFor,
  suggestedDates,
  suggestedDay,
  suggestSlots,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, milesNorth, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { confirmBooking, holdSlot, type LatLng } from '@handy-os/scheduling';

const [tableUrl, sidecarUrl] = process.argv.slice(2);
if (!tableUrl || !sidecarUrl) {
  console.error('usage: tsx tools/road-table/prove.ts <road table url> <routing sidecar url>');
  process.exit(2);
}

/** Monday 9 November 2026, 09:00 in the UK; an empty Tuesday, and the Thursday her two visits are booked on. */
const NOW = new Date('2026-11-09T09:00:00Z');
const TUESDAY = '2026-11-10';
const THURSDAY = '2026-11-12';
const BY = systemActor('road-table-proof');
/** Invented places in three Nottingham postcode sectors, so the app asks the table for each pair. */
const SHERWOOD = { postcode: 'NG5 1AA', place: { latitude: 52.9867, longitude: -1.1462 } };
const CARLTON = { postcode: 'NG4 1AA', place: { latitude: 52.965, longitude: -1.08 } };
const LENTON = { postcode: 'NG7 1AA', place: { latitude: 52.945, longitude: -1.172 } };
const BEA_BASE = milesNorth(6);

interface Seen {
  path: string;
  body: string;
}

/** A proxy on this machine that forwards every request to `target` and keeps what it was sent. */
async function recordingProxy(target: string) {
  const seen: Seen[] = [];
  const to = new URL(target);
  const server = createServer((incoming, answer) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', () => {
      const body = Buffer.concat(chunks);
      seen.push({ path: incoming.url ?? '', body: body.toString('utf8') });
      const headers: IncomingHttpHeaders = { ...incoming.headers, host: to.host };
      const forward = request(
        { host: to.hostname, port: to.port, path: incoming.url, method: incoming.method, headers },
        (upstream) => {
          answer.writeHead(upstream.statusCode ?? 502, upstream.headers);
          upstream.pipe(answer);
        },
      );
      forward.on('error', () => answer.writeHead(502).end());
      forward.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    seen,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const cellOf = (p: LatLng): LatLng => ({
  latitude: Math.round(p.latitude * 100) / 100,
  longitude: Math.round(p.longitude * 100) / 100,
});

/** The table's whole minutes between each pair of the places' cells, asked of the image directly. */
async function tableMinutes(places: readonly LatLng[]): Promise<number[][]> {
  const coordinates = places
    .map(cellOf)
    .map((p) => `${p.longitude.toFixed(2)},${p.latitude.toFixed(2)}`)
    .join(';');
  const response = await fetch(
    `${tableUrl!.replace(/\/$/, '')}/table/v1/driving/${coordinates}?annotations=duration`,
  );
  const body = (await response.json()) as { code?: string; durations?: number[][] };
  if (body.code !== 'Ok' || !body.durations)
    throw new Error(`the road table answered ${response.status} ${body.code}`);
  return body.durations.map((row) => row.map((seconds) => Math.round(seconds / 60)));
}

const table = await recordingProxy(tableUrl);
const sidecar = await recordingProxy(sidecarUrl);
const t = await createTestDatabase();
const misses: string[] = [];
const check = (ok: boolean, what: string) => {
  if (!ok) misses.push(what);
};

try {
  const business = (await seedTestBusinesses(t.db)).first;
  const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);

  const handyman = async (name: string, base: LatLng) => {
    const partyId = await addTestHandyman(t.db, business, {
      skills: ['carpentry'],
      base,
      radiusMiles: 20,
      now: NOW,
      displayName: name,
    });
    await inBusiness((scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    return partyId;
  };
  const ann = await handyman('Ann', TEST_CENTRE);
  const bea = await handyman('Bea', BEA_BASE);
  const job = (where: { postcode: string; place: LatLng }, minutes: number) =>
    addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['carpentry'],
      minutes,
      location: where.place,
      postcode: where.postcode,
    });
  /** Bea holds a paid Thursday morning in Sherwood and a paid Thursday afternoon in Carlton. */
  const book = async (jobId: string, slot: 'am' | 'pm', minutes: number) =>
    inBusiness(async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: bea,
        offerId: null,
        role: 'lead',
        assignedAt: NOW,
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: BY,
        subjectId: id,
        payload: { jobId, contractorPartyId: bea, role: 'lead' },
        idempotencyKey: `road-table-proof:assignment:${id}`,
        occurredAt: NOW,
        jobId,
        partyId: bea,
      });
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: bea, day: THURSDAY, slot, minutes, by: BY },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, NOW);
    });
  await book(await job(SHERWOOD, 90), 'am', 90);
  await book(await job(CARLTON, 60), 'pm', 60);
  const newJob = await job(LENTON, 60);

  const strategy = (value: string) =>
    inBusiness((scope) => setAllocationSetting(scope, 'allocation.strategy', value, BY));
  const cached = () =>
    inBusiness(
      async (scope) => (await scope.tx.select({ id: schema.travelTimes.id }).from(schema.travelTimes)).length,
    );

  const placedDates = (placed: PlacesFor | null) =>
    placed && {
      strategy: placed.strategy,
      dates: placed.dates.map((date) => ({
        day: date.day,
        partyId: date.partyId,
        addedDriveMinutes: date.place.addedDriveMinutes,
      })),
    };

  /** Everything the app answers about this week, and what reached each service while it answered. */
  const answers = async (osrm: string | undefined) => {
    if (osrm) process.env.HANDY_OSRM_URL = osrm;
    else delete process.env.HANDY_OSRM_URL;
    process.env.HANDY_VROOM_URL = sidecar.url;
    const tableBefore = table.seen.length;
    const sidecarBefore = sidecar.seen.length;
    const day = await inBusiness((scope) => suggestedDay(scope, bea, NOW));
    const placed = await inBusiness((scope) =>
      placesFor(scope, newJob, {
        now: NOW,
        window: { onDay: THURSDAY, slot: 'am', accept: 'am', minutes: 60 },
      }),
    );
    const emptyDay = await inBusiness((scope) =>
      placesFor(scope, newJob, {
        now: NOW,
        only: bea,
        window: { onDay: TUESDAY, slot: 'am', accept: 'am', minutes: 60 },
      }),
    );
    const slots = await inBusiness((scope) =>
      suggestSlots(
        scope,
        {
          handymanPartyId: bea,
          place: { postcode: LENTON.postcode, ...LENTON.place },
          tier: 'flex',
          windowDays: 5,
          jobMinutes: 60,
          excludeJobId: newJob,
        },
        NOW,
        { vroom: configuredVroom() },
      ),
    );
    const quoteBefore = sidecar.seen.length;
    const tools = quoteAgentTools(
      t.db,
      business,
      { jobId: newJob, postcode: LENTON.postcode, ...LENTON.place },
      { now: NOW, vroom: configuredVroom() },
    );
    const quote = (await tools.suggest_slots(bea, LENTON.postcode, 'flex', 60)).days;
    const quoteSent = sidecar.seen.length - quoteBefore;
    const priced = await inBusiness((scope) => firstToPrice(scope, newJob, NOW));
    const dates = await inBusiness((scope) => suggestedDates(scope, newJob, NOW));
    const sent = sidecar.seen
      .slice(sidecarBefore)
      .map((s) => JSON.parse(s.body) as { matrices: { car: { durations: number[][] } } });
    return {
      day: {
        day: day.day,
        stops: day.stops.map((stop) => ({
          jobId: stop.jobId,
          startAt: stop.startAt,
          driveMinutesBefore: stop.driveMinutesBefore,
        })),
      },
      placed: placedDates(placed),
      emptyDay: placedDates(emptyDay),
      slots,
      quote,
      priced,
      dates,
      sidecarMatrices: sent.map((problem) => problem.matrices.car.durations),
      /** Where the quote read's own problems sit in `sidecarMatrices`. */
      quoteMatrices: { from: quoteBefore - sidecarBefore, count: quoteSent },
      tableRequests: table.seen.length - tableBefore,
    };
  };

  await strategy('as_built');
  const cacheStart = await cached();
  const today = await answers(undefined);
  const off = await answers(table.url);
  check(off.tableRequests === 0, `as_built asked the road table ${off.tableRequests} times`);
  check(
    isDeepStrictEqual({ ...off, tableRequests: 0 }, { ...today, tableRequests: 0 }),
    'as_built with the table named answered unlike no table at all',
  );
  check(off.placed === null && off.emptyDay === null, 'placesFor answered under as_built');

  await strategy('full_days');
  const cacheBefore = await cached();
  const on = await answers(table.url);
  const cacheAfter = await cached();
  check(on.tableRequests > 0, 'full_days never asked the road table');
  check(cacheAfter === cacheBefore, `full_days kept ${cacheAfter - cacheBefore} drives`);

  // The table's minutes between Bea's base, the new job, Sherwood, Carlton and Ann's base, each place its own cell.
  const [base, lenton, sherwood, carlton] = [0, 1, 2, 3];
  const road = await tableMinutes([BEA_BASE, LENTON.place, SHERWOOD.place, CARLTON.place, TEST_CENTRE]);
  const legs = on.day.stops.map((stop) => stop.driveMinutesBefore);
  check(
    on.day.day === THURSDAY && legs.length === 2,
    `the suggested day is ${on.day.day} with ${legs.length} stops`,
  );
  check(
    legs[1] === road[sherwood]![carlton],
    `Sherwood to Carlton is ${legs[1]} minutes on the day, ${road[sherwood]![carlton]} on the table`,
  );
  const added = road[sherwood]![lenton]! + road[lenton]![carlton]! - road[sherwood]![carlton]!;
  const thursday = on.placed?.dates.find((date) => date.day === THURSDAY && date.partyId === bea);
  check(
    thursday?.addedDriveMinutes === added,
    `the placer adds ${thursday?.addedDriveMinutes} minutes to Bea's Thursday; the table says ${added}`,
  );
  const round = road[base]![lenton]! + road[lenton]![base]!;
  const tuesday = on.emptyDay?.dates.find((date) => date.day === TUESDAY && date.partyId === bea);
  check(
    tuesday?.addedDriveMinutes === round,
    `the placer adds ${tuesday?.addedDriveMinutes} minutes to Bea's empty Tuesday; the table's round trip is ${round}`,
  );
  // The sidecar's places are Bea's base, the new job, then her booked jobs in either order.
  const matrix = on.sidecarMatrices[0];
  const asRoad = (order: number[]) => order.map((a) => order.map((b) => (a === b ? 0 : road[a]![b]! * 60)));
  /** Whether a matrix is the table's minutes, in seconds, between some of the places, in some order. */
  const isRoad = (sent: number[][], chosen: number[] = []): boolean =>
    chosen.length === sent.length
      ? isDeepStrictEqual(sent, asRoad(chosen))
      : road.some((_, i) => !chosen.includes(i) && isRoad(sent, [...chosen, i]));
  check(
    on.slots.source === 'vroom' &&
      !!matrix &&
      (isDeepStrictEqual(matrix, asRoad([base, lenton, sherwood, carlton])) ||
        isDeepStrictEqual(matrix, asRoad([base, lenton, carlton, sherwood]))),
    `the sidecar was sent ${JSON.stringify(matrix)} (source ${on.slots.source}), not the table's minutes ${JSON.stringify(road)}`,
  );
  // On the quote path each handyman the packer routes is one problem for the sidecar; every one of
  // them, and so the days the quote is priced on, must stand on the table's road times.
  const quoteMatrices = on.sidecarMatrices.slice(
    on.quoteMatrices.from,
    on.quoteMatrices.from + on.quoteMatrices.count,
  );
  check(
    quoteMatrices.length > 0 && quoteMatrices.every((sent) => sent.length > 0 && isRoad(sent)),
    `the quote read sent the sidecar ${JSON.stringify(quoteMatrices)}, not the table's minutes ${JSON.stringify(road)}`,
  );
  check(
    on.quote.length > 0 && on.quote.every((day) => day.source === 'vroom'),
    `the quote was offered ${on.quote.length} days, from ${[...new Set(on.quote.map((day) => day.source))].join(' and ')}`,
  );
  check(
    !isDeepStrictEqual(on.day, today.day) || !isDeepStrictEqual(on.sidecarMatrices, today.sidecarMatrices),
    'the road table answered exactly the estimate, so the proof shows nothing',
  );

  await strategy('as_built');
  const back = await answers(table.url);
  check(back.tableRequests === 0, `back at as_built the road table was asked ${back.tableRequests} times`);
  check(
    isDeepStrictEqual({ ...back, tableRequests: 0 }, { ...today, tableRequests: 0 }),
    'back at as_built the app answered unlike before the strategy was on',
  );
  const cacheEnd = await cached();
  check(cacheEnd === cacheStart, `the drive cache held ${cacheStart} rows and now holds ${cacheEnd}`);

  console.log(
    JSON.stringify(
      {
        handymen: { ann, bea },
        roadMinutes: road,
        today,
        asBuiltWithTable: off,
        fullDays: on,
        backAtAsBuilt: back,
        cached: { start: cacheStart, beforeFullDays: cacheBefore, afterFullDays: cacheAfter, end: cacheEnd },
        misses,
      },
      null,
      2,
    ),
  );
} finally {
  await t.close();
  await table.close();
  await sidecar.close();
}
process.exit(misses.length ? 1 : 0);
