import { describe, expect, it } from 'vitest';
import { detectOptOut } from './opt-out-detect';
import { optOutCovers } from '@handy-os/identity';

describe('carrier keyword boundary', () => {
  it.each(['STOP', 'stop', ' Stop ', ' stop ', 'unsubscribe', 'Unsubscribe'])(
    'withdraws all contact for the whole keyword %s',
    (body) => {
      const result = detectOptOut(body)!;
      expect(result).toMatchObject({ scope: 'all', rule: 'exact' });
      expect(optOutCovers(result.scope, 'service_reply', { channel: 'call' })).toBe(true);
      expect(optOutCovers(result.scope, 'service_reply', { channel: 'whatsapp' })).toBe(true);
    },
  );
  it.each([
    'STOP!',
    'Unsubscribe.',
    ' stop! ',
    'Unsubscribe!',
    'Stop.',
    'S.T.O.P',
    'STOP🤚',
    '(Unsubscribe)',
    'STOP!!',
    'Please stop',
    'S T O P',
    'S.T.O.P',
    'STOP✅',
    '(STOP!)',
    'Unsubscribe!!',
    'STOP ALL',
    'Can you stop the leak?',
    'Please do not call me.',
    'STOP\nI have received no messages',
    '',
    null,
  ])('leaves non-keyword %s to structured classification', (body) => expect(detectOptOut(body)).toBeNull());
});
