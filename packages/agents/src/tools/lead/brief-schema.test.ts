import { describe, expect, it } from 'vitest';
import { jobFieldKey } from '@handy-os/domain';
import { briefProviderSchema } from './brief-schema';
import { runLeadTool } from '.';
import { configFor, leadCase, thread, toolContext } from './test-case';

describe('stable brief provider vocabulary', () => {
  it('accepts fields for a category selected after the schema was built', async () => {
    const schema = briefProviderSchema(null);
    const c = leadCase({ thread: thread(['customer', 'Fit shelves and curtain poles on brick walls']) });
    const ctx = toolContext(c);
    const mounted = configFor('chat_scoping').tools;
    const input = schema.parse({
      category: 'odd_jobs',
      notes: '',
      settled_questions: [],
      fields: [
        {
          key: 'job_type',
          job: null,
          value: 'fit shelves; fit curtain pole',
          confidence: 1,
          evidence_message: 1,
        },
        { key: 'wall_type', job: 'fit shelves', value: 'brick', confidence: 1, evidence_message: 1 },
      ],
    });
    expect((await runLeadTool('update_brief', input, mounted, ctx)).refused).toBeUndefined();
    expect(c.brief.fields[jobFieldKey('wall_type', 'fit shelves')]?.value).toBe('brick');
    expect(c.brief.fields[jobFieldKey('wall_type', 'fit curtain pole')]).toBeUndefined();
    const update = schema.parse({
      ...input,
      category: 'tap_replacement',
      fields: [{ key: 'door_type', job: null, value: 'internal', confidence: 1, evidence_message: 1 }],
    });
    expect((await runLeadTool('update_brief', update, mounted, ctx)).result).toMatchObject({
      dropped: expect.arrayContaining(['door_type']),
    });
  });
});
