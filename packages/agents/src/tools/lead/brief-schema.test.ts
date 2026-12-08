import { describe, expect, it } from 'vitest';
import { jobFieldKey } from '@handy-os/domain';
import { briefProviderSchema } from './brief-schema';
import { runLeadTool, scopingStillNeeded } from '.';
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
      customer_name: '',
      customer_name_message: 0,
      offer_mention_message: 0,
      fields: [
        {
          key: 'job_type',
          value: 'fit shelves; fit curtain pole',
          confidence: 1,
          evidence_message: 1,
        },
        { key: 'wall_type__1', value: 'brick', confidence: 1, evidence_message: 1 },
      ],
    });
    expect((await runLeadTool('update_brief', input, mounted, ctx)).refused).toBeUndefined();
    expect(c.brief.fields[jobFieldKey('wall_type', 'fit shelves')]?.value).toBe('solid wall');
    expect(c.brief.fields[jobFieldKey('wall_type', 'fit curtain pole')]).toBeUndefined();
    const update = schema.parse({
      ...input,
      category: 'tap_replacement',
      fields: [{ key: 'door_type', value: 'internal', confidence: 1, evidence_message: 1 }],
    });
    expect((await runLeadTool('update_brief', update, mounted, ctx)).result).toMatchObject({
      dropped: expect.arrayContaining(['door_type']),
    });
  });
});

describe('per-job brief evidence', () => {
  it('records optional counts for each kind without making them gate requirements', async () => {
    const c = leadCase({ thread: thread(['customer', 'Fit three doors and two curtain poles']) });
    const ctx = toolContext(c);
    const call = await runLeadTool(
      'update_brief',
      {
        category: 'odd_jobs',
        fields: [
          { key: 'job_type', value: 'fit door; fit curtain pole', confidence: 1, evidence_message: 1 },
          { key: 'door_count', job: 1, value: 3, confidence: 1, evidence_message: 1 },
          { key: 'pole_count', job: 2, value: 2, confidence: 1, evidence_message: 1 },
        ],
      },
      ctx.config.tools,
      ctx,
    );
    expect(call.refused).toBeUndefined();
    expect(call.result).toMatchObject({ dropped: [] });
    expect(c.brief.fields[jobFieldKey('door_count', 'fit door')]?.value).toBe(3);
    expect(c.brief.fields[jobFieldKey('pole_count', 'fit curtain pole')]?.value).toBe(2);
    expect(scopingStillNeeded(c).map((f) => f.key)).not.toContain(jobFieldKey('door_count', 'fit door'));
    expect(scopingStillNeeded(c).map((f) => f.key)).not.toContain(
      jobFieldKey('pole_count', 'fit curtain pole'),
    );
  });

  it('keeps an added identical job unscoped until its own facts are recorded', async () => {
    const c = leadCase({
      thread: thread(['customer', 'Hang a small picture and then another large picture']),
    });
    const ctx = toolContext(c);
    const update = (fields: Record<string, unknown>[]) =>
      runLeadTool('update_brief', { category: 'odd_jobs', fields }, ctx.config.tools, ctx);
    const fact = (key: string, value: string | boolean, job: number | null = null) => ({
      key: job ? `${key}__${job}` : key,
      value,
      confidence: 1,
      evidence_message: 1,
    });
    expect(
      (
        await update([
          fact('job_type', 'hang picture'),
          fact('customer_supplies_materials', true),
          fact('job_details', 'small frame', 1),
        ])
      ).refused,
    ).toBeUndefined();
    expect(scopingStillNeeded(c)).toEqual([]);
    expect((await update([fact('job_type', 'hang picture; hang picture')])).refused).toBeUndefined();
    expect(scopingStillNeeded(c).map((f) => f.key)).toEqual([jobFieldKey('job_details', 'hang picture', 2)]);
    const ask = () =>
      runLeadTool(
        'send_message',
        { text: "What's the full postcode?", template: null },
        ctx.config.tools,
        ctx,
      );
    expect((await ask()).refused).toMatch(/postcode is asked last/);
    expect((await update([fact('job_details', 'large frame', 2)])).refused).toBeUndefined();
    expect(c.brief.fields[jobFieldKey('job_details', 'hang picture')]?.value).toBe('small frame');
    expect(c.brief.fields[jobFieldKey('job_details', 'hang picture', 2)]?.value).toBe('large frame');
    expect((await ask()).refused).toBeUndefined();
  });
});

