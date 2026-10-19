import { expect, it } from 'vitest';
import { recordFact } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { leadBriefOf, leadThreadOf, recordLeadBrief } from './desk-case';

it('persists field and note values, confidence and source through the case record', () => {
  const { file, turn } = openConversation({ text: 'Two shelves in the study, NG9 2AB' });
  const { messages, byTurn } = leadThreadOf(file);
  expect(
    recordLeadBrief(
      file,
      {
        category: 'shelving',
        fields: {
          shelf_count: { value: '2', confidence: 0.85, evidence: 1 },
          postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 },
        },
        notes: { room: { value: 'study', confidence: 0.9, evidence: 1 } },
      },
      messages,
      () => turn.id,
      {},
    ),
  ).toEqual([]);
  const brief = leadBriefOf(file, byTurn);
  expect(brief.fields).toEqual({
    shelf_count: { value: '2', confidence: 0.85, evidence: 1 },
    postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 },
  });
  expect(brief.notes).toEqual({ room: { value: 'study', confidence: 0.9, evidence: 1 } });
  expect(brief.category).toBe('shelving');
});

it('keeps a recorded locality as a note rather than inventing a postcode', () => {
  const { file, turn } = openConversation({ text: 'I am in Gedling' });
  recordFact(file, {
    key: 'location',
    value: 'Gedling',
    source: { kind: 'thread', turnId: turn.id },
    by: 'agent:lead',
    confidence: 0.9,
  });
  const brief = leadBriefOf(file, leadThreadOf(file).byTurn);
  expect(brief.fields).not.toHaveProperty('postcode');
  expect(brief.notes?.location).toMatchObject({ value: 'Gedling', evidence: 1 });
});
