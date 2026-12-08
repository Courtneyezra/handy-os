/**
 * Prices that follow the customer (HAO-611 piece 12). The setting `quoting.customer_price` holds a
 * factor on labour for each customer cell; a quote drafted while it is `apply` is priced at its
 * cell's factor, frozen on the version with the rest of the price basis (`inputs.customerPrice`), so a
 * sent quote keeps its price whatever the setting does afterwards.
 *
 * A cell is read from three things only: whose property (the desk's reading), whether the customer
 * said they are comparing or watching cost, and whether they have paid for a job before. Urgency,
 * words, area and anything about the person are never read. The factor goes through the one price
 * writer like any other rule; the contribution floor is checked on the total it produces.
 *
 * The measuring agent moves the centres once a week (`runCustomerPrice`), writing as itself, and
 * the founder can lock it or undo its newest change.
 */
import {
  CUSTOMER_PRICE_AGENT_NAME,
  CUSTOMER_PRICE_CELLS,
  CUSTOMER_PRICE_STEP_BPS,
  CustomerPriceConfig,
  agentActor,
  customerPriceCell,
  type Actor,
  type CustomerPriceCell,
  type CustomerPriceEdit,
  type CustomerPriceReport,
  type CustomerPriceView,
} from '@handy-os/contracts';
import { readSettingHistory, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  customerPriceBps,
  planCustomerPrice,
  type CustomerPriceArm,
  type PriceFactorInputs,
} from '@handy-os/domain';
import { and, eq, inArray } from 'drizzle-orm';
import { loadCustomerPriceConfig } from './quote-agent-settings';
import { agentGroupOf, pictureWord } from './quote-outcomes';

const { caseFiles, events, jobs, quoteVersions, quotes } = schema;
const KEY = 'quoting.customer_price';
const DAY_MS = 86_400_000;
/** The links read: first opened in the four weeks before the last three days, as the page tests are. */
const WINDOW_DAYS = 28;
const MATURE_DAYS = 3;
const LOG_LENGTH = 12;
const PAID_STAGES = ['accepted', 'scheduled', 'in_progress', 'verifying', 'done', 'closed'] as const;

export class CustomerPriceEditRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomerPriceEditRefused';
  }
}

/** The cell of a customer from the desk's record of their case and whether they have paid before. */
export function cellOf(record: unknown, returning: boolean): CustomerPriceCell {
  return customerPriceCell(
    agentGroupOf(record),
    pictureWord(record, 'priceSensitivity', 'none') !== 'none',
    returning,
  );
}

async function returningBefore(scope: BusinessScope, job: { id: string; customerPartyId: string }) {
  const rows = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, job.customerPartyId),
        inArray(jobs.stage, [...PAID_STAGES]),
      ),
    );
  return rows.some((r) => r.id !== job.id);
}

/**
 * What the price factors read for the customer price: nothing while the setting is off or the
 * agent has no factor for a cell and no reach, otherwise the cell, the factor and the reach.
 */
export async function customerPriceInput(
  scope: BusinessScope,
  job: { id: string; customerPartyId: string },
): Promise<PriceFactorInputs['customerPrice'] | undefined> {
  const config = await loadCustomerPriceConfig(scope);
  if (config.mode !== 'apply') return undefined;
  const [file] = await scope.tx
    .select({ record: caseFiles.record })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, job.id)))
    .orderBy(caseFiles.openedAt);
  const cell = cellOf(file?.record, await returningBefore(scope, job));
  const bps = customerPriceBps({
    centreBps: config.centres[cell] ?? 0,
    reachBps: config.reachBps,
    stepBps: CUSTOMER_PRICE_STEP_BPS,
    key: `${scope.businessId}:${job.customerPartyId}:${KEY}`,
  });
  return { cell, bps, reachBps: config.reachBps };
}

interface Outcome {
  openedAt: Date;
  cell: CustomerPriceCell;
  bps: number;
  paidPence: number | null;
}