it.each(['paint fence', 'paint shelves', 'repaint fence', 'decorate shelves'])(
  'scopes the painting action in %s before its object',
  async (job) => {
    const c = leadCase({ thread: thread(['customer', `Please ${job} and fit a curtain pole`]) });
    const ctx = toolContext(c);
    const result = await runLeadTool(
      'update_brief',
      {
        category: 'odd_jobs',
        fields: [
          { key: 'job_type', value: `${job}; fit curtain pole`, confidence: 1, evidence_message: 1 },
          { key: 'customer_supplies_materials', value: true, confidence: 1, evidence_message: 1 },
        ],
      },
      ctx.config.tools,
      ctx,
    );
    expect(result.refused).toBeUndefined();
    // A curtain pole on a list needs nothing of its own: its wall is assumed (taxonomy version 8).
    expect(scopingStillNeeded(c).map((f) => f.key)).toEqual([
      jobFieldKey('paint_surfaces', job),
      jobFieldKey('room_size', job),
    ]);
    expect(
      (
        await runLeadTool(
          'update_brief',
          {
            category: null,
            fields: [
              { key: 'paint_surfaces', job: 1, value: 'walls', confidence: 1, evidence_message: 1 },
              { key: 'room_size', job: 1, value: 'four metres across', confidence: 1, evidence_message: 1 },
            ],
          },
          ctx.config.tools,
          ctx,
        )
      ).refused,
    ).toBeUndefined();
    expect(scopingStillNeeded(c)).toEqual([]);
  },
);

it('drops ambiguous ownership when one of two identical jobs is cancelled', async () => {
  const c = leadCase({ thread: thread(['customer', 'Cancel the first picture and keep the other']) });
  const ctx = toolContext(c);
  const fact = (key: string, value: string | boolean, job = 0) => ({
    key: job ? `${key}__${job}` : key,
    value,
    confidence: 1,
    evidence_message: 1,
  });
  const update = (fields: ReturnType<typeof fact>[]) =>
    runLeadTool('update_brief', { category: 'odd_jobs', fields }, ctx.config.tools, ctx);
  expect(
    (
      await update([
        fact('job_type', 'hang picture; hang picture'),
        fact('customer_supplies_materials', true),
        fact('job_details', 'small frame', 1),
      ])
    ).refused,
  ).toBeUndefined();
  c.brief.notes = {
    [jobFieldKey('frame_size', 'hang picture')]: { value: 'small', confidence: 1, evidence: 1 },
  };
  expect((await update([fact('job_type', 'hang picture')])).refused).toBeUndefined();
  expect(c.brief.fields[jobFieldKey('job_details', 'hang picture')]).toBeUndefined();
  expect(c.brief.notes[jobFieldKey('frame_size', 'hang picture')]).toBeUndefined();
  expect(scopingStillNeeded(c).map((f) => f.key)).toEqual([jobFieldKey('job_details', 'hang picture')]);
  expect(
    (
      await runLeadTool(
        'send_message',
        { text: "What's the full postcode?", template: null },
        ctx.config.tools,
        ctx,
      )
    ).refused,
  ).toMatch(/postcode is asked last/);
  expect((await update([fact('job_type', 'hang picture; hang picture')])).refused).toBeUndefined();
  expect(scopingStillNeeded(c)).toHaveLength(2);
  expect(
    (await update([fact('job_details', 'large frame', 1), fact('job_type', 'hang picture')])).refused,
  ).toBeUndefined();
  expect(scopingStillNeeded(c)).toEqual([]);
  expect(c.brief.fields[jobFieldKey('job_details', 'hang picture')]?.value).toBe('large frame');
});
