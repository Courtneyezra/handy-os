import { describe, expect, it } from 'vitest';
import { serviceOptionEntry, serviceOptionPence } from './service-options';

describe('a service option’s price', () => {
  it('is its fixed amount and its percentage of the work, to the penny, and nothing else', () => {
    expect(serviceOptionPence({ fixedPence: 2_500, percentBps: 0 }, 41_234)).toBe(2_500);
    // The old app's firm-slot premium: £30 and 6% of the work.
    expect(serviceOptionPence({ fixedPence: 3_000, percentBps: 600 }, 20_000)).toBe(4_200);
    expect(serviceOptionPence({ fixedPence: 3_000, percentBps: 600 }, 20_009)).toBe(4_201);
    expect(serviceOptionPence({ fixedPence: 0, percentBps: 600 }, 0)).toBe(0);
  });

  it('refuses a rule or a work figure that is not whole and non-negative', () => {
    expect(() => serviceOptionPence({ fixedPence: -1, percentBps: 0 }, 100)).toThrow(RangeError);
    expect(() => serviceOptionPence({ fixedPence: 0, percentBps: 10_001 }, 100)).toThrow(RangeError);
    expect(() => serviceOptionPence({ fixedPence: 0, percentBps: 600 }, 1.5)).toThrow(RangeError);
  });
});

describe('the service options’ entry on the price record', () => {
  it('is the customer’s choice, each option’s effect on its own line, in the lines’ order', () => {
    const chosen = [
      {
        option: 'photo_report',
        lineKey: 'service_option:photo_report',
        fixedPence: 1_500,
        percentBps: 0,
        workPence: 20_000,
        pricePence: 1_500,
      },
      {
        option: 'arrival_window',
        lineKey: 'service_option:arrival_window',
        fixedPence: 3_000,
        percentBps: 600,
        workPence: 20_000,
        pricePence: 4_200,
      },
    ];
    const entry = serviceOptionEntry(
      chosen,
      ['line_1', 'line_2', 'service_option:photo_report', 'service_option:arrival_window'],
      'service_option:abc',
    );
    expect(entry).toMatchObject({
      name: 'service_option',
      version: 1,
      stage: 'customer_choice',
      appliesTo: 'total',
      effectPence: 5_700,
      perLinePence: [0, 0, 1_500, 4_200],
      settingsVersion: 'service_option:abc',
    });
    expect(entry.inputs.options.map((o) => o.option)).toEqual(['photo_report', 'arrival_window']);
    expect(entry.label).toBe('photo report +£15.00; arrival window +£42.00');
  });
});
