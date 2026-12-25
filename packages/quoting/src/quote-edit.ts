/**
 * What a person may change on a quote, and what the engine is asked to price as a result.
 *
 * A person changes the INPUTS and never the price: a line's time, the materials on it (items of
 * the price list, or a receipt priced from the receipt), the wording of its assumptions and its
 * steps, and the lines themselves. There is no field a price could be sent in, and a body that carries one anyway
 * is refused before anything
 * else is read.
 *
 * `validateQuoteEdit` holds the body to that; `planEdit` turns the edit and the version it was made
 * on into the engine's reprice request. Neither prices anything.
 *
 * The validation is lifted from handyservices-app `validateSendBody`
 * (server/comms-v2/ported/price-screen.ts), with the price fields taken out; see
 * docs/pricing-provenance.md.
 */
import {
  MAX_MATERIALS_PER_LINE,
  MAX_TITLE_LENGTH,
  QuoteEditRequest,
  type EstimateConfidence,
  type JobCategory,
  type PriceBasis,
  type TimeSource,
} from '@handy-os/contracts';
import { resolveMaterials, SkuResolutionError } from './engine';
import type { LabourBasis, RepriceLine } from './engine';
import type { MaterialRequest, PricedMaterial, ReceiptMaterial, SkuMaterial } from './engine-types';
import { findMoneyInText, findPriceFields } from './estimator';
import { resolveServiceSku, type SkuLookup } from './sku';

export { MAX_MATERIALS_PER_LINE, MAX_TITLE_LENGTH };

/** A line that is not on the version being edited: a piece of free-text work, or a service from the catalogue. */
export type AddedLine =
  | { title: string; category: JobCategory; minutes: number }
  | { skuCode: string; unitCount?: number; selectedTier?: string };

export interface LineEdit {
  /** The line's key on the version being edited, or a new key for a line being added. */
  lineKey: string;
  /** Take the line off the quote. */
  remove?: true;
  /** The line's time on site, in minutes. */
  minutes?: number;
  /** The line's materials, in full, as they should now stand. Absent leaves them as they are. */
  materials?: MaterialRequest[];
  assumptions?: string[];
  notIncluded?: string[];
  /** What will be done, step by step, as it should now read. Wording only: it never moves a price. */
  steps?: string[];
  add?: AddedLine;
}

export interface QuoteEdit {
  lines: LineEdit[];
}

/** The body's shape is the API contract's (`QuoteEditRequest`): one schema for the route and the writer. */
const QuoteEditBody = QuoteEditRequest;

export type EditValidation = { ok: true; edit: QuoteEdit } | { ok: false; errors: string[] };

/**
 * Hold an edit to what a person may change. `baseLineKeys` are the lines of the version being
 * edited: a line not mentioned is left as it is, a key that is not one of them must be an `add`.
 */
/**
 * A receipt's own cost is the one figure an edit may carry, and only on a receipt: a name, the
 * photo, and no price-list code. Every other price-shaped key is still a typed price.
 */
function priceScanBody(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(priceScanBody);
  if (!input || typeof input !== 'object') return input;
  const record = input as Record<string, unknown>;
  const receipt =
    typeof record.name === 'string' &&
    typeof record.receiptDocumentId === 'string' &&
    !Object.hasOwn(record, 'skuCode');
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (receipt && key === 'receiptUnitPence') continue;
    copy[key] = priceScanBody(value);
  }
  return copy;
}

const isReceipt = (material: MaterialRequest): material is ReceiptMaterial => 'receiptDocumentId' in material;

export class UnknownReceiptError extends Error {
  constructor() {
    super('That receipt photo is not on this job.');
    this.name = 'UnknownReceiptError';
  }
}

