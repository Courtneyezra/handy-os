/** Orchestration's settings are in the one registry, so the one writer takes them. */
import { describe, expect, it } from 'vitest';
import { isRegisteredSettingKey } from '@handy-os/contracts';
import { QUOTE_WAIT_SETTING_KEYS } from './quote-wait';
import {
  DAYS_HOLD_SETTING,
  MATCHING_SETTING_KEYS,
  OFFER_TIMEOUT_SETTING,
  ROUTING_SETTING_KEYS,
} from './settings';

describe("orchestration's settings", () => {
  it('are every one in the settings registry', () => {
    const keys = [
      ...Object.values(ROUTING_SETTING_KEYS),
      ...Object.values(MATCHING_SETTING_KEYS),
      OFFER_TIMEOUT_SETTING,
      DAYS_HOLD_SETTING,
      ...QUOTE_WAIT_SETTING_KEYS,
    ];
    expect(QUOTE_WAIT_SETTING_KEYS).toHaveLength(7);
    expect(keys.filter((key) => !isRegisteredSettingKey(key))).toEqual([]);
  });
});
