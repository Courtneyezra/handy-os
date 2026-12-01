/** Orchestration's settings are in the one registry, so the one writer takes them. */
import { describe, expect, it } from 'vitest';
import { isRegisteredSettingKey } from '@handy-os/contracts';
import { QUOTE_WAIT_SETTING_KEYS } from './quote-wait';
import { MATCHING_SETTING_KEYS, OFFER_TIMEOUT_SETTING, ROUTING_SETTING_KEYS } from './settings';
import { FREE_EXTRAS_SETTING } from './picks';

describe("orchestration's settings", () => {
  it('are every one in the settings registry', () => {
    const keys = [
      ...Object.values(ROUTING_SETTING_KEYS),
      ...Object.values(MATCHING_SETTING_KEYS),
      OFFER_TIMEOUT_SETTING,
      FREE_EXTRAS_SETTING,
      ...QUOTE_WAIT_SETTING_KEYS,
    ];
    // The held-price line is the founder's to word, with the other wait lines.
    expect(QUOTE_WAIT_SETTING_KEYS).toContain('quote_wait.review_line');
    expect(keys.filter((key) => !isRegisteredSettingKey(key))).toEqual([]);
  });
});
