/**
 * Reference rates by job category: what the local market pays an hour for each kind of work, and
 * the least any tradesperson turns up for. The reference anchors the model's price and sets each
 * line's floor.
 *
 * Market: Nottingham and the East Midlands. Collected March 2026 from public trade directories
 * and task marketplaces. All amounts are pence.
 *
 * Lifted from handyservices-app `server/contextual-pricing/reference-rates.ts`; see
 * docs/pricing-provenance.md.
 */
import { JOB_CATEGORIES, type JobCategory } from '@handy-os/contracts';

export interface CategoryRate {
  /** The typical rate an hour. */
  hourly: number;
  /** The minimum charge: the cost of turning up at all. */
  min: number;
  /** The low and the high end of the market's hourly range. */
  low: number;
  high: number;
  /** Where the figures came from. */
  source: string;
}

export const CATEGORY_RATES: Readonly<Record<JobCategory, CategoryRate>> = {
  general_fixing: { hourly: 3000, min: 5500, low: 2500, high: 4000, source: 'general handyman average' },
  flat_pack: { hourly: 2800, min: 5500, low: 2000, high: 3500, source: 'furniture assembly rates' },
  tv_mounting: {
    hourly: 3500,
    min: 5000,
    low: 3000,
    high: 5000,
    source: 'TV mounting, usually a fixed price',
  },
  carpentry: { hourly: 4000, min: 5500, low: 3500, high: 5000, source: 'carpenter rates' },
  curtain_blinds: {
    hourly: 3000,
    min: 5500,
    low: 2500,
    high: 4000,
    source: 'curtain and blind fitting rates',
  },
  door_fitting: {
    hourly: 3500,
    min: 6000,
    low: 3000,
    high: 5000,
    source: 'door fitting, including planing and trimming',
  },
  plumbing_minor: {
    hourly: 4500,
    min: 6000,
    low: 4000,
    high: 6500,
    source: 'plumber rates, including call-out',
  },
  electrical_minor: { hourly: 5000, min: 6500, low: 4500, high: 7000, source: 'electrician rates' },
  painting: { hourly: 3000, min: 8000, low: 2500, high: 4000, source: 'painter and decorator rates' },
  tiling: { hourly: 4000, min: 6000, low: 3500, high: 5500, source: 'tiler rates' },
  waste_removal: {
    hourly: 2500,
    min: 5500,
    low: 2000,
    high: 3500,
    source: 'waste removal, vehicle costs included',
  },
  plastering: { hourly: 4000, min: 6000, low: 3500, high: 5500, source: 'plasterer rates' },
  lock_change: { hourly: 5000, min: 7000, low: 4500, high: 8000, source: 'locksmith rates' },
  guttering: { hourly: 3500, min: 5000, low: 3000, high: 5000, source: 'gutter specialist rates' },
  pressure_washing: { hourly: 3000, min: 5000, low: 2500, high: 4500, source: 'pressure washing services' },
  shelving: {
    hourly: 3000,
    min: 5500,
    low: 2500,
    high: 4000,
    source: 'shelving rates; wall type affects time',
  },
  silicone_sealant: { hourly: 2500, min: 5500, low: 2000, high: 3500, source: 'below the plumbing rate' },
  fencing: { hourly: 3500, min: 5000, low: 3000, high: 5000, source: 'fencing rates' },
  flooring: {
    hourly: 3000,
    min: 8000,
    low: 2500,
    high: 4000,
    source: 'flooring rates; higher minimum for preparation',
  },
  furniture_repair: {
    hourly: 3000,
    min: 5500,
    low: 2500,
    high: 4000,
    source: 'as general fixing, higher skill',
  },
  garden_maintenance: { hourly: 2500, min: 5000, low: 2000, high: 3500, source: 'gardener rates' },
  bathroom_fitting: {
    hourly: 5000,
    min: 15000,
    low: 4000,
    high: 6500,
    source: 'bathroom fitter, several trades',
  },
  kitchen_fitting: {
    hourly: 5000,
    min: 20000,
    low: 4000,
    high: 6500,
    source: 'kitchen fitter, several trades',
  },
  windows: { hourly: 3500, min: 5000, low: 3000, high: 4500, source: 'general handyman average, as other' },
  appliances: {
    hourly: 3500,
    min: 5000,
    low: 3000,
    high: 4500,
    source: 'general handyman average, as other',
  },
  paving_decking: {
    hourly: 3500,
    min: 5000,
    low: 3000,
    high: 4500,
    source: 'general handyman average, as other',
  },
  garden_buildings: {
    hourly: 3500,
    min: 5000,
    low: 3000,
    high: 4500,
    source: 'general handyman average, as other',
  },
  other: { hourly: 3500, min: 5000, low: 3000, high: 4500, source: 'general handyman average' },
};

export interface ReferenceRate {
  category: JobCategory;
  hourlyRatePence: number;
  minimumChargePence: number;
  /** The rate pro-rated to the time, never below the minimum charge. */
  calculatedReferencePence: number;
  /** The market's hourly range, raw: the contingency is the business's, not the market's. */
  marketRange: { lowPence: number; highPence: number };
  source: string;
}

/**
 * The reference for a category and a time. The minimum charge always holds: a fifteen-minute job
 * still has the cost of turning up in it. A contingency lifts the rate and the minimum together and
 * leaves the time alone; a negative one is ignored (the reference is never discounted).
 */
export function getReferencePrice(
  category: JobCategory,
  timeEstimateMinutes: number,
  contingencyPercent = 0,
): ReferenceRate {
  const rate = CATEGORY_RATES[category];
  const contingency = 1 + Math.max(0, contingencyPercent) / 100;
  const hourlyRatePence = Math.round(rate.hourly * contingency);
  const minimumChargePence = Math.round(rate.min * contingency);
  const timeBasedPence = Math.round((hourlyRatePence / 60) * timeEstimateMinutes);
  return {
    category,
    hourlyRatePence,
    minimumChargePence,
    calculatedReferencePence: Math.max(timeBasedPence, minimumChargePence),
    marketRange: { lowPence: rate.low, highPence: rate.high },
    source: rate.source,
  };
}

export const getAllCategories = (): JobCategory[] => [...JOB_CATEGORIES];