export function validateQuoteEdit(
  body: unknown,
  baseLineKeys: readonly string[],
  /** The open either-or options: edited like a line, and never what keeps the quote from being empty. */
  optionKeys: readonly string[] = [],
): EditValidation {
  // First, before anything is read: nobody types a price. A receipt's cost is the receipt's, not a price.
  const priced = [...findPriceFields(priceScanBody(body)), ...findMoneyInText(body)];
  if (priced.length) {
    return {
      ok: false,
      errors: [
        `A price is never typed: remove ${priced.slice(0, 6).join(', ')}. Change the time or the materials and the engine sets the price.`,
      ],
    };
  }
  const parsed = QuoteEditBody.safeParse(body ?? { lines: [] });
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'edit'}: ${i.message}`),
    };
  }

  const errors: string[] = [];
  const base = new Set([...baseLineKeys, ...optionKeys]);
  const seen = new Set<string>();
  const removed = new Set<string>();
  let added = 0;
  for (const line of parsed.data.lines) {
    const { lineKey } = line;
    if (seen.has(lineKey)) {
      errors.push(`Line ${lineKey} appears twice.`);
      continue;
    }
    seen.add(lineKey);
    if (base.has(lineKey)) {
      if (line.add) errors.push(`Line ${lineKey} is already on this quote, so it cannot be added.`);
      if (line.remove) {
        removed.add(lineKey);
        if (line.minutes != null || line.materials)
          errors.push(`Line ${lineKey} is being removed, so it takes no other change.`);
      }
    } else if (!line.add) {
      errors.push(`Line ${lineKey} is not on this quote. To add a line, say what it is.`);
    } else {
      added += 1;
      if (line.remove) errors.push(`Line ${lineKey} cannot be added and removed at once.`);
      if (line.minutes != null) errors.push(`Line ${lineKey}: an added line's time goes with what it is.`);
    }
    const materials = line.materials ?? [];
    const codes = materials.flatMap((m) => ('skuCode' in m ? [m.skuCode] : []));
    for (const code of new Set(codes.filter((c, i) => codes.indexOf(c) !== i)))
      errors.push(`Line ${lineKey}: ${code} is listed twice. Give it once with the whole quantity.`);
    const photos = materials.flatMap((m) => (isReceipt(m) ? [m.receiptDocumentId] : []));
    if (new Set(photos).size !== photos.length)
      errors.push(`Line ${lineKey}: that receipt photo is listed twice.`);
  }
  if (baseLineKeys.filter((key) => !removed.has(key)).length + added < 1)
    errors.push('Every line was removed. A quote needs at least one line.');
  return errors.length ? { ok: false, errors } : { ok: true, edit: parsed.data as QuoteEdit };
}

/**
 * What the assigned handyman may change when he checks the quote (PRD requirement 17): a line's time
 * and its materials, nothing else. The lines themselves and their wording are the quote's: adding or
 * taking off a line, or rewording what it assumes or leaves out, is Ben's (the operator's edit) or a
 * redraft, and is refused here with the reason. His labour rate and the materials markup are never
 * in an edit at all (`validateQuoteEdit` refuses any price). Work found on site is the extra-work
 * path, not this one.
 *
 * Proved by quote-edit.test.ts.
 */
export function handymanEditLimits(
  edit: QuoteEdit,
  base: ReadonlyArray<Pick<BaseLine, 'lineKey' | 'assumptions' | 'notIncluded' | 'scopeSteps'>>,
): string[] {
  const byKey = new Map(base.map((line) => [line.lineKey, line]));
  const errors: string[] = [];
  for (const line of edit.lines) {
    if (line.add)
      errors.push(`Line ${line.lineKey}: you change the time and the materials; to add work, ask Ben.`);
    if (line.remove)
      errors.push(
        `Line ${line.lineKey}: you change the time and the materials; to take a line off, ask Ben.`,
      );
    const held = byKey.get(line.lineKey);
    if (!held) continue;
    if (
      (line.assumptions && !sameWords(line.assumptions, held.assumptions)) ||
      (line.notIncluded && !sameWords(line.notIncluded, held.notIncluded)) ||
      (line.steps && !sameWords(line.steps, held.scopeSteps ?? []))
    )
      errors.push(`Line ${line.lineKey}: the wording is the quote’s; you change the time and the materials.`);
  }
  return errors;
}

