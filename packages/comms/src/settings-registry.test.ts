/** The settings comms reads are in the one registry, so the one writer takes them. */
import { describe, expect, it } from 'vitest';
import { APPROVED_TEMPLATE_SETTING, isRegisteredSettingKey } from '@handy-os/contracts';
import { CALL_SETTING_KEYS } from './call-settings';
import { EMAIL_LOG_ADDRESSES_SETTING, EMAIL_LOG_IMPORTED_SETTING } from './email-log';
import { KNOWN_SUPPLIERS_SETTING } from './prefilter';
import { SENDER_KEYS, senderSwitchKey } from './sender-registry';

describe("comms's settings", () => {
  it('are every one in the settings registry', () => {
    const keys = [
      ...Object.values(CALL_SETTING_KEYS),
      'call.first_enabled',
      'app.public_origin',
      APPROVED_TEMPLATE_SETTING,
      EMAIL_LOG_ADDRESSES_SETTING,
      EMAIL_LOG_IMPORTED_SETTING,
      KNOWN_SUPPLIERS_SETTING,
      ...SENDER_KEYS.map(senderSwitchKey),
    ];
    expect(keys.filter((key) => !isRegisteredSettingKey(key))).toEqual([]);
  });
});
