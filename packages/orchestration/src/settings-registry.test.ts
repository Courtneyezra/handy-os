/** Orchestration's settings are in the one registry, so the one writer takes them. */
import { describe, expect, it } from 'vitest';
import { isRegisteredSettingKey } from '@handy-os/contracts';
import { MATCHING_SETTING_KEYS, OFFER_TIMEOUT_SETTING, ROUTING_SETTING_KEYS } from './settings';

describe("orchestration's settings", () => {
  it('are every one in the settings registry', () => {
    const keys = [
      ...Object.values(ROUTING_SETTING_KEYS),
      ...Object.values(MATCHING_SETTING_KEYS),
      OFFER_TIMEOUT_SETTING,
    ];
    expect(keys.filter((key) => !isRegisteredSettingKey(key))).toEqual([]);
  });
});
