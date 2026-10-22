/**
 * Which model each role runs on is configuration: the default stands unless a deploy names a model
 * the product can both reach and price.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_SETTINGS, modelServes, modelSetting } from './settings';
import { COMPOSER_MODEL, LEAD_MODEL, QUOTE_MODEL, ROUTER_MODEL, SPECIALIST_MODEL } from './clients';

afterEach(() => vi.restoreAllMocks());

describe('a role model setting', () => {
  it('leaves every role on its default when nothing is set', () => {
    expect({ ROUTER_MODEL, SPECIALIST_MODEL, COMPOSER_MODEL, LEAD_MODEL, QUOTE_MODEL }).toEqual({
      ROUTER_MODEL: 'claude-haiku-5-5',
      SPECIALIST_MODEL: 'claude-sonnet-5-5',
      COMPOSER_MODEL: 'claude-sonnet-5-5',
      LEAD_MODEL: 'claude-sonnet-5-5',
      QUOTE_MODEL: 'claude-sonnet-5-5',
    });
  });

  it("takes the deploy's model where the product can reach and price it", () => {
    expect(modelSetting('quote', 'claude-sonnet-5-5', { HANDY_MODEL_QUOTE: 'claude-opus-5-5' })).toBe(
      'claude-opus-5-5',
    );
    expect(modelSetting('media', 'gemini-3.6-flash', { HANDY_MODEL_MEDIA: ' gemini-3.1-pro-preview ' })).toBe(
      'gemini-3.1-pro-preview',
    );
  });

  it('ignores, with a warning, a model it cannot reach or price, and a text model asked to read video', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(modelSetting('router', 'claude-haiku-5-5', { HANDY_MODEL_ROUTER: 'gpt-4o' })).toBe(
      'claude-haiku-5-5',
    );
    expect(modelSetting('media', 'gemini-3.6-flash', { HANDY_MODEL_MEDIA: 'claude-sonnet-5-5' })).toBe(
      'gemini-3.6-flash',
    );
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]![0])).toContain('HANDY_MODEL_ROUTER');
  });

  it('names one variable for each role', () => {
    expect(Object.values(MODEL_SETTINGS)).toEqual([
      'HANDY_MODEL_ROUTER',
      'HANDY_MODEL_SPECIALIST',
      'HANDY_MODEL_COMPOSER',
      'HANDY_MODEL_LEAD',
      'HANDY_MODEL_QUOTE',
      'HANDY_MODEL_MEDIA',
    ]);
    expect(modelServes('lead', 'claude-opus-5-5')).toBe(true);
    expect(modelServes('media', 'gemini-3.6-flash')).toBe(true);
    expect(modelServes('media', 'claude-opus-5-5')).toBe(false);
  });
});