/** First opens in the window, each with the price factor its quote was drafted at and what it paid. */
async function readOutcomes(scope: BusinessScope, window: { from: Date; to: Date }): Promise<Outcome[]> {
  const opens = await scope.tx
    .select({
      jobId: quotes.jobId,
      versionId: quoteVersions.id,
      at: events.occurredAt,
      pricing: quoteVersions.pricing,
      totalPence: quoteVersions.totalPence,
    })
    .from(events)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, events.businessId), eq(quoteVersions.id, events.subjectId)),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'quote_page.interaction')))
    .orderBy(events.occurredAt);
  const first = new Map<string, (typeof opens)[number]>();
  for (const row of opens) if (!first.has(row.jobId)) first.set(row.jobId, row);
  const inWindow = [...first.values()].filter((r) => r.at >= window.from && r.at < window.to);
  if (!inWindow.length) return [];
  const paid = new Set(
    (
      await scope.tx
        .select({ jobId: events.jobId })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'checkout.paid'),
            inArray(
              events.jobId,
              inWindow.map((r) => r.jobId),
            ),
          ),
        )
    ).flatMap((r) => (r.jobId ? [r.jobId] : [])),
  );
  return inWindow.flatMap((r) => {
    const input = (r.pricing as { factorBasis?: { inputs?: PriceFactorInputs } } | null)?.factorBasis?.inputs
      ?.customerPrice;
    if (!input || !(CUSTOMER_PRICE_CELLS as readonly string[]).includes(input.cell)) return [];
    return [
      {
        openedAt: r.at,
        cell: input.cell as CustomerPriceCell,
        bps: input.bps,
        paidPence: paid.has(r.jobId) ? r.totalPence : null,
      },
    ];
  });
}

/** One weekly run: reads the links priced at a factor, moves each cell's centre at most one step, widens the reach at most one step. */
export async function runCustomerPrice(
  scope: BusinessScope,
  now: Date,
  runOn?: string,
): Promise<CustomerPriceReport | null> {
  const config = await loadCustomerPriceConfig(scope);
  if (runOn && config.report?.runOn === runOn) return config.report;
  if (config.mode !== 'apply' || config.locked) return config.report;
  const to = new Date(now.getTime() - MATURE_DAYS * DAY_MS);
  const from = new Date(to.getTime() - WINDOW_DAYS * DAY_MS);
  const arms: Record<string, Map<number, CustomerPriceArm>> = {};
  for (const o of await readOutcomes(scope, { from, to })) {
    const arm = (arms[o.cell] ??= new Map()).get(o.bps) ?? {
      bps: o.bps,
      opened: 0,
      booked: 0,
      revenuePence: 0,
    };
    arm.opened += 1;
    if (o.paidPence !== null) {
      arm.booked += 1;
      arm.revenuePence += o.paidPence;
    }
    arms[o.cell]!.set(o.bps, arm);
  }
  const plan = planCustomerPrice({
    cells: CUSTOMER_PRICE_CELLS,
    centres: config.centres,
    arms: Object.fromEntries(Object.entries(arms).map(([cell, m]) => [cell, [...m.values()]])),
    reachBps: config.reachBps,
    stepBps: CUSTOMER_PRICE_STEP_BPS,
    seed: now.toISOString().slice(0, 10),
  });
  const report: CustomerPriceReport = {
    at: now.toISOString(),
    ...(runOn ? { runOn } : {}),
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
    reachFrom: config.reachBps,
    reachTo: plan.reachBps,
    cells: plan.cells
      .filter((c) => c.arms.length > 0 || c.from !== c.to)
      .map((c) => ({
        cell: c.cell as CustomerPriceCell,
        outcome: c.outcome,
        from: c.from,
        to: c.to,
        arms: c.arms,
      })),
  };
  const centres = { ...config.centres };
  for (const c of plan.cells) if (c.from !== c.to) centres[c.cell as CustomerPriceCell] = c.to;
  const moved = plan.cells.filter((c) => c.from !== c.to).length;
  await write(
    scope,
    { ...config, centres, reachBps: plan.reachBps, report },
    agentActor(CUSTOMER_PRICE_AGENT_NAME),
    `Weekly run: ${moved} cell${moved === 1 ? '' : 's'} moved, reach ${plan.reachBps / 100}%`,
    now,
  );
  return report;
}