// ---------------------------------------------------------------- from an edit to a reprice request

/** A line of the version being edited, as the plan needs it. */
export interface BaseLine {
  lineKey: string;
  description: string;
  category: JobCategory;
  priceBasis: PriceBasis;
  skuId: string | null;
  unitCount: number | null;
  selectedTier: string | null;
  fixedTier: string | null;
  minutes: number;
  aiMinutes: number | null;
  minutesLow: number | null;
  minutesHigh: number | null;
  allowanceMinutes: number;
  timeSource: TimeSource;
  confidence: EstimateConfidence | null;
  checkThis: boolean;
  checkReason: string | null;
  flags: string[];
  assumptions: string[];
  notIncluded: string[];
  /** What the work is, step by step; carried to the next version as it stands. */
  scopeSteps?: string[];
  /** The line's sub-categories; absent is none. */
  subcategories?: string[];
  unresolved: string | null;
  aiLabourPence: number | null;
  labourPence: number;
  materials: PricedMaterial[];
}

/** What a line carries beside its price: everything the price writer stores that the engine does not compute. */
export interface LineFacts {
  lineKey: string;
  skuId: string | null;
  unitCount: number | null;
  selectedTier: string | null;
  /** Time on site. */
  minutes: number;
  aiMinutes: number | null;
  minutesLow: number | null;
  minutesHigh: number | null;
  allowanceMinutes: number;
  timeSource: TimeSource;
  confidence: EstimateConfidence | null;
  checkThis: boolean;
  checkReason: string | null;
  flags: string[];
  assumptions: string[];
  notIncluded: string[];
  /** What the work is, step by step, for the customer. Absent is none. */
  scopeSteps?: string[];
  /** Which skills inside the category the work needs, carried to the next version as they stand. */
  subcategories?: string[];
  unresolved: string | null;
  aiLabourPence: number | null;
}

export interface PlannedLine {
  reprice: RepriceLine;
  facts: LineFacts;
}

export interface EditPlan {
  lines: PlannedLine[];
  /** Whether the edit changes anything at all. */
  changed: boolean;
}

export type Editor = 'handyman' | 'operator';

const materialKey = (material: PricedMaterial | MaterialRequest): string => {
  if ('receiptDocumentId' in material && material.receiptDocumentId) {
    const cost = 'unitCostPence' in material ? material.unitCostPence : material.receiptUnitPence;
    return `receipt:${material.receiptDocumentId}:${material.quantity}:${cost}`;
  }
  const code = 'skuCode' in material ? material.skuCode : '';
  return `sku:${code}:${material.quantity}`;
};

const sameMaterials = (a: readonly PricedMaterial[], b: readonly MaterialRequest[]) => {
  if (a.length !== b.length) return false;
  const have = new Map<string, number>();
  for (const material of a) have.set(materialKey(material), (have.get(materialKey(material)) ?? 0) + 1);
  return b.every((material) => {
    const key = materialKey(material);
    const count = have.get(key) ?? 0;
    if (!count) return false;
    have.set(key, count - 1);
    return true;
  });
};
const sameWords = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export function labourBasisOf(
  line: Pick<
    BaseLine,
    'priceBasis' | 'labourPence' | 'aiLabourPence' | 'aiMinutes' | 'allowanceMinutes' | 'minutes'
  >,
): LabourBasis {
  if (
    line.priceBasis === 'catalogue' ||
    line.priceBasis === 'fixed_tier' ||
    line.priceBasis === 'service_option'
  )
    return { kind: 'held', basis: line.priceBasis, labourPence: line.labourPence };
  // A line of materials alone keeps having no labour through a later edit of the quote.
  if (line.priceBasis === 'reference' && line.labourPence === 0 && line.minutes === 0)
    return { kind: 'held', basis: 'reference', labourPence: 0 };
  if (line.priceBasis === 'reference' || line.aiLabourPence == null || line.aiMinutes == null)
    return { kind: 'reference' };
  // The engine priced this line at the AI's time: an edited time is priced at the same rate a minute.
  return {
    kind: 'scaled',
    pricedLabourPence: line.aiLabourPence,
    pricedMinutes: line.aiMinutes + line.allowanceMinutes,
  };
}

