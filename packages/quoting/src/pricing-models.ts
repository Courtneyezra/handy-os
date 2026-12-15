/**
 * How each job category is priced. Not every job is time times a rate, and forcing them all through
 * that is what inflated times: this is the one statement of which category uses which model.
 *
 *   time       time x rate, plus premiums (the regular trades)
 *   per_unit   a count of units x a unit price (TVs, doors, shelves)
 *   fixed      a fee per visit, load or scope, not labour time (waste, locks, gutters)
 *
 * Lifted from handyservices-app `shared/pricing-models.ts`; see docs/pricing-provenance.md.
 */
import type { JobCategory } from '@handy-os/contracts';

export type PricingModel = 'time' | 'fixed' | 'per_unit';

export interface FixedTier {
  id: string;
  label: string;
  pricePence: number;
  scheduleMinutes: number;
}

export interface PricingModelConfig {
  model: PricingModel;
  /** What one unit is, for a per-unit or fixed-fee category. */
  unitLabel?: string;
  /** The reference price of one unit or one load. */
  referenceUnitPricePence?: number;
  /** Realistic minutes on site for one unit. */
  minutesPerUnit?: number;
  /** The tiers of a fixed-fee category priced by size. */
  fixedTiers?: readonly FixedTier[];
}

export const PRICING_MODELS: Readonly<Record<JobCategory, PricingModelConfig>> = {
  general_fixing: { model: 'time' },
  carpentry: { model: 'time' },
  plumbing_minor: { model: 'time' },
  electrical_minor: { model: 'time' },
  painting: { model: 'time' },
  tiling: { model: 'time' },
  plastering: { model: 'time' },
  fencing: { model: 'time' },
  garden_maintenance: { model: 'time' },
  bathroom_fitting: { model: 'time' },
  kitchen_fitting: { model: 'time' },
  flooring: { model: 'time' },
  windows: { model: 'time' },
  appliances: { model: 'time' },
  paving_decking: { model: 'time' },
  garden_buildings: { model: 'time' },
  other: { model: 'time' },

  tv_mounting: { model: 'per_unit', unitLabel: 'TV', referenceUnitPricePence: 7500, minutesPerUnit: 45 },
  flat_pack: { model: 'per_unit', unitLabel: 'item', referenceUnitPricePence: 6000, minutesPerUnit: 60 },
  shelving: { model: 'per_unit', unitLabel: 'shelf', referenceUnitPricePence: 3500, minutesPerUnit: 20 },
  curtain_blinds: {
    model: 'per_unit',
    unitLabel: 'window',
    referenceUnitPricePence: 4500,
    minutesPerUnit: 30,
  },
  silicone_sealant: {
    model: 'per_unit',
    unitLabel: 'bath/shower',
    referenceUnitPricePence: 6000,
    minutesPerUnit: 45,
  },
  door_fitting: { model: 'per_unit', unitLabel: 'door', referenceUnitPricePence: 9000, minutesPerUnit: 75 },
  furniture_repair: {
    model: 'per_unit',
    unitLabel: 'item',
    referenceUnitPricePence: 5500,
    minutesPerUnit: 60,
  },

  lock_change: { model: 'fixed', unitLabel: 'lock', referenceUnitPricePence: 12000, minutesPerUnit: 45 },
  guttering: { model: 'fixed', unitLabel: 'property', referenceUnitPricePence: 15000, minutesPerUnit: 90 },
  pressure_washing: {
    model: 'fixed',
    unitLabel: 'area',
    referenceUnitPricePence: 18000,
    minutesPerUnit: 120,
  },
  waste_removal: {
    model: 'fixed',
    unitLabel: 'van load',
    fixedTiers: [
      { id: 'small', label: 'Small van load', pricePence: 8000, scheduleMinutes: 60 },
      { id: 'medium', label: 'Medium van load', pricePence: 16000, scheduleMinutes: 75 },
      { id: 'full', label: 'Full van load', pricePence: 28000, scheduleMinutes: 90 },
    ],
  },
};

export const getPricingConfig = (category: JobCategory): PricingModelConfig => PRICING_MODELS[category];
export const getPricingModel = (category: JobCategory): PricingModel => PRICING_MODELS[category].model;

export function getCategoriesByModel(model: PricingModel): JobCategory[] {
  return (Object.keys(PRICING_MODELS) as JobCategory[]).filter((c) => PRICING_MODELS[c].model === model);
}