async function write(scope: BusinessScope, value: CustomerPriceConfig, by: Actor, reason: string, at: Date) {
  await writeSetting(scope, { key: KEY, value: CustomerPriceConfig.parse(value), by, reason, at });
}

const undoReason = (version: number) => `Undid the change made by version ${version}, and locked it`;

/** The agent change the next Undo reverses: the newest agent version no earlier undo already names. */
function nextUndo(history: Awaited<ReturnType<typeof readSettingHistory>>) {
  const parsed = history.map((h) => CustomerPriceConfig.safeParse(h.value));
  const undone = new Set(history.filter((h) => !h.changedBy.startsWith('agent:')).map((h) => h.reason ?? ''));
  for (let i = 0; i < history.length; i++) {
    const now = parsed[i];
    const before = parsed[i + 1];
    if (!now?.success || !history[i]!.changedBy.startsWith('agent:')) continue;
    const earlier = before?.success ? before.data : null;
    const same =
      earlier &&
      earlier.reachBps === now.data.reachBps &&
      JSON.stringify(sorted(earlier.centres)) === JSON.stringify(sorted(now.data.centres));
    if (same || undone.has(undoReason(history[i]!.version))) continue;
    return { version: history[i]!.version, earlier };
  }
  return null;
}
const sorted = (o: Record<string, number | undefined>) =>
  Object.entries(o).sort(([a], [b]) => a.localeCompare(b));

/**
 * The founder's say: turn it on or off, lock it, undo. Turning it on needs the founder to say the
 * privacy notice line is live: a customer's information must not shape a price before the notice says so.
 */
export async function editCustomerPrice(
  scope: BusinessScope,
  edit: CustomerPriceEdit,
  by: Actor,
  at: Date = new Date(),
): Promise<void> {
  const config = await loadCustomerPriceConfig(scope);
  if (edit.action === 'mode') {
    if (edit.mode === 'apply' && !edit.noticeLive)
      throw new CustomerPriceEditRefused(
        'the privacy notice must say when a customer’s information shapes their price before prices follow the customer',
      );
    return write(
      scope,
      { ...config, mode: edit.mode, noticeLive: edit.mode === 'apply' ? true : config.noticeLive },
      by,
      `Mode set to ${edit.mode}`,
      at,
    );
  }
  if (edit.action === 'lock') return write(scope, { ...config, locked: true }, by, 'Locked', at);
  if (edit.action === 'unlock') return write(scope, { ...config, locked: false }, by, 'Unlocked', at);
  const next = nextUndo(await readSettingHistory(scope, KEY));
  if (!next) throw new CustomerPriceEditRefused('the agent has not changed a price: nothing to undo');
  return write(
    scope,
    {
      ...config,
      centres: next.earlier?.centres ?? {},
      reachBps: next.earlier?.reachBps ?? DEFAULT_REACH,
      locked: true,
    },
    by,
    undoReason(next.version),
    at,
  );
}
const DEFAULT_REACH = 200;

/** The record as the founder sees it: mode, lock, centres, reach and the agent's log. */
export async function customerPriceView(scope: BusinessScope): Promise<CustomerPriceView> {
  const config = await loadCustomerPriceConfig(scope);
  const history = await readSettingHistory(scope, KEY);
  const log: CustomerPriceView['log'] = [];
  for (const h of history.slice(0, LOG_LENGTH)) {
    const value = CustomerPriceConfig.safeParse(h.value);
    if (!value.success) continue;
    log.push({
      version: h.version,
      at: h.changedAt.toISOString(),
      by: h.changedBy.startsWith('agent:') ? 'agent' : 'founder',
      reason: h.reason,
      report: value.data.report,
    });
  }
  return {
    mode: config.mode,
    noticeLive: config.noticeLive,
    locked: config.locked,
    reachBps: config.reachBps,
    centres: config.centres,
    canUndo: nextUndo(history) !== null,
    log,
  };
}