/**
 * The lines the edit leaves, as the engine is to price them. A line the edit does not touch keeps
 * what it had, down to the unit cost its materials were priced at; a materials list the edit sets
 * is read from the price list as it stands now, and refuses anything that is not on it.
 */
async function plannedMaterials(
  lineKey: string,
  current: readonly PricedMaterial[],
  requested: readonly MaterialRequest[] | undefined,
  deps: { skuLookup: SkuLookup; hasReceipt: (documentId: string) => Promise<boolean> | boolean },
): Promise<PricedMaterial[]> {
  // An allowance is not in an edit's vocabulary (a price-list code or a receipt): it stays on the
  // line through an edit of the line's other materials, and so does a price-list item's flag that
  // the customer supplies it.
  const allowances = current.filter((material) => material.estimate);
  const listed = current.filter((material) => !material.estimate);
  if (!requested || sameMaterials(listed, requested)) return [...current];
  const supplied = new Set(listed.filter((m) => m.customerSupplies && m.skuCode).map((m) => m.skuCode));
  const skus = requested.filter((material): material is SkuMaterial => 'skuCode' in material);
  const receipts = requested.filter(isReceipt);
  const resolved = skus.length
    ? ((await resolveMaterials([{ id: lineKey, materials: skus }], deps.skuLookup)).get(lineKey) ?? [])
    : [];
  const pricedReceipts: PricedMaterial[] = [];
  for (const receipt of receipts) {
    if (!(await deps.hasReceipt(receipt.receiptDocumentId))) throw new UnknownReceiptError();
    pricedReceipts.push({
      skuId: null,
      skuCode: null,
      name: receipt.name,
      quantity: receipt.quantity,
      unitCostPence: receipt.receiptUnitPence,
      receiptDocumentId: receipt.receiptDocumentId,
    });
  }
  return [
    ...resolved.map((material) =>
      supplied.has(material.skuCode) ? { ...material, customerSupplies: true } : material,
    ),
    ...pricedReceipts,
    ...allowances,
  ];
}

