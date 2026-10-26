/** Replaying the golden conversations under a settings change (`--settings`, `depends_on_settings`). */
import { describe, expect, it } from 'vitest';
import { parseSettingsFlag, underSettings } from './scenario';

describe('--settings', () => {
  it('reads key=value pairs, a JSON value as JSON and a bare word as a word', () => {
    expect(parseSettingsFlag('voice.emoji=none, calls.offer_threshold_pence=50000')).toEqual({
      'voice.emoji': 'none',
      'calls.offer_threshold_pence': 50_000,
    });
  });

  it('refuses a key that is not a house rule, a value outside its shape, or a pair that is not one', () => {
    expect(() => parseSettingsFlag('pricing.hourly=5000')).toThrow(/--settings/);
    expect(() => parseSettingsFlag('voice.emoji=lots')).toThrow(/voice\.emoji/);
    expect(() => parseSettingsFlag('voice.emoji')).toThrow(/key=value/);
  });

  it('replays only the scenarios that depend on a changed setting, with the new value over their own', () => {
    const scenarios = [
      {
        id: 'a',
        depends_on_settings: ['calls.offer_policy' as const],
        setup: { settings: { 'voice.emoji': 'none' } },
      },
      { id: 'b', depends_on_settings: [], setup: {} },
    ];
    expect(underSettings(scenarios as never[], { 'calls.offer_policy': 'on_request' })).toEqual([
      {
        id: 'a',
        depends_on_settings: ['calls.offer_policy'],
        setup: { settings: { 'voice.emoji': 'none', 'calls.offer_policy': 'on_request' } },
      },
    ]);
  });
});
