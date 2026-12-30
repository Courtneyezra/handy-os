/**
 * HAO-1434: Zaid's first reading of an eleven-job list used all of its 1,500 tokens and came back cut
 * off. A first reading is given the room a re-price has.
 */
import { openConversation } from '@handy-os/desk/testing';
import { expect, it } from 'vitest';
import type { ModelClient, StructuredCall } from '../models/shape';
import { INTAKE_MAX_TOKENS, readIntakeLines } from './intake';

it('asks the first reading for room for a long list of jobs', async () => {
  const { file, turn } = openConversation({ text: 'Eleven jobs: tap, door, shelves, and more. NG5 6FT' });
  const seen: number[] = [];
  const client: ModelClient = {
    structured: async (call: StructuredCall<unknown>) => {
      seen.push(call.maxTokens ?? 0);
      return {
        output: null,
        record: {} as never,
        refused: false,
        error: 'the answer was cut off at its token limit (finish_reason length)',
      };
    },
  } as ModelClient;
  const read = await readIntakeLines(file, turn, file.parties[0]!, client);
  expect(read).toEqual({ error: 'the answer was cut off at its token limit (finish_reason length)' });
  expect(seen).toEqual([INTAKE_MAX_TOKENS]);
  expect(INTAKE_MAX_TOKENS).toBeGreaterThanOrEqual(4000);
});
