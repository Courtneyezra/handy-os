import { expect, it } from 'vitest';
import { detectOptOut } from './opt-out-detect';

it.each(['STOP', ' stop ', 'Unsubscribe', ' unsubscribe '])(
  'recognizes only the whole carrier keyword %s',
  (body) => {
    expect(detectOptOut(body)).toMatchObject({ scope: 'all', rule: 'exact' });
  },
);
it.each([
  'STOP!',
  'Unsubscribe.',
  ' unsubscribe! ',
  'S.T.O.P',
  'STOP🤚',
  '(Unsubscribe)',
  'STOP!!',
  'Please stop',
  'Can you stop the leak?',
  'stop by on Friday',
  'no messages',
  'text only please',
  'STOP\nI have received no messages',
  '',
  null,
  undefined,
])('defers non-keyword %s to the model', (body) => {
  expect(detectOptOut(body)).toBeNull();
});