export async function planEdit(
  base: readonly BaseLine[],
  edit: QuoteEdit,
  deps: {
    skuLookup: SkuLookup;
    editor: Editor;
    scheduledDate?: string | undefined;
    hasReceipt: (documentId: string) => Promise<boolean> | boolean;
  },
): Promise<EditPlan> {
  const { skuLookup, editor, scheduledDate } = deps;
  const edits = new Map(edit.lines.map((l) => [l.lineKey, l]));
  const lines: PlannedLine[] = [];
  let changed = false;

  for (const line of base) {
    const change = edits.get(line.lineKey);
    if (change?.remove) {
      changed = true;
      continue;
    }
    const minutes = change?.minutes ?? line.minutes;
    const timeMoved = minutes !== line.minutes;
    const materials = await plannedMaterials(line.lineKey, line.materials, change?.materials, deps);
    if (change?.materials && !sameMaterials(line.materials, change.materials)) changed = true;
    const assumptions = change?.assumptions ?? line.assumptions;
    const notIncluded = change?.notIncluded ?? line.notIncluded;
    const scopeSteps = change?.steps ?? line.scopeSteps ?? [];
    if (
      timeMoved ||
      !sameWords(assumptions, line.assumptions) ||
      !sameWords(notIncluded, line.notIncluded) ||
      !sameWords(scopeSteps, line.scopeSteps ?? [])
    )
      changed = true;
    lines.push({
      reprice: {
        lineId: line.lineKey,
        description: line.description,
        category: line.category,
        timeEstimateMinutes: minutes + line.allowanceMinutes,
        labour: labourBasisOf(line),
        materials,
        fixedTier: line.fixedTier,
      },
      facts: {
        lineKey: line.lineKey,
        skuId: line.skuId,
        unitCount: line.unitCount,
        selectedTier: line.selectedTier,
        minutes,
        aiMinutes: line.aiMinutes,
        minutesLow: line.minutesLow,
        minutesHigh: line.minutesHigh,
        allowanceMinutes: line.allowanceMinutes,
        timeSource: timeMoved ? editor : line.timeSource,
        confidence: line.confidence,
        checkThis: line.checkThis,
        checkReason: line.checkReason,
        flags: line.flags,
        assumptions,
        notIncluded,
        scopeSteps,
        subcategories: line.subcategories ?? [],
        unresolved: line.unresolved,
        aiLabourPence: line.aiLabourPence,
      },
    });
  }

  const baseKeys = new Set(base.map((l) => l.lineKey));
  for (const change of edit.lines) {
    if (!change.add || baseKeys.has(change.lineKey)) continue;
    changed = true;
    const addedMaterials = await plannedMaterials(change.lineKey, [], change.materials, deps);
    const facts = {
      lineKey: change.lineKey,
      minutesLow: null,
      minutesHigh: null,
      allowanceMinutes: 0,
      confidence: null,
      checkThis: true,
      checkReason: `added by the ${editor}, not estimated`,
      flags: [],
      assumptions: change.assumptions ?? [],
      notIncluded: change.notIncluded ?? [],
      scopeSteps: change.steps ?? [],
      unresolved: null,
      aiLabourPence: null,
    };
    const common = { lineId: change.lineKey, materials: addedMaterials };
    if ('skuCode' in change.add) {
      const sku = await skuLookup.service(change.add.skuCode);
      const priced = sku ? resolveServiceSku(sku, { ...change.add, scheduledDate }) : null;
      if (!sku || !priced) {
        throw new SkuResolutionError([
          {
            lineId: change.lineKey,
            skuCode: change.add.skuCode,
            ...(change.add.selectedTier ? { selectedTier: change.add.selectedTier } : {}),
            ...(change.add.unitCount != null ? { unitCount: change.add.unitCount } : {}),
          },
        ]);
      }
      lines.push({
        reprice: {
          ...common,
          description: sku.name,
          category: sku.category,
          timeEstimateMinutes: priced.scheduleMinutes,
          labour: { kind: 'held', basis: 'catalogue', labourPence: priced.pricePence },
        },
        facts: {
          ...facts,
          skuId: sku.id,
          unitCount: priced.effectiveUnitCount,
          selectedTier: change.add.selectedTier ?? null,
          minutes: priced.scheduleMinutes,
          // A service from the catalogue is measured from the catalogue's time.
          aiMinutes: priced.scheduleMinutes,
          timeSource: 'catalogue',
        },
      });
    } else {
      lines.push({
        reprice: {
          ...common,
          description: change.add.title,
          category: change.add.category,
          timeEstimateMinutes: change.add.minutes,
          // A line with no time is materials alone (a receipt above what the quote allowed): there
          // is no labour to price, so no reference rate, minimum or floor is put on it.
          labour:
            change.add.minutes === 0
              ? { kind: 'held', basis: 'reference', labourPence: 0 }
              : { kind: 'reference' },
        },
        facts: {
          ...facts,
          skuId: null,
          unitCount: null,
          selectedTier: null,
          minutes: change.add.minutes,
          // Nothing estimated a line of free text: there is no time for a band to be measured from.
          aiMinutes: null,
          timeSource: editor,
        },
      });
    }
  }
  return { lines, changed };
}
