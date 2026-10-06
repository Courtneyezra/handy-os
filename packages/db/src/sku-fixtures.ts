/**
 * A small invented catalogue for tests and the synthetic seed: a few pieces of work with a list
 * price and a few materials with a list cost. The codes, names and prices are made up for this
 * repository; importing the business's real catalogue is a later change with its own review.
 */
import type { JobCategory, SkuKind, SkuShape } from '@handy-os/contracts';
import type { SkuTier } from './schema';

export interface SkuFixture {
  code: string;
  kind: SkuKind;
  name: string;
  category: JobCategory;
  customerDescription?: string;
  unitLabel?: string;
  shape?: SkuShape;
  pricePence?: number;
  scheduleMinutes?: number;
  pricePerUnitPence?: number;
  minimumUnits?: number;
  minutesPerUnit?: number;
  setupMinutes?: number;
  tiers?: SkuTier[];
  offPeakWeekendPremiumPence?: number;
  unitCostPence?: number;
  supplier?: string;
  supplierItemNumber?: string;
  isActive?: boolean;
}

export const FIXTURE_SERVICE_SKUS: readonly SkuFixture[] = [
  {
    code: 'TAP-CARTRIDGE-01',
    kind: 'service',
    name: 'Replace a tap cartridge',
    category: 'plumbing_minor',
    customerDescription: 'Isolate the water, swap the worn cartridge and test for drips.',
    shape: 'fixed',
    pricePence: 8500,
    scheduleMinutes: 45,
  },
  {
    code: 'TV-MOUNT-01',
    kind: 'service',
    name: 'Mount a TV on the wall',
    category: 'tv_mounting',
    customerDescription: 'Fix the bracket to the wall, hang the TV and tidy the cables.',
    shape: 'fixed',
    pricePence: 7500,
    scheduleMinutes: 60,
    offPeakWeekendPremiumPence: 1000,
  },
  {
    code: 'SHELF-FIT-01',
    kind: 'service',
    name: 'Fit shelves',
    category: 'shelving',
    customerDescription: 'Mark out, drill, plug and fix each shelf level.',
    unitLabel: 'shelf',
    shape: 'per_unit',
    pricePerUnitPence: 3500,
    minimumUnits: 2,
    minutesPerUnit: 20,
    setupMinutes: 15,
  },
  {
    code: 'DOOR-HANG-01',
    kind: 'service',
    name: 'Hang an internal door',
    category: 'door_fitting',
    customerDescription: 'Trim to fit, cut in the hinges and hang the door.',
    unitLabel: 'door',
    shape: 'per_unit',
    pricePerUnitPence: 9000,
    minimumUnits: 1,
    minutesPerUnit: 75,
    setupMinutes: 15,
  },
  {
    code: 'WASTE-LOAD-01',
    kind: 'service',
    name: 'Take away rubbish',
    category: 'waste_removal',
    customerDescription: 'Load, remove and dispose of it at a licensed site.',
    unitLabel: 'van load',
    shape: 'tiered',
    tiers: [
      { label: 'Small van load', pricePence: 8000, scheduleMinutes: 60 },
      { label: 'Medium van load', pricePence: 16000, scheduleMinutes: 75 },
      { label: 'Full van load', pricePence: 28000, scheduleMinutes: 90 },
    ],
  },
  {
    code: 'SEAL-BATH-01',
    kind: 'service',
    name: 'Reseal a bath or shower',
    category: 'silicone_sealant',
    customerDescription: 'Strip the old sealant, clean and dry the joint, and reseal.',
    shape: 'fixed',
    pricePence: 6500,
    scheduleMinutes: 45,
  },
  {
    code: 'OLD-SERVICE-01',
    kind: 'service',
    name: 'A service no longer offered',
    category: 'other',
    shape: 'fixed',
    pricePence: 5000,
    scheduleMinutes: 30,
    isActive: false,
  },
];

export const FIXTURE_MATERIAL_SKUS: readonly SkuFixture[] = [
  {
    code: 'MAT-TAP-CART-35',
    kind: 'material',
    name: '35mm ceramic tap cartridge',
    category: 'plumbing_minor',
    unitLabel: 'each',
    unitCostPence: 899,
    supplier: 'fixture-supplies',
    supplierItemNumber: 'FX-1001',
  },
  {
    code: 'MAT-SILICONE-WHT',
    kind: 'material',
    name: 'Sanitary silicone, white, 310ml',
    category: 'silicone_sealant',
    unitLabel: 'tube',
    unitCostPence: 649,
    supplier: 'fixture-supplies',
    supplierItemNumber: 'FX-1002',
  },
  {
    code: 'MAT-PTFE',
    kind: 'material',
    name: 'PTFE tape, 12m roll',
    category: 'plumbing_minor',
    unitLabel: 'roll',
    unitCostPence: 99,
  },
  {
    code: 'MAT-PLUGS-BROWN',
    kind: 'material',
    name: 'Brown wall plugs, pack of 100',
    category: 'general_fixing',
    unitLabel: 'pack',
    unitCostPence: 249,
  },
  {
    code: 'MAT-SHELF-BRKT',
    kind: 'material',
    name: 'Shelf brackets, 200mm, pair',
    category: 'shelving',
    unitLabel: 'pair',
    unitCostPence: 549,
  },
  {
    code: 'MAT-TV-BRACKET-55',
    kind: 'material',
    name: 'Tilting TV bracket, up to 55 inch',
    category: 'tv_mounting',
    unitLabel: 'each',
    unitCostPence: 1999,
  },
  {
    code: 'MAT-HINGE-75',
    kind: 'material',
    name: '75mm butt hinges, pair',
    category: 'door_fitting',
    unitLabel: 'pair',
    unitCostPence: 399,
  },
  {
    code: 'MAT-EMULSION-25',
    kind: 'material',
    name: 'Matt emulsion, white, 2.5 litres',
    category: 'painting',
    unitLabel: 'tin',
    unitCostPence: 1499,
  },
  {
    code: 'MAT-DISCONTINUED',
    kind: 'material',
    name: 'An item the supplier no longer sells',
    category: 'other',
    unitLabel: 'each',
    unitCostPence: 500,
    isActive: false,
  },
];

export const FIXTURE_SKUS: readonly SkuFixture[] = [...FIXTURE_SERVICE_SKUS, ...FIXTURE_MATERIAL_SKUS];
